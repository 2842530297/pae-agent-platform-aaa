/**
 * browser-compare.test.mjs — 旧/新前端 bundle 同条件对照（真实 Edge CDP + 本地 mock 网关）。
 *
 * 运行（仓库根）：
 *   node test/agent/browser-compare.test.mjs --new      # 新 bundle，断言全过（退出码 0）
 *   node test/agent/browser-compare.test.mjs --old      # 旧 bundle，复现基线问题（断言失败，退出码 1）
 *   node test/agent/browser-compare.test.mjs --both     # 两者都跑并输出对照指标（旧版失败不计退出码）
 *
 * 指标来自真实捕获：网关收到的每个请求（消息字符、工具回包字节）、合成 Profiling API 调用次数、
 * 页面最终回答。mock 回复只依据网关收到的上下文推导，不硬编码事实。
 */
import fs from 'node:fs';
import path from 'node:path';
import { startGateway, stopGateway } from './lib/mock-gateway.mjs';
import { launchBrowser, navigate, evalJS, waitFor } from './lib/cdp.mjs';

const OUT_DIR = path.join(import.meta.dirname, 'out');
fs.mkdirSync(OUT_DIR, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function estTokens(text) {
  const s = String(text || '');
  const cjk = (s.match(/[\u2e80-\u9fff\uf900-\ufaff]/g) || []).length;
  const ascii = s.replace(/[\u2e80-\u9fff\uf900-\ufaff]/g, ' ');
  const words = (ascii.match(/[A-Za-z0-9_]+/g) || []).length;
  return Math.ceil(cjk * 0.7 + words * 1.3);
}

function sumReq(reqs, f) { return reqs.reduce((n, r) => n + (f(r) || 0), 0); }
function maxTool(reqs) { return Math.max(0, ...reqs.map((r) => r.maxToolMessageChars || 0)); }
function reqText(reqs) { return reqs.map((r) => r.messagesText || '').join('\n'); }

class Checker {
  constructor(bundle) { this.bundle = bundle; this.total = 0; this.failed = []; }
  ok(cond, name, detail) {
    this.total += 1;
    if (cond) console.log('  \u2713 [' + this.bundle + '] ' + name);
    else {
      this.failed.push(name);
      console.error('  \u2717 [' + this.bundle + '] ' + name + (detail != null ? ' \u2014 ' + JSON.stringify(detail) : ''));
    }
  }
}

async function openPage(cdp, base, bundle, page, dataset, extra) {
  const pathPrefix = extra && extra.path ? extra.path : '/';
  const qs = ['bundle=' + bundle];
  if (page) qs.push('page=' + encodeURIComponent(page));
  if (dataset) qs.push('dataset=' + encodeURIComponent(dataset));
  if (extra && extra.semantic != null) qs.push('semantic=' + (extra.semantic ? 1 : 0));
  const url = base + pathPrefix + '?' + qs.join('&');
  const okNav = await navigate(cdp, url, 20000);
  if (!okNav) throw new Error('导航失败: ' + url);
  const readyExpr = 'window.__bundleLoaded === true && !!window.__harness && !!document.querySelector("#chatMount .pae-chat-form textarea") && !document.querySelector("#chatMount .pae-chat-form textarea").disabled';
  const ok = await waitFor(cdp, readyExpr, 25000);
  if (!ok) {
    let state = null;
    try { state = await evalJS(cdp, 'window.__harness ? window.__harness.uiState() : {bundleLoaded:window.__bundleLoaded,bundleError:window.__bundleError}'); } catch (e) { /* ignore */ }
    throw new Error('页面未就绪: ' + url + ' state=' + JSON.stringify(state));
  }
  return url;
}

async function ask(cdp, log, text, timeoutMs) {
  const beforeLog = log.length;
  const beforeCalls = await evalJS(cdp, '__harness.getCalls().length');
  const beforeUsers = await evalJS(cdp, '__harness.uiState().nUser');
  await evalJS(cdp, '__harness.ask(' + JSON.stringify(text) + ')');
  const t0 = Date.now();
  let ui = null;
  for (;;) {
    if (Date.now() - t0 > (timeoutMs || 90000)) {
      ui = await evalJS(cdp, '__harness.uiState()').catch(() => null);
      throw new Error('ask 超时: ' + text + ' ui=' + JSON.stringify(ui && { busy: ui.busy, last: ui.lastClass, texts: ui.texts && ui.texts.slice(-2) }));
    }
    ui = await evalJS(cdp, '__harness.uiState()');
    const done = ui.nUser > beforeUsers && !ui.busy && (String(ui.lastClass).includes('md') || String(ui.lastClass).includes('err'));
    if (done) break;
    await sleep(140);
  }
  await sleep(350);
  const allCalls = await evalJS(cdp, '__harness.getCalls()');
  const reqs = log.slice(beforeLog);
  return { text, ui, calls: allCalls.slice(beforeCalls), reqs, chars: sumReq(reqs, (r) => r.totalChars), tokens: estTokens(reqText(reqs)) };
}

async function waitIdle(cdp) {
  const ok = await waitFor(cdp, '!!window.__harness && !window.__harness.uiState().busy && !document.querySelector("#chatMount .pae-chat-form textarea").disabled', 30000);
  if (!ok) throw new Error('页面未回到空闲');
}

/* ---------------- 场景 ---------------- */

async function runScenarios(cdp, base, bundle, log, chk) {
  const res = { bundle, scenarios: {} };

  // S1：非 Profiling 页 + 显存问题 → 不应触发 Profiling 读取
  {
    await openPage(cdp, base, bundle, 'kv-calculator', 'dsA');
    const a = await ask(cdp, log, '估算 8K 输入的显存占用（GiB）');
    res.scenarios.s1 = {
      profilingCalls: a.calls.length,
      callNames: a.calls.map((c) => c.name),
      requests: a.reqs.length,
      totalChars: a.chars,
      tokens: a.tokens,
      answeredFrom: a.reqs.map((r) => r.answeredFrom),
      lastText: a.ui.lastText,
    };
    chk.ok(a.calls.length === 0, 'S1 显存问题在显存页不触发任何 Profiling API 读取', a.calls.map((c) => c.name));
    chk.ok(/12\.5|GiB/.test(a.ui.lastText), 'S1 回答引用 estimate_memory 工具结果（GiB 来自工具）', a.ui.lastText.slice(0, 120));
  }

  // S2：长会话早期唯一事实（工具结果）在 11 轮后仍可回忆
  {
    await openPage(cdp, base, bundle, 'workload-analysis', 'dsA');
    const first = await ask(cdp, log, 'secret_recall_op 的耗时是多少（详细说明）');
    for (let i = 2; i <= 10; i++) {
      await ask(cdp, log, '热算子有哪些（详细说明）');
    }
    const recall = await ask(cdp, log, '我最早问过的算子的耗时是多少');
    const recallText = reqText(recall.reqs);
    res.scenarios.s2 = {
      firstTurnChars: first.chars,
      recallRequestChars: recall.chars,
      recallHasEarlyOp: recallText.includes('secret_recall_op'),
      recallHasValue: recallText.includes('555777'),
      recallAnswer: recall.ui.lastText,
      recentRoundsKept: recall.reqs.length ? recall.reqs[recall.reqs.length - 1].nMessages : 0,
    };
    chk.ok(recallText.includes('secret_recall_op'), 'S2 早期唯一事实（secret_recall_op）在第 11 轮请求上下文中保留', { recallAnswer: recall.ui.lastText.slice(0, 160) });
    chk.ok(recallText.includes('555777us'), 'S2 真正发送的摘要含早期事实的数值+单位（555777us）');
    chk.ok(/secret_recall_op/.test(recall.ui.lastText), 'S2 第 11 轮回答能引用早期事实', recall.ui.lastText.slice(0, 160));
  }

  // S3：重载后浏览器持久化恢复
  {
    const url = await openPage(cdp, base, bundle, 'workload-analysis', 'dsA');
    await ask(cdp, log, 'persist_op 的耗时是多少（详细说明）');
    await ask(cdp, log, '我刚才问过的算子是哪个（最早）');
    await navigate(cdp, url, 20000);
    const ready = await waitFor(cdp, 'window.__bundleLoaded === true && !!window.__harness && !!document.querySelector("#chatMount .pae-chat-form textarea") && !document.querySelector("#chatMount .pae-chat-form textarea").disabled', 25000);
    if (!ready) throw new Error('S3 重载后页面未就绪');
    await waitIdle(cdp);
    const recall = await ask(cdp, log, '我刚才问过的算子是哪个（最早）');
    const recallText = reqText(recall.reqs);
    res.scenarios.s3 = {
      recallHasPersistOp: recallText.includes('persist_op'),
      recallAnswer: recall.ui.lastText,
      requestChars: recall.chars,
    };
    chk.ok(recallText.includes('persist_op'), 'S3 重载后仍能回忆重载前的算子（浏览器持久化）', recall.ui.lastText.slice(0, 160));
  }

  // S4：切组隔离（A 组事实不得出现在 B 组）
  {
    await openPage(cdp, base, bundle, 'workload-analysis', 'dsA');
    await ask(cdp, log, 'alpha_op 的耗时是多少（详细说明）');
    await evalJS(cdp, '__harness.setGroup({id:"gB", name:"合成组 B", dataset:"dsB"})');
    await waitIdle(cdp);
    const gb = await ask(cdp, log, 'alpha_op 的耗时是多少');
    const gbText = reqText(gb.reqs);
    res.scenarios.s4 = {
      gbHasOldValue: gbText.includes('111us'),
      gbHasOldGroupName: gbText.includes('合成组 A'),
      gbAnswer: gb.ui.lastText,
      requests: gb.reqs.length,
    };
    chk.ok(!gbText.includes('111us'), 'S4 切到 B 组后请求上下文不含 A 组旧数值 111us', gb.ui.lastText.slice(0, 160));
    chk.ok(!/alpha_op[^。]{0,20}111/.test(gb.ui.lastText), 'S4 B 组回答不把 A 组数字当当前值', gb.ui.lastText.slice(0, 160));
  }

  // S5：同组换数据集（gA: dsA → dsNew）旧数字不得当当前值
  {
    await openPage(cdp, base, bundle, 'workload-analysis', 'dsA');
    await ask(cdp, log, 'alpha_op 的耗时是多少（详细说明）');
    await evalJS(cdp, '__harness.setDataset("dsNew")');
    await waitIdle(cdp);
    const a2 = await ask(cdp, log, 'alpha_op 的耗时是多少');
    const t2 = reqText(a2.reqs);
    res.scenarios.s5 = {
      hasOldValue: t2.includes('111us'),
      hasStaleMarker: t2.includes('数据已更换'),
      answer: a2.ui.lastText,
    };
    chk.ok(!t2.includes('111us'), 'S5 同组换数据后请求上下文不含旧数值 111us', { marker: t2.includes('数据已更换') });
    chk.ok(t2.includes('数据已更换'), 'S5 换数据后旧回答被标记为已更换（防止当当前值）');
  }

  // S6：单次工具回包上限（get_op_instances 大结果）
  {
    await openPage(cdp, base, bundle, 'workload-analysis', 'dsA');
    const a = await ask(cdp, log, '把每一张卡的 npu_mla_prolog_v3 调用实例都列出来');
    const toolMax = maxTool(a.reqs);
    const text = reqText(a.reqs);
    res.scenarios.s6 = {
      maxToolMessageChars: toolMax,
      toolCalls: a.calls.map((c) => c.name).filter((n) => n === 'get_op_instances').length,
      hasOmitted: text.includes('omitted') || text.includes('truncated'),
      answer: a.ui.lastText,
    };
    chk.ok(toolMax <= 6000, 'S6 单次工具回包不超过 6000 字符上限', { maxToolMessageChars: toolMax });
    chk.ok(toolMax > 0 && (text.includes('omitted') || text.includes('truncated')), 'S6 被裁剪的结果带 omitted/truncated 标记', { toolMax });
  }

  // S7：重复查询去重（同工具同参在窗口内只执行一次）
  {
    await openPage(cdp, base, bundle, 'workload-analysis', 'dsA');
    const a = await ask(cdp, log, '请再查一次概览确认模型');
    const overviewCalls = a.calls.filter((c) => c.name === 'get_overview').length;
    res.scenarios.s7 = {
      getOverviewCalls: overviewCalls,
      requests: a.reqs.length,
      answeredFrom: a.reqs.map((r) => r.answeredFrom),
      answer: a.ui.lastText,
    };
    chk.ok(overviewCalls === 2, 'S7 重复查询去重：一次提问内 get_overview 只真实执行 2 次（快照 1 + 工具 1）', { getOverviewCalls: overviewCalls });
    chk.ok(/DeepSeek|model|模型/i.test(a.ui.lastText), 'S7 去重后仍能引用概览结果作答', a.ui.lastText.slice(0, 120));
  }

  // S8：摘要存储损坏时降级不崩溃
  {
    const url = await openPage(cdp, base, bundle, 'workload-analysis', 'dsA');
    await ask(cdp, log, 'persist_op 的耗时是多少');
    await evalJS(cdp, 'Object.keys(localStorage).filter(function(k){return k.indexOf("pae:agent:v1:f:")===0;}).forEach(function(k){localStorage.setItem(k,"{corrupted");});');
    await navigate(cdp, url, 20000);
    const ready = await waitFor(cdp, 'window.__bundleLoaded === true && !!window.__harness && !!document.querySelector("#chatMount .pae-chat-form textarea") && !document.querySelector("#chatMount .pae-chat-form textarea").disabled', 25000);
    if (!ready) throw new Error('S8 重载后页面未就绪');
    await waitIdle(cdp);
    const a = await ask(cdp, log, 'persist_op 的耗时是多少');
    const errShown = String(a.ui.lastClass).includes('err');
    res.scenarios.s8 = { errShown, answer: a.ui.lastText, lastClass: a.ui.lastClass };
    chk.ok(!errShown && (a.ui.lastText || '').length > 0, 'S8 摘要持久化损坏时降级：不崩溃、仍有回答', { lastClass: a.ui.lastClass });
  }

  // S9：流式/工具执行期间切组 → 停止或丢弃结果，不跨组写入
  {
    await openPage(cdp, base, bundle, 'workload-analysis', 'dsA');
    const beforeLog = log.length;
    const beforeCalls = await evalJS(cdp, '__harness.getCalls().length');
    await evalJS(cdp, '__harness.ask("热算子有哪些（慢一点）")');
    await sleep(500); // 确保第一个模型请求已到达 mock 并进入延迟（异步延迟不冻结驱动）
    await evalJS(cdp, '__harness.setGroup({id:"gB", name:"合成组 B", dataset:"dsB"})');
    const t0 = Date.now();
    let ui = null;
    for (;;) {
      if (Date.now() - t0 > 90000) throw new Error('S9 超时');
      ui = await evalJS(cdp, '__harness.uiState()');
      if (ui.nUser > 0 && !ui.busy && (String(ui.lastClass).includes('md') || String(ui.lastClass).includes('err'))) break;
      await sleep(140);
    }
    await sleep(400);
    const dropText = ui.lastText;
    const metrics = await evalJS(cdp, 'window.__paeAgentMetrics || []');
    const turnDropped = metrics.some((m) => m.kind === 'turn_dropped');
    const delayedReqs = log.slice(beforeLog);
    // 切到 B 组后再问「刚才问过的算子」：新 bundle 不得把 A 组回答写进 B 组
    await waitIdle(cdp);
    const recall = await ask(cdp, log, '我刚才问过的算子是哪个（最早）');
    const recallText = reqText(recall.reqs);
    res.scenarios.s9 = {
      dropped: turnDropped,
      dropShown: /已切换|已丢弃/.test(dropText),
      gbHasOldOp: recallText.includes('npu_mla_prolog_v3'),
      delayedRequests: delayedReqs.length,
      gbAnswer: recall.ui.lastText,
    };
    chk.ok(turnDropped, 'S9 流式期间切组：本轮结果被丢弃（不写入新组）', { dropShown: /已切换/.test(dropText) });
    chk.ok(!recallText.includes('npu_mla_prolog_v3'), 'S9 切组后的新组请求不含旧组回答的算子', recall.ui.lastText.slice(0, 120));
  }

  // S10：真实 PA.query 生产实现（profiling.js）+ 合成最小数据
  {
    await openPage(cdp, base, bundle, 'kv-calculator', null, { path: '/prod' });
    const a1 = await ask(cdp, log, '估算 8K 输入的显存占用（GiB）');
    const prodCalls1 = a1.calls.length;
    await openPage(cdp, base, bundle, 'workload-analysis', null, { path: '/prod' });
    const a2 = await ask(cdp, log, '热算子有哪些');
    const prodCalls2 = a2.calls.length;
    res.scenarios.s10 = {
      prodMemoryCalls: prodCalls1,
      prodHotCalls: prodCalls2,
      prodHotAnswer: a2.ui.lastText,
    };
    chk.ok(prodCalls1 === 0, 'S10 生产实现：显存页提问 0 次真实 Profiling 读取', { prodCalls: prodCalls1 });
    chk.ok(/12\.5|GiB/.test(a1.ui.lastText), 'S10 生产实现：显存回答引用 estimate_memory（GiB 来自工具）', a1.ui.lastText.slice(0, 120));
    chk.ok(prodCalls2 <= 2, 'S10 生产实现：热算子问题只读 overview+hot（≤2 次真实读取）', { prodCalls: prodCalls2 });
    chk.ok(/npu_mla_prolog_v3/.test(a2.ui.lastText) && /(us|ms|s)\b/.test(a2.ui.lastText), 'S10 生产实现：回答引用真实聚合结果（算子名+带单位耗时）', a2.ui.lastText.slice(0, 160));
  }

  // S11：窄查询（具体算子名）不读重型组件
  {
    await openPage(cdp, base, bundle, 'workload-analysis', 'dsA');
    const a = await ask(cdp, log, 'npu_mla_prolog_v3 的耗时是多少');
    res.scenarios.s11 = {
      profilingCalls: a.calls.length,
      callNames: a.calls.map((c) => c.name),
      answer: a.ui.lastText,
    };
    chk.ok(a.calls.length <= 2, 'S11 具体算子名窄查询读取 ≤2 次（overview+查询工具，不读热榜/模块/chunk）', a.calls.map((c) => c.name));
  }

  // S12：语义摘要默认开启 + 阈值触发（长会话才调用，不每轮调用）
  {
    if (bundle === 'new') {
      await openPage(cdp, base, bundle, 'workload-analysis', 'dsA'); // 不传 semantic 参数 = 默认
      const s12Start = log.length;
      for (let i = 1; i <= 7; i++) await ask(cdp, log, '热算子有哪些（详细说明）');
      const a7 = await ask(cdp, log, '基于摘要回答：当前最耗时的算子是谁？');
      const text = reqText(a7.reqs);
      const sumReqs = log.slice(s12Start).filter((r) => (r.messagesText || '').includes('【语义摘要请求】'));
      res.scenarios.s12 = {
        defaultOnSemanticShown: text.includes('【滚动语义摘要】'),
        summaryRequests: sumReqs.length,
        answer: a7.ui.lastText,
      };
      chk.ok(text.includes('【滚动语义摘要】'), 'S12 默认开启：长会话语义摘要进入真正发送的请求', text.slice(0, 120));
      chk.ok(sumReqs.length >= 1 && sumReqs.length <= 3, 'S12 阈值触发：长会话只调用 1-3 次摘要（不每轮调用）', { summaryRequests: sumReqs.length });
      chk.ok(/npu_mla_prolog_v3/.test(a7.ui.lastText), 'S12 语义摘要后仍能引用结构化事实', a7.ui.lastText.slice(0, 120));
    } else {
      res.scenarios.s12 = { defaultOnSemanticShown: false, note: 'old 无语义摘要' };
      chk.ok(true, 'S12 旧 bundle 无语义摘要（不适用）');
    }
  }

  // S13：可关闭开关（semantic=0 时长会话也不产生语义摘要）
  {
    if (bundle === 'new') {
      await openPage(cdp, base, bundle, 'workload-analysis', 'dsA', { semantic: 0 });
      for (let i = 1; i <= 7; i++) await ask(cdp, log, '热算子有哪些（详细说明）');
      const a = await ask(cdp, log, '继续');
      const text = reqText(a.reqs);
      res.scenarios.s13 = { disabledSemanticHidden: !text.includes('【滚动语义摘要】') };
      chk.ok(!text.includes('【滚动语义摘要】'), 'S13 关闭开关后长会话也不产生语义摘要');
    } else {
      res.scenarios.s13 = { disabledSemanticHidden: true, note: 'old 不适用' };
      chk.ok(true, 'S13 旧 bundle 不适用');
    }
  }

  return res;
}

/* ---------------- 主流程 ---------------- */

async function runBundle(bundle, base, log) {
  const chk = new Checker(bundle);
  const browser = await launchBrowser({});
  try {
    const res = await runScenarios(browser.cdp, base, bundle, log, chk);
    res.checks = { total: chk.total, failed: chk.failed };
    return res;
  } finally {
    await browser.close();
  }
}

async function main() {
  const args = process.argv.slice(2);
  const mode = args.includes('--old') ? 'old' : args.includes('--new') ? 'new' : 'both';
    const log = [];
  const gw = await startGateway({ port: 0, log });
  const base = 'http://127.0.0.1:' + gw.port;
  console.log('mock gateway: ' + base);
  const results = {};
  const order = mode === 'both' ? ['old', 'new'] : [mode];
  let exitCode = 0;
  try {
    for (const bundle of order) {
      console.log('\n=== bundle: ' + bundle + ' ===');
      const t0 = Date.now();
      const res = await runBundle(bundle, base, log);
      res.elapsedMs = Date.now() - t0;
      results[bundle] = res;
      const f = res.checks.failed.length;
      console.log((f ? '\u2717 ' : '\u2713 ') + bundle + '：' + (res.checks.total - f) + '/' + res.checks.total + ' 通过（' + res.elapsedMs + 'ms）');
      if (f) for (const x of res.checks.failed) console.error('   - ' + x);
      if (bundle === 'new' && f) exitCode = 1;
      if (bundle === 'old' && f && mode === 'old') exitCode = 1;
      fs.writeFileSync(path.join(OUT_DIR, 'metrics-' + bundle + '.json'), JSON.stringify({ ...res, gatewayRequests: log.length }, null, 2));
    }
  } finally {
    stopGateway(gw);
  }

  if (mode === 'both') {
    printCompare(results);
    fs.writeFileSync(path.join(OUT_DIR, 'compare-summary.json'), JSON.stringify(buildCompare(results), null, 2));
  }
  process.exitCode = exitCode;
}

function buildCompare(results) {
  const pick = (r, id, keys) => {
    const s = r.scenarios[id] || {};
    const o = {};
    for (const k of keys) o[k] = s[k];
    return o;
  };
  return {
    generatedAt: new Date().toISOString(),
    s1: {
      old: pick(results.old || {}, 's1', ['profilingCalls', 'requests', 'totalChars', 'tokens']),
      new: pick(results.new || {}, 's1', ['profilingCalls', 'requests', 'totalChars', 'tokens']),
    },
    s2: {
      old: pick(results.old || {}, 's2', ['recallRequestChars', 'recallHasEarlyOp', 'recallHasValue']),
      new: pick(results.new || {}, 's2', ['recallRequestChars', 'recallHasEarlyOp', 'recallHasValue']),
    },
    s3: {
      old: pick(results.old || {}, 's3', ['recallHasPersistOp', 'requestChars']),
      new: pick(results.new || {}, 's3', ['recallHasPersistOp', 'requestChars']),
    },
    s4: {
      old: pick(results.old || {}, 's4', ['gbHasOldValue', 'requests']),
      new: pick(results.new || {}, 's4', ['gbHasOldValue', 'requests']),
    },
    s5: {
      old: pick(results.old || {}, 's5', ['hasOldValue', 'hasStaleMarker']),
      new: pick(results.new || {}, 's5', ['hasOldValue', 'hasStaleMarker']),
    },
    s6: {
      old: pick(results.old || {}, 's6', ['maxToolMessageChars', 'hasOmitted']),
      new: pick(results.new || {}, 's6', ['maxToolMessageChars', 'hasOmitted']),
    },
    s7: {
      old: pick(results.old || {}, 's7', ['getOverviewCalls', 'requests']),
      new: pick(results.new || {}, 's7', ['getOverviewCalls', 'requests']),
    },
    s8: {
      old: pick(results.old || {}, 's8', ['errShown']),
      new: pick(results.new || {}, 's8', ['errShown']),
    },
    s9: {
      old: pick(results.old || {}, 's9', ['dropped', 'gbHasOldOp']),
      new: pick(results.new || {}, 's9', ['dropped', 'gbHasOldOp']),
    },
    s10: {
      old: pick(results.old || {}, 's10', ['prodMemoryCalls', 'prodHotCalls']),
      new: pick(results.new || {}, 's10', ['prodMemoryCalls', 'prodHotCalls']),
    },
    s11: {
      old: pick(results.old || {}, 's11', ['profilingCalls']),
      new: pick(results.new || {}, 's11', ['profilingCalls']),
    },
    s12: {
      old: pick(results.old || {}, 's12', ['defaultOnSemanticShown']),
      new: pick(results.new || {}, 's12', ['defaultOnSemanticShown', 'summaryRequests']),
    },
    s13: {
      old: pick(results.old || {}, 's13', ['disabledSemanticHidden']),
      new: pick(results.new || {}, 's13', ['disabledSemanticHidden']),
    },
    checks: {
      old: results.old ? { total: results.old.checks.total, failed: results.old.checks.failed.length } : null,
      new: results.new ? { total: results.new.checks.total, failed: results.new.checks.failed.length } : null,
    },
  };
}

function printCompare(results) {
  console.log('\n================ 旧 vs 新 对照指标 ================');
  const rows = [];
  const add = (name, oldV, newV) => rows.push([name, String(oldV), String(newV)]);
  const o = results.old || {}, n = results.new || {};
  add('S1 显存页 Profiling API 调用次数', o.scenarios?.s1?.profilingCalls, n.scenarios?.s1?.profilingCalls);
  add('S1 显存页请求总字符', o.scenarios?.s1?.totalChars, n.scenarios?.s1?.totalChars);
  add('S1 显存页估计 tokens', o.scenarios?.s1?.tokens, n.scenarios?.s1?.tokens);
  add('S2 第 11 轮请求含早期事实', o.scenarios?.s2?.recallHasEarlyOp, n.scenarios?.s2?.recallHasEarlyOp);
  add('S2 第 11 轮请求字符', o.scenarios?.s2?.recallRequestChars, n.scenarios?.s2?.recallRequestChars);
  add('S3 重载后含重载前算子', o.scenarios?.s3?.recallHasPersistOp, n.scenarios?.s3?.recallHasPersistOp);
  add('S4 切组后含旧组数值', o.scenarios?.s4?.gbHasOldValue, n.scenarios?.s4?.gbHasOldValue);
  add('S5 换数据后含旧值', o.scenarios?.s5?.hasOldValue, n.scenarios?.s5?.hasOldValue);
  add('S5 换数据提示', o.scenarios?.s5?.hasStaleMarker, n.scenarios?.s5?.hasStaleMarker);
  add('S6 最大单次工具回包字符', o.scenarios?.s6?.maxToolMessageChars, n.scenarios?.s6?.maxToolMessageChars);
  add('S7 get_overview 实际执行次数', o.scenarios?.s7?.getOverviewCalls, n.scenarios?.s7?.getOverviewCalls);
  add('S8 摘要损坏后报错', o.scenarios?.s8?.errShown, n.scenarios?.s8?.errShown);
  add('S9 切组期间本轮丢弃', o.scenarios?.s9?.dropped, n.scenarios?.s9?.dropped);
  add('S9 切组后新组含旧组算子', o.scenarios?.s9?.gbHasOldOp, n.scenarios?.s9?.gbHasOldOp);
  add('S10 生产实现·显存页读取', o.scenarios?.s10?.prodMemoryCalls, n.scenarios?.s10?.prodMemoryCalls);
  add('S10 生产实现·热算子读取', o.scenarios?.s10?.prodHotCalls, n.scenarios?.s10?.prodHotCalls);
  add('S11 窄查询 Profiling 读取', o.scenarios?.s11?.profilingCalls, n.scenarios?.s11?.profilingCalls);
  add('S12 默认开启·语义摘要进入请求', o.scenarios?.s12?.defaultOnSemanticShown, n.scenarios?.s12?.defaultOnSemanticShown);
  add('S12 摘要调用次数（长会话）', o.scenarios?.s12?.summaryRequests, n.scenarios?.s12?.summaryRequests);
  add('S13 关闭后无语义摘要', o.scenarios?.s13?.disabledSemanticHidden, n.scenarios?.s13?.disabledSemanticHidden);
  const w1 = Math.max(...rows.map((r) => r[0].length));
  const w2 = Math.max(...rows.map((r) => r[1].length));
  const w3 = Math.max(...rows.map((r) => r[2].length));
  for (const r of rows) {
    console.log('  ' + r[0].padEnd(w1) + ' | ' + r[1].padEnd(w2) + ' | ' + r[2].padEnd(w3));
  }
  console.log('  ' + '指标'.padEnd(w1) + ' | ' + '旧 bundle'.padEnd(w2) + ' | ' + '新 bundle');
}

main().catch((e) => {
  console.error(e && e.stack ? e.stack : e);
  process.exitCode = 1;
});

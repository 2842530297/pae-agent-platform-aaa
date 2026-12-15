/**
 * real-accept.test.mjs — 真模型验收（合成数据，最后一步）。
 *
 * 请求链路：浏览器 bundle → 本 harness 同源网关 → 既有 3001 本机代理（服务端已配密钥）。
 * 不读取/打印密钥、不改服务配置、不接入真实用户会话或真实 Profiling；web-fetch 与社区查询保持 mock 禁用。
 *
 * 运行（仓库根）：
 *   node test/agent/real-accept.test.mjs            # 默认 http://localhost:3001
 *   PAE_REAL_PROXY=http://localhost:3001 node test/agent/real-accept.test.mjs
 *
 * 验证：真模型流式工具调用；动态合成算子值确实来自工具（含单位）；滚动语义摘要
 * 在生成前设置的唯一约束被 summary 响应与后续请求包含。结果写入 test/agent/out/real-acceptance.json。
 */
import fs from 'node:fs';
import path from 'node:path';
import { startGateway, stopGateway } from './lib/mock-gateway.mjs';
import { launchBrowser, navigate, evalJS, waitFor } from './lib/cdp.mjs';

const OUT_DIR = path.join(import.meta.dirname, 'out');
fs.mkdirSync(OUT_DIR, { recursive: true });
const REAL_PROXY = String(process.env.PAE_REAL_PROXY || 'http://localhost:3001').replace(/\/+$/, '');
const TAKE_SCREENSHOT = process.argv.includes('--screenshot') || process.env.PAE_SCREENSHOT === '1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TOKEN = 'QCK-2026-ACCEPT-77';

function estTokens(text) {
  const s = String(text || '');
  const cjk = (s.match(/[\u2e80-\u9fff\uf900-\ufaff]/g) || []).length;
  const ascii = s.replace(/[\u2e80-\u9fff\uf900-\ufaff]/g, ' ');
  const words = (ascii.match(/[A-Za-z0-9_]+/g) || []).length;
  return Math.ceil(cjk * 0.7 + words * 1.3);
}

class Checker {
  constructor() { this.total = 0; this.failed = []; }
  ok(cond, name, detail) {
    this.total += 1;
    if (cond) console.log('  \u2713 ' + name);
    else {
      this.failed.push(name);
      console.error('  \u2717 ' + name + (detail != null ? ' \u2014 ' + JSON.stringify(detail).slice(0, 500) : ''));
    }
  }
}

async function openPage(cdp, base, bundle, page, dataset, extra) {
  const qs = ['bundle=' + bundle, 'page=' + encodeURIComponent(page), 'dataset=' + encodeURIComponent(dataset)];
  if (extra && extra.semantic) qs.push('semantic=1');
  const url = base + '/?' + qs.join('&');
  const okNav = await navigate(cdp, url, 20000);
  if (!okNav) throw new Error('导航失败: ' + url);
  const ok = await waitFor(cdp, 'window.__bundleLoaded === true && !!window.__harness && !!document.querySelector("#chatMount .pae-chat-form textarea") && !document.querySelector("#chatMount .pae-chat-form textarea").disabled', 30000);
  if (!ok) throw new Error('页面未就绪: ' + url);
  return url;
}

async function ask(cdp, log, text, timeoutMs) {
  const beforeLog = log.length;
  const beforeUsers = await evalJS(cdp, '__harness.uiState().nUser');
  await evalJS(cdp, '__harness.ask(' + JSON.stringify(text) + ')');
  const t0 = Date.now();
  let ui = null;
  for (;;) {
    if (Date.now() - t0 > (timeoutMs || 180000)) {
      ui = await evalJS(cdp, '__harness.uiState()').catch(() => null);
      throw new Error('ask 超时: ' + text + ' ui=' + JSON.stringify(ui && { busy: ui.busy, last: ui.lastClass }));
    }
    ui = await evalJS(cdp, '__harness.uiState()');
    const done = ui.nUser > beforeUsers && !ui.busy && (String(ui.lastClass).includes('md') || String(ui.lastClass).includes('err'));
    if (done) break;
    await sleep(250);
  }
  await sleep(600);
  const reqs = log.slice(beforeLog);
  return {
    text, ui, reqs,
    chars: reqs.reduce((n, r) => n + (r.totalChars || 0), 0),
    tokens: estTokens(reqs.map((r) => r.messagesText || '').join('\n')),
  };
}

function toolCalls(reqs) {
  const out = [];
  for (const r of reqs) for (const n of r.respToolCalls || []) out.push(n);
  return out;
}

async function waitGateway(log, pred, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const hit = log.find(pred);
    if (hit) return hit;
    await sleep(250);
  }
  return null;
}

async function waitBrowserMetric(cdp, pred, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    let arr = [];
    try { arr = await evalJS(cdp, 'window.__paeAgentMetrics || []'); } catch (e) { /* ignore */ }
    const hit = (Array.isArray(arr) ? arr : []).find(pred);
    if (hit) return hit;
    await sleep(250);
  }
  return null;
}

const chk = new Checker();
const log = [];
const gw = await startGateway({ port: 0, log, realProxy: REAL_PROXY });
const base = 'http://127.0.0.1:' + gw.port;
console.log('harness gateway: ' + base + ' → real proxy: ' + REAL_PROXY);

// 0) 真模型状态（复用服务端配置，不读密钥）
{
  const st = await fetch(base + '/api/v1/profiling-openai/status', { headers: { 'X-PAE-Session': 'a'.repeat(32) } }).then((r) => r.json());
  console.log('upstream status: ' + JSON.stringify(st));
  chk.ok(st && st.configured === true, '真模型网关已配置（configured=true）', st);
}

const browser = await launchBrowser({});
const result = { realModel: true, proxy: REAL_PROXY, generatedAt: new Date().toISOString(), scenarios: {} };
try {
  const cdp = browser.cdp;

  // S-R1：流式工具调用 + 动态合成算子值来自工具（含单位）
  {
    await openPage(cdp, base, 'new', 'workload-analysis', 'dsA');
    const a = await ask(cdp, log, 'persist_op 的耗时是多少？必须先用工具查询，不要猜测。');
    const calls = toolCalls(a.reqs);
    const toolMsgHasValue = a.reqs.some((r) => /555888/.test(r.messagesText || ''));
    const answer = a.ui.lastText || '';
    const answerHasValue = /555[,. ]?888|555\.888/.test(answer);
    const answerHasUnit = /(us|µs|ms|s)\b/.test(answer);
    const streamed = a.reqs.some((r) => r.stream === true);
    result.scenarios.r1 = {
      requests: a.reqs.length, chars: a.chars, tokens: a.tokens, toolCalls: calls,
      toolMsgHasValue, answerHasValue, answerHasUnit, streamed,
      answer: answer.slice(0, 300),
      failures: a.reqs.filter((r) => !r.success).map((r) => ({ seq: r.seq, status: r.status, upstreamBody: r.upstreamBody })),
    };
    chk.ok(a.reqs.length > 0 && a.reqs.every((r) => r.success), 'S-R1 真模型请求全部成功', result.scenarios.r1.failures);
    chk.ok(calls.includes('search_ops'), 'S-R1 真模型发起工具调用（search_ops）', calls);
    chk.ok(toolMsgHasValue, 'S-R1 工具结果含动态合成算子值 555888（来自工具而非模型编造）');
    chk.ok(streamed, 'S-R1 请求走流式（stream=true）');
    chk.ok(answerHasValue && answerHasUnit, 'S-R1 回答引用带单位的工具数值', answer.slice(0, 200));
  }

  // S-R3：另一动态算子（alpha_op=111us）同样必须来自工具
  {
    await openPage(cdp, base, 'new', 'workload-analysis', 'dsA');
    const a = await ask(cdp, log, 'alpha_op 的耗时是多少？必须先用工具查询，不要猜测。');
    const calls = toolCalls(a.reqs);
    const toolMsgHasValue = a.reqs.some((r) => /111\s*us|111us|"durUs":111/.test(r.messagesText || ''));
    const answer = a.ui.lastText || '';
    result.scenarios.r3 = {
      requests: a.reqs.length, chars: a.chars, tokens: a.tokens, toolCalls: calls,
      toolMsgHasValue, answer: answer.slice(0, 300),
      answerHasValue: /111/.test(answer) && /(us|µs|ms|s)\b/.test(answer),
    };
    chk.ok(a.reqs.length > 0 && a.reqs.every((r) => r.success), 'S-R3 真模型请求全部成功');
    chk.ok(calls.includes('search_ops'), 'S-R3 真模型发起工具调用（search_ops）', calls);
    chk.ok(toolMsgHasValue, 'S-R3 工具结果含 111us（来自工具）');
    chk.ok(/111/.test(answer) && /(us|µs|ms|s)\b/.test(answer), 'S-R3 回答引用带单位的 111（us/ms）', answer.slice(0, 200));
  }

  // S-R2：滚动语义摘要默认开启（无 flag）+ 阈值触发 + 唯一约束在 summary 响应与后续请求中
  {
    await openPage(cdp, base, 'new', 'workload-analysis', 'dsA'); // 默认开启，不传任何 flag
    const c1 = await ask(cdp, log, '请先记住一条唯一验收约束：标记 ' + TOKEN + '，之后必须原样保留。另外 persist_op 的耗时是多少？必须先用工具查询。');
    result.scenarios.r2 = { constraintTurn: { requests: c1.reqs.length, chars: c1.chars, answer: (c1.ui.lastText || '').slice(0, 200) } };
    chk.ok(c1.reqs.every((r) => r.success), 'S-R2 约束轮请求成功');
    // 长会话：继续多轮（不查工具、基于已有结论详细说明），越过默认阈值（≥6 轮 + 内容量）；
    // 注意：唯一约束只在第 1 轮出现，填充轮不得重复，保证「摘要块含标记」是语义摘要证据。
    let sumReq = null;
    for (let i = 2; i <= 7 && !sumReq; i++) {
      const c = await ask(cdp, log, '继续，基于已有结论详细说明即可，不需要再查工具。');
      result.scenarios.r2['turn' + i] = { requests: c.reqs.length, chars: c.chars };
      sumReq = await waitGateway(log, (r) => (r.messagesText || '').includes('【语义摘要请求】'), 3000);
    }
    if (!sumReq) sumReq = await waitGateway(log, (r) => (r.messagesText || '').includes('【语义摘要请求】'), 180000);
    chk.ok(!!sumReq, 'S-R2 触发一次滚动语义摘要请求');
    if (sumReq) {
      result.scenarios.r2.summaryRequest = { chars: sumReq.totalChars, success: sumReq.success, respChars: (sumReq.respContent || '').length };
      if (sumReq.durationMs != null) result.scenarios.r2.summaryRequest.durationMs = sumReq.durationMs;
      result.scenarios.r2.summaryEchoesConstraint = (sumReq.respContent || '').includes(TOKEN);
      result.scenarios.r2.summaryResp = String(sumReq.respContent || '').slice(0, 400);
      chk.ok(sumReq.success, 'S-R2 摘要请求成功');
      chk.ok(result.scenarios.r2.summaryEchoesConstraint, 'S-R2 摘要响应真的包含生成摘要前设置的唯一约束 ' + TOKEN);
    }
    // 等「浏览器实际提交」信号（onSemanticCommit → __paeAgentMetrics 的 semantic_committed），不是固定睡眠或只看网关日志
    const commitHit = await waitBrowserMetric(cdp, (m) => m.kind === 'semantic_committed', 200000);
    result.scenarios.r2.commitSignal = commitHit ? commitHit.payload : null;
    chk.ok(!!commitHit && commitHit.payload && Number(commitHit.payload.turn) >= 6, 'S-R2 浏览器侧提交语义摘要（确定性提交信号，turn>=6）', commitHit && commitHit.payload);
    const c3 = await ask(cdp, log, '基于摘要回答：刚才要求必须保留的唯一约束标记是什么？只回答标记。');
    const lastText = c3.reqs.map((r) => r.messagesText || '').join('\n');
    const sumMsg = (c3.reqs || []).map((r) => (r.msgList || []).find((m) => String(m.content || '').includes('【滚动语义摘要】'))).find(Boolean);
    result.scenarios.r2.recallTurn = {
      requests: c3.reqs.length, chars: c3.chars, tokens: c3.tokens,
      requestHasSemanticBlock: lastText.includes('【滚动语义摘要】'),
      requestHasConstraint: lastText.includes(TOKEN),
      summaryBlockHasConstraint: !!(sumMsg && String(sumMsg.content).includes(TOKEN)),
      summaryBlock: sumMsg ? String(sumMsg.content).slice(0, 400) : null,
      answer: (c3.ui.lastText || '').slice(0, 200),
      answerHasToken: (c3.ui.lastText || '').includes(TOKEN) || /QCK-2026-ACCEPT-77/.test(c3.ui.lastText || ''),
    };
    chk.ok(lastText.includes('【滚动语义摘要】'), 'S-R2 后续请求包含【滚动语义摘要】块');
    chk.ok(lastText.includes(TOKEN), 'S-R2 后续请求真的包含唯一约束 ' + TOKEN);
    chk.ok(!!sumMsg && String(sumMsg.content).includes(TOKEN), 'S-R2 语义摘要块本身包含唯一约束（不是靠近期/重复问句）', sumMsg && String(sumMsg.content).slice(0, 200));
    chk.ok(result.scenarios.r2.recallTurn.answerHasToken, 'S-R2 真模型基于摘要复述约束标记', (c3.ui.lastText || '').slice(0, 160));

    if (TAKE_SCREENSHOT) {
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      const shotPath = path.join(OUT_DIR, 'real-acceptance.png');
      fs.writeFileSync(shotPath, Buffer.from(shot.data, 'base64'));
      result.scenarios.r2.screenshot = shotPath;
      console.log('screenshot: ' + shotPath);
    }
  }

  result.checks = { total: chk.total, failed: chk.failed };
  result.usage = {
    requests: log.length,
    totalChars: log.reduce((n, r) => n + (r.totalChars || 0), 0),
    tokensEstimate: estTokens(log.map((r) => r.messagesText || '').join('\n')),
    success: log.filter((r) => r.success).length,
    failed: log.filter((r) => !r.success).length,
    byScenario: Object.fromEntries(Object.entries(result.scenarios).map(([k, v]) => [k, { requests: (v && v.requests) || (v && v.continueTurn && v.continueTurn.requests) || 0, chars: (v && v.chars) || 0 }])),
  };
} catch (e) {
  result.error = String((e && e.stack) || e);
  console.error(result.error);
  chk.ok(false, 'real-accept 执行中断', result.error.slice(0, 500));
} finally {
  await browser.close();
  stopGateway(gw);
}

fs.writeFileSync(path.join(OUT_DIR, 'real-acceptance.json'), JSON.stringify(result, null, 2));
const failed = chk.failed.length;
console.log('\n' + (failed ? '\u2717' : '\u2713') + ' real-accept：' + (chk.total - failed) + '/' + chk.total + ' 通过');
console.log('usage: requests=' + (result.usage && result.usage.requests) + ' chars=' + (result.usage && result.usage.totalChars)
  + ' tokens≈' + (result.usage && result.usage.tokensEstimate) + ' success=' + (result.usage && result.usage.success)
  + ' failed=' + (result.usage && result.usage.failed));
console.log('结果：' + path.join(OUT_DIR, 'real-acceptance.json'));
process.exitCode = failed ? 1 : 0;

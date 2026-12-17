/**
 * 网页 ↔ 本机 MCP 联动真实端到端测试。
 * 启动临时 FastAPI 前端与无头 Edge，用真实点击选组/卡/chunk/层/算子，
 * 再通过真实 stdio MCP 校验读取、注入、定位回执、隔离与断线重连。
 */
import { spawn, spawnSync } from 'node:child_process';
import fsp from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser, openTab, closeTab } from './lib/cdp.mjs';
import { connectServer, callTool } from '../../mcp/test/helpers.mjs';
import {
  addWebLinkCsvGroup, webLinkCsv, makeTempRoot, removeTempRoot,
} from '../../mcp/test/fixtures.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let passed = 0;
function check(condition, label, detail) {
  if (!condition) throw new Error(`断言失败：${label}${detail ? `（${detail}）` : ''}`);
  passed += 1;
}

function findPython() {
  const names = [];
  if (process.env.PAE_PYTHON) names.push(process.env.PAE_PYTHON);
  if (process.platform === 'win32') {
    names.push(path.join(os.tmpdir(), 'pae-mcp-python312-check', 'Scripts', 'python.exe'));
  }
  names.push(process.platform === 'win32' ? 'python' : 'python3', 'python3', 'python');
  for (const exe of names) {
    const probe = spawnSync(exe, ['-c', 'import fastapi, gradio, uvicorn'], { stdio: 'ignore', windowsHide: true });
    if (probe.status === 0) return exe;
  }
  throw new Error('未找到带 fastapi/gradio/uvicorn 的 Python；可用 PAE_PYTHON 指定解释器');
}

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function startFrontend(python, port) {
  const child = spawn(python, [path.join(ROOT, 'frontend', 'app.py')], {
    cwd: ROOT,
    env: {
      ...process.env,
      GRADIO_SERVER_NAME: '127.0.0.1',
      GRADIO_SERVER_PORT: String(port),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let log = '';
  const collect = (chunk) => { log = (log + chunk.toString()).slice(-12000); };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);
  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`前端进程提前退出（${child.exitCode}）：${log}`);
    try {
      const response = await fetch(`${base}/health`);
      if (response.ok) return { child, base, log: () => log };
    } catch {
      // 服务尚未就绪，继续等待
    }
    await sleep(200);
  }
  child.kill();
  throw new Error(`前端启动超时：${log}`);
}

async function stopFrontend(frontend) {
  if (!frontend || !frontend.child || frontend.child.exitCode !== null) return;
  const exited = new Promise((resolve) => frontend.child.once('exit', resolve));
  frontend.child.kill();
  const done = await Promise.race([exited.then(() => true), sleep(5000).then(() => false)]);
  if (!done) {
    frontend.child.kill('SIGKILL');
    await Promise.race([exited, sleep(2000)]);
  }
}

async function evalIn(target, expression, awaitPromise = false) {
  const result = await target.send('Runtime.evaluate', {
    expression,
    awaitPromise: !!awaitPromise,
    returnByValue: true,
    userGesture: true,
  });
  if (result.exceptionDetails) {
    const details = result.exceptionDetails;
    throw new Error(`页面异常：${details.exception ? (details.exception.description || details.exception.value) : details.text}`);
  }
  return result.result ? result.result.value : undefined;
}

async function waitIn(target, expression, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let lastError = '';
  while (Date.now() < deadline) {
    try {
      if (await evalIn(target, expression)) return;
      lastError = '条件为假';
    } catch (error) {
      lastError = error.message;
    }
    await sleep(120);
  }
  throw new Error(`等待超时：${label || expression}（${lastError}）`);
}

async function navigateTo(target, url, timeoutMs = 30000) {
  await target.send('Page.enable');
  await target.send('Page.navigate', { url });
  await waitIn(target, 'document.readyState === "complete"', timeoutMs, `页面加载 ${url}`);
}

const FRAME_READY = `(function () {
  var f = document.getElementById('frame-workload');
  return !!(f && f.contentWindow && f.contentWindow.PA && f.contentWindow.PA.ui
    && typeof f.contentWindow.PA.ui.webState === 'function');
})()`;

function frameStateExpr() {
  return `(function () {
    var f = document.getElementById('frame-workload');
    return f && f.contentWindow && f.contentWindow.PA && f.contentWindow.PA.ui
      ? f.contentWindow.PA.ui.webState() : { ready: false };
  })()`;
}

async function frameState(target) {
  return evalIn(target, frameStateExpr());
}

async function waitFrameState(target, predicate, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    try {
      last = await frameState(target);
      if (last && predicate(last)) return last;
    } catch {
      // iframe 切换期间读取失败可重试
    }
    await sleep(120);
  }
  throw new Error(`等待工作负载选择超时：${label}；最后状态=${JSON.stringify(last).slice(0, 400)}`);
}

async function clickSelector(target, selector, containsText) {
  const clicked = await evalIn(target, `(function () {
    var nodes = Array.prototype.slice.call(document.querySelectorAll(${JSON.stringify(selector)}));
    var node = nodes.filter(function (n) {
      return ${JSON.stringify(containsText || '')} === ''
        || (n.textContent || '').indexOf(${JSON.stringify(containsText || '')}) >= 0;
    })[0];
    if (!node) return false;
    node.click();
    return true;
  })()`);
  if (!clicked) throw new Error(`找不到可点击元素：${selector}${containsText ? `（含 ${containsText}）` : ''}`);
}

async function goPage(target, page) {
  await clickSelector(target, `#nav-${page}`);
  await waitIn(target, `getComputedStyle(document.getElementById('view-${page}')).display !== 'none'`, 8000, `切换到 ${page}`);
}

async function clickGroupCard(target, groupId) {
  const clicked = await evalIn(target, `(function () {
    var card = document.querySelector('#groupCards .home-group-card[data-group-id="' + ${JSON.stringify(groupId)} + '"]');
    if (!card) return false;
    card.click();
    return true;
  })()`);
  if (!clicked) throw new Error(`首页找不到数据组卡：${groupId}`);
}

async function waitGroupActive(target, name, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const active = await evalIn(target, `window.PA && window.PA.group ? window.PA.group.activeName() : null`);
    if (active === name) return;
    await sleep(120);
  }
  throw new Error(`组未切换到 ${name}`);
}

async function waitPairCode(target, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const code = await evalIn(target, `(function () {
      var el = document.getElementById('pae-web-link-code');
      return el && el.textContent ? el.textContent.trim() : '';
    })()`);
    if (code && /^[A-Za-z0-9-]{4,}$/.test(code)) return code;
    await sleep(150);
  }
  const diagnostics = await evalIn(target, `(function () {
    var wrap = document.getElementById('pae-web-link');
    var code = document.getElementById('pae-web-link-code');
    var status = document.getElementById('pae-web-link-status');
    return {
      wrap: !!wrap,
      code: code ? code.textContent : null,
      status: status ? status.textContent : null,
      kind: wrap ? wrap.getAttribute('data-kind') : null,
      saved: window.sessionStorage.getItem('pae-web-link-session'),
      hasWebLink: !!(window.PA && window.PA.webLink),
    };
  })()`);
  throw new Error(`等待网页联动配对码超时：${JSON.stringify(diagnostics)}`);
}

async function waitForNewPairCode(target, excludedCodes, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const code = await evalIn(target, `(function () {
      var el = document.getElementById('pae-web-link-code');
      return el && el.textContent ? el.textContent.trim() : '';
    })()`);
    if (code && !excludedCodes.includes(code) && /^[A-Za-z0-9-]{4,}$/.test(code)) return code;
    await sleep(150);
  }
  throw new Error('等待新配对码超时');
}

async function waitMcpContext(client, predicate, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    const response = await callTool(client, 'get_web_context', {});
    last = response;
    if (!response.result.isError && response.data && predicate(response.data)) return response;
    await sleep(250);
  }
  throw new Error(`等待网页上下文超时：${label}；最后返回=${last ? last.text.slice(0, 3000) : '无'}`);
}

async function callOk(client, name, args, label) {
  const response = await callTool(client, name, args);
  if (response.result.isError) throw new Error(`${label || name} 失败：${response.text.slice(0, 600)}`);
  return response;
}

function assertNoInternalData(response, root, label) {
  const text = response.text || '';
  check(!text.includes(root), `${label} 不回传本地绝对路径`);
  check(!/agent_token|browser_token|X-PAE-Link-Token/i.test(text), `${label} 不回传联动令牌`);
  check(!/Start Time\(us\)|Input Shapes/.test(text), `${label} 不回传原始 CSV 内容`);
}

function seedWorkloads(target, texts) {
  return evalIn(target, `(async function () {
    var P = window.PA;
    if (!P || !P.importer || !P.group || !P.store) throw new Error('工作台 API 未就绪');
    var texts = ${JSON.stringify(texts)};
    async function seed(id, name, form) {
      var targets = form === 'whole'
        ? [{ key: 'w0', dir: 'w0', rank: null, text: texts.alpha }]
        : [
          { key: 'r0', dir: 'pp0_0_rank0', rank: { dp: 0, pp: 0, tp: 0, dcp: 0, ep: 0, rn: 0 }, text: texts.beta0 },
          { key: 'r1', dir: 'pp1_0_rank0', rank: { dp: 0, pp: 1, tp: 0, dcp: 0, ep: 0, rn: 0 }, text: texts.beta1 },
        ];
      var out = await P.importer.run(
        { id: id, name: name, form: form, targets: targets, models: P.models.MODELS, sem: P.models.SEMANTICS },
        {
          store: P.store,
          onEvent: function () {},
          readText: function (item) { return { text: item.text }; },
          parseText: P.parse.parseText,
          onSeg: function (key, slim) { return P.store.putSeg(id, key, slim); },
        }
      );
      await P.store.putRecord(out.rec);
      return out.rec.id;
    }
    await seed('ds-alpha', 'alpha-workload', 'whole');
    await seed('ds-beta', 'beta-workload', 'run');
    var ga = await P.group.create('alpha-web');
    await P.group.patchMembers(ga.id, { profiling: 'ds-alpha' });
    var gb = await P.group.create('beta-web');
    await P.group.patchMembers(gb.id, { profiling: 'ds-beta' });
    await P.group.setActive(ga.id);
    await P.group.applyActive();
    return { alphaId: ga.id, betaId: gb.id, active: P.group.activeName() };
  })()`, true);
}

const SEED_TEXTS = {
  alpha: webLinkCsv('alpha'),
  beta0: webLinkCsv('beta0'),
  beta1: webLinkCsv('beta1'),
};

// 最小 aisbench Plotly HTML：只保留解析器需要的两条请求 hovertext，用合成数据验证联动链路
const SCHED_PLOT_HTML = '<!doctype html><html><body><script>Plotly.newPlot("x", ['
  + '{"hovertext":["TTFT(s): 0→0.5=0.5 Decode(s): 0.5→1.5=1.0 E2E(s): 0→1.5=1.5",'
  + '"TTFT(s): 0→0.8=0.8 Decode(s): 0.8→2.0=1.2 E2E(s): 0→2=2"]}], {}, {});'
  + '</script></body></html>';

async function main() {
  const python = findPython();
  const port = await freePort();
  const root = await makeTempRoot();
  await addWebLinkCsvGroup(root, 'local-alpha', 'whole');
  await addWebLinkCsvGroup(root, 'local-beta', 'run');
  const frontend = await startFrontend(python, port);
  const base = frontend.base;
  let browser = null;
  const mcpClients = [];
  const tabs = [];
  try {
    browser = await launchBrowser({ timeoutMs: 20000 });
    const page = browser.cdp;
    await navigateTo(page, `${base}/`, 40000);
    await waitIn(page, `!!(window.PA && window.PA.group && window.PA.importer && window.PA.store)`, 30000, '工作台脚本就绪');
    await clickSelector(page, '#nav-workload-analysis');
    await waitIn(page, FRAME_READY, 30000, '工作负载 iframe 就绪');

    const seeded = await seedWorkloads(page, SEED_TEXTS);
    check(seeded.alphaId && seeded.betaId, '网页创建 alpha-web/beta-web 两个数据组');
    await goPage(page, 'home');
    await waitIn(page, `!!document.querySelector('#groupCards .home-group-card[data-group-id="' + ${JSON.stringify(seeded.betaId)} + '"]')`, 15000, '首页组卡渲染');
    await clickGroupCard(page, seeded.betaId);
    await waitGroupActive(page, 'beta-web', 15000);
    await goPage(page, 'workload-analysis');
    await waitIn(page, FRAME_READY, 15000, '切组后工作负载 iframe 就绪');
    await waitFrameState(page, (state) => state.ready && state.datasetId === 'ds-beta', 20000, '网页载入 beta 组');
    const betaState0 = await frameState(page);
    check(betaState0.form === 'run', 'beta 网页数据为 run 多卡');
    check(betaState0.rankCount === 2, 'beta 网页数据有 2 张卡');
    check(betaState0.card && betaState0.card.index === 0 && betaState0.selection.kind === 'pass' && betaState0.selection.chunkK === 1,
      'beta 默认选中第 1 张卡的 chunk 1', JSON.stringify(betaState0.selection));

    const pairCode1 = await waitPairCode(page);
    check(/^[A-Za-z0-9-]{4,}$/.test(pairCode1), '网页显示联动配对码');
    const pageSession1 = await evalIn(page, `JSON.parse(sessionStorage.getItem('pae-web-link-session') || '{}').session_id`);
    check(!!pageSession1, '浏览器持有本会话标识');

    const mcpEnv1 = {
      PAE_MCP_DATA_ROOT: root,
      PAE_MCP_GROUP: 'local-alpha',
      PAE_MCP_WEB_URL: base,
      PAE_MCP_WEB_PAIR_CODE: pairCode1,
    };
    const mcp1 = await connectServer({ env: mcpEnv1 });
    mcpClients.push(mcp1);
    const tools = await mcp1.client.listTools();
    check(tools.tools.some((tool) => tool.name === 'get_web_context') && tools.tools.some((tool) => tool.name === 'locate_web'),
      '真实 stdio MCP 暴露网页联动工具');
    check(tools.tools.length === 33, 'MCP 工具总数为 33（含工作台清单与应用工具）', `实际 ${tools.tools.length}`);

    let ctx1 = await waitMcpContext(mcp1.client,
      (data) => data.configured && data.paired && data.status === 'connected'
        && data.context && data.context.group_name === 'beta-web'
        && data.context.dataset_id === 'ds-beta'
        && data.context.page && data.context.page.id === 'workload-analysis',
      15000, 'MCP1 自动配对并读取 beta 上下文');
    assertNoInternalData(ctx1, root, 'get_web_context');
    check(ctx1.data.session_id === pageSession1, 'MCP 自动配对到当前网页会话');
    check(ctx1.data.context && ctx1.data.context.group_name === 'beta-web', 'MCP 读取到网页当前组 beta-web');
    check(ctx1.data.context && ctx1.data.context.dataset_id === 'ds-beta', 'MCP 读取到网页当前数据集');
    check(ctx1.data.binding === null, '切换网页组后默认尚无本地绑定');

    const bindBeta = await callOk(mcp1.client, 'bind_web_group', { group: 'local-beta' }, '绑定 beta 组');
    check(bindBeta.data.binding.local_group === 'local-beta', 'beta 显式绑定到 local-beta');
    check(bindBeta.data.binding.web_group_id === seeded.betaId, '绑定记录网页组稳定 id');
    ctx1 = await callOk(mcp1.client, 'get_web_context', {}, '读取绑定后的上下文');
    check(ctx1.data.binding && ctx1.data.binding.local_group === 'local-beta', '上下文显示 beta 绑定');

    // 同一已配对标签页切页：当前页名、页名/路由、页状态与最近动作都随页切换
    check(ctx1.data.context.page && ctx1.data.context.page.id === 'workload-analysis'
      && ctx1.data.context.page.title === 'AI负载分析'
      && ctx1.data.context.page.route === '#workload-analysis',
      'MCP 上下文带当前页面 id/title/route', JSON.stringify(ctx1.data.context.page));
    check(ctx1.data.context.page_state && ctx1.data.context.page_state.ready === true
      && ctx1.data.context.page_state.dataset_id === 'ds-beta',
      'MCP 上下文带负载页结构化 page_state', JSON.stringify(ctx1.data.context.page_state));

    await goPage(page, 'kv-calculator');
    const ctxKv = await waitMcpContext(mcp1.client,
      (data) => data.context && data.context.page && data.context.page.id === 'kv-calculator'
        && data.context.page.title === '显存计算'
        && data.context.page.route === '#kv-calculator'
        && data.context.page_state,
      20000, '同一会话切到显存计算页');
    check(ctxKv.data.session_id === pageSession1, '切页不更换已配对网页会话');
    check(ctxKv.data.context.page_state && typeof ctxKv.data.context.page_state.model !== 'undefined',
      '显存页 page_state 来自本页查询桥', JSON.stringify(ctxKv.data.context.page_state));
    check(Array.isArray(ctxKv.data.context.recent_actions)
      && ctxKv.data.context.recent_actions.some((action) => action.kind === 'navigate' && action.page_id === 'kv-calculator'),
      '切到显存页后最近动作记录 navigate', JSON.stringify(ctxKv.data.context.recent_actions));

    await goPage(page, 'workload-analysis');
    const ctxBack = await waitMcpContext(mcp1.client,
      (data) => data.context && data.context.page && data.context.page.id === 'workload-analysis'
        && data.context.page_state && data.context.page_state.ready === true
        && data.context.page_state.dataset_id === 'ds-beta'
        && data.context.selection && data.context.selection.chunkK === 1,
      20000, '回到负载页恢复页状态与选择');
    check(ctxBack.data.session_id === pageSession1, '回到负载页仍为同一会话');
    check(ctxBack.data.context.recent_actions
      && ctxBack.data.context.recent_actions.some((action) => action.kind === 'navigate' && action.page_id === 'workload-analysis'),
      '回到负载页后最近动作记录 navigate 回来', JSON.stringify(ctxBack.data.context.recent_actions));
    check(ctxBack.data.context.recent_actions.length <= 8, '最近动作列表有界（<=8）',
      `实际 ${ctxBack.data.context.recent_actions.length}`);

    // 调度仿真：合成请求分布图 → 读取参数/指标 → 改参数 → 摘要进入最近动作
    await goPage(page, 'vllm-scheduler');
    await waitIn(page, `(function () {
      var f = document.getElementById('frame-scheduler');
      var w = f && f.contentWindow;
      return !!(w && w.VPA && window.PA && PA.schedHost && PA.query && PA.query.get('scheduler'));
    })()`, 30000, '调度页脚本与查询桥就绪');
    const schedIngested = await evalIn(page, `(async function () {
      await PA.schedHost.ingestPlot(new File([${JSON.stringify(SCHED_PLOT_HTML)}],
        'synthetic-plot.html', { type: 'text/html' }));
      return true;
    })()`, true);
    check(schedIngested === true, '调度页挂载合成请求分布图');
    const ctxSched = await waitMcpContext(mcp1.client,
      (data) => data.context && data.context.page && data.context.page.id === 'vllm-scheduler'
        && data.context.page_state && data.context.page_state.ready === true
        && data.context.page_state.params && typeof data.context.page_state.params.mnbt === 'number'
        && data.context.page_state.metrics && typeof data.context.page_state.metrics.ttft_mean === 'number',
      30000, '调度页参数与仿真摘要进入上下文');
    check(/synthetic-plot/.test(ctxSched.data.context.page_state.dataset || ''),
      '调度页上下文标识合成数据集', ctxSched.data.context.page_state.dataset);
    const oldMnbt = ctxSched.data.context.page_state.params.mnbt;
    // 取一个低于 ISL(3500) 的 mnbt，让这组合成请求的 TTFT/TPOT 摘要确实变化
    const newMnbt = oldMnbt === 1024 ? 2048 : 1024;
    await evalIn(page, `(function () {
      var doc = document.getElementById('frame-scheduler').contentDocument;
      var el = doc.getElementById('p_mnbt');
      el.value = ${JSON.stringify(String(newMnbt))};
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
    const ctxSched2 = await waitMcpContext(mcp1.client,
      (data) => {
        if (!(data.context && data.context.page && data.context.page.id === 'vllm-scheduler'
          && data.context.page_state && data.context.page_state.params
          && data.context.page_state.params.mnbt === newMnbt)) return false;
        const actions = data.context.recent_actions || [];
        const paramIndex = actions.findIndex((action) => action.kind === 'scheduler_params'
          && action.page_id === 'vllm-scheduler'
          && Array.isArray(action.changes)
          && action.changes.some((change) => change.key === 'mnbt'
            && change.before === oldMnbt && change.after === newMnbt));
        if (paramIndex < 0) return false;
        return actions.slice(paramIndex + 1).some((action) =>
          action.kind === 'scheduler_result' && action.page_id === 'vllm-scheduler');
      },
      15000, '改调度参数后上下文与最近动作同步');
    const schedActions = ctxSched2.data.context.recent_actions;
    const schedParamIndex = schedActions.findIndex((action) => action.kind === 'scheduler_params'
      && action.page_id === 'vllm-scheduler'
      && Array.isArray(action.changes)
      && action.changes.some((change) => change.key === 'mnbt'
        && change.before === oldMnbt && change.after === newMnbt));
    check(schedParamIndex >= 0, '调度参数动作带确切前后值',
      JSON.stringify(schedActions));
    check(schedParamIndex >= 0 && schedActions.slice(schedParamIndex + 1).some((action) =>
      action.kind === 'scheduler_result' && action.page_id === 'vllm-scheduler'),
      '本次调度结果动作晚于参数动作，不被挂载时的旧结果满足',
      JSON.stringify(schedActions));
    check(ctxSched2.data.context.page_state.metrics
      && typeof ctxSched2.data.context.page_state.metrics.tpot_mean === 'number',
      '调度上下文保留 TPOT 仿真摘要', JSON.stringify(ctxSched2.data.context.page_state.metrics));

    // Host 分析：合成 ftrace → 文件/线程选择 → 上下文与最近动作
    await goPage(page, 'host-analysis');
    await waitIn(page, `(function () {
      var f = document.getElementById('frame-host');
      var w = f && f.contentWindow;
      return !!(w && w.HA && w.HA.app && window.PA && PA.query && PA.query.get('hostcpu'));
    })()`, 30000, 'Host 页脚本与查询桥就绪');
    const hostTrace = await fsp.readFile(path.join(ROOT, 'test', 'host-analysis', 'fixtures', 'sample.ftrace'), 'utf8');
    await evalIn(page, `(async function () {
      var w = document.getElementById('frame-host').contentWindow;
      await w.HA.app.parseFile(new File([${JSON.stringify(hostTrace)}],
        'sample.ftrace', { type: 'text/plain' }));
      return true;
    })()`, true);
    const ctxHost = await waitMcpContext(mcp1.client,
      (data) => data.context && data.context.page && data.context.page.id === 'host-analysis'
        && data.context.page_state && data.context.page_state.ready === true
        && data.context.page_state.file === 'sample.ftrace'
        && data.context.page_state.selected && data.context.page_state.selected.comm
        && data.context.recent_actions
        && data.context.recent_actions.some((action) => action.kind === 'host_file'
          && action.page_id === 'host-analysis'),
      15000, 'Host 文件与选中线程进入上下文');
    assertNoInternalData(ctxHost, root, 'Host 页上下文');
    const hostCommBefore = ctxHost.data.context.page_state.selected.comm;
    const hostThreadClicked = await evalIn(page, `(function () {
      var doc = document.getElementById('frame-host').contentDocument;
      var rows = doc.querySelectorAll('.t-item[data-i]');
      if (rows.length < 2) return false;
      rows[1].click();
      return true;
    })()`);
    check(hostThreadClicked, '真实点击 Host 线程列表第二行');
    const ctxHost2 = await waitMcpContext(mcp1.client,
      (data) => data.context && data.context.page && data.context.page.id === 'host-analysis'
        && data.context.page_state && data.context.page_state.selected
        && data.context.page_state.selected.comm !== hostCommBefore
        && data.context.recent_actions
        && data.context.recent_actions.some((action) => action.kind === 'host_thread'
          && action.page_id === 'host-analysis'),
      12000, 'Host 线程选择进入上下文与最近动作');
    assertNoInternalData(ctxHost2, root, 'Host 线程上下文');

    // 显存计算：合成权重已加载 → 参数修改与计算结果都进入上下文
    await goPage(page, 'kv-calculator');
    const ctxMem = await waitMcpContext(mcp1.client,
      (data) => data.context && data.context.page && data.context.page.id === 'kv-calculator'
        && data.context.page_state && typeof data.context.page_state.model !== 'undefined'
        && typeof data.context.page_state.input_len === 'number',
      20000, '显存页参数进入上下文');
    await evalIn(page, `(function () {
      var w = document.getElementById('frame-kv').contentWindow;
      w.KVC.app.endWeightLoad({ perBytes: 40 * 1024 * 1024 * 1024 });
      return true;
    })()`);
    const ctxMemResult = await waitMcpContext(mcp1.client,
      (data) => data.context && data.context.page && data.context.page.id === 'kv-calculator'
        && data.context.page_state && data.context.page_state.has_result === true
        && data.context.page_state.result && data.context.page_state.result.ok === true
        && typeof data.context.page_state.result.concurrency.effective === 'number',
      20000, '显存页计算结果进入上下文');
    check(ctxMemResult.data.context.page_state.result.gib
      && typeof ctxMemResult.data.context.page_state.result.gib.available_kv === 'number',
      '显存结果包含可用 KV 摘要', JSON.stringify(ctxMemResult.data.context.page_state.result.gib));
    const oldMemInput = ctxMemResult.data.context.page_state.input_len;
    const newMemInput = oldMemInput === 4096 ? 2048 : 4096;
    await evalIn(page, `(function () {
      var doc = document.getElementById('frame-kv').contentDocument;
      var el = doc.getElementById('f-input_len');
      el.value = ${JSON.stringify(String(newMemInput))};
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    const ctxMem2 = await waitMcpContext(mcp1.client,
      (data) => {
        if (!(data.context && data.context.page && data.context.page.id === 'kv-calculator'
          && data.context.page_state && data.context.page_state.input_len !== oldMemInput
          && data.context.page_state.has_result === true)) return false;
        const actions = data.context.recent_actions || [];
        const paramIndex = actions.findIndex((action) => action.kind === 'memory_params'
          && action.page_id === 'kv-calculator'
          && Array.isArray(action.changes)
          && action.changes.some((change) => change.key === 'input_len'
            && change.before === oldMemInput
            && change.after === data.context.page_state.input_len));
        if (paramIndex < 0) return false;
        return actions.slice(paramIndex + 1).some((action) =>
          action.kind === 'memory_result' && action.page_id === 'kv-calculator');
      },
      15000, '改显存参数后参数、结果与最近动作同步');
    const memActions = ctxMem2.data.context.recent_actions;
    const memParamIndex = memActions.findIndex((action) => action.kind === 'memory_params'
      && action.page_id === 'kv-calculator'
      && Array.isArray(action.changes)
      && action.changes.some((change) => change.key === 'input_len'
        && change.before === oldMemInput
        && change.after === ctxMem2.data.context.page_state.input_len));
    check(memParamIndex >= 0, '显存参数动作带确切前后值', JSON.stringify(memActions));
    check(memParamIndex >= 0 && memActions.slice(memParamIndex + 1).some((action) =>
      action.kind === 'memory_result' && action.page_id === 'kv-calculator'),
      '本次显存结果动作晚于参数动作', JSON.stringify(memActions));
    check(ctxMem2.data.context.recent_actions.some((action) => action.kind === 'memory_result'
      && /有效并发|计算显存/.test(action.summary || '')),
      '显存结果最近动作带摘要', JSON.stringify(ctxMem2.data.context.recent_actions));

    // 工作台切组：负载页上下文、selected 选择与最近动作跟随新组
    await goPage(page, 'home');
    await clickGroupCard(page, seeded.alphaId);
    await waitGroupActive(page, 'alpha-web', 15000);
    await goPage(page, 'workload-analysis');
    const ctxSwitch = await waitMcpContext(mcp1.client,
      (data) => data.context && data.context.group_name === 'alpha-web'
        && data.context.page && data.context.page.id === 'workload-analysis'
        && data.context.page_state && data.context.page_state.ready === true
        && data.context.page_state.dataset_id === 'ds-alpha'
        && data.context.page_state.selection
        && data.context.recent_actions
        && data.context.recent_actions.some((action) => action.kind === 'group_switch'
          && /alpha-web/.test(action.summary || '')),
      20000, '工作台切组后上下文与最近动作同步');
    check(ctxSwitch.data.context.page_state.group_name === 'alpha-web',
      '负载页 page_state 记录新组名', ctxSwitch.data.context.page_state.group_name);
    await goPage(page, 'home');
    await clickGroupCard(page, seeded.betaId);
    await waitGroupActive(page, 'beta-web', 15000);
    await goPage(page, 'workload-analysis');
    const ctxGroupBack = await waitMcpContext(mcp1.client,
      (data) => data.context && data.context.group_name === 'beta-web'
        && data.context.page && data.context.page.id === 'workload-analysis'
        && data.context.page_state && data.context.page_state.ready === true
        && data.context.page_state.dataset_id === 'ds-beta'
        && data.context.selection && data.context.selection.chunkK === 1,
      20000, '切回 beta 组后恢复默认选择');
    check(ctxGroupBack.data.context.page_state.group_id === seeded.betaId,
      '切回 beta 后 page_state group_id 一致', ctxGroupBack.data.context.page_state.group_id);

    const hotBeta = await callOk(mcp1.client, 'get_hot_ops', { topN: 3 }, 'beta 默认选择查询');
    check(hotBeta.data.group === 'local-beta', '默认按绑定读取 local-beta（与网页组不同名）');
    check(hotBeta.data.nRows === 88, 'beta 首卡 chunk 1 数据行数为 88', `实际 ${hotBeta.data.nRows}`);
    check(/Prefill 1/.test(hotBeta.data.scope || ''), 'beta 查询采用网页 Prefill 1 选择', hotBeta.data.scope);
    assertNoInternalData(hotBeta, root, 'get_hot_ops');

    const overviewBeta = await callOk(mcp1.client, 'get_overview', {}, 'beta 概览');
    check(overviewBeta.data.group === 'local-beta', '概览使用绑定组');
    check(!overviewBeta.text.includes('未知错误'), 'run 卡的空目录不被显示成未知错误');

    // 真实点击 Prefill 2 方块
    const clickedChunk2 = await evalIn(page, `(function () {
      var doc = document.getElementById('frame-workload').contentDocument;
      var tiles = doc.querySelectorAll('#modbar .mb-ph');
      if (!tiles || tiles.length < 2) return { ok: false, count: tiles ? tiles.length : 0 };
      tiles[1].click();
      return { ok: true, count: tiles.length };
    })()`);
    check(clickedChunk2.ok, '真实点击网页 chunk 2 方块', JSON.stringify(clickedChunk2));
    await waitFrameState(page, (state) => state.ready && state.selection.kind === 'pass' && state.selection.chunkK === 2, 10000, '网页真实选中 chunk 2');
    const versionAfterChunk2 = ctx1.data.selection_version;
    const ctxChunk2 = await waitMcpContext(mcp1.client,
      (data) => data.selection_version > versionAfterChunk2 && data.context && data.context.selection && data.context.selection.chunkK === 2,
      15000, 'MCP 读取 chunk 2 新版本');
    check(ctxChunk2.data.context.selection_label && /Prefill 2/.test(ctxChunk2.data.context.selection_label),
      'MCP 上下文标签同步为 Prefill 2', ctxChunk2.data.context.selection_label);
    const hotChunk2 = await callOk(mcp1.client, 'get_hot_ops', { topN: 2 }, 'chunk 2 查询');
    check(/Prefill 2/.test(hotChunk2.data.scope || ''), '分析工具省略参数时采用网页当前 chunk 2', hotChunk2.data.scope);
    const staleVersion = ctxChunk2.data.selection_version;

    // 再点到 chunk 3，然后用旧版本发定位必须被拒
    const clickedChunk3 = await evalIn(page, `(function () {
      var doc = document.getElementById('frame-workload').contentDocument;
      var tiles = doc.querySelectorAll('#modbar .mb-ph');
      if (!tiles || tiles.length < 3) return false;
      tiles[2].click();
      return true;
    })()`);
    check(clickedChunk3, '真实点击网页 chunk 3 方块');
    await waitFrameState(page, (state) => state.selection.chunkK === 3, 10000, '网页选中 chunk 3');
    await waitMcpContext(mcp1.client,
      (data) => data.selection_version > staleVersion && data.context && data.context.selection && data.context.selection.chunkK === 3,
      15000, 'MCP 读取 chunk 3 新版本');
    const stale = await callTool(mcp1.client, 'locate_web', {
      kind: 'chunk', chunkK: 1, card: { index: 0 }, expected_version: staleVersion, wait_ms: 15000,
    });
    check(stale.result.isError === true, '旧选择版本定位被拒绝');
    check(stale.data && stale.data.error && stale.data.error.code === 'stale_selection', '旧版本错误码为 stale_selection',
      stale.text.slice(0, 300));
    const afterStale = await frameState(page);
    check(afterStale.selection.chunkK === 3, '旧定位请求没有覆盖网页当前 chunk 3');

    // 合法定位 chunk 1（浏览器实际应用并回执）
    const locateChunk1 = await callOk(mcp1.client, 'locate_web', {
      kind: 'chunk', chunkK: 1, card: { index: 0 }, wait_ms: 15000,
    }, '定位 chunk 1');
    if (!(locateChunk1.data.ok === true && locateChunk1.data.applied === true)) {
    }
    check(locateChunk1.data.ok === true && locateChunk1.data.applied === true && locateChunk1.data.status === 'applied',
      '定位 chunk 1 获得 applied 回执', JSON.stringify(locateChunk1.data));
    check(!!locateChunk1.data.request_id, '定位回执带 request_id');
    await waitFrameState(page, (state) => state.selection.kind === 'pass' && state.selection.chunkK === 1, 8000, '网页实际应用 chunk 1 定位');
    const domChunk1 = await evalIn(page, `(function () {
      var doc = document.getElementById('frame-workload').contentDocument;
      return {
        tileOn: !!doc.querySelector('#modbar .mb-ph.on'),
        rowSel: !!doc.querySelector('#tree .t-row.sel'),
      };
    })()`);
    check(domChunk1.tileOn, '定位后网页 chunk 方块显示选中样式');
    check(domChunk1.rowSel, '定位后结构树显示选中行');
    const hotAfterLocate = await callOk(mcp1.client, 'get_hot_ops', { topN: 2 }, '定位后查询');
    check(/Prefill 1/.test(hotAfterLocate.data.scope || ''), '定位后 MCP 注入回到网页 chunk 1', hotAfterLocate.data.scope);

    // 层定位
    const locateLayer = await callOk(mcp1.client, 'locate_web', {
      kind: 'layer', card: { index: 0 }, passIdx: 0, layerJ: 5, wait_ms: 15000,
    }, '定位第 5 层');
    if (locateLayer.data.applied !== true) {
    }
    check(locateLayer.data.applied === true && locateLayer.data.status === 'applied', '层定位获得 applied 回执',
      JSON.stringify(locateLayer.data));
    await waitFrameState(page, (state) => state.selection.kind === 'layer' && state.selection.layerJ === 5, 8000, '网页实际选中第 5 层');
    const layerDom = await evalIn(page, `(function () {
      var doc = document.getElementById('frame-workload').contentDocument;
      return { rowSel: !!doc.querySelector('#tree .t-row.sel') };
    })()`);
    check(layerDom.rowSel, '层定位后结构树存在选中行');

    // 回到 chunk 1，再按算子定位
    const locateBack = await callOk(mcp1.client, 'locate_web', {
      kind: 'chunk', chunkK: 1, card: { index: 0 }, wait_ms: 15000,
    }, '回到 chunk 1');
    if (locateBack.data.applied !== true) {
    }
    check(locateBack.data.applied === true, '回到 chunk 1 成功', JSON.stringify(locateBack.data));
    await waitFrameState(page, (state) => state.selection.kind === 'pass' && state.selection.chunkK === 1, 8000, '网页回到 chunk 1');
    const hotForOp = await callOk(mcp1.client, 'get_hot_ops', { topN: 3 }, '选算子名');
    const opName = hotForOp.data.ops && hotForOp.data.ops[0] && hotForOp.data.ops[0].name;
    check(!!opName, '查询返回可用于定位的算子名');
    const locateOp = await callOk(mcp1.client, 'locate_web', {
      kind: 'op', op: opName, card: { index: 0 }, wait_ms: 15000,
    }, '按算子定位');
    if (locateOp.data.applied !== true) {
    }
    check(locateOp.data.applied === true && locateOp.data.status === 'applied', '算子定位获得 applied 回执',
      JSON.stringify(locateOp.data));
    await waitFrameState(page, (state) => state.selection.op === opName, 8000, '网页算子筛选生效');
    const opDom = await evalIn(page, `(function () {
      var doc = document.getElementById('frame-workload').contentDocument;
      var input = doc.getElementById('tblFilter');
      var rows = doc.querySelectorAll('#tabWrap table.stattbl tbody tr');
      return {
        value: input ? input.value : null,
        nonEmptyRows: rows.length,
        firstRow: rows[0] ? rows[0].textContent.slice(0, 120) : '',
      };
    })()`);
    check(opDom.value === opName, '网页算子筛选框为定位算子', JSON.stringify(opDom));

    // 切到未绑定组：默认查询拒绝并提示，显式 group 仍可独立分析
    await goPage(page, 'home');
    await clickGroupCard(page, seeded.alphaId);
    await waitGroupActive(page, 'alpha-web', 15000);
    await goPage(page, 'workload-analysis');
    await waitFrameState(page, (state) => state.ready && state.datasetId === 'ds-alpha', 20000, '网页切到 alpha 组');
    const ctxAlphaUnbound = await waitMcpContext(mcp1.client,
      (data) => data.context && data.context.group_name === 'alpha-web'
        && data.context.dataset_id === 'ds-alpha' && data.binding === null,
      15000, 'MCP 读取 alpha 未绑定');
    check(ctxAlphaUnbound.data.context.dataset_id === 'ds-alpha'
      && ctxAlphaUnbound.data.context.ready === true, 'alpha 上下文已同步');
    const unbound = await callTool(mcp1.client, 'get_hot_ops', { topN: 2 });
    check(unbound.result.isError === true, '未绑定网页组时默认分析被拒绝');
    check(unbound.data && unbound.data.error && unbound.data.error.code === 'web_group_unbound', '未绑定错误码为 web_group_unbound',
      unbound.text.slice(0, 300));
    check(/bind_web_group/.test(unbound.data.error.message || ''), '未绑定错误提示调用 bind_web_group');
    const explicitAlpha = await callOk(mcp1.client, 'get_hot_ops', { topN: 2, group: 'local-alpha' }, '显式 alpha 查询');
    check(explicitAlpha.data.group === 'local-alpha', '显式 group 可绕过网页绑定独立查询');
    check(explicitAlpha.data.nRows === 348, 'alpha whole 数据行数为 348', `实际 ${explicitAlpha.data.nRows}`);
    const bindAlpha = await callOk(mcp1.client, 'bind_web_group', { group: 'local-alpha' }, '绑定 alpha 组');
    check(bindAlpha.data.binding.local_group === 'local-alpha', 'alpha-web 显式绑定到 local-alpha');
    const hotAlpha = await callOk(mcp1.client, 'get_hot_ops', { topN: 2 }, 'alpha 绑定后查询');
    check(hotAlpha.data.group === 'local-alpha' && hotAlpha.data.nRows === 344,
      '绑定后 alpha 按网页当前 pass 选择查询命中 344 行（整份为 348 行）',
      `group=${hotAlpha.data.group} nRows=${hotAlpha.data.nRows}`);

    // 第二标签页 + 第二个真实 MCP 进程：组/选择/版本/定位隔离
    const tab2 = await openTab(browser.cdp, 'about:blank');
    tabs.push(tab2);
    await navigateTo(tab2, `${base}/`, 40000);
    await waitIn(tab2, `!!(window.PA && window.PA.group && window.PA.group.activeName)`, 30000, '第二标签页工作台脚本就绪');
    await waitIn(tab2, `window.PA.group.activeName() === 'alpha-web'`, 15000, '第二标签页载入共享 active 组');
    await goPage(tab2, 'home');
    await waitIn(tab2, `!!document.querySelector('#groupCards .home-group-card[data-group-id="' + ${JSON.stringify(seeded.betaId)} + '"]')`, 15000, '第二标签页组卡渲染');
    await clickGroupCard(tab2, seeded.betaId);
    await waitGroupActive(tab2, 'beta-web', 15000);
    await goPage(tab2, 'workload-analysis');
    await waitFrameState(tab2, (state) => state.ready && state.datasetId === 'ds-beta', 20000, '第二标签页载入 beta 组');
    const pairCode2 = await waitPairCode(tab2);
    const tab1StateBefore = await frameState(page);
    check(tab1StateBefore.datasetId === 'ds-alpha', '第二标签页操作后第一标签页仍显示 alpha');
    const mcp2 = await connectServer({
      env: {
        PAE_MCP_DATA_ROOT: root,
        PAE_MCP_GROUP: 'local-beta',
        PAE_MCP_WEB_URL: base,
        PAE_MCP_WEB_PAIR_CODE: pairCode2,
      },
    });
    mcpClients.push(mcp2);
    const ctx2 = await waitMcpContext(mcp2.client,
      (data) => data.paired && data.status === 'connected'
        && data.context && data.context.group_name === 'beta-web' && data.context.dataset_id === 'ds-beta',
      15000, 'MCP2 配对第二标签页');
    check(ctx2.data.session_id !== pageSession1, '第二标签页对应独立会话');
    check(ctx2.data.context.group_name === 'beta-web' && ctx2.data.context.dataset_id === 'ds-beta',
      'MCP2 读取第二标签页 beta 上下文');
    const bindBeta2 = await callOk(mcp2.client, 'bind_web_group', { group: 'local-beta' }, 'MCP2 绑定 beta');
    check(bindBeta2.data.binding.local_group === 'local-beta', 'MCP2 会话可绑定同一本地 beta 组');
    const hot2Beta = await callOk(mcp2.client, 'get_hot_ops', { topN: 2 }, 'MCP2 查询');
    check(hot2Beta.data.group === 'local-beta' && hot2Beta.data.nRows === 88, 'MCP2 查询命中 local-beta/88 行');
    const hot1AlphaNow = await callOk(mcp1.client, 'get_hot_ops', { topN: 2 }, 'MCP1 查询 alpha');
    check(hot1AlphaNow.data.group === 'local-alpha' && hot1AlphaNow.data.nRows === 344, 'MCP1 仍按 alpha 当前选择查询 344 行');

    // 两个标签页选择/定位互不影响
    const ctx2BeforeClick = await callOk(mcp2.client, 'get_web_context', {}, 'MCP2 读取点击前版本');
    const clickTab1File = await evalIn(page, `(function () {
      var doc = document.getElementById('frame-workload').contentDocument;
      var rows = doc.querySelectorAll('#tree .t-row');
      for (var i = 0; i < rows.length; i++) {
        var label = rows[i].querySelector('.lb');
        if (label && label.textContent.trim() === '整份文件') {
          rows[i].click();
          return true;
        }
      }
      return false;
    })()`);
    check(clickTab1File, '第一标签页真实点击整份文件');
    await waitFrameState(page, (state) => state.selection.kind === 'file', 10000, '第一标签页整份文件');
    const ctx1File = await waitMcpContext(mcp1.client,
      (data) => data.context && data.context.selection && data.context.selection.kind === 'file',
      10000, 'MCP1 同步第一标签页整份文件');
    check(ctx1File.data.session_id === pageSession1, 'MCP1 仍连第一标签页会话');
    const tab2StateStill = await frameState(tab2);
    check(tab2StateStill.selection.chunkK === 1, '第一标签页选择未改变第二标签页', JSON.stringify(tab2StateStill.selection));
    const ctx2Still = await callOk(mcp2.client, 'get_web_context', {}, 'MCP2 读取上下文');
    check(ctx2Still.data.context.selection.chunkK === 1, 'MCP2 仍读取第二标签页 chunk 1');
    check(ctx2Still.data.selection_version === ctx2BeforeClick.data.selection_version,
      '第一标签页选择没有推进第二标签页的选择版本');
    const loc2 = await callOk(mcp2.client, 'locate_web', { kind: 'chunk', chunkK: 3, card: { index: 0 }, wait_ms: 15000 }, 'MCP2 定位 chunk 3');
    check(loc2.data.applied === true, 'MCP2 定位第二标签页 chunk 3 成功');
    await waitFrameState(tab2, (state) => state.selection.chunkK === 3, 8000, '第二标签页应用 chunk 3');
    const tab1AfterLoc2 = await frameState(page);
    check(tab1AfterLoc2.selection.kind === 'file', '第二标签页定位没有改变第一标签页选择', JSON.stringify(tab1AfterLoc2.selection));
    const hot1AfterLoc2 = await callOk(mcp1.client, 'get_hot_ops', { topN: 2 }, 'MCP1 定位隔离查询');
    check(hot1AfterLoc2.data.group === 'local-alpha' && hot1AfterLoc2.data.nRows === 348,
      'MCP1 查询仍使用第一标签页整份文件',
      `group=${hot1AfterLoc2.data.group} nRows=${hot1AfterLoc2.data.nRows} scope=${hot1AfterLoc2.data.scope}`);

    // 关闭第二标签页，等待浏览器断开；第一标签页与 MCP1 不受影响
    await closeTab(browser.cdp, tab2);
    tabs.splice(tabs.indexOf(tab2), 1);
    await sleep(17500);
    const ctx2Closed = await waitMcpContext(mcp2.client,
      (data) => data.status === 'browser_disconnected' && data.browser_connected === false, 8000, 'MCP2 检测网页断开');
    check(ctx2Closed.data.browser_connected === false, '关闭标签页后第二会话检测为断开');
    const denied2 = await callTool(mcp2.client, 'locate_web', { kind: 'file', wait_ms: 15000 });
    check(denied2.result.isError === true && denied2.data.error && denied2.data.error.code === 'web_disconnected',
      '断线时定位返回 web_disconnected', denied2.text.slice(0, 300));
    const hot1Alive = await callOk(mcp1.client, 'get_hot_ops', { topN: 2 }, '断线期间 MCP1 查询');
    check(hot1Alive.data.group === 'local-alpha', '第二标签页断开不影响 MCP1');

    // 新开第三标签页，重新配对 MCP2（与第二标签页相同的交互）
    const tab3 = await openTab(browser.cdp, 'about:blank');
    tabs.push(tab3);
    await navigateTo(tab3, `${base}/`, 40000);
    await waitIn(tab3, `!!(window.PA && window.PA.group && !!document.getElementById('frame-workload'))`, 30000, '第三标签页工作台脚本就绪');
    await waitIn(tab3, `window.PA.group.activeName() === 'beta-web'`, 15000, '第三标签页载入 beta active 组');
    await goPage(tab3, 'workload-analysis');
    await waitFrameState(tab3, (state) => state.ready && state.datasetId === 'ds-beta', 20000, '第三标签页 beta 就绪');
    const pairCode3 = await waitPairCode(tab3);
    check(pairCode3, '第三标签页显示新配对码');
    const pair3 = await callOk(mcp2.client, 'pair_web_session', { code: pairCode3 }, 'MCP2 重新配对第三标签页');
    check(pair3.data && (pair3.data.session_id !== undefined || pair3.data.paired === true || pair3.data.status === 'connected'),
      'pair_web_session 返回新会话信息', JSON.stringify(pair3.data || {}).slice(0, 300));
    const ctx3 = await waitMcpContext(mcp2.client,
      (data) => data.status === 'connected' && data.context && data.context.group_name === 'beta-web'
        && data.context.dataset_id === 'ds-beta' && data.session_id !== ctx2.data.session_id,
      15000, 'MCP2 重连第三标签页');
    check(ctx3.data.browser_connected === true, '第三标签页连接恢复');
    check(ctx3.data.binding === null, '新网页会话默认未绑定本地组');
    const bindBeta3 = await callOk(mcp2.client, 'bind_web_group', { group: 'local-beta' }, '重连后重新绑定 beta');
    check(bindBeta3.data.binding.local_group === 'local-beta', '新会话可重新显式绑定本地 beta 组');
    const hot3 = await callOk(mcp2.client, 'get_hot_ops', { topN: 2 }, '重连后查询');
    check(hot3.data.group === 'local-beta' && hot3.data.nRows === 88, '重连后按 beta 绑定查询 88 行',
      `group=${hot3.data.group} nRows=${hot3.data.nRows}`);
    const loc3 = await callOk(mcp2.client, 'locate_web', { kind: 'chunk', chunkK: 2, card: { index: 0 }, wait_ms: 15000 }, '第三标签页定位 chunk 2');
    check(loc3.data.applied === true, '重连后的第三标签页定位成功');
    await waitFrameState(tab3, (state) => state.selection.chunkK === 2, 8000, '第三标签页应用 chunk 2');

    // 刷新第一标签页：sessionStorage 恢复同会话，MCP1 绑定与查询仍可用
    await goPage(page, 'home');
    await clickGroupCard(page, seeded.betaId);
    await waitGroupActive(page, 'beta-web', 15000);
    await clickGroupCard(page, seeded.alphaId);
    await waitGroupActive(page, 'alpha-web', 15000);
    await goPage(page, 'workload-analysis');
    await waitFrameState(page, (state) => state.ready && state.datasetId === 'ds-alpha', 20000, '刷新前第一标签页回到 alpha');
    await evalIn(page, 'location.reload(); true');
    await waitIn(page, 'document.readyState === "complete"', 30000, '第一标签页刷新完成');
    await waitIn(page, `!!(window.PA && window.PA.group && window.PA.importer)`, 30000, '刷新后脚本就绪');
    await clickSelector(page, '#nav-workload-analysis');
    await waitFrameState(page, (state) => state.ready && state.datasetId === 'ds-alpha', 20000, '刷新后第一标签页 alpha 就绪');
    const sessionAfterReload = await evalIn(page, `JSON.parse(sessionStorage.getItem('pae-web-link-session') || '{}').session_id`);
    check(sessionAfterReload === pageSession1, '刷新后同一标签页复用会话');
    const ctx1Reload = await waitMcpContext(mcp1.client,
      (data) => data.status === 'connected' && data.session_id === pageSession1
        && data.context && data.context.group_name === 'alpha-web',
      15000, '刷新后 MCP1 重连');
    check(ctx1Reload.data.binding && ctx1Reload.data.binding.local_group === 'local-alpha',
      '刷新后 alpha 绑定仍保留', JSON.stringify(ctx1Reload.data.binding));
    const hot1Reload = await callOk(mcp1.client, 'get_hot_ops', { topN: 2 }, '刷新后查询');
    check(hot1Reload.data.group === 'local-alpha' && hot1Reload.data.nRows === 344, '刷新后 MCP1 仍按 alpha 当前选择查询 344 行');

    // 已配对状态下重新生成配对码：旧码立即失效、替换前连接与绑定可用、只影响本标签页
    const refreshVisible = await evalIn(page, `(function () {
      var btn = document.getElementById('pae-web-link-refresh');
      return !!(btn && getComputedStyle(btn).display !== 'none' && !btn.disabled);
    })()`);
    check(refreshVisible, '已配对状态下面板显示“重新生成配对码”按钮');
    const codeHiddenAfterPair = await evalIn(page, `(function () {
      var block = document.getElementById('pae-web-link-code-block');
      var code = document.getElementById('pae-web-link-code');
      return !(block && getComputedStyle(block).display !== 'none' && code && code.textContent.trim());
    })()`);
    check(codeHiddenAfterPair, '已配对时不再展示已消费的旧码');
    await clickSelector(page, '#pae-web-link-refresh', '重新生成配对码');
    const codeA = await waitForNewPairCode(page, [pairCode1], 15000);
    check(/^[A-Za-z0-9-]{4,}$/.test(codeA), '点击后显示新配对码', codeA);
    const expiryText = await evalIn(page, `(function () {
      var el = document.getElementById('pae-web-link-expiry');
      return el ? el.textContent : '';
    })()`);
    check(/有效期至\s*\d{2}:\d{2}:\d{2}/.test(expiryText), '新码显示有效期', expiryText);
    const copyVisible = await evalIn(page, `(function () {
      var btn = document.getElementById('pae-web-link-copy');
      return !!(btn && getComputedStyle(btn).display !== 'none' && btn.textContent === '复制');
    })()`);
    check(copyVisible, '新码旁提供复制按钮');
    const ctxDuringRegen = await callOk(mcp1.client, 'get_web_context', {}, '生成新码期间读取上下文');
    check(ctxDuringRegen.data.paired === true && ctxDuringRegen.data.session_id === pageSession1,
      '生成新码期间现有连接仍可查询');
    const hotDuringRegen = await callOk(mcp1.client, 'get_hot_ops', { topN: 2 }, '生成新码期间查询');
    check(hotDuringRegen.data.group === 'local-alpha' && hotDuringRegen.data.nRows === 344,
      '生成新码期间数据组绑定仍生效');

    await clickSelector(page, '#pae-web-link-refresh', '重新生成配对码');
    const codeB = await waitForNewPairCode(page, [codeA, pairCode1], 15000);
    check(codeB !== codeA, '再次点击得到另一个新码', `${codeA} → ${codeB}`);
    const claimOld = await fetch(`${base}/api/v1/web-link/claim`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: codeA }),
    });
    const claimOldBody = await claimOld.json();
    check(claimOld.status === 404 && claimOldBody.error && claimOldBody.error.code === 'pair_code_invalid',
      '生成新码后上一个码立即失效', JSON.stringify(claimOldBody).slice(0, 200));

    const mcp3 = await connectServer({
      env: {
        PAE_MCP_DATA_ROOT: root,
        PAE_MCP_GROUP: 'local-alpha',
        PAE_MCP_WEB_URL: base,
        PAE_MCP_WEB_PAIR_CODE: codeB,
      },
    });
    mcpClients.push(mcp3);
    const ctx3Replaced = await waitMcpContext(mcp3.client,
      (data) => data.paired === true && data.status === 'connected' && data.session_id === pageSession1,
      15000, '新客户端用新码配对同一会话');
    check(ctx3Replaced.data.context && ctx3Replaced.data.context.group_name === 'alpha-web',
      '新客户端读取到同一网页会话的当前组');
    check(ctx3Replaced.data.binding && ctx3Replaced.data.binding.local_group === 'local-alpha',
      '替换连接后数据组绑定继续有效', JSON.stringify(ctx3Replaced.data.binding));
    await waitIn(page, `(function () {
      var block = document.getElementById('pae-web-link-code-block');
      return !(block && getComputedStyle(block).display !== 'none' && document.getElementById('pae-web-link-code').textContent.trim());
    })()`, 6000, '新客户端配对成功后隐藏新码');
    const replacedOld = await callTool(mcp1.client, 'get_web_context', {});
    check(replacedOld.result.isError === true, '旧连接在新客户端配对后被替换（读取报错）', replacedOld.text.slice(0, 200));
    const ctxOtherTab = await callOk(mcp2.client, 'get_web_context', {}, '其他标签页连接');
    check(ctxOtherTab.data.paired === true && ctxOtherTab.data.context
      && ctxOtherTab.data.context.group_name === 'beta-web' && ctxOtherTab.data.session_id !== pageSession1,
      '其他标签页的配对与查询不受影响', JSON.stringify(ctxOtherTab.data.context && ctxOtherTab.data.context.group_name));

    console.log(`[web-link-e2e] 通过 ${passed} 项真实浏览器 + 真实 stdio MCP 检查`);
  } finally {
    for (const tab of tabs) {
      try { await closeTab(browser.cdp, tab); } catch { /* 标签页可能已关闭 */ }
    }
    for (const item of mcpClients) {
      try { await item.transport.close(); } catch { /* 进程可能已退出 */ }
    }
    if (browser) {
      const profile = browser.profile;
      try { await browser.close(); } catch { /* 浏览器可能已退出 */ }
      await sleep(800);
      await fsp.rm(profile, { recursive: true, force: true }).catch(() => {});
    }
    await stopFrontend(frontend);
    await removeTempRoot(root);
  }
}

main().then(() => process.exit(0)).catch((error) => {
  console.error(`[web-link-e2e] 失败：${error.message}`);
  if (error.stack) console.error(error.stack.split('\n').slice(0, 4).join('\n'));
  process.exit(1);
});

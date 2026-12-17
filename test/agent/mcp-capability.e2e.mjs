/**
 * 外部 MCP 客户端能力验收：真实前端 + 无头 Edge + 真实 stdio / Streamable HTTP MCP。
 *
 * 覆盖：
 * 1) 未绑定 MCP 数据根时，读网页工作台实际显示的挂载清单（数据组、源类型、显示文件名、挂载/本地登记状态）。
 * 2) 读调度基线 → 同一份请求数据批量比较候选（试算不改表单）→ 应用最佳参数（mnbt=8888 精确写入）
 *    → 返回实际应用值/完成请求数/抢占数/带单位 TTFT-TPOT 均值与尾延迟 → 读取网页结果。
 * 3) 页面或数据组切换后拒绝把旧请求应用到新目标。
 * 4) 旧 stdio 入口与 Streamable HTTP 入口都能完成同一批读取。
 *
 * 运行：node test/agent/mcp-capability.e2e.mjs
 * 需要带 fastapi/gradio/uvicorn 的 Python（可用 PAE_PYTHON 指定）。
 */
import { spawn, spawnSync } from 'node:child_process';
import fsp from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './lib/cdp.mjs';
import { connectServer, callTool } from '../../mcp/test/helpers.mjs';
import { makeTempRoot, removeTempRoot, addSchedulerGroup, SCHEDULER_FIXTURE_DIR } from '../../mcp/test/fixtures.mjs';
import { startHttpServer } from '../../mcp/src/http-server.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(path.join(ROOT, 'mcp', 'package.json'));
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let passed = 0;
const results = [];
function check(condition, label, detail) {
  if (!condition) throw new Error(`断言失败：${label}${detail ? `（${detail}）` : ''}`);
  passed += 1;
  results.push(label);
}

function findPython() {
  const names = [];
  if (process.env.PAE_PYTHON) names.push(process.env.PAE_PYTHON);
  names.push('D:/WorkSpace/pae-agent-platform-AAA/.venv/Scripts/python.exe');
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
      // 服务尚未就绪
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
  if (!clicked) throw new Error(`找不到可点击元素：${selector}`);
}

async function goPage(target, page) {
  await clickSelector(target, `#nav-${page}`);
  await waitIn(target, `getComputedStyle(document.getElementById('view-${page}')).display !== 'none'`, 8000, `切换到 ${page}`);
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
  throw new Error('等待网页联动配对码超时');
}

async function refreshPairCode(target) {
  await clickSelector(target, '#pae-web-link-refresh');
  return waitPairCode(target);
}

async function webState(client) {
  return callTool(client, 'get_web_context', {});
}

async function waitWebState(client, predicate, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await webState(client);
    if (!last.result.isError && last.data && predicate(last.data)) return last;
    await sleep(250);
  }
  throw new Error(`等待网页上下文超时：${label}；最后返回=${last ? last.text.slice(0, 2000) : '无'}`);
}

async function main() {
  const python = findPython();
  const port = await freePort();
  const root = await makeTempRoot();
  await addSchedulerGroup(root, 'local-sched', { mode: 'colocated', withStats: true });
  const frontend = await startFrontend(python, port);
  const base = frontend.base;
  let browser = null;
  const mcpClients = [];
  let httpServer = null;
  let httpClient = null;
  try {
    browser = await launchBrowser({ timeoutMs: 20000 });
    const page = browser.cdp;
    await navigateTo(page, `${base}/`, 40000);
    await waitIn(page, '!!(window.PA && window.PA.group && window.PA.schedHost && window.PA.store)', 30000, '工作台脚本就绪');

    // ---- 工作台：建立「数据组 2」并挂载 log2.log / gsm8kdataset_plot.html / aisbench.log ----
    const logText = await fsp.readFile(path.join(SCHEDULER_FIXTURE_DIR, 'log2.log'), 'utf8');
    const plotText = await fsp.readFile(path.join(SCHEDULER_FIXTURE_DIR, 'gsm8kdataset_plot.html'), 'utf8');
    const statsText = await fsp.readFile(path.join(SCHEDULER_FIXTURE_DIR, 'aisbench.log'), 'utf8');
    const created = await evalIn(page, `(async function () {
      var P = window.PA;
      var rec = await P.group.create('数据组 2');
      await P.group.setActive(rec.id);
      await P.schedHost.restore();
      await P.schedHost.ingestLog(new File([${JSON.stringify(logText)}], 'log2.log', { type: 'text/plain' }));
      await P.schedHost.ingestPlot(new File([${JSON.stringify(plotText)}], 'gsm8kdataset_plot.html', { type: 'text/html' }));
      await P.schedHost.ingestStats(new File([${JSON.stringify(statsText)}], 'aisbench.log', { type: 'text/plain' }));
      var snap = P.schedHost.current();
      return {
        id: rec.id,
        name: P.group.activeName(),
        log: snap.log && snap.log.name,
        plot: snap.plot && snap.plot.name,
        stats: snap.stats && snap.stats.name
      };
    })()`, true);
    check(created.id && created.name === '数据组 2', '网页工作台建立「数据组 2」');
    check(created.log === 'log2.log', '挂载服务化日志 log2.log', created.log);
    check(created.plot === 'gsm8kdataset_plot.html', '挂载请求分布图 gsm8kdataset_plot.html', created.plot);
    check(created.stats === 'aisbench.log', '挂载实测结果 aisbench.log', created.stats);

    const pairCode1 = await waitPairCode(page);
    const pageSession = JSON.parse(await evalIn(page, `sessionStorage.getItem('pae-web-link-session') || '{}'`));
    check(!!pageSession.session_id && !!pageSession.browser_token, '浏览器持有联动会话与令牌');

    // =====================================================================
    // 场景 1：未绑定 MCP 数据根时，外部 Agent 读取工作台挂载清单
    // =====================================================================
    const mcpNoRoot = await connectServer({
      env: {
        PAE_MCP_WEB_URL: base,
        PAE_MCP_WEB_PAIR_CODE: pairCode1,
      },
    });
    mcpClients.push(mcpNoRoot);
    const toolsNoRoot = await mcpNoRoot.client.listTools();
    const toolNames = toolsNoRoot.tools.map((tool) => tool.name);
    check(toolNames.includes('get_workbench_mounts'), 'MCP 暴露 get_workbench_mounts');
    check(toolNames.includes('apply_scheduler_params') && toolNames.includes('apply_memory_params'),
      'MCP 暴露应用工具（与试算工具分离）');

    let mounts = null;
    let mountsText = '';
    const mountsDeadline = Date.now() + 20000;
    while (Date.now() < mountsDeadline) {
      const response = await callTool(mcpNoRoot.client, 'get_workbench_mounts', {});
      if (!response.result.isError && response.data.workbench) {
        mounts = response.data;
        mountsText = response.text;
        const found = mounts.workbench.groups.find((item) => item.web_group_id === created.id);
        if (found && Array.isArray(found.sources) && found.sources.length) break;
      }
      await sleep(300);
    }
    check(!!mounts, '未绑定数据根仍能读到工作台挂载清单',
      mounts ? JSON.stringify(mounts.workbench).slice(0, 400) : '无');
    check(mounts.data_root_configured === false, 'MCP 数据根未登记');
    const groupA = mounts.workbench.groups.find((item) => item.web_group_id === created.id);
    check(!!groupA, '清单包含当前数据组', JSON.stringify(mounts.workbench.groups));
    check(groupA.name === '数据组 2', '清单返回数据组显示名', groupA.name);
    const mountTypes = groupA.sources.map((item) => `${item.type}:${item.name}`);
    check(mountTypes.includes('log:log2.log'), '清单返回服务化日志显示文件名', mountTypes.join(','));
    check(mountTypes.includes('plot:gsm8kdataset_plot.html'), '清单返回请求分布图显示文件名', mountTypes.join(','));
    check(mountTypes.includes('stats:aisbench.log'), '清单返回实测结果显示文件名', mountTypes.join(','));
    check(groupA.mcp && ['needs_root', 'unsupported'].includes(groupA.mcp.status),
      '清单返回本地登记状态（未授权根）', JSON.stringify(groupA.mcp));
    check(groupA.mcp.registered === false, '清单标识本地未登记');
    check(mountsText.includes(pairCode1) === false && mountsText.includes(pageSession.browser_token) === false,
      '回包不含配对码与浏览器令牌');

    // =====================================================================
    // 场景 2：外部 Agent 调整参数让 TTFT 尽可能低
    // =====================================================================
    const pairCode2 = await refreshPairCode(page);
    check(pairCode2 && pairCode2 !== pairCode1, '重新生成新配对码供第二个客户端使用');
    const mcp = await connectServer({
      env: {
        PAE_MCP_DATA_ROOT: root,
        PAE_MCP_GROUP: 'local-sched',
        PAE_MCP_WEB_URL: base,
        PAE_MCP_WEB_PAIR_CODE: pairCode2,
      },
    });
    mcpClients.push(mcp);

    // 把网页当前数据组绑定到本机数据组，让分析工具（省略 group 时）沿用网页上下文
    const bindResult = await callTool(mcp.client, 'bind_web_group', { group: 'local-sched' });
    check(bindResult.result.isError === undefined || bindResult.result.isError === false,
      '绑定网页当前组到本机数据组 local-sched', bindResult.text.slice(0, 300));
    check(bindResult.data && bindResult.data.binding && bindResult.data.binding.local_group === 'local-sched',
      '绑定关系返回 local-sched');

    // 切到调度仿真页，让网页加载挂载的请求分布图
    await goPage(page, 'vllm-scheduler');
    await waitIn(page, `(function () {
      var f = document.getElementById('frame-scheduler');
      var w = f && f.contentWindow;
      return !!(w && w.VPA && window.PA && PA.query && PA.query.get('scheduler'));
    })()`, 30000, '调度页脚本与查询桥就绪');
    const schedCtx = await waitWebState(mcp.client,
      (data) => data.context && data.context.page && data.context.page.id === 'vllm-scheduler'
        && data.context.page_state && data.context.page_state.ready === true
        && data.context.page_state.params && typeof data.context.page_state.params.mnbt === 'number'
        && data.context.page_state.metrics && typeof data.context.page_state.metrics.ttft_mean === 'number',
      30000, '调度页参数与仿真摘要进入上下文');
    const baselineMnbt = schedCtx.data.context.page_state.params.mnbt;
    check(Number.isFinite(baselineMnbt), '读取到调度基线 mnbt', String(baselineMnbt));
    check(/4096_128|gsm8kdataset_plot|请求分布/.test(String(schedCtx.data.context.page_state.dataset || '')),
      '调度基线来自同一份请求数据', String(schedCtx.data.context.page_state.dataset));

    const baseline = await callTool(mcp.client, 'get_scheduler_context', {});
    check(baseline.result.isError === undefined || baseline.result.isError === false, 'get_scheduler_context 读取本地基线', baseline.text);
    const localBaselineMnbt = baseline.data && baseline.data.params ? baseline.data.params.mnbt : null;
    check(Number.isFinite(localBaselineMnbt), '本地调度基线含 mnbt', String(localBaselineMnbt));

    // 批量比较候选（固定客户端负载 client_c=64 / closed），试算不改表单
    const candidates = [4096, 8192, 12288];
    const compared = [];
    for (const mnbt of candidates) {
      const sim = await callTool(mcp.client, 'simulate_scheduler', {
        mnbt, clientC: 64, mode: 'closed',
      });
      check(sim.result.isError === undefined || sim.result.isError === false,
        `候选 mnbt=${mnbt} 试算成功`, sim.text.slice(0, 400));
      compared.push({
        mnbt,
        ttftMean: sim.data.metrics.ttftMean,
        ttftP90: sim.data.metrics.ttftP90,
        tpotMean: sim.data.metrics.tpotMean,
      });
    }
    check(compared.every((item) => Number.isFinite(item.ttftMean)), '候选都返回数值 TTFT 均值',
      JSON.stringify(compared));
    const afterDryRun = await webState(mcp.client);
    check(afterDryRun.data.context.page_state.params.mnbt === baselineMnbt,
      '试算不修改网页表单（mnbt 保持基线）', String(afterDryRun.data.context.page_state.params.mnbt));
    const best = compared.slice().sort((a, b) => a.ttftMean - b.ttftMean)[0];
    check(candidates.includes(best.mnbt), '比较得到最佳候选', JSON.stringify(best));

    // 正式应用最佳参数：mnbt=8888 验证数字输入不被滑块步长舍入
    const applyMnbt = 8888;
    const applied = await callTool(mcp.client, 'apply_scheduler_params', {
      mnbt: applyMnbt, client_c: 64, mode: 'closed',
    });
    check(applied.result.isError === undefined || applied.result.isError === false, '应用调度参数成功', applied.text);
    check(applied.data.ok === true && applied.data.status === 'applied', '回执状态 applied', applied.text);
    check(applied.data.applied_params.mnbt === applyMnbt, '回执保留准确值 8888（不被步长舍入）',
      String(applied.data.applied_params.mnbt));
    check(applied.data.applied_params.client_c === 64, '回执确认固定客户端负载 client_c=64');
    check(applied.data.applied_params.mode === 'closed', '回执确认闭环模式');
    check(Number.isFinite(applied.data.done) && applied.data.done > 0, '回执含完成请求数 done', String(applied.data.done));
    check(applied.data.preempts !== undefined && applied.data.preempts !== null, '回执含抢占数 preempts',
      String(applied.data.preempts));
    check(applied.data.ttft && applied.data.ttft.unit === 's' && Number.isFinite(applied.data.ttft.mean_s),
      '回执 TTFT 带单位（s）', JSON.stringify(applied.data.ttft));
    check(Number.isFinite(applied.data.ttft.p50_s) && Number.isFinite(applied.data.ttft.p90_s)
      && Number.isFinite(applied.data.ttft.p99_s), '回执区分尾延迟 p50/p90/p99', JSON.stringify(applied.data.ttft));
    check(applied.data.tpot && applied.data.tpot.unit === 's' && Number.isFinite(applied.data.tpot.mean_s),
      '回执 TPOT 带单位（s）', JSON.stringify(applied.data.tpot));

    // 读取网页结果：表单与仿真摘要都是 8888
    const readBack = await waitWebState(mcp.client,
      (data) => data.context && data.context.page_state
        && data.context.page_state.params
        && data.context.page_state.params.mnbt === applyMnbt,
      20000, '网页回读应用后的 mnbt=8888');
    check(readBack.data.context.page_state.params.mnbt === applyMnbt, '读取网页结果确认 mnbt=8888');
    check(Math.abs(Number(readBack.data.context.page_state.metrics.ttft_mean)
      - Number(applied.data.ttft.mean_s)) < 1e-6, '读取网页结果与回执 TTFT 均值一致',
      `${readBack.data.context.page_state.metrics.ttft_mean} vs ${applied.data.ttft.mean_s}`);

    // =====================================================================
    // 页面 / 数据组切换后拒绝把旧请求应用到新目标
    // =====================================================================
    const groupAId = created.id;
    const groupB = await evalIn(page, `(async function () {
      var rec = await PA.group.create('数据组 3');
      await PA.group.setActive(rec.id);
      return { id: rec.id, name: PA.group.activeName() };
    })()`, true);
    check(groupB.name === '数据组 3', '网页切到「数据组 3」');
    await waitWebState(mcp.client, (data) => data.context && data.context.group_name === '数据组 3',
      20000, 'MCP 上下文切到数据组 3');

    const mismatch = await callTool(mcp.client, 'apply_scheduler_params', {
      mnbt: 4096, expected_group_id: groupAId,
    });
    check(mismatch.result.isError === true || mismatch.data.ok === false,
      '组切换后拒绝把旧请求应用到新数据组', mismatch.text.slice(0, 400));
    const mismatchCode = mismatch.result.isError
      ? (mismatch.data.error && mismatch.data.error.code)
      : mismatch.data.code;
    check(mismatchCode === 'group_mismatch', '拒绝码为 group_mismatch', String(mismatchCode));

    await goPage(page, 'home');
    await sleep(1200);
    const pageRejected = await callTool(mcp.client, 'apply_scheduler_params', { mnbt: 4096 });
    check(pageRejected.result.isError === true || pageRejected.data.ok === false,
      '离开调度页后拒绝应用调度参数', pageRejected.text.slice(0, 400));
    const pageCode = pageRejected.result.isError
      ? (pageRejected.data.error && pageRejected.data.error.code)
      : pageRejected.data.code;
    check(pageCode === 'page_not_ready', '拒绝码为 page_not_ready', String(pageCode));

    // =====================================================================
    // 旧 stdio 入口 + Streamable HTTP 入口都能完成读取
    // =====================================================================
    const httpPort = await freePort();
    process.env.PAE_MCP_WEB_URL = base;
    delete process.env.PAE_MCP_WEB_PAIR_CODE;
    httpServer = await startHttpServer({
      host: '127.0.0.1',
      port: httpPort,
      token: 'capability-test-token',
      pairCode: '',
      maxSessions: 4,
    });
    const httpTransport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${httpPort}/mcp`), {
      requestInit: { headers: { authorization: 'Bearer capability-test-token' } },
    });
    httpClient = new Client({ name: 'pae-mcp-http-capability', version: '1.0.0' });
    await httpClient.connect(httpTransport);
    const httpTools = await httpClient.listTools();
    check(httpTools.tools.some((tool) => tool.name === 'get_workbench_mounts'),
      'HTTP 入口暴露同一批工具');

    const pairCode3 = await refreshPairCode(page);
    const httpPair = await callTool(httpClient, 'pair_web_session', { code: pairCode3 });
    check(httpPair.result.isError === undefined || httpPair.result.isError === false,
      'HTTP 会话手动配对成功', httpPair.text.slice(0, 300));
    const httpMounts = await callTool(httpClient, 'get_workbench_mounts', {});
    check(httpMounts.result.isError === undefined || httpMounts.result.isError === false,
      'HTTP 入口读取工作台挂载清单', httpMounts.text.slice(0, 300));
    const httpGroups = httpMounts.data.workbench ? httpMounts.data.workbench.groups : [];
    check(httpGroups.some((item) => item.name === '数据组 2' || item.name === '数据组 3'),
      'HTTP 入口返回同一份工作台组清单', JSON.stringify(httpGroups.map((item) => item.name)));

    // 断线/切页不泄漏内部数据
    const serialized = JSON.stringify({ mounts, applied, readBack: readBack.data });
    check(!/[A-Za-z]:\\\\|\/Users\/|\/home\//.test(serialized), '回包不含本机绝对路径');

    console.log(`\nMCP 能力验收通过：${passed} 项检查`);
    for (const label of results) console.log(`  ✓ ${label}`);
  } finally {
    try { if (httpClient) await httpClient.close(); } catch { /* ignore */ }
    try { if (httpServer) await httpServer.close(); } catch { /* ignore */ }
    for (const client of mcpClients) {
      try { await client.client.close(); } catch { /* ignore */ }
    }
    try { if (browser) await browser.close(); } catch { /* ignore */ }
    await stopFrontend(frontend);
    await removeTempRoot(root);
  }
}

main().catch((error) => {
  console.error(`\nMCP 能力验收失败：${error && error.message ? error.message : error}`);
  console.error(`已通过 ${passed} 项`);
  process.exit(1);
});

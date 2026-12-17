/**
 * 工作台本地数据根自动登记真实端到端测试。
 * 用页面 UI 新建组、导入本地源，经 OPFS 授权根镜像到本机目录，
 * 再用真实 stdio MCP 校验自动识别、自动绑定、切组与缺失数据错误。
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser, openTab, closeTab } from './lib/cdp.mjs';
import { connectServer, callTool } from '../../mcp/test/helpers.mjs';
import { webLinkCsv, makeTempRoot, removeTempRoot } from '../../mcp/test/fixtures.mjs';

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
    env: { ...process.env, GRADIO_SERVER_NAME: '127.0.0.1', GRADIO_SERVER_PORT: String(port) },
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
      if (await evalIn(target, expression, true)) return;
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
  throw new Error(`等待工作负载选择超时：${label}；最后状态=${JSON.stringify(last).slice(0, 500)}`);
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
      hasSavedSession: !!window.sessionStorage.getItem('pae-web-link-session'),
      hasWebLink: !!(window.PA && window.PA.webLink),
    };
  })()`);
  throw new Error(`等待网页联动配对码超时：${JSON.stringify(diagnostics)}`);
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
  throw new Error(`等待网页上下文超时：${label}；最后返回=${last ? last.text.slice(0, 700) : '无'}`);
}

async function callOk(client, name, args, label) {
  const response = await callTool(client, name, args);
  if (response.result.isError) throw new Error(`${label || name} 失败：${response.text.slice(0, 700)}`);
  return response;
}

function assertNoInternalData(response, root, label) {
  const text = response.text || '';
  check(!text.includes(root), `${label} 不回传本地绝对路径`);
  check(!/agent_token|browser_token|X-PAE-Link-Token/i.test(text), `${label} 不回传联动令牌`);
  check(!/Start Time\(us\)|Input Shapes/.test(text), `${label} 不回传原始 CSV 内容`);
}

async function seedOpfsFile(page, relativePath, text) {
  const ok = await evalIn(page, `(async function () {
    var root = await navigator.storage.getDirectory();
    var parts = ${JSON.stringify(relativePath)}.split('/');
    var dir = root;
    for (var i = 0; i < parts.length - 1; i += 1) {
      dir = await dir.getDirectoryHandle(parts[i], { create: true });
    }
    var fh = await dir.getFileHandle(parts[parts.length - 1], { create: true });
    var w = await fh.createWritable();
    await w.write(${JSON.stringify(text)});
    await w.close();
    return true;
  })()`, true);
  if (ok !== true) throw new Error(`OPFS 写入失败：${relativePath}`);
}

async function installTestPickers(page) {
  const ok = await evalIn(page, `(function () {
    window.__paePickQueue = [];
    window.__paePickSource = 'src-alpha';
    window.__paePickHostPath = 'src-host/sample.ftrace';
    window.__paePickRoot = 'mcp-root';
    window.showDirectoryPicker = async function (opts) {
      opts = opts || {};
      var root = await navigator.storage.getDirectory();
      if (opts.id === 'pae-mcp-data-root') return root.getDirectoryHandle(window.__paePickRoot, { create: true });
      if (opts.id === 'pa-prof-root') return root.getDirectoryHandle(window.__paePickSource, { mode: 'read' });
      throw new Error('意外的目录选择器：' + opts.id);
    };
    window.showOpenFilePicker = async function () {
      var root = await navigator.storage.getDirectory();
      var parts = window.__paePickHostPath.split('/');
      var dir = root;
      for (var i = 0; i < parts.length - 1; i += 1) {
        dir = await dir.getDirectoryHandle(parts[i]);
      }
      return [await dir.getFileHandle(parts[parts.length - 1])];
    };
    var originalShowPicker = HTMLInputElement.prototype.showPicker;
    HTMLInputElement.prototype.showPicker = function () {
      if (this.type !== 'file') return originalShowPicker.apply(this, arguments);
      var next = window.__paePickQueue.shift();
      if (!next) return;
      var input = this;
      (async function () {
        var root = await navigator.storage.getDirectory();
        var parts = next.split('/');
        var dir = root;
        for (var i = 0; i < parts.length - 1; i += 1) {
          dir = await dir.getDirectoryHandle(parts[i]);
        }
        var fh = await dir.getFileHandle(parts[parts.length - 1]);
        var file = await fh.getFile();
        var dt = new DataTransfer();
        dt.items.add(new File([await file.text()], file.name));
        input.files = dt.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      })().catch(function (e) {
        window.__paePickError = String((e && e.message) || e);
      });
    };
    return true;
  })()`);
  if (ok !== true) throw new Error('安装测试选择器失败');
}

async function mirrorOpfsRoot(page, targetRoot, rootName = 'mcp-root') {
  const snapshot = await evalIn(page, `(async function () {
    var root = await navigator.storage.getDirectory();
    var top = await root.getDirectoryHandle(${JSON.stringify(rootName)});
    var dirs = [];
    var files = [];
    async function walk(dir, prefix) {
      for await (var entry of dir.values()) {
        var rel = prefix ? prefix + '/' + entry.name : entry.name;
        if (entry.kind === 'directory') {
          dirs.push(rel);
          await walk(entry, rel);
        } else {
          var file = await entry.getFile();
          files.push({ path: rel, text: await file.text() });
        }
      }
    }
    await walk(top, '');
    return { dirs: dirs, files: files };
  })()`, true);
  await fsp.rm(targetRoot, { recursive: true, force: true });
  await fsp.mkdir(targetRoot, { recursive: true });
  for (const rel of snapshot.dirs) await fsp.mkdir(path.join(targetRoot, rel), { recursive: true });
  for (const item of snapshot.files) {
    const target = path.resolve(targetRoot, item.path);
    if (!target.startsWith(path.resolve(targetRoot) + path.sep)) throw new Error(`镜像路径越界：${item.path}`);
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.writeFile(target, item.text, 'utf8');
  }
  return snapshot;
}

async function createGroup(page, name) {
  await waitIn(page, `(function () {
    var btn = document.getElementById('btnGroupNew');
    return !!(btn && !btn.disabled) && !!(window.PA && window.PA.group) && !window.PA.group.isBusy();
  })()`, 15000, '新建组按钮可用');
  const before = await evalIn(page, `window.PA.group.list().then(function (items) { return items.map(function (x) { return x.id; }); })`, true);
  await clickSelector(page, '#btnGroupNew');
  let gid = null;
  try {
    await waitIn(page, `(function () {
      return window.PA && window.PA.group && ${JSON.stringify(before)}.indexOf(window.PA.group.activeId()) < 0
        && !!document.querySelector('#groupCards .home-group-card[data-group-id="' + window.PA.group.activeId() + '"]');
    })()`, 15000, '新建组');
  } catch (error) {
    const diagnostics = await evalIn(page, `(async function () {
      var list = await window.PA.group.list();
      return {
        list: list,
        before: ${JSON.stringify(before)},
        active: window.PA.group.activeId(),
        cards: document.querySelectorAll('#groupCards .home-group-card').length,
        cardIds: Array.prototype.map.call(document.querySelectorAll('#groupCards .home-group-card'), function (c) { return c.getAttribute('data-group-id'); }),
        modalHidden: document.getElementById('groupModal') && document.getElementById('groupModal').hidden,
        mountStatus: (document.getElementById('mountStatus') || {}).textContent,
        root: window.PA.localRoot.rootInfo(),
        busy: window.PA.group.isBusy(),
        hasRootBar: !!document.getElementById('rootBar'),
        hasBtn: !!document.getElementById('btnGroupNew'),
      };
    })()`, true);
    throw new Error(`${error.message}；诊断=${JSON.stringify(diagnostics)}`);
  }
  gid = await evalIn(page, `window.PA.group.activeId()`);
  await renameGroup(page, gid, name);
  return gid;
}

async function renameGroup(page, gid, name) {
  await evalIn(page, `(function () {
    var card = document.querySelector('#groupCards .home-group-card[data-group-id="${gid}"]');
    card.querySelector('h2').click();
    return true;
  })()`);
  await waitIn(page, `(function () { var m = document.getElementById('groupModal'); return m && !m.hidden && m.querySelector('input'); })()`, 5000, '重命名弹窗');
  await evalIn(page, `(function () {
    var input = document.querySelector('#groupModalBody input');
    input.value = ${JSON.stringify(name)};
    var btn = Array.prototype.slice.call(document.querySelectorAll('#groupModalActions button'))
      .filter(function (b) { return b.textContent === '保存'; })[0];
    btn.click();
    return true;
  })()`);
  await waitGroupActive(page, name, 10000);
  await waitIn(page, `(function () {
    var card = document.querySelector('#groupCards .home-group-card[data-group-id="${gid}"] h2');
    return card && card.textContent === ${JSON.stringify(name)};
  })()`, 5000, '重命名完成');
}

async function waitManifest(page, gid, conditionExpr, timeoutMs, label) {
  await waitIn(page, `(async function () {
    var root = await navigator.storage.getDirectory();
    var top = await root.getDirectoryHandle('mcp-root');
    var dir = await top.getDirectoryHandle(${JSON.stringify(gid)});
    var file = await (await dir.getFileHandle('pae-group.json')).getFile();
    var m = JSON.parse(await file.text());
    return ${conditionExpr};
  })()`, timeoutMs, label);
}

async function removeSource(page, gid, label) {
  await evalIn(page, `(function () {
    var card = document.querySelector('#groupCards .home-group-card[data-group-id="${gid}"]');
    var row = Array.prototype.slice.call(card.querySelectorAll('.home-group-source')).filter(function (r) {
      var b = r.querySelector('b');
      return b && (b.textContent || '').indexOf(${JSON.stringify(label)}) >= 0;
    })[0];
    if (!row) throw new Error('找不到数据源行：' + ${JSON.stringify(label)});
    row.querySelector('button').click();
    return true;
  })()`);
  await waitIn(page, `(function () {
    var m = document.getElementById('groupModal');
    return !!(m && !m.hidden && Array.prototype.some.call(m.querySelectorAll('button'), function (b) { return b.textContent === '移除'; }));
  })()`, 5000, '移除数据源弹窗');
  await evalIn(page, `(function () {
    var btn = Array.prototype.slice.call(document.querySelectorAll('#groupModalActions button'))
      .filter(function (b) { return b.textContent === '移除'; })[0];
    btn.click();
    return true;
  })()`);
}

async function opfsExists(page, relativePath) {
  return evalIn(page, `(async function () {
    var root = await navigator.storage.getDirectory();
    var parts = ${JSON.stringify(relativePath)}.split('/');
    var dir = root;
    try {
      for (var i = 0; i < parts.length - 1; i += 1) dir = await dir.getDirectoryHandle(parts[i]);
      await dir.getFileHandle(parts[parts.length - 1]);
      return true;
    } catch (e) {
      return false;
    }
  })()`, true);
}

async function openAddSource(page, gid) {
  await waitIn(page, `(function () {
    var card = document.querySelector('#groupCards .home-group-card[data-group-id="${gid}"]');
    var btn = card && card.querySelector('.home-group-add-src button');
    return !!(btn && !btn.disabled) && !!(window.PA && window.PA.group) && !window.PA.group.isBusy();
  })()`, 15000, '添加数据源按钮可用');
  await evalIn(page, `(function () {
    var card = document.querySelector('#groupCards .home-group-card[data-group-id="${gid}"]');
    var btn = card && card.querySelector('.home-group-add-src button');
    if (!btn) throw new Error('没有添加数据源按钮');
    btn.click();
    return true;
  })()`);
  await waitIn(page, `(function () {
    var m = document.getElementById('groupModal');
    return m && !m.hidden && document.querySelectorAll('#groupModalBody .home-modal-choice button').length > 0;
  })()`, 5000, '添加数据源弹窗');
}

async function clickSourceChoice(page, label) {
  const clicked = await evalIn(page, `(function () {
    var buttons = Array.prototype.slice.call(document.querySelectorAll('#groupModalBody .home-modal-choice button'));
    var btn = buttons.filter(function (b) {
      return !b.disabled && (b.textContent || '').indexOf(${JSON.stringify(label)}) >= 0;
    })[0];
    if (!btn) return false;
    btn.click();
    return true;
  })()`);
  if (!clicked) throw new Error(`找不到可用的数据源选项：${label}`);
}

async function waitLocalReady(page, gid, timeoutMs = 30000) {
  await waitIn(page, `(function () {
    var lr = window.PA && window.PA.localRoot;
    var s = lr && lr.statusOf ? lr.statusOf(${JSON.stringify(gid)}) : null;
    return !!(s && s.status === 'ready');
  })()`, timeoutMs, '本组本地根登记完成');
}

const SOURCE_LABELS = {
  profiling: 'Profiling 目录',
  host: 'Host CPU 文件',
  log: '服务化日志',
  plot: '请求分布图',
  stats: '实测结果',
};

async function addSource(page, gid, source, picker) {
  await openAddSource(page, gid);
  if (picker) {
    await evalIn(page, `(function () {
      window.__paePickSource = ${JSON.stringify(picker.source)};
      window.__paePickQueue = ${JSON.stringify(picker.queue || [])};
      window.__paePickHostPath = ${JSON.stringify(picker.host || '')};
      return true;
    })()`);
  }
  await clickSourceChoice(page, SOURCE_LABELS[source]);
  const memberExpr = source === 'profiling'
    ? 'm.profiling'
    : source === 'host'
      ? 'm.host'
      : `m.scheduler && m.scheduler[${JSON.stringify(source)}]`;
  await waitIn(page, `(async function () {
    var rec = await window.PA.group.get(${JSON.stringify(gid)});
    var m = (rec && rec.members) || {};
    return !(${memberExpr});
  })()`, 20000, `数据源 ${source} 已写入组`);
  const manifestExpr = source === 'profiling'
    ? '!!(m && m.profiling)'
    : source === 'host'
      ? '!!(m && m.host)'
      : `!!(m && m.serviceLog && m.serviceLog[${JSON.stringify(source)}])`;
  await waitIn(page, `(async function () {
    var root = await navigator.storage.getDirectory();
    var top = await root.getDirectoryHandle('mcp-root');
    var dir = await top.getDirectoryHandle(${JSON.stringify(gid)});
    var file = await (await dir.getFileHandle('pae-group.json')).getFile();
    var m = JSON.parse(await file.text());
    return ${manifestExpr};
  })()`, 30000, `本地清单包含源 ${source}`);
  await waitLocalReady(page, gid);
  await waitIn(page, `(function () {
    var card = document.querySelector('#groupCards .home-group-card[data-group-id="${gid}"]');
    return !!(card && (card.textContent || '').indexOf('MCP 已登记') >= 0);
  })()`, 10000, '卡片显示 MCP 已登记');
}

function readXmlText(relativePath) {
  return fs.readFileSync(path.join(ROOT, relativePath), 'utf8');
}

async function verifyRootSwitch(page, oldClient, nextRoot, base, groupId, mcpClients) {
  await installTestPickers(page);
  await evalIn(page, `window.__paePickRoot = 'mcp-root-next'; true`);
  await clickSelector(page, '#btnRootChoose');
  await waitIn(page, `window.PA.localRoot.rootInfo().root_name === 'mcp-root-next'
    && window.PA.localRoot.statusOf(${JSON.stringify(groupId)}).registered`, 20000, '登记新数据根');
  const pairCode = await waitPairCode(page);
  const oldState = await callTool(oldClient, 'get_web_context', {});
  check(oldState.result.isError === true, '切换数据根后旧客户端读不到网页上下文');
  const wrongRoot = await callTool(oldClient, 'pair_web_session', { code: pairCode });
  check(wrongRoot.data.error?.code === 'web_root_mismatch', '新配对码拒绝仍指向旧数据根的 MCP');

  await mirrorOpfsRoot(page, nextRoot, 'mcp-root-next');
  const newMcp = await connectServer({
    env: { PAE_MCP_DATA_ROOT: nextRoot, PAE_MCP_WEB_URL: base, PAE_MCP_WEB_PAIR_CODE: pairCode },
  });
  mcpClients.push(newMcp);
  const rootId = await evalIn(page, `window.PA.localRoot.rootInfo().root_id`);
  await waitMcpContext(newMcp.client, (data) => data.status === 'connected'
    && data.binding?.root_id === rootId && data.binding.local_group === groupId,
  20000, '新数据根自动绑定');
  const loaded = await callOk(newMcp.client, 'get_hot_ops', { scope: 'file', topN: 2 }, '新数据根按网页当前组查询');
  check(loaded.data.group === groupId && loaded.data.nRows === 267,
    '新 MCP 读取新数据根的 Profiling', `group=${loaded.data.group} nRows=${loaded.data.nRows}`);
}

async function main() {
  const python = findPython();
  const port = await freePort();
  const frontend = await startFrontend(python, port);
  const browser = await launchBrowser();
  const root = await makeTempRoot();
  const nextRoot = await makeTempRoot();
  const tabs = [];
  const mcpClients = [];
  try {
    const page = await openTab(browser.cdp, 'about:blank');
    tabs.push(page);
    await navigateTo(page, `${frontend.base}/`);
    await waitIn(page, `!!(window.PA && window.PA.localRoot && window.PA.group && window.PA.importer)`, 30000, '工作台脚本就绪');

    const alphaText = webLinkCsv('alpha');
    const beta0Text = webLinkCsv('beta0');
    const beta1Text = webLinkCsv('beta1');
    const hostText = readXmlText('test/host-analysis/fixtures/sample.ftrace');
    const logText = readXmlText('test/vllm-scheduler/fixtures/4096_128/log2.log');
    const plotText = readXmlText('test/vllm-scheduler/fixtures/4096_128/gsm8kdataset_plot.html');
    const statsText = readXmlText('test/vllm-scheduler/fixtures/4096_128/aisbench.log');

    await seedOpfsFile(page, 'src-alpha/w0/ASCEND_PROFILER_OUTPUT/kernel_details.csv', alphaText);
    await seedOpfsFile(page, 'src-beta/dp0_pp0_tp0_dcp0_ep0_rank0_pp0/ASCEND_PROFILER_OUTPUT/kernel_details.csv', beta0Text);
    await seedOpfsFile(page, 'src-beta/dp0_pp1_tp0_dcp0_ep1_rank1_pp1/ASCEND_PROFILER_OUTPUT/kernel_details.csv', beta1Text);
    await seedOpfsFile(page, 'src-host/sample.ftrace', hostText);
    await seedOpfsFile(page, 'src-sched/log2.log', logText);
    await seedOpfsFile(page, 'src-sched/gsm8kdataset_plot.html', plotText);
    await seedOpfsFile(page, 'src-sched/aisbench.log', statsText);
    await installTestPickers(page);

    const initialRoot = await evalIn(page, `window.PA.localRoot.rootInfo().status`);
    check(initialRoot === 'needs_root', '初始未授权本地数据根', `status=${initialRoot}`);

    await evalIn(page, `window.__paePickSource = 'src-alpha'; true`);
    await clickSelector(page, '#btnRootChoose');
    await waitIn(page, `window.PA.localRoot.rootInfo().status === 'ready'`, 15000, '授权数据根');
    const rootInfo = await evalIn(page, `window.PA.localRoot.rootInfo()`);
    check(!!rootInfo.root_id, '数据根生成稳定 root_id');
    check(rootInfo.root_name === 'mcp-root', '数据根名称来自目录名', `root_name=${rootInfo.root_name}`);
    await waitIn(page, `(document.getElementById('rootBar').textContent || '').indexOf('MCP 本地数据根') >= 0`, 5000, '根状态栏显示');

    const alphaGid = await createGroup(page, 'alpha-web');
    check(/^g[0-9a-z]+$/.test(alphaGid), '网页组 ID 为本地稳定随机 ID', alphaGid);
    await addSource(page, alphaGid, 'profiling', { source: 'src-alpha' });
    await addSource(page, alphaGid, 'host', { host: 'src-host/sample.ftrace' });
    const alphaAfterAdd = await evalIn(page, `window.PA.localRoot.statusOf(${JSON.stringify(alphaGid)})`);
    check(alphaAfterAdd.status === 'ready', 'alpha 组 Profiling 与 Host 已登记');
    check(alphaAfterAdd.registered === true, 'alpha 组登记标记为 true');

    const betaGid = await createGroup(page, 'beta-web');
    await addSource(page, betaGid, 'profiling', { source: 'src-beta' });
    await addSource(page, betaGid, 'log', { queue: ['src-sched/log2.log'] });
    await addSource(page, betaGid, 'plot', { queue: ['src-sched/gsm8kdataset_plot.html'] });
    await addSource(page, betaGid, 'stats', { queue: ['src-sched/aisbench.log'] });
    const betaState = await evalIn(page, `window.PA.localRoot.statusOf(${JSON.stringify(betaGid)})`);
    check(betaState.status === 'ready', 'beta 组四类服务日志源已登记');
    check(await evalIn(page, `window.PA.group.activeId()`) === betaGid, '当前网页组停在 beta');

    const snapshot = await mirrorOpfsRoot(page, root);
    const manifestPaths = snapshot.files.map((f) => f.path).filter((f) => f.endsWith('pae-group.json'));
    check(manifestPaths.length === 2, '本地根仅生成两个网页组的清单', manifestPaths.join(','));
    const marker = snapshot.files.find((f) => f.path === '.pae-mcp-root.json');
    check(!!marker && JSON.parse(marker.text).root_id === rootInfo.root_id, '根标记 root_id 与网页一致');
    const betaManifest = JSON.parse(snapshot.files.find((f) => f.path === `${betaGid}/pae-group.json`).text);
    check(betaManifest.web_group_id === betaGid, '清单 web_group_id 为网页组 ID');
    check(!!betaManifest.profiling && !!betaManifest.serviceLog && !!betaManifest.serviceLog.log, '清单包含 Profiling 与调度源');
    check(betaManifest.serviceLog.plot && betaManifest.serviceLog.stats, '清单包含请求分布与实测结果');
    check(betaManifest.serviceLog.pdMode === 'colocated', '清单保留 PD 模式');

    await goPage(page, 'home');
    const pairCode = await waitPairCode(page);
    const { client, transport } = await connectServer({
      env: {
        PAE_MCP_DATA_ROOT: root,
        PAE_MCP_WEB_URL: frontend.base,
        PAE_MCP_WEB_PAIR_CODE: pairCode,
      },
    });
    mcpClients.push({ client, transport });

    const tools = await client.listTools();
  check(tools.tools.length === 33, 'MCP 暴露 33 个工具（含工作台清单与应用工具）', String(tools.tools.length));

    const ctxBeta = await waitMcpContext(client,
      (data) => data.status === 'connected' && data.context && data.context.group_name === 'beta-web'
        && data.binding && data.binding.source === 'auto' && data.binding.local_group === betaGid,
      20000, 'beta 自动绑定');
    check(ctxBeta.data.binding.web_group_id === betaGid, '自动绑定记录稳定网页组 ID');
    check(ctxBeta.data.context.mcp && ctxBeta.data.context.mcp.root_id === rootInfo.root_id,
      '网页上下文上报授权根 root_id');
    check(ctxBeta.data.browser_connected === true, 'MCP 已连接浏览器会话');
    assertNoInternalData(ctxBeta, root, '自动绑定上下文');

    await goPage(page, 'workload-analysis');
    await waitIn(page, FRAME_READY, 30000, '工作负载 iframe 就绪');
    const betaMembers = await evalIn(page, `window.PA.group.get(${JSON.stringify(betaGid)}).then(function (r) { return r.members; })`, true);
    const betaDataset = betaMembers.profiling;
    await waitFrameState(page, (state) => state.ready && state.datasetId === betaDataset, 20000, 'beta 数据集加载');
    await waitMcpContext(client,
      (data) => data.binding && data.binding.source === 'auto' && data.context && data.context.selection,
      10000, 'beta 选择上下文同步');

    const betaHot = await callOk(client, 'get_hot_ops', { topN: 3 }, 'beta get_hot_ops');
    check(betaHot.data.group === betaGid, '默认组使用自动绑定 beta', `group=${betaHot.data.group}`);
    check(betaHot.data.nRows === 88, 'beta 首卡首 chunk 为 88 行', String(betaHot.data.nRows));
    check(String(betaHot.data.scope).indexOf('Prefill 1') >= 0, 'beta 默认选择 Prefill 1 chunk', String(betaHot.data.scope));
    assertNoInternalData(betaHot, root, 'beta get_hot_ops');

    const locateBeta = await callOk(client, 'locate_web', {
      kind: 'chunk', chunkK: 2, card: { index: 0 }, wait_ms: 8000,
    }, 'beta 定位 Prefill 2');
    check(locateBeta.data.ok === true && locateBeta.data.applied === true && locateBeta.data.status === 'applied',
      'beta 定位请求得到网页回执', locateBeta.text.slice(0, 300));
    await waitFrameState(page, (state) => state.ready && state.selection
      && state.selection.kind === 'pass' && state.selection.chunkK === 2, 8000, 'beta 定位后选择 Prefill 2');
    await waitMcpContext(client, (data) => data.context && data.context.selection
      && data.context.selection.chunkK === 2, 10000, '定位回执同步到 MCP 上下文');
    const betaLocatedHot = await callOk(client, 'get_hot_ops', { topN: 2 }, 'beta 定位后 get_hot_ops');
    check(String(betaLocatedHot.data.scope).indexOf('Prefill 2') >= 0,
      '定位后默认查询采用 Prefill 2', String(betaLocatedHot.data.scope));
    assertNoInternalData(locateBeta, root, 'locate_web');

    const betaService = await callOk(client, 'get_servicelog_context', {}, 'beta get_servicelog_context');
    check(betaService.data.ok === true && betaService.data.ready === true, 'beta 服务日志上下文可读');
    check(betaService.data.params.modelId === 'Qwen3.5-27B', 'beta 从服务日志识别模型',
      String(betaService.data.params.modelId));

    const betaSched = await callOk(client, 'get_scheduler_context', {}, 'beta get_scheduler_context');
    check(betaSched.data.ready === true && betaSched.data.nReqs === 168, 'beta 请求分布识别 168 个请求',
      `nReqs=${betaSched.data.nReqs}`);
    check(betaSched.data.pdMode === 'colocated', 'beta 默认 PD 混部');
    check(betaSched.data.params.mnbt === 4096 && betaSched.data.params.mns === 128, 'beta 调度参数预填正确');
    check(betaSched.data.mounted && betaSched.data.mounted.plot && betaSched.data.mounted.stats === true,
      'beta 请求分布与实测结果已挂载');

    const betaSim = await callOk(client, 'simulate_scheduler', { mns: 64, mnbt: 2048 }, 'beta simulate_scheduler');
    check(betaSim.data.ok === true, 'beta 调度 what-if 可计算');

    const betaMemory = await callOk(client, 'get_memory_context', {}, 'beta get_memory_context');
    check(betaMemory.data.ready === true, 'beta 显存上下文就绪');
    check(betaMemory.data.params.model === 'Qwen3.5-27B', 'beta 显存模型来自服务日志',
      String(betaMemory.data.params.model));
    check(betaMemory.data.sources.model === 'serviceLog', 'beta 显存来源标注 serviceLog');
    check(betaMemory.data.params.tp === 2 && betaMemory.data.params.max_model_len === 133120, 'beta 显存预填 TP/长度');

    await goPage(page, 'home');
    await clickGroupCard(page, alphaGid);
    await waitGroupActive(page, 'alpha-web', 15000);
    const ctxAlpha = await waitMcpContext(client,
      (data) => data.status === 'connected' && data.context && data.context.group_name === 'alpha-web'
        && data.binding && data.binding.source === 'auto' && data.binding.local_group === alphaGid,
      20000, '切换 alpha 自动绑定');
    check(ctxAlpha.data.binding.web_group_id === alphaGid, '切组后绑定跟随网页组 ID');

    await goPage(page, 'workload-analysis');
    await waitIn(page, FRAME_READY, 30000, 'alpha 工作负载 iframe 就绪');
    const alphaMembers = await evalIn(page, `window.PA.group.get(${JSON.stringify(alphaGid)}).then(function (r) { return r.members; })`, true);
    await waitFrameState(page, (state) => state.ready && state.datasetId === alphaMembers.profiling, 20000, 'alpha 数据集加载');
    const alphaHot = await callOk(client, 'get_hot_ops', { topN: 2 }, 'alpha get_hot_ops');
    check(alphaHot.data.group === alphaGid, '切组后默认查询 alpha 组', `group=${alphaHot.data.group}`);
    check(alphaHot.data.nRows === 344, 'alpha 默认 pass 为 344 行', String(alphaHot.data.nRows));
    const alphaHost = await callOk(client, 'get_host_context', {}, 'alpha get_host_context');
    check(alphaHost.data.ok === true && alphaHost.data.ready === true, 'alpha Host trace 可读');
    check(alphaHost.data.format === 'ftrace' && alphaHost.data.file === 'sample.ftrace', 'alpha Host 格式与文件正确');
    check(alphaHost.data.summary && alphaHost.data.summary.threadCount > 0, 'alpha Host 线程数大于 0');
    assertNoInternalData(alphaHost, root, 'alpha get_host_context');

    const explicitHot = await callOk(client, 'get_hot_ops', { group: betaGid, topN: 1 }, '显式组查询');
    check(explicitHot.data.group === betaGid && explicitHot.data.nRows === 267,
      '显式本地组参数优先于网页当前组', `group=${explicitHot.data.group} nRows=${explicitHot.data.nRows}`);

    await goPage(page, 'home');
    await renameGroup(page, alphaGid, 'alpha-renamed');
    await waitManifest(page, alphaGid,
      `m && m.name === "alpha-renamed" && m.web_group_id === ${JSON.stringify(alphaGid)}`,
      15000, '重命名后清单名称同步');
    const renamedSnapshot = await mirrorOpfsRoot(page, root);
    check(renamedSnapshot.files.some((f) => f.path === `${alphaGid}/pae-group.json`
      && JSON.parse(f.text).name === 'alpha-renamed'), '重命名后本地目录清单名称已更新');
    const renamedList = await callOk(client, 'list_data_groups', {}, '重命名后 list_data_groups');
    check(Array.isArray(renamedList.data.groups)
      && renamedList.data.groups.some((g) => g.group === alphaGid && g.name === 'alpha-renamed'),
    'MCP 识别重命名后的清单名称');
    await waitLocalReady(page, alphaGid);
    const ctxRenamed = await waitMcpContext(client, (data) => data.status === 'connected'
      && data.context && data.context.group_name === 'alpha-renamed'
      && data.binding && data.binding.source === 'auto' && data.binding.local_group === alphaGid,
    20000, '重命名后自动绑定仍然有效');
    check(ctxRenamed.data.context.group_id === alphaGid, '重命名不改变稳定网页组 ID');
    await goPage(page, 'workload-analysis');
    await waitIn(page, FRAME_READY, 30000, '重命名后工作负载 iframe 就绪');
    await waitFrameState(page, (state) => state.ready && state.datasetId === alphaMembers.profiling,
      20000, '重命名后 alpha 数据集加载');
    const alphaRenamedHot = await callOk(client, 'get_hot_ops', { topN: 2 }, '重命名后 alpha get_hot_ops');
    check(alphaRenamedHot.data.group === alphaGid && alphaRenamedHot.data.nRows === 344,
      '重命名后查询仍命中 alpha 数据', `group=${alphaRenamedHot.data.group} nRows=${alphaRenamedHot.data.nRows}`);

    await goPage(page, 'home');
    await removeSource(page, alphaGid, 'Host 文件');
    await waitIn(page, `window.PA.localRoot.statusOf(${JSON.stringify(alphaGid)}).status === 'ready'`,
      20000, '移除 Host 后 alpha 仍已登记');
    await waitManifest(page, alphaGid, 'm && !m.host', 15000, '移除 Host 后清单移除 host');
    check(await opfsExists(page, 'src-host/sample.ftrace') === true,
      '移除 Host 登记不删除用户原始文件');
    await mirrorOpfsRoot(page, root);
    const hostMissing = await callTool(client, 'get_host_context', {});
    check(hostMissing.result.isError === true && hostMissing.data && hostMissing.data.error
      && hostMissing.data.error.code === 'missing_data',
    '移除 Host 后查询返回 missing_data', hostMissing.text.slice(0, 300));
    await goPage(page, 'workload-analysis');
    await waitIn(page, FRAME_READY, 30000, '移除 Host 后工作负载 iframe 就绪');
    await waitFrameState(page, (state) => state.ready && state.datasetId === alphaMembers.profiling,
      20000, '移除 Host 后 alpha 数据集加载');
    const alphaAfterRemove = await callOk(client, 'get_hot_ops', { topN: 2 }, '移除 Host 后 alpha get_hot_ops');
    check(alphaAfterRemove.data.group === alphaGid && alphaAfterRemove.data.nRows === 344,
      '移除 Host 后 Profiling 查询仍正常', `group=${alphaAfterRemove.data.group} nRows=${alphaAfterRemove.data.nRows}`);

    await page.send('Page.reload', { ignoreCache: true });
    await waitIn(page, `!!(window.PA && window.PA.localRoot && window.PA.group)`, 30000, '刷新后工作台脚本就绪');
    await waitIn(page, `window.PA.localRoot.rootInfo().status === 'ready'`, 20000, '刷新后数据根授权恢复');
    await waitIn(page, `window.PA.localRoot.statusOf(${JSON.stringify(alphaGid)}).status === 'ready'`,
      20000, '刷新后 alpha 登记恢复');
    await waitIn(page, `window.PA.group.activeName() === 'alpha-renamed'`, 15000, '刷新后保留当前组');
    const ctxReloaded = await waitMcpContext(client, (data) => data.status === 'connected'
      && data.context && data.context.group_name === 'alpha-renamed'
      && data.binding && data.binding.source === 'auto' && data.binding.local_group === alphaGid,
    20000, '刷新后自动绑定恢复');
    check(ctxReloaded.data.browser_connected === true, '刷新后 MCP 浏览器连接恢复');
    await goPage(page, 'workload-analysis');
    await waitIn(page, FRAME_READY, 30000, '刷新后工作负载 iframe 就绪');
    await waitFrameState(page, (state) => state.ready && state.datasetId === alphaMembers.profiling,
      20000, '刷新后 alpha 数据集加载');
    const alphaReloadedHot = await callOk(client, 'get_hot_ops', { topN: 2 }, '刷新后 alpha get_hot_ops');
    check(alphaReloadedHot.data.group === alphaGid && alphaReloadedHot.data.nRows === 344,
      '刷新后查询仍命中 alpha 数据', `group=${alphaReloadedHot.data.group} nRows=${alphaReloadedHot.data.nRows}`);

    const page2 = await openTab(browser.cdp, 'about:blank');
    tabs.push(page2);
    await navigateTo(page2, `${frontend.base}/`);
    await waitIn(page2, `!!(window.PA && window.PA.localRoot && window.PA.group)`, 30000, '第二标签页脚本就绪');
    await waitIn(page2, `window.PA.localRoot.rootInfo().status === 'ready'`, 20000, '第二标签页数据根授权恢复');
    await waitIn(page2, `window.PA.localRoot.statusOf(${JSON.stringify(alphaGid)}).status === 'ready'`,
      20000, '第二标签页 alpha 登记恢复');
    await waitIn(page2, `window.PA.group.activeName() === 'alpha-renamed'`, 15000, '第二标签页恢复当前组');
    const pairCode2 = await waitPairCode(page2);
    const mcp2 = await connectServer({
      env: {
        PAE_MCP_DATA_ROOT: root,
        PAE_MCP_WEB_URL: frontend.base,
        PAE_MCP_WEB_PAIR_CODE: pairCode2,
      },
    });
    mcpClients.push(mcp2);
    const ctx2Alpha = await waitMcpContext(mcp2.client, (data) => data.status === 'connected'
      && data.context && data.context.group_name === 'alpha-renamed'
      && data.binding && data.binding.source === 'auto' && data.binding.local_group === alphaGid,
    20000, '第二标签页自动绑定 alpha');
    check(ctx2Alpha.data.session_id !== ctxBeta.data.session_id, '第二标签页使用独立的网页会话');
    await goPage(page2, 'home');
    await clickGroupCard(page2, betaGid);
    await waitGroupActive(page2, 'beta-web', 15000);
    await waitMcpContext(mcp2.client, (data) => data.status === 'connected'
      && data.context && data.context.group_name === 'beta-web'
      && data.binding && data.binding.source === 'auto' && data.binding.local_group === betaGid,
    20000, '第二标签页切换 beta 自动绑定');
    await goPage(page2, 'workload-analysis');
    await waitIn(page2, FRAME_READY, 30000, '第二标签页工作负载 iframe 就绪');
    await waitFrameState(page2, (state) => state.ready && state.datasetId === betaDataset,
      20000, '第二标签页 beta 数据集加载');
    await waitMcpContext(mcp2.client, (data) => data.context && data.context.selection
      && data.context.selection.kind === 'pass' && data.context.selection.chunkK === 1,
    10000, '第二标签页 beta 选择同步');
    const tab2Beta = await callOk(mcp2.client, 'get_hot_ops', { topN: 2 }, '第二标签页 beta get_hot_ops');
    check(tab2Beta.data.group === betaGid && tab2Beta.data.nRows === 88,
      '第二标签页查询命中 beta', `group=${tab2Beta.data.group} nRows=${tab2Beta.data.nRows}`);
    const tab1Alpha = await callOk(client, 'get_hot_ops', { topN: 2 }, '第一标签页 alpha get_hot_ops');
    check(tab1Alpha.data.group === alphaGid && tab1Alpha.data.nRows === 344,
      '第二标签页切组不改变第一标签页 alpha 查询',
      `group=${tab1Alpha.data.group} nRows=${tab1Alpha.data.nRows}`);

    await goPage(page2, 'home');
    const emptyGid = await createGroup(page2, 'empty-web');
    await waitIn(page2, `window.PA.localRoot.statusOf(${JSON.stringify(emptyGid)}).status === 'needs_source'`,
      20000, '空组登记状态为 needs_source');
    const emptyState = await evalIn(page2, `window.PA.localRoot.statusOf(${JSON.stringify(emptyGid)})`);
    check(emptyState.registered === false, '空组不标记为已登记');
    await waitMcpContext(mcp2.client, (data) => data.context && data.context.group_id === emptyGid
      && data.binding === null, 15000, '空组自动解除绑定');
    const unbound = await callTool(mcp2.client, 'get_hot_ops', { topN: 2 });
    check(unbound.result.isError === true && unbound.data && unbound.data.error
      && unbound.data.error.code === 'web_group_unbound',
    '空组默认查询被拒绝并提示未绑定', unbound.text.slice(0, 300));
    const explicitBeta = await callOk(mcp2.client, 'get_hot_ops', { group: betaGid, topN: 2 }, '空组下显式 beta 查询');
    check(explicitBeta.data.group === betaGid && explicitBeta.data.nRows === 267,
      '空组下显式组查询仍可独立分析', `group=${explicitBeta.data.group} nRows=${explicitBeta.data.nRows}`);

    await clickGroupCard(page2, betaGid);
    await waitGroupActive(page2, 'beta-web', 15000);
    await verifyRootSwitch(page2, mcp2.client, nextRoot, frontend.base, betaGid, mcpClients);
    await callOk(client, 'get_web_context', {}, '第一标签页原有配对不受第二标签页切换影响');

    console.log(`[local-root-e2e] 通过 ${passed} 项真实浏览器 + 真实 stdio MCP 检查`);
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
    await removeTempRoot(nextRoot);
  }
}

main().then(() => process.exit(0)).catch((error) => {
  console.error(`[local-root-e2e] 失败：${error.message}`);
  if (error.stack) console.error(error.stack.split('\n').slice(0, 5).join('\n'));
  process.exit(1);
});

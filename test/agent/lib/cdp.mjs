/**
 * cdp.mjs — 极简 CDP 客户端 + 本机 Edge/Chrome 无头启动。
 * 复用 test/workload-analysis/accept-smoke.js 的方式：Node ≥22 内置 WebSocket。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export function resolveBrowser() {
  if (process.env.PAE_BROWSER) return process.env.PAE_BROWSER;
  const cands = [
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ];
  for (const p of cands) if (fs.existsSync(p)) return p;
  return cands[0];
}

function waitForPortFile(dir, ms) {
  const file = path.join(dir, 'DevToolsActivePort');
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      try {
        if (fs.existsSync(file)) {
          const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
          if (lines.length >= 2) return resolve({ port: Number(lines[0]), wsPath: lines[1] });
        }
      } catch (e) { /* keep polling */ }
      if (Date.now() - t0 > ms) return reject(new Error('Edge DevToolsActivePort 超时: ' + file));
      setTimeout(tick, 120);
    };
    tick();
  });
}

export async function launchBrowser(opts) {
  const o = opts || {};
  const exe = resolveBrowser();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'pae-agent-browser-'));
  const args = [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-background-networking',
    '--remote-debugging-port=0',
    '--user-data-dir=' + profile,
    'about:blank',
  ];
  const proc = spawn(exe, args, { stdio: 'ignore', windowsHide: true });
  const { port, wsPath } = await waitForPortFile(profile, o.timeoutMs || 20000);
  const wsUrl = 'ws://127.0.0.1:' + port + wsPath;
  const cdp = await connect(wsUrl);
  return {
    proc,
    cdp,
    profile,
    async close() {
      try { cdp.close(); } catch (e) { /* ignore */ }
      try { proc.kill(); } catch (e) { /* ignore */ }
      setTimeout(() => { try { fs.rmSync(profile, { recursive: true, force: true }); } catch (e) { /* ignore */ } }, 500);
    },
  };
}

async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  const pending = new Map();
  const listeners = [];
  let id = 0;
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = (e) => rej(new Error('ws 连接失败 ' + wsUrl));
  });
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id != null) {
      const p = pending.get(m.id);
      if (p) { pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); }
    } else if (m.method) {
      for (const l of listeners) { try { l(m); } catch (e) { /* ignore */ } }
    }
  };
  const api = {
    ws,
    send(method, params, sessionId) {
      return new Promise((resolve, reject) => {
        const mid = ++id;
        pending.set(mid, { resolve, reject });
        const msg = { id: mid, method, params: params || {} };
        if (sessionId) msg.sessionId = sessionId;
        ws.send(JSON.stringify(msg));
      });
    },
    on(fn) { listeners.push(fn); },
    close() { try { ws.close(); } catch (e) { /* ignore */ } },
  };

  // 为 about:blank 创建一个 target 并 attach
  const { targetId } = await api.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await api.send('Target.attachToTarget', { targetId, flatten: true });
  api.sessionId = sessionId;
  const raw = api.send.bind(api);
  api.rawSend = raw;
  api.send = (method, params) => raw(method, params, sessionId);
  return api;
}

export async function openTab(cdp, url) {
  const { targetId } = await cdp.rawSend('Target.createTarget', { url: url || 'about:blank' });
  const { sessionId } = await cdp.rawSend('Target.attachToTarget', { targetId, flatten: true });
  return {
    targetId,
    send: (method, params) => cdp.rawSend(method, params, sessionId),
  };
}

export async function closeTab(cdp, tab) {
  await cdp.rawSend('Target.closeTarget', { targetId: tab.targetId });
}

export async function evalJS(cdp, expr, awaitPromise) {
  const r = await cdp.send('Runtime.evaluate', {
    expression: expr,
    awaitPromise: !!awaitPromise,
    returnByValue: true,
    userGesture: true,
  });
  if (r.exceptionDetails) {
    const d = r.exceptionDetails;
    throw new Error('页面异常: ' + (d.exception ? (d.exception.description || d.exception.value) : d.text));
  }
  return r.result && r.result.value;
}

export async function waitFor(cdp, expr, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try { if (await evalJS(cdp, expr)) return true; } catch (e) { /* ignore */ }
    await new Promise((r) => setTimeout(r, 120));
  }
  return false;
}

export async function navigate(cdp, url, ms) {
  await cdp.send('Page.enable');
  await cdp.send('Page.navigate', { url });
  const ok = await waitFor(cdp, 'document.readyState === "complete"', ms || 15000);
  return ok;
}

/* 截取验收入口：打开页面 → 问一个问题 → 等回答 → 截图。 */
import fs from 'node:fs';
import path from 'node:path';
import { launchBrowser, navigate, evalJS, waitFor } from './lib/cdp.mjs';

const base = process.argv[2] || 'http://127.0.0.1:8791';
const out = path.join(import.meta.dirname, 'out', 'acceptance.png');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await launchBrowser({});
try {
  const cdp = browser.cdp;
  await navigate(cdp, base + '/?bundle=new', 25000);
  const ready = await waitFor(cdp, 'window.__bundleLoaded===true && !!window.__harness && !document.querySelector("#chatMount .pae-chat-form textarea").disabled', 30000);
  if (!ready) throw new Error('页面未就绪');
  await evalJS(cdp, '__harness.ask("当前最耗时的算子是谁？")');
  const t0 = Date.now();
  for (;;) {
    if (Date.now() - t0 > 90000) throw new Error('回答超时');
    const ui = await evalJS(cdp, '__harness.uiState()');
    if (!ui.busy && String(ui.lastClass).includes('md')) break;
    await sleep(200);
  }
  await sleep(600);
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(out, Buffer.from(shot.data, 'base64'));
  const ui = await evalJS(cdp, '__harness.uiState()');
  console.log('screenshot:', out);
  console.log('answer:', ui.lastText.slice(0, 200));
  console.log('calls:', JSON.stringify((await evalJS(cdp, '__harness.getCalls()')).map((c) => c.name)));
} finally {
  await browser.close();
}

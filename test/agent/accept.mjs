/**
 * accept.mjs — 本地浏览器验收入口（独立端口，供人工复核与截图）。
 *
 * 运行（仓库根）：node test/agent/accept.mjs [--port 8791] [--bundle new|old]
 * 打开 http://127.0.0.1:8791/?bundle=new 即可在真实浏览器里与助手对话。
 * 页面上方工具栏可切数据组/数据集/页面，并实时显示 Profiling 查询调用次数。
 * mock 网关的每个请求都记录在 test/agent/out/accept-gateway.log。
 */
import fs from 'node:fs';
import path from 'node:path';
import { startGateway } from './lib/mock-gateway.mjs';

const args = process.argv.slice(2);
const portArg = args.indexOf('--port');
const port = portArg >= 0 ? Number(args[portArg + 1]) : 8791;
const bundle = args.indexOf('--bundle') >= 0 ? args[args.indexOf('--bundle') + 1] : 'new';

const outDir = path.join(import.meta.dirname, 'out');
fs.mkdirSync(outDir, { recursive: true });
const logFile = path.join(outDir, 'accept-gateway.log');
fs.writeFileSync(logFile, '');

const log = [];
const gw = await startGateway({
  port,
  log,
  onRequest(req) {
    const line = JSON.stringify({
      seq: req.seq, stream: req.stream, nMessages: req.nMessages, totalChars: req.totalChars,
      tools: Array.from(req.tools), toolCallName: req.toolCallName, answeredFrom: req.answeredFrom,
      maxToolMessageChars: req.maxToolMessageChars,
    });
    fs.appendFileSync(logFile, line + '\n');
  },
});

console.log('PAE agent 验收入口已启动：');
console.log('  http://127.0.0.1:' + gw.port + '/?bundle=' + bundle);
console.log('  bundle: ' + bundle + '（old=基线旧版 / new=新版，可改 query 参数切换）');
console.log('  网关请求日志：' + logFile);
console.log('  关闭：Ctrl+C');

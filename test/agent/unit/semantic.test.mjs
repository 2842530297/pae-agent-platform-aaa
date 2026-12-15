/* 语义摘要单测：默认开启、阈值触发（长会话才调用）、频率与失败退避、可关闭、限额、失败降级。 */
import { group, ok, eq, summary } from '../lib/harness.mjs';
import { HistoryStore } from '../../../frontend/agent/src/history.js';
import { semanticSummarize, SEMANTIC_MAX_CHARS } from '../../../frontend/agent/src/semantic.js';

function memStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
  };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

function deferred() {
  let resolve, reject;
  const p = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { p, resolve, reject };
}

function longTurn(n) {
  return { userText: '问题 ' + n + ' ' + 'q'.repeat(200), assistantText: '回答 ' + n + ' ' + 'a'.repeat(200), facts: [] };
}

group('semanticSummarize：成功/失败/限额/超时');
{
  const okFetch = async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: '【语义摘要】保留约束：chunk 2 需要核对 durUs。' } }] }) });
  const r1 = await semanticSummarize({ fetchFn: okFetch, url: 'http://x/c', historyText: '对话...' });
  ok(r1.ok && r1.text.includes('durUs'), '成功路径返回语义摘要');
  const failFetch = async () => { throw new Error('network down'); };
  const r2 = await semanticSummarize({ fetchFn: failFetch, url: 'http://x/c', historyText: '对话...' });
  ok(!r2.ok && /network down/.test(r2.error), '网络失败返回 ok:false（可降级）');
  const hugeFetch = async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: 'x'.repeat(SEMANTIC_MAX_CHARS + 5000) } }] }) });
  const r3 = await semanticSummarize({ fetchFn: hugeFetch, url: 'http://x/c', historyText: 'd' });
  ok(r3.ok && r3.text.length <= SEMANTIC_MAX_CHARS, '语义摘要单独限额', r3.text.length);
  const timeoutFetch = async (url, init) => {
    // 模拟真实 fetch：遵守 AbortSignal（AbortSignal.timeout 10ms 触发）
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('late answer')), 200);
      if (init && init.signal) {
        init.signal.addEventListener('abort', () => { clearTimeout(t); reject(new Error('aborted by timeout')); });
      }
    });
    return { ok: true, json: async () => ({ choices: [{ message: { content: 'late' } }] }) };
  };
  const r4 = await semanticSummarize({ fetchFn: timeoutFetch, url: 'http://x/c', historyText: 'd', timeoutMs: 10 });
  ok(!r4.ok, '超时（AbortSignal.timeout）返回失败可降级', r4.error);
}

group('阈值触发：短会话不调用，长会话才调用且不每轮调用');
{
  const calls = [];
  const storage = memStorage();
  const h = new HistoryStore({
    storage, sid: 's', groupId: 'g', datasetTag: 'd',
    semantic: async (t) => { calls.push(t.length); return '【语义摘要 mock】' + calls.length; },
  });
  h.restore();
  for (let i = 1; i <= 5; i++) h.appendTurn(longTurn(i));
  await tick();
  eq(calls.length, 0, '前 5 轮不触发语义摘要（短会话阈值）');
  h.appendTurn(longTurn(6));
  await tick();
  ok(calls.length >= 1, '第 6 轮触发一次语义摘要', calls);
  const c1 = calls.length;
  h.appendTurn(longTurn(7));
  h.appendTurn(longTurn(8));
  await tick();
  eq(calls.length, c1, '第 7-8 轮不触发（频率限制，避免每轮模型调用）');
  h.appendTurn(longTurn(9));
  await tick();
  ok(calls.length >= c1 + 1, '第 9 轮再次触发（every=3）', calls);
  const input = await h.inputForAsk('继续');
  const text = input.messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n');
  ok(text.includes('【滚动语义摘要】'), '语义摘要进入输入（与结构化摘要共存）');
  ok(text.includes('【结构化事实（来源与单位）】'), '结构化事实块仍保留');
}

group('失败退避：失败后不立即重试，退避期后再试，确定性摘要兜底');
{
  const calls = [];
  const h = new HistoryStore({
    storage: memStorage(), sid: 's', groupId: 'g', datasetTag: 'd',
    semantic: async () => { calls.push(1); throw new Error('quota'); },
  });
  h.restore();
  for (let i = 1; i <= 6; i++) h.appendTurn(longTurn(i));
  await tick();
  eq(calls.length, 1, '第 6 轮失败一次');
  for (let i = 7; i <= 11; i++) { h.appendTurn(longTurn(i)); await tick(); }
  eq(calls.length, 1, '失败后退避 6 轮不重试（不反复打模型）');
  for (let i = 12; i <= 13; i++) { h.appendTurn(longTurn(i)); await tick(); }
  ok(calls.length >= 2, '退避期过后重试', calls);
  const input = await h.inputForAsk('继续');
  const text = input.messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n');
  ok(!text.includes('【滚动语义摘要】'), '语义失败时无语义块（确定性摘要兜底）');
  ok(input.summaryFailed === false, '语义失败不算摘要损坏');
}

group('可关闭：semantic 未注入则永不调用');
{
  const h = new HistoryStore({ storage: memStorage(), sid: 's', groupId: 'g', datasetTag: 'd' });
  h.restore();
  for (let i = 1; i <= 8; i++) h.appendTurn(longTurn(i));
  await tick();
  eq(h.semanticDue(), false, '无 semantic 注入时 due=false（默认关闭路径由 main 决定，store 不调用）');
}

group('并发与代际校验：同组仅一个并发；切组/换数据/关闭丢弃 in-flight');
{
  // 1) 并发：in-flight 期间不重复触发
  const d1 = deferred();
  let calls1 = 0;
  const h1 = new HistoryStore({ storage: memStorage(), sid: 's', groupId: 'gA', datasetTag: 'dA', semantic: () => { calls1 += 1; return d1.p; } });
  h1.restore();
  for (let i = 1; i <= 6; i++) h1.appendTurn(longTurn(i));
  await tick();
  eq(calls1, 1, '第 6 轮触发一次');
  h1.appendTurn(longTurn(7));
  h1.appendTurn(longTurn(8));
  await tick();
  eq(calls1, 1, 'in-flight 期间不重复触发（同组仅一个并发摘要）');

  // 2) 切组：resolve 的旧摘要不得进入新组
  h1.switchTo({ sid: 's', groupId: 'gB', datasetTag: 'dB' });
  d1.resolve('【语义摘要 mock】stale-A');
  await tick();
  ok(h1.semanticDropped >= 1, '切组后旧 in-flight 摘要被丢弃并计数');
  const inB = await h1.inputForAsk('继续');
  ok(!inB.summary.includes('stale-A'), 'B 组输入不含 A 组 in-flight 摘要');

  // 3) 同组换数据：丢弃 in-flight 且清空旧摘要
  const d2 = deferred();
  let calls2 = 0;
  const h2 = new HistoryStore({ storage: memStorage(), sid: 's', groupId: 'gA', datasetTag: 'dA', semantic: () => { calls2 += 1; return d2.p; } });
  h2.restore();
  for (let i = 1; i <= 6; i++) h2.appendTurn(longTurn(i));
  await tick();
  h2.switchTo({ sid: 's', groupId: 'gA', datasetTag: 'dA2' });
  d2.resolve('stale2');
  await tick();
  ok(h2.semanticDropped >= 1 && h2.semanticSummary === '', '同组换数据丢弃 in-flight 并清空旧摘要');

  // 4) 关闭：丢弃 in-flight 且不再使用
  const d3 = deferred();
  const h3 = new HistoryStore({ storage: memStorage(), sid: 's', groupId: 'gA', datasetTag: 'dA', semantic: () => d3.p });
  h3.restore();
  for (let i = 1; i <= 6; i++) h3.appendTurn(longTurn(i));
  await tick();
  h3.setSemantic(null);
  d3.resolve('stale3');
  await tick();
  ok(h3.semanticDropped >= 1 && h3.semanticSummary === '', '关闭后丢弃 in-flight 且清空历史语义摘要');
}

group('有界等待与提交信号：不阻塞普通问题，提交后进入下一轮');
{
  const d4 = deferred();
  const h4 = new HistoryStore({ storage: memStorage(), sid: 's', groupId: 'gA', datasetTag: 'dA', semantic: () => d4.p });
  h4.restore();
  for (let i = 1; i <= 6; i++) h4.appendTurn(longTurn(i));
  await tick(); // in-flight 挂起
  const t0 = Date.now();
  const inp1 = await h4.inputForAsk('继续', { waitMs: 30 });
  const waited = Date.now() - t0;
  ok(waited < 1000, '有界等待（30ms 界）不阻塞普通问题', waited);
  d4.resolve('【语义摘要 mock】done');
  await tick();
  const inp2 = await h4.inputForAsk('继续');
  ok(inp2.summary.includes('【语义摘要 mock】done'), '提交完成后下一轮使用新语义摘要');
}

group('提交信号：仅有效提交触发 onSemanticCommit，丢弃不触发');
{
  const d5 = deferred();
  let commitInfo = null;
  let dropInfo = null;
  const h5 = new HistoryStore({
    storage: memStorage(), sid: 's', groupId: 'gA', datasetTag: 'dA',
    semantic: () => d5.p,
    onSemanticCommit: (info) => { commitInfo = info; },
  });
  h5.restore();
  for (let i = 1; i <= 6; i++) h5.appendTurn(longTurn(i));
  await tick();
  h5.setSemantic(null); // 关闭 → in-flight 作废
  d5.resolve('should-not-commit');
  await tick();
  ok(commitInfo === null, '被丢弃的摘要不触发提交信号');
  ok(h5.semanticDropped >= 1, '丢弃计数 +1');

  const d6 = deferred();
  const h6 = new HistoryStore({
    storage: memStorage(), sid: 's', groupId: 'gA', datasetTag: 'dA',
    semantic: () => d6.p,
    onSemanticCommit: (info) => { commitInfo = info; },
  });
  h6.restore();
  for (let i = 1; i <= 6; i++) h6.appendTurn(longTurn(i));
  await tick();
  d6.resolve('【语义摘要 mock】ok');
  await tick();
  ok(commitInfo && commitInfo.turn === 6 && commitInfo.chars > 0, '有效提交触发 onSemanticCommit（含启动轮次）', commitInfo);
}

summary('semantic.test');

/* 历史单测：持久化恢复、按组隔离、同组换数据防旧值、损坏降级、预算、restore 失效、单轮上限。 */
import { group, ok, eq, summary } from '../lib/harness.mjs';
import { HistoryStore } from '../../../frontend/agent/src/history.js';

function memStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    _dump: () => Object.fromEntries(m),
  };
}

group('持久化：同 sid/组恢复对话与摘要');
{
  const storage = memStorage();
  const h = new HistoryStore({ storage, sid: 'sid1', groupId: 'g1', datasetTag: 'dsA' });
  h.restore();
  h.appendTurn({ userText: 'uniq_op 的耗时是多少', assistantText: 'uniq_op 耗时 4321us', facts: [{ key: 'op:uniq_op', text: '算子 uniq_op = 4321us' }] });
  h.appendTurn({ userText: '第二个问题', assistantText: '第二个回答' });

  const h2 = new HistoryStore({ storage, sid: 'sid1', groupId: 'g1', datasetTag: 'dsA' });
  h2.restore();
  const input = await h2.inputForAsk('第三个问题');
  ok(input.messages.some((m) => JSON.stringify(m).includes('uniq_op')), '重载后历史恢复，包含第一轮算子事实');
  const texts = input.messages.map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n');
  ok(texts.includes('第三个问题'), '本轮问题在输入末尾');
  ok(texts.includes('uniq_op 耗时 4321us'), '近期完整轮次按原文携带');
}

group('切组隔离：不同组互不可见');
{
  const storage = memStorage();
  const a = new HistoryStore({ storage, sid: 'sid1', groupId: 'gA', datasetTag: 'dsA' });
  a.restore();
  a.appendTurn({ userText: 'A 组的问题', assistantText: 'A 组的回答 alpha_op=111us', facts: [{ key: 'op:alpha_op', text: '算子 alpha_op = 111us' }] });

  const b = new HistoryStore({ storage, sid: 'sid1', groupId: 'gA', datasetTag: 'dsA' });
  b.restore();
  b.switchTo({ sid: 'sid1', groupId: 'gB', datasetTag: 'dsB' });
  const inputB = await b.inputForAsk('B 组问题');
  const textB = inputB.messages.map((m) => JSON.stringify(m)).join('\n');
  ok(!textB.includes('alpha_op') && !textB.includes('A 组的回答'), '切到 B 组后输入不含 A 组内容');

  b.switchTo({ sid: 'sid1', groupId: 'gA', datasetTag: 'dsA' });
  const inputA = await b.inputForAsk('继续问 A');
  ok(inputA.messages.map((m) => JSON.stringify(m)).join('\n').includes('alpha_op'), '切回 A 组恢复 A 组上下文');
}

group('同组换数据：旧数字从消息与摘要中移除');
{
  const storage = memStorage();
  const h = new HistoryStore({ storage, sid: 'sid1', groupId: 'g1', datasetTag: 'dsOld' });
  h.restore();
  h.appendTurn({ userText: '旧数据 alpha_op 多慢', assistantText: 'alpha_op = 111us', facts: [{ key: 'op:alpha_op', text: '算子 alpha_op = 111us' }] });

  h.switchTo({ sid: 'sid1', groupId: 'g1', datasetTag: 'dsNew' });
  const input = await h.inputForAsk('新数据里 beta_op 多慢');
  const text = input.messages.map((m) => JSON.stringify(m)).join('\n');
  ok(!text.includes('111us'), '换数据后旧数值不再进入模型输入');
  ok(text.includes('旧数据 alpha_op 多慢'), '用户问题本身保留（上下文意图）');
  ok(/数据.*(更换|更新)/.test(input.summary) || input.summary.includes('旧'), '摘要提示数据已更换');
}

group('摘要损坏/存储异常：降级不崩溃');
{
  const storage = memStorage();
  const probe = new HistoryStore({ storage, sid: 's', groupId: 'g', datasetTag: 'd' });
  probe.restore();
  probe.appendTurn({ userText: 'u', assistantText: 'a' });
  storage.setItem(probe.fbKey, '{not json');
  storage.setItem(probe.evKey, 'broken');
  const h = new HistoryStore({ storage, sid: 's', groupId: 'g', datasetTag: 'd' });
  let threw = false;
  try { h.restore(); } catch (e) { threw = true; }
  ok(!threw, '损坏的持久化数据不会抛异常');
  ok(h.summaryFailed === true, '标记 summaryFailed 以便提示降级');
  const input = await h.inputForAsk('还能继续问');
  ok(input.messages.length >= 1 && input.messages[input.messages.length - 1].role === 'user', '降级后仍能正常构造输入');

  const badStorage = {
    getItem: () => null,
    setItem: () => { throw new Error('QuotaExceededError'); },
    removeItem: () => {},
  };
  const h2 = new HistoryStore({ storage: badStorage, sid: 's2', groupId: 'g', datasetTag: 'd' });
  h2.restore();
  let threw2 = false;
  try { h2.appendTurn({ userText: 'u', assistantText: 'a' }); } catch (e) { threw2 = true; }
  ok(!threw2, '存储写入失败（配额）不阻断对话');
  ok(h2.storageFailed === true, '标记 storageFailed');
}

group('预算：近期轮次受历史预算限制且至少保留最近一轮');
{
  const storage = memStorage();
  const h = new HistoryStore({ storage, sid: 's', groupId: 'g', datasetTag: 'd' });
  h.restore();
  for (let i = 0; i < 12; i++) {
    h.appendTurn({ userText: '问题 ' + i + ' ' + 'q'.repeat(2000), assistantText: '回答 ' + i + ' ' + 'a'.repeat(2000) });
  }
  const input = await h.inputForAsk('最新问题');
  const recent = h.recentTurns();
  ok(recent.length >= 2, '至少保留最近一轮问答', recent.length);
  ok(input.chars < 48 * 1024, '输入总字符受预算控制', input.chars);
  ok(input.summary.length > 0, '压缩后仍有摘要块');
}

group('restore/切回时换数据：旧事件一并失效（不只 switchTo 同组分支）');
{
  const storage = memStorage();
  const h = new HistoryStore({ storage, sid: 's1', groupId: 'g1', datasetTag: 'dsOld' });
  h.restore();
  h.appendTurn({ userText: 'alpha_op 多慢', assistantText: 'alpha_op = 111us', facts: [{ key: 'op:alpha_op', text: '算子 alpha_op = 111us' }] });
  // 模拟刷新页面：同一组但数据集已是 dsNew（持久化的旧 tag 仍在）
  const h2 = new HistoryStore({ storage, sid: 's1', groupId: 'g1', datasetTag: 'dsNew' });
  h2.restore();
  const input = await h2.inputForAsk('alpha_op 多慢');
  const text = input.messages.map((m) => JSON.stringify(m)).join('\n');
  ok(!text.includes('111us'), 'restore 发现持久化数据集已换 → 旧数值从消息中移除');
  ok(h2.facts.dataInvalidated === true, 'restore 后标记 dataInvalidated');
}

group('切回旧组：该组持久化事件属旧数据集 → 切回即失效');
{
  const storage = memStorage();
  const a = new HistoryStore({ storage, sid: 's1', groupId: 'gA', datasetTag: 'dsOld' });
  a.restore();
  a.appendTurn({ userText: 'alpha_op 多慢', assistantText: 'alpha_op = 111us', facts: [{ key: 'op:alpha_op', text: '算子 alpha_op = 111us' }] });
  // 先去 gB，再切回 gA（当前 tag=dsNew，但 gA 持久化的是 dsOld）
  const b = new HistoryStore({ storage, sid: 's1', groupId: 'gB', datasetTag: 'dsB' });
  b.restore();
  b.switchTo({ sid: 's1', groupId: 'gA', datasetTag: 'dsNew' });
  const text = (await b.inputForAsk('alpha_op 多慢')).messages.map((m) => JSON.stringify(m)).join('\n');
  ok(!text.includes('111us'), '切回旧组时按当前数据集 tag 失效旧事件');
}

group('数据集指纹含 Host/调度来源：host/log/plot/stats 变化也失效');
{
  const storage = memStorage();
  const h = new HistoryStore({ storage, sid: 's', groupId: 'g', datasetTag: 'prof:dsA|host:traceA|log:a.log' });
  h.restore();
  h.appendTurn({ userText: 'host 线程耗时', assistantText: '线程 A = 12ms', facts: [{ key: '指标:dur', text: '指标 dur = 12ms' }] });
  h.switchTo({ sid: 's', groupId: 'g', datasetTag: 'prof:dsA|host:traceB|log:a.log' });
  const text = (await h.inputForAsk('host 线程耗时')).messages.map((m) => JSON.stringify(m)).join('\n');
  ok(!text.includes('12ms'), 'Host 来源变化（同 Profiling）也清旧值');
}

group('单轮特长输入/响应：设上限并有截断标记，总输入仍受预算');
{
  const storage = memStorage();
  const h = new HistoryStore({ storage, sid: 's', groupId: 'g', datasetTag: 'd' });
  h.restore();
  const huge = 'x'.repeat(60000);
  h.appendTurn({ userText: huge, assistantText: 'a'.repeat(60000), facts: [{ key: 'op:big', text: '算子 big = 1us' }] });
  const input = await h.inputForAsk('之后的问题');
  const total = input.messages.reduce((n, m) => n + (typeof m.content === 'string' ? m.content.length : 0), 0);
  ok(total <= 48 * 1024, '单轮超长后总输入仍受整体预算', total);
  const texts = input.messages.map((m) => (typeof m.content === 'string' ? m.content : '')).join('\n');
  ok(texts.includes('截断') || texts.includes('省略'), '超长文本带截断标记');
  ok(texts.includes('之后的问题'), '本轮问题仍在');
}

summary('history.test');

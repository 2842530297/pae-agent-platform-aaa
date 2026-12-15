/* 增量有界滚动摘要（红→绿）：第二次摘要输入不得重发已摘要轮次的全文；
 * 前次摘要 + 已退出近期窗口且未摘要的轮次；水位只在成功提交后推进；失败保留待办；有界。 */
import { group, ok, eq, summary } from '../../../test/agent/lib/harness.mjs';
import { HistoryStore } from '../src/history.js';

function memStorage() {
  const m = new Map();
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
  };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

function turn(n, q, a) {
  return {
    userText: q || ('第' + n + '问 ' + 'u'.repeat(1900)),
    assistantText: a || ('第' + n + '答 ' + 'a'.repeat(1900)),
    facts: [],
  };
}
function mkStore(semantic, storage) {
  return new HistoryStore({ storage: storage || memStorage(), sid: 's', groupId: 'gA', datasetTag: 'dA', semantic });
}

group('增量：第二次摘要只带「前次摘要 + 新退出窗口的轮次」，不重发已摘要全文');
{
  const inputs = [];
  let current = '【前次摘要】约束: 验收标记 UNIQ-X1。';
  const h = mkStore(async (text) => {
    inputs.push(text);
    current = '【摘要' + inputs.length + '】约束: UNIQ-X1 保留；' + text.split('\n').slice(0, 3).join(' ').slice(0, 120);
    return current;
  });
  h.restore();
  // 6 轮触发第一次摘要
  for (let i = 1; i <= 6; i++) h.appendTurn(turn(i));
  await tick();
  eq(inputs.length, 1, '第 6 轮触发第一次摘要');
  ok(inputs[0].includes('第1问'), '第一次摘要输入包含第 1 轮（尚未摘要）');
  const input1 = inputs[0];
  const fullA1 = turn(1).assistantText; // 第 1 轮完整回答（300 字符）
  const fullQ1 = turn(1).userText;
  // 第 7-8 轮仍在近期窗口（不触发）；第 9 轮触发第二次
  for (let i = 7; i <= 9; i++) h.appendTurn(turn(i));
  await tick();
  eq(inputs.length, 2, '第 9 轮触发第二次摘要');
  const input2 = inputs[1];
  ok(input2.includes('【前次滚动摘要】'), '第二次摘要输入包含前次摘要（旧约束可追溯）');
  ok(input2.includes('UNIQ-X1'), '前次摘要里的唯一约束进入第二次摘要输入');
  ok(!input2.includes(fullA1), '不重发第 1 轮回答全文（增量）');
  ok(!input2.includes(fullQ1), '不重发第 1 轮问题全文（增量）');
  ok(input2.length < input1.length + 3000, '第二次摘要输入有界（约=前次摘要+新轮次）', { l1: input1.length, l2: input2.length });
}

group('水位：只在成功提交后推进；失败保留待办并重试同一批');
{
  let failOnce = true;
  const inputs = [];
  const h = mkStore(async (text) => {
    inputs.push(text);
    if (failOnce) { failOnce = false; throw new Error('model down'); }
    return '【摘要ok】';
  });
  h.restore();
  for (let i = 1; i <= 6; i++) h.appendTurn(turn(i));
  await tick();
  eq(inputs.length, 1, '第一次尝试失败');
  for (let i = 7; i <= 11; i++) { h.appendTurn(turn(i)); await tick(); }
  eq(inputs.length, 1, '失败后退避 6 轮不重试');
  for (let i = 12; i <= 13; i++) { h.appendTurn(turn(i)); await tick(); }
  ok(inputs.length >= 2, '退避后重试同一批待办');
  ok(inputs[inputs.length - 1].includes('第1问'), '待办未被丢弃：第 1 轮仍在输入（水位未推进）');
}

group('有界：单批待办超限时按最旧优先截取，水位停在已含轮次');
{
  const inputs = [];
  const h = mkStore(async (text) => { inputs.push(text); return '【摘要ok】'; });
  h.restore();
  // 大量轮次都退出近期窗口 → 待办超限
  for (let i = 1; i <= 30; i++) h.appendTurn(turn(i, 'q'.repeat(1200), 'a'.repeat(1200)));
  await tick();
  ok(inputs.length >= 1, '触发摘要');
  const input = inputs[0];
  ok(input.length <= 20000, '摘要输入有界', input.length);
  // 水位已推进：下一轮触发时不再包含最旧的已摘要轮次
  const before = inputs.length;
  for (let i = 31; i <= 34; i++) h.appendTurn(turn(i, 'q'.repeat(1200), 'a'.repeat(1200)));
  await tick();
  ok(inputs.length >= before + 1, '再次触发');
  const input2 = inputs[inputs.length - 1];
  ok(input2.includes('【摘要ok】'), '前次摘要进入输入');
  ok(input2.length <= 20000, '再次有界', input2.length);
}

group('换数据/关闭：水位与旧摘要一起作废，重新增量');
{
  const d = {};
  const h = mkStore(async () => '【摘要ok】');
  h.restore();
  for (let i = 1; i <= 6; i++) h.appendTurn(turn(i));
  await tick();
  const w1 = h.semanticWatermark;
  ok(w1 >= 1, '首次提交推进水位', w1);
  h.switchTo({ sid: 's', groupId: 'gA', datasetTag: 'dA2' });
  ok(h.semanticWatermark === 0 && h.semanticSummary === '', '同组换数据后水位与旧摘要归零');
  const h2 = mkStore(async () => '【摘要ok】');
  h2.restore();
  for (let i = 1; i <= 6; i++) h2.appendTurn(turn(i));
  await tick();
  h2.setSemantic(null);
  ok(h2.semanticWatermark === 0 && h2.semanticSummary === '', '关闭后水位与旧摘要归零');
}

group('整轮原子水位：用户/助手之间断预算不漏助手，单轮特别长也有界推进');
{
  // 场景：t1 整轮 ~8001 字符装进预算；t2 用户 2000 + 助手 2000 会把总长顶过 12000。
  // 旧实现会“放进用户、助手跨界”后把整轮标已摘要；新实现必须整轮原子推进。
  const inputs = [];
  const h = mkStore(async (text) => { inputs.push(text); return '【摘要ok】'; });
  h.restore();
  const t1 = { userText: '第1问 ' + 'u'.repeat(4000), assistantText: '第1答 ' + 'a'.repeat(4000), facts: [] };
  const t2u = '第2问 ' + 'u'.repeat(2000);
  const t2a = '第2答 ' + 'a'.repeat(2000);
  h.appendTurn(t1);
  h.appendTurn({ userText: t2u, assistantText: t2a, facts: [] });
  for (let i = 3; i <= 6; i++) h.appendTurn(turn(i, 'q'.repeat(100), 'a'.repeat(100)));
  await tick();
  eq(inputs.length, 1, '第 6 轮触发摘要');
  ok(!inputs[0].includes(t2a), '预算在 t2 用户/助手之间断开的场景：t2 助手文本不进入第一次摘要输入');
  ok(!inputs[0].includes(t2u), 't2 用户文本也不进入第一次摘要输入（整轮原子，不做半个轮）');
  eq(h.semanticWatermark, 1, '水位只推进到整轮覆盖的 t1', h.semanticWatermark);
  // 下一批：t2 整轮必须完整保留（用户+助手都不丢）
  for (let i = 7; i <= 9; i++) h.appendTurn(turn(i, 'q'.repeat(100), 'a'.repeat(100)));
  await tick();
  ok(inputs.length >= 2, '再次触发摘要');
  const input2 = inputs[inputs.length - 1];
  ok(input2.includes(t2u) && input2.includes(t2a), 't2 整轮（用户+助手）在下一批完整保留');
  ok(!input2.includes('第1答'), '已摘要的 t1 不再重发');

  // 单轮特别长：整轮单独纳入并推进（有界 = cap + 一轮上限），不卡死后续轮次
  const inputs3 = [];
  const h3 = mkStore(async (text) => { inputs3.push(text); return '【摘要ok】'; });
  h3.restore();
  h3.appendTurn({ userText: 'u'.repeat(7000), assistantText: 'a'.repeat(7000), facts: [] });
  for (let i = 2; i <= 6; i++) h3.appendTurn(turn(i, 'q'.repeat(100), 'a'.repeat(100)));
  await tick();
  ok(inputs3.length >= 1, '超长单轮场景触发摘要');
  ok(inputs3[0].length <= 12000 + 14000 + 2000, '输入有界（cap+一轮上限+前缀）', inputs3[0].length);
  eq(h3.semanticWatermark, 1, '超长单轮整轮覆盖后水位推进到 t1', h3.semanticWatermark);
}

summary('semantic-incremental.test');

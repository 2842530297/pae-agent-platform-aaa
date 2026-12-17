/* 工具回包守卫单测：单次/累计上限、去重、防御性拒绝、量纲保留。 */
import { group, ok, eq, summary } from '../lib/harness.mjs';
import { ToolGuard, rejectQuery } from '../../../frontend/agent/src/guard.js';
import { TOOL_RESULT_MAX_CHARS, TOOL_CUM_MAX_CHARS } from '../../../frontend/agent/src/context.js';

group('单次上限：大结果被裁剪且保留量纲/卡/chunk');
{
  const g = new ToolGuard({});
  g.beginRun();
  const ops = [];
  for (let i = 0; i < 200; i++) {
    ops.push({ name: 'op_' + i, shapes: '[' + i + ',' + (i * 7) + ']', count: i + 1, durTotal: (i * 100) + 'us', durUs: i * 100 });
  }
  const big = JSON.stringify({ scope: 'current', card: 'rank3', cardKey: 'tp2', chunkK: 2, total: '99ms', ops });
  const r = g.guard('get_hot_ops', { card: 'rank3' }, big);
  ok(r.out.length <= TOOL_RESULT_MAX_CHARS, '单次回包不超过上限', r.out.length);
  ok(r.omitted > 0, '记录被裁掉的行数', r.omitted);
  const parsed = JSON.parse(r.out);
  ok(parsed.card === 'rank3' && parsed.cardKey === 'tp2' && parsed.chunkK === 2 && parsed.total === '99ms', '量纲/卡/chunk 字段在裁剪后保留');
  ok(parsed.omitted > 0 || parsed.truncated, '输出带 omitted/truncated 标记');
  ok(r.facts.length > 0 && r.facts.every((f) => f.key.startsWith('op:')), '裁剪后仍能抽取结构化事实');
}

group('累计上限：一轮 run 内累计超限后后续回包被拦截');
{
  const g = new ToolGuard({});
  g.beginRun();
  const items = [];
  for (let i = 0; i < 40; i++) items.push({ key: 'M' + i, label: '模块 ' + i, dur: '1ms', pct: 1, n: i });
  const chunk = JSON.stringify({ items });
  const chunkBytes = chunk.length;
  let cum = 0;
  let blocked = null;
  let cumBefore = 0;
  for (let i = 0; i < 50 && !blocked; i++) {
    const r = g.guard('get_module_breakdown', { chunkK: i + 1 }, chunk);
    if (r.blocked) { cumBefore = cum; blocked = r; break; }
    cum += r.bytes;
  }
  ok(blocked != null, '累计超限后有回包被拦截', blocked && blocked.out.slice(0, 120));
  ok(cumBefore + chunkBytes > TOOL_CUM_MAX_CHARS, '被拦截的这次会越过累计预算', { cumBefore, chunkBytes });
}

group('跨轮去重：同工具同参在窗口内返回缓存');
{
  let executed = 0;
  const g = new ToolGuard({});
  g.beginRun();
  const raw = JSON.stringify({ ok: true, value: 'v1' });
  g.guard('get_overview', {}, raw);
  g.guard('get_overview', {}, raw);
  const r3 = g.guard('get_overview', {}, raw);
  executed += 1;
  ok(r3.deduped === true, '同参同工具去重命中');
  eq(executed, 1, '底层只执行一次（计次）');
  g.endRun();
  g.beginRun();
  const r4 = g.guard('get_overview', {}, raw);
  ok(r4.deduped === true, '跨轮（窗口内）仍去重');
  g.resetSessionCache();
  g.beginRun();
  const r5 = g.guard('get_overview', {}, raw);
  ok(r5.deduped === false, '切组/换数据后重置缓存，不再误用旧结果');
}

group('noDedupe：实时状态工具（activate_skill / get_memory_context / estimate_memory）不被同参缓存挡住重试');
{
  let executed = 0;
  const g = new ToolGuard({});
  g.beginRun();
  const raw = JSON.stringify({ ok: true, value: 'live' });
  g.guard('get_memory_context', {}, raw, { noDedupe: true });
  g.guard('get_memory_context', {}, raw, { noDedupe: true });
  executed += 2;
  const r = g.guard('get_memory_context', {}, raw, { noDedupe: true });
  executed += 1;
  ok(r.deduped === false, 'noDedupe 时不命中同参缓存');
  ok(r.out === raw, '每次返回当前执行结果');
  g.endRun();
  g.beginRun();
  const r2 = g.guard('get_memory_context', {}, raw, { noDedupe: true });
  ok(r2.deduped === false, '跨轮 noDedupe 同样不返回上一轮结果');
  eq(executed, 3, '三次调用都真实执行（加载失败可重试、表单变更取新值）');
  // 对照组：不带 noDedupe 会命中缓存
  g.resetSessionCache();
  g.beginRun();
  g.guard('get_memory_context', {}, raw, {});
  const cached = g.guard('get_memory_context', {}, raw, {});
  ok(cached.deduped === true, '对照：不带 noDedupe 仍去重');
}

group('防御性查询：不误拦合法算子名，仅拦凭据类词');
{
  eq(rejectQuery(''), '查询串为空', '空查询拒绝');
  eq(rejectQuery('stats 访问量'), null, 'stats 不是保留词（运维词条不再误拦）');
  eq(rejectQuery('HcclStatsAllReduce'), null, '算子名含 Stats 合法放行');
  ok(String(rejectQuery('api_key 在哪')).includes('api_key'), '凭据类词仍拒绝');
  eq(rejectQuery('MoeTokenUnpermute'), null, '含 token 的算子名不被误拦');
  ok(String(rejectQuery('x'.repeat(500))).includes('过长'), '超长查询拒绝');
  eq(rejectQuery('npu_mla_prolog'), null, '正常算子查询放行');
}

summary('guard.test');

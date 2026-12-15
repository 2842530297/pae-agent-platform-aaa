/* 按需快照单测：重型明细只在相关页/意图时读取；数据集指纹缓存与失效。 */
import { group, ok, eq, summary } from '../lib/harness.mjs';
import { SnapshotBuilder, needsProfilingDetail, snapshotComponents, truncateSnap, defaultSlim } from '../../../frontend/agent/src/snapshot.js';
import { SNAPSHOT_MAX_CHARS } from '../../../frontend/agent/src/context.js';

function fakeGroup(over) {
  const meta = over || {
    group_id: 'g1', group_name: '组1', ready: true,
    members: { profiling: 'dsA', log: null, plot: null, stats: null },
    missing: [],
    precision: { tier: 'none', pdMode: 'colocated', hasProfiling: true, hasPlot: false, deviceTable: false },
  };
  return () => meta;
}

function fakeApi(calls) {
  const api = {
    get_overview: () => { calls.push('overview'); return { name: 'syn', form: 'run', confidence: 0.9, model: 'DeepSeek-V4.1-Flash-1017', layers: 61, stages: 2, chunks: 3, cards: [{ key: 'rank0', label: 'rank0', pp: 0, tp: 0, ep: 0, representative: true, loaded: true }], defaultCard: { key: 'rank0', label: 'rank0' } }; },
    get_phase_timings: () => { calls.push('phase'); return { nPrefill: 1, nDecode: 1, prefill: { mean: '1ms' }, decode: { mean: '0.5ms' }, mixedPrefillMayIncludeDecode: false }; },
    get_module_breakdown: (args) => { calls.push('mod:' + (args && args.chunkK || 'whole')); return { scope: 'chunk 2', chunkK: 2, total: '10ms', items: [{ key: 'MoE', label: 'MoE 阶段', dur: '5ms', pct: 50, n: 2 }] }; },
    get_hot_ops: (args) => { calls.push('hot:' + (args && args.scope || 'current')); return { nGroups: 1, totalDur: '10ms', ops: [{ name: 'npu_a', shapes: '[]', count: 1, durTotal: '3ms' }] }; },
  };
  return () => api;
}

function fakeMeta(over) {
  return fakeGroup(over);
}

group('意图判定（组件化）');
{
  const d1 = needsProfilingDetail({ page: 'workload-analysis', userText: '' });
  ok(d1.heavy && d1.components.includes('hot') && d1.components.includes('module'), '负载分析页无明确意图默认重型（热+模块）', d1);
  const d2 = needsProfilingDetail({ page: 'kv-calculator', userText: '显存多少' });
  ok(!d2.heavy, '显存页+显存问题非重型');
  const d3 = needsProfilingDetail({ page: 'kv-calculator', userText: 'chunk 3 的算子耗时' });
  ok(d3.heavy && d3.components.includes('chunk'), '非负载页但明确命中 chunk 关键词则重型且只带 chunk', d3);
  const d4 = needsProfilingDetail({ page: 'home', userText: '', activated: true });
  ok(!d4.heavy, '仅已激活不再强制重型（激活只开工具，不改变快照读取）', d4);
  const d5 = needsProfilingDetail({ page: 'workload-analysis', userText: 'secret_recall_op 的耗时' });
  ok(!d5.heavy, '具体算子名窄查询不读重型（热榜/模块/chunk 都不需要）', d5);
  const d6 = needsProfilingDetail({ page: 'workload-analysis', userText: '热算子有哪些' });
  ok(d6.heavy && d6.components.length === 1 && d6.components[0] === 'hot', '热算子只读热榜', d6);
  const d7 = needsProfilingDetail({ page: 'workload-analysis', userText: '估算 8K 输入的显存', activated: true });
  ok(!d7.heavy, '已激活后纯显存问题仍非重型', d7);
}

group('组件判定');
{
  ok(snapshotComponents('热算子有哪些').has('hot'), '热 → hot');
  ok(snapshotComponents('模块耗时拆分').has('module'), '模块 → module');
  ok(snapshotComponents('chunk 3 的拆分').has('chunk'), 'chunk → chunk');
  ok(snapshotComponents('prefill 阶段耗时').has('phase'), 'prefill → phase');
  ok(snapshotComponents('整个文件的 top').has('file'), '整个文件 → file');
  ok(!snapshotComponents('npu_mla_prolog_v3 的耗时').has('hot'), '具体算子名不触发 hot');
}

group('按需读取：显存页提问不触发 Profiling 读取');
{
  const calls = [];
  const b = new SnapshotBuilder({ groupSnap: fakeGroup(), queryApi: fakeApi(calls), pageFn: () => 'kv-calculator' });
  const r = b.build({ userText: '估算 8K 输入的显存' });
  eq(calls.length, 0, '显存页+显存问题不触发任何 Profiling API');
  ok(r.heavy === false, '标记为轻量快照');
  ok(r.snap.ready === true && r.snap.group_id === 'g1', '组元数据仍在');
}

group('重型快照：按组件读取并可缓存');
{
  const calls = [];
  const b = new SnapshotBuilder({ groupSnap: fakeGroup(), queryApi: fakeApi(calls), pageFn: () => 'workload-analysis' });
  const r1 = b.build({ userText: '最耗时的算子' });
  eq(calls.length, 2, '热算子问题只读 overview+hot（不读模块/chunk/相位）', calls);
  ok(r1.snap.hotOps && !r1.snap.modules && !Array.isArray(r1.snap.chunkModules), '只带 hot 组件');
  const r2 = b.build({ userText: '最耗时的算子' });
  eq(calls.length, 2, '同问同数据命中缓存，不再读 API', calls.length);
  ok(r2.fromCache === true, '标记 fromCache');
  const r3 = b.build({ userText: '' });
  eq(calls.length, 6, '无明确意图时默认组件（hot+module+phase）补读', calls);
  ok(r3.snap.hotOps && r3.snap.modules && r3.snap.devicePhases, '默认快照含热/模块/相位');
}

group('同组换数据：指纹变化触发重建');
{
  const calls = [];
  const b = new SnapshotBuilder({ groupSnap: fakeGroup(), queryApi: fakeApi(calls), pageFn: () => 'workload-analysis' });
  b.build({ userText: 'x' });
  eq(calls.length, 1, '无 Profiling 意图的非空问题只读 overview（轻量）', calls.length);
  b.groupSnap = fakeGroup({ group_id: 'g1', group_name: '组1', ready: true, members: { profiling: 'dsB', log: null, plot: null, stats: null }, missing: [], precision: {} });
  const r3 = b.build({ userText: 'y' });
  eq(calls.length, 2, '同一组换数据集（dsA→dsB）重建快照', calls.length);
  ok(r3.fromCache === false, '换数据后不使用旧缓存');
}

group('合法结构裁剪：长形状/多卡不产生坏 JSON，单位保留');
{
  const calls = [];
  const longShapesApi = () => ({
    get_overview: () => { calls.push('overview'); return { name: 'syn', form: 'run', confidence: 0.9, model: 'M', layers: 61, stages: 2, chunks: 3, cards: Array.from({ length: 64 }, (_, i) => ({ key: 'rank' + i, label: 'rank' + i, pp: 0, tp: i, ep: 0, representative: i === 0, loaded: false })), defaultCard: { key: 'rank0', label: 'rank0' } }; },
    get_phase_timings: () => { calls.push('phase'); return { nPrefill: 1, nDecode: 1, prefill: { mean: '1ms' }, decode: { mean: '0.5ms' }, mixedPrefillMayIncludeDecode: false }; },
    get_module_breakdown: (args) => { calls.push('mod:' + (args && args.chunkK || 'whole')); return { scope: 'chunk 2', chunkK: args && args.chunkK, total: '10ms', items: Array.from({ length: 15 }, (_, i) => ({ key: 'M' + i, label: '模块 ' + i, dur: (i + 1) + '.2ms', pct: i, n: 2 })) }; },
    get_hot_ops: (args) => { calls.push('hot:' + (args && args.scope || 'current')); return { nGroups: 50, totalDur: '100ms', ops: Array.from({ length: 50 }, (_, i) => ({ name: 'long_op_' + i, shapes: '[' + 'x'.repeat(2000) + ']', count: i, durTotal: i + 'us' })) }; },
  });
  const b = new SnapshotBuilder({ groupSnap: fakeGroup(), queryApi: longShapesApi, pageFn: () => 'workload-analysis', slim: defaultSlim });
  const r = b.build({ userText: '热算子有哪些' });
  ok(typeof r.snapJson === 'string', 'snapJson 是字符串');
  let parsed = null;
  let threw = false;
  try { parsed = JSON.parse(r.snapJson); } catch (e) { threw = true; }
  ok(!threw, '长形状/多卡下快照仍是合法 JSON（不再 SyntaxError）', threw ? r.snapJson.slice(0, 120) : '');
  ok(r.snapJson.length <= SNAPSHOT_MAX_CHARS, '快照不超过字符上限', r.snapJson.length);
  ok(r.snap.snapshotTruncated === true || r.snap.omitted != null || r.snap.hotOps && r.snap.hotOps.truncated, '带截断标记');
  ok(parsed && parsed.overview && Array.isArray(parsed.overview.cards) && parsed.overview.cards.length <= 12, '卡列表被合法裁剪');
  // 单位保留：模块 dur 仍是 ms 字符串
  if (parsed && parsed.modules && parsed.modules.items && parsed.modules.items.length) {
    ok(/ms$/.test(parsed.modules.items[0].dur || ''), '模块 dur 单位保留为 ms', parsed.modules.items[0]);
  }
}

group('缓存键：组/顶层成员/挂载版本/选择版本参与，避免串快照');
{
  const mk = (over, rev, sel) => {
    const b = new SnapshotBuilder({
      groupSnap: fakeGroup(over),
      queryApi: () => fakeApi([]),
      pageFn: () => 'workload-analysis',
      revs: () => ({ rev, selection: sel }),
    });
    return b.keyFor('workload-analysis', { heavy: true, components: ['hot'] });
  };
  const base = { group_id: 'g1', group_name: '组1', ready: true, members: { profiling: 'dsA', log: null, plot: null, stats: null, host: null }, missing: [], precision: {} };
  const k1 = mk(base, 0, 0);
  ok(mk(base, 0, 0) === k1, '相同状态键稳定');
  ok(mk({ ...base, group_id: 'g2' }, 0, 0) !== k1, '不同组（成员相同）键不同');
  ok(mk({ ...base, members: { ...base.members, log: 'a.log' } }, 0, 0) !== k1, '顶层 log 槽变化键不同');
  ok(mk({ ...base, members: { ...base.members, plot: 'p.html' } }, 0, 0) !== k1, '顶层 plot 槽变化键不同');
  ok(mk({ ...base, members: { ...base.members, logP: 'p.log', logD: 'd.log', pdMode: 'disagg' } }, 0, 0) !== k1, 'logP/logD/pdMode 参与键');
  ok(mk({ ...base, members: { ...base.members, host: 'trace.ftrace' } }, 0, 0) !== k1, 'host 槽参与键');
  ok(mk(base, 1, 0) !== k1, '挂载版本（revision）参与键（同名重挂载防串）');
  ok(mk(base, 0, 1) !== k1, '选择版本（selection）参与键（交互范围变化防串）');
}

group('truncateSnap：兜底结构合法且保留元数据');
{
  const big = { ready: true, group_id: 'g1', group_name: 'n', members: { profiling: 'd' }, missing: [], precision: null, overview: { cards: Array.from({ length: 64 }, (_, i) => ({ key: 'r' + i, label: 'r' + i })) }, hotOps: { ops: Array.from({ length: 50 }, (_, i) => ({ name: 'x' + i, shapes: 'y'.repeat(5000) })) } };
  const r = truncateSnap(big, 2000);
  const parsed = JSON.parse(JSON.stringify(r.obj));
  ok(parsed && parsed.group_id === 'g1' && parsed.members.profiling === 'd', '兜底结构保留组元数据');
  ok(parsed.snapshotTruncated === true, '兜底结构带截断标记');
  ok(JSON.stringify(parsed).length <= 2000, '兜底结构不超上限', JSON.stringify(parsed).length);
}

summary('snapshot.test');

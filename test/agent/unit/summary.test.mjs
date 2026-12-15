/* 滚动摘要单测：事实抽取、早期事实保留、最新覆盖、换数据清旧值、字符上限。 */
import { group, ok, summary } from '../lib/harness.mjs';
import { factsFromJson, FactBook } from '../../../frontend/agent/src/summary.js';
import { SUMMARY_MAX_CHARS } from '../../../frontend/agent/src/context.js';

group('factsFromJson：从查询结果抽取结构化事实');
{
  const hot = {
    scope: 'current', card: 'rank1', cardKey: 'tp1', chunkK: 2, total: '12.3ms',
    ops: [
      { name: 'npu_mla_prolog_v3', shapes: '[1024,7168]', count: 32, durTotal: '1.23ms', durUs: 1230 },
      { name: 'MoeGatingTopKAiCore_MoeGatingTopK', shapes: '[1024]', count: 64, durTotal: '800us', durUs: 800 },
    ],
  };
  const facts = factsFromJson('get_hot_ops', { card: 'rank1' }, hot);
  ok(facts.some((f) => f.key.startsWith('op:npu_mla_prolog_v3') && /1230us/.test(f.text)), '热算子事实包含算子名与时长为微秒口径', facts);
  ok(facts.some((f) => /card=rank1/.test(f.tag) && /chunk=2/.test(f.tag)), '事实带卡与 chunk 量纲', facts);

  const mem = { gib: { available_kv: 12.5, weight_per_rank: 4.2 }, pool: { tokens: 40960 }, concurrency: { effective: 8 } };
  const mf = factsFromJson('estimate_memory', {}, mem);
  ok(mf.some((f) => /available_kv/.test(f.text) && /12\.5/.test(f.text)), '显存事实保留 GiB 数值', mf);

  const nested = {
    n: 2,
    cards: [{ card: 'rank0', totalUs: 5000, commUs: 100 }, { card: 'rank1', totalUs: 9000, commUs: 300 }],
  };
  const cf = factsFromJson('compare_cards', {}, nested);
  ok(cf.length >= 2, '多卡对比能抽出每卡事实', cf);
}

group('FactBook：早期唯一事实保留 + 最新覆盖');
{
  const fb = new FactBook();
  fb.setDatasetTag('ds-A');
  fb.absorb([{ key: 'op:uniq_early_op', text: '算子 uniq_early_op = 987654us [card=rank0]', tag: 'card=rank0' }], 1);
  fb.addNote(1, '第一个问题：uniq_early_op 多慢');
  for (let t = 2; t <= 12; t++) {
    fb.absorb([{ key: 'op:other_op_' + t, text: '算子 other_op_' + t + ' = ' + t + '00us' }], t);
    fb.addNote(t, '第 ' + t + ' 个问题');
  }
  const text = fb.render({ maxChars: SUMMARY_MAX_CHARS });
  ok(text.includes('uniq_early_op') && text.includes('987654'), '早期唯一事实在 12 轮后仍在摘要中');
  ok(text.length <= SUMMARY_MAX_CHARS, '摘要不超过字符上限', text.length);

  fb.absorb([{ key: 'op:uniq_early_op', text: '算子 uniq_early_op = 111111us [card=rank1]' }], 13);
  const text2 = fb.render({ maxChars: SUMMARY_MAX_CHARS });
  ok(text2.includes('111111') && !text2.includes('987654'), '同名算子的最新测量覆盖旧值');
}

group('FactBook：同组换数据集清旧数字');
{
  const fb = new FactBook();
  fb.setDatasetTag('ds-A');
  fb.absorb([{ key: 'op:alpha_op', text: '算子 alpha_op = 111us' }], 1);
  fb.addNote(1, 'alpha_op 多慢');
  fb.setDatasetTag('ds-B');
  const text = fb.render({});
  ok(!text.includes('111us'), '换数据集后旧数值从摘要清除（问题文本可保留）');
  ok(/已更换数据集/.test(text), '摘要明确提示旧数字不再适用');
  ok(text.includes('alpha_op 多慢'), '用户问过什么仍保留（不丢上下文意图）');
}

group('单位保留：dur="5.2ms" 不得被记成 5.2us，来源范围保留');
{
  const mod = {
    scope: 'chunk 2', card: 'rank0', cardKey: 'rank0', chunkK: 2, total: '12.3ms',
    items: [{ key: 'MoE', label: 'MoE 阶段', dur: '5.2ms', pct: 52, n: 61 }],
  };
  const facts = factsFromJson('get_module_breakdown', {}, mod);
  ok(facts.some((f) => f.text.includes('5.2ms') && !f.text.includes('5.2us')), 'ms 字符串原样保留，不误记成 us', facts);
  ok(facts.some((f) => /card=rank0/.test(f.tag) && /chunk=2/.test(f.tag)), '来源范围（卡/chunk）保留在 tag', facts);
  const hot = { card: 'rank1', ops: [{ name: 'npu_a', durUs: 1230, durTotal: '1.23ms' }] };
  const fh = factsFromJson('get_hot_ops', {}, hot);
  ok(fh.some((f) => /1230us/.test(f.text)), '纯数值 durUs → us 单位');
}

group('长需求：关键约束/决定/待办被保留（不只前 80 字）');
{
  const fb = new FactBook();
  fb.addNoteRich(1, '请把 chunk 2 的算子按耗时降序列出，决定用 rank1 作为对照卡，需要保留 durUs 原始单位，明天之前验证结论，待办是补一张 comm 表。');
  const text = fb.render({});
  ok(text.includes('chunk 2 的算子按耗时降序'), '关键约束完整保留（含长度超过 80 字的需求片段）', text.slice(0, 200));
  ok(text.includes('rank1') && text.includes('durUs'), '决定与单位要求保留');
  ok(text.includes('待办') || text.includes('验证'), '待办/验证关键词保留');
}

group('FactBook：上限裁剪优先丢与近期消息重复的事实');
{
  const fb = new FactBook();
  fb.setDatasetTag('ds-A');
  for (let t = 1; t <= 40; t++) {
    fb.absorb([{ key: 'op:op_' + t, text: '算子 op_' + t + ' = ' + t + '000us ' + 'x'.repeat(150) }], t);
  }
  const text = fb.render({ maxChars: 1200, recentFromTurn: 35 });
  ok(text.length <= 1200, '严格上限生效', text.length);
  ok(text.includes('op_1'), '更早（未在近期消息中重复）的事实优先保留');
}

summary('summary.test');

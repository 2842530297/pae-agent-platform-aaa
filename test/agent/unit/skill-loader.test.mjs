/* skill-loader 单测：网页版 activate_skill 只在正文加载成功时启用工具；
 * 失败可重试且已有可用正文可复用；正文预算优先当前页必需 skill，历史激活不得饿死它。 */
import { group, ok, eq, summary } from '../lib/harness.mjs';
import {
  SKILL_BODY_CAP,
  decideActivation,
  skillBodiesForPrompt,
} from '../../../frontend/agent/src/skill-loader.js';

group('网页 activate_skill：仅正文加载成功才启用工具');
{
  const catalogEntry = { id: 'kv-calculator', name: '显存计算', tools: ['estimate_memory'], hint: '#kv-calculator' };

  const reg = decideActivation({ id: 'kv-calculator', catalogEntry, activeSkills: {}, fetchedOk: true, fetchedText: '# 正文' });
  eq(reg.action, 'register', '正文加载成功时注册技能');
  eq(reg.skill.body, '# 正文', '注册携带正文');

  const fail = decideActivation({ id: 'kv-calculator', catalogEntry, activeSkills: {}, fetchedOk: false, fetchedText: '' });
  eq(fail.action, 'error', '正文加载失败不注册（工具保持未启用）');
  ok(fail.retryable === true, '加载失败可重试');
  ok(!fail.skill, '失败不产生 skill，activeSkills 无新增');

  const active = {};
  active[reg.skill.id] = reg.skill;
  const reuse = decideActivation({ id: 'kv-calculator', catalogEntry, activeSkills: active, fetchedOk: false, fetchedText: '' });
  eq(reuse.action, 'reuse', '已有可用正文时失败也复用原正文');
  eq(reuse.skill.body, '# 正文', '复用的是已有正文');

  const unknown = decideActivation({ id: 'nope', catalogEntry: null, activeSkills: {}, fetchedOk: false, fetchedText: '' });
  eq(unknown.action, 'error', '未知 skill 返回错误');
  ok(unknown.retryable === false, '未知 skill 不可重试');

  const unknownOk = decideActivation({ id: 'nope', catalogEntry: null, activeSkills: {}, fetchedOk: true, fetchedText: '正文' });
  eq(unknownOk.action, 'register', '未知目录项但正文可读时仍注册（容错）');
}

group('正文预算：当前页必需 skill 不被历史激活饿死');
{
  const mk = (id, hint) => ({ id, name: id, hint, tools: [], body: 'B'.repeat(SKILL_BODY_CAP) });
  const active = {
    'profiling-query': mk('profiling-query', '#workload-analysis'),
    'community-daily': mk('community-daily', '#community-daily'),
    'kv-calculator': mk('kv-calculator', '#kv-calculator'),
  };
  const chunks = skillBodiesForPrompt(active, 'kv-calculator', SKILL_BODY_CAP);
  ok(chunks.length >= 1, '预算至少放得下当前页 skill 的正文', chunks.length);
  eq(chunks[0].id, 'kv-calculator', '当前页 hint 匹配的 skill 排在最前');
  eq(chunks[0].body.length, SKILL_BODY_CAP, '当前页必需 skill 拿满正文，不被历史激活挤掉');
  const total = chunks.reduce((sum, c) => sum + c.body.length, 0);
  ok(total <= SKILL_BODY_CAP, '总占用不超过预算', total);
}

group('预算分配：同优先级按最近激活先后，单块不超过 cap');
{
  const active = {
    older: { id: 'older', name: 'older', tools: [], body: 'O'.repeat(SKILL_BODY_CAP) },
    newer: { id: 'newer', name: 'newer', tools: [], body: 'N'.repeat(SKILL_BODY_CAP) },
  };
  const chunks = skillBodiesForPrompt(active, 'home', 6000);
  eq(chunks.length, 2, '6000 预算可分两块');
  eq(chunks[0].id, 'newer', '更近激活的先拿预算');
  ok(chunks[0].body.length === SKILL_BODY_CAP && chunks[1].body.length === 2000,
    '单块不超 cap，剩余归后块', chunks.map((c) => c.body.length));
}

summary('skill-loader.test');

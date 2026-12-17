/**
 * skill-loader.js — 网页助手 Skill 激活与正文预算（DOM 无关，可在 Node 单测）。
 *
 * 约定：activate_skill 只在 SKILL.md 正文加载成功时才注册技能并启用其声明的工具；
 * 加载失败返回可重试错误且不注册；已有可用正文时失败也复用原正文（幂等重激活）。
 */

export const SKILL_BODY_CAP = 4000;

/**
 * 决定一次 activate_skill 的结果：
 * - 已激活且有正文 → { action: 'reuse', skill }
 * - fetchedOk && fetchedText → { action: 'register', skill }
 * - 目录中不存在 → { action: 'error', retryable: false }
 * - 其余加载失败 → { action: 'error', retryable: true }
 */
export function decideActivation({ id, catalogEntry, activeSkills, fetchedOk, fetchedText }) {
  const skillId = String(id || '').trim();
  const existing = activeSkills && activeSkills[skillId];
  if (existing && existing.body) {
    return { action: 'reuse', skill: existing };
  }
  if (fetchedOk && fetchedText) {
    const skill = catalogEntry ? { ...catalogEntry } : {};
    skill.id = skillId;
    skill.body = fetchedText;
    return { action: 'register', skill };
  }
  if (!catalogEntry) {
    return { action: 'error', error: `未找到 Skill：${skillId}`, retryable: false };
  }
  return {
    action: 'error',
    error: `Skill「${skillId}」正文加载失败，工具未启用。请稍后重试 activate_skill("${skillId}")。`,
    retryable: true,
  };
}

/**
 * 组装注入系统提示的 Skill 正文块：
 * - 预算优先给当前页 hint 匹配的 skill（当前页必需 skill 不被历史激活饿死）；
 * - 其余按最近激活先后填充（倒序遍历插入序）；
 * - 单个 skill 正文不超过 cap，整体不超过 budget。
 * 返回 [{ id, name, body }]，body 已按 cap 与剩余预算裁剪。
 */
export function skillBodiesForPrompt(activeSkills, pageId, budget, cap = SKILL_BODY_CAP) {
  const ids = Object.keys(activeSkills || {});
  const pageKey = String(pageId || '').replace(/^#/, '').trim();
  const byPage = [];
  const rest = [];
  for (let i = ids.length - 1; i >= 0; i -= 1) {
    const id = ids[i];
    const sk = activeSkills[id];
    const hint = sk && sk.hint ? String(sk.hint).replace(/^#/, '').trim() : '';
    (hint && hint === pageKey ? byPage : rest).push(id);
  }
  let remaining = Math.max(0, Number(budget) || 0);
  const out = [];
  for (const id of byPage.concat(rest)) {
    if (remaining <= 0) break;
    const sk = activeSkills[id];
    if (!sk || !sk.body) continue;
    const body = String(sk.body).slice(0, Math.min(cap, remaining));
    if (!body) continue;
    out.push({ id, name: sk.name || id, body });
    remaining -= body.length;
  }
  return out;
}

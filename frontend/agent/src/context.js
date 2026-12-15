/**
 * context.js — 上下文预算、工具回包上限与通用文本度量（DOM 无关，可在 Node 单测）。
 * 只改这里的常量即可整体缩放；SYSTEM 固定开销另算。
 */

export const CONTEXT_BUDGET = 48 * 1024;
export const BUDGET_RATIO = { snap: 0.3, skill: 0.15, history: 0.3, fetch: 0.25 };

/** 单次工具回包字符上限（含 JSON 结构）。超过即裁剪并标注 truncated/omitted。 */
export const TOOL_RESULT_MAX_CHARS = 6000;
/** 单轮 run（一次提问）内所有工具回包累计字符上限。 */
export const TOOL_CUM_MAX_CHARS = 24000;
/** 同一工具+同参在最近 N 次提问内视为重复，直接回缓存并标 deduped。 */
export const DEDUPE_WINDOW_ASKS = 2;
/** 滚动摘要文本上限。 */
export const SUMMARY_MAX_CHARS = 4000;
/** 近期完整轮次占用历史预算的比例（其余归摘要）。 */
export const RECENT_ROUNDS_CHARS_RATIO = 0.6;
/** 完整快照（heavy）与轻量快照（lite）字符上限。 */
export const SNAPSHOT_MAX_CHARS = 6000;
export const SNAPSHOT_LITE_MAX_CHARS = 2000;
/** 单个事实的渲染行上限，防止单个超长算子名撑爆摘要。 */
export const FACT_LINE_MAX = 200;
/** search_ops 等查询串的防御性长度/内容上限。 */
export const QUERY_STR_MAX = 200;
/** 只保留凭据类整词（整词匹配），stats/feedback 等运维词条不再拦截合法算子名。 */
export const QUERY_DENY = ['password', 'api_key', 'apikey', 'secret', 'authorization'];

export function capChars() {
  return {
    snap: Math.floor(CONTEXT_BUDGET * BUDGET_RATIO.snap),
    skill: Math.floor(CONTEXT_BUDGET * BUDGET_RATIO.skill),
    history: Math.floor(CONTEXT_BUDGET * BUDGET_RATIO.history),
    fetch: Math.floor(CONTEXT_BUDGET * BUDGET_RATIO.fetch),
  };
}

export function countChars(v) {
  return String(v == null ? '' : v).length;
}

/**
 * 粗略 token 估计（仅供指标展示，明确不是模型口径）：
 * CJK 字符按 ~0.7 token，ASCII 词按 ~1.3 token。
 */
export function estimateTokens(text) {
  const s = String(text == null ? '' : text);
  const cjk = (s.match(/[\u2e80-\u9fff\uf900-\ufaff]/g) || []).length;
  const ascii = s.replace(/[\u2e80-\u9fff\uf900-\ufaff]/g, ' ');
  const words = (ascii.match(/[A-Za-z0-9_]+/g) || []).length;
  return Math.ceil(cjk * 0.7 + words * 1.3);
}

/** 规范化参数用于去重 key：递归排序对象键。 */
export function canonicalArgs(args) {
  const norm = (v) => {
    if (Array.isArray(v)) return '[' + v.map(norm).join(',') + ']';
    if (v && typeof v === 'object') {
      return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + norm(v[k])).join(',') + '}';
    }
    return JSON.stringify(v);
  };
  try { return norm(args == null ? {} : args); } catch (e) { return String(args); }
}

/**
 * 数组感知的 JSON 裁剪：优先收缩 ops/items/chunks/cards 数组并补 omitted，
 * 仍超限则硬切字符串。保留 card/chunkK/scope/total 等量纲字段。
 */
export function truncateJson(raw, maxChars) {
  if (raw.length <= maxChars) return { out: raw, truncated: false, omitted: 0 };
  let obj = null;
  try { obj = JSON.parse(raw); } catch (e) { obj = null; }
  if (!obj || typeof obj !== 'object') {
    return {
      out: JSON.stringify({ error: '结果过大已截断', bytes: raw.length, preview: raw.slice(0, Math.max(0, maxChars - 120)) }),
      truncated: true, omitted: 0,
    };
  }
  const cur = { ...obj };
  const ARRAYS = ['ops', 'items', 'chunks', 'cards', 'rows', 'instances', 'delta', 'ranks']
    .filter((k) => Array.isArray(cur[k]));
  ARRAYS.sort((a, b) => cur[b].length - cur[a].length);
  let omitted = 0;
  const size = () => JSON.stringify(cur).length;
  const MARKER_RESERVE = 200; // omitted/truncated/next 标记预留
  for (const key of ARRAYS) {
    if (size() <= maxChars - MARKER_RESERVE) break;
    const arr = cur[key];
    if (arr.length <= 1) continue;
    let lo = 0;
    let hi = arr.length;
    let best = 0;
    while (lo <= hi) {
      const mid = Math.floor((lo + hi) / 2);
      const trial = JSON.stringify({ ...cur, [key]: arr.slice(0, mid) });
      if (trial.length <= maxChars - MARKER_RESERVE) { best = mid; lo = mid + 1; } else { hi = mid - 1; }
    }
    omitted += arr.length - best;
    cur[key] = arr.slice(0, best);
  }
  if (size() > maxChars) {
    // 长字符串字段（如病理 shapes）截断，仍保持合法 JSON。
    const shrink = (v, depth) => {
      if (depth > 6) return v;
      if (typeof v === 'string') return v.length > 240 ? v.slice(0, 239) + '…' : v;
      if (Array.isArray(v)) return v.map((x) => shrink(x, depth + 1));
      if (v && typeof v === 'object') {
        const out = {};
        for (const [k, x] of Object.entries(v)) out[k] = shrink(x, depth + 1);
        return out;
      }
      return v;
    };
    const shrunk = shrink(cur, 0);
    if (JSON.stringify(shrunk).length <= maxChars) {
      return { out: JSON.stringify(Object.assign({}, shrunk, { omitted, truncated: true })), truncated: true, omitted };
    }
    return {
      out: JSON.stringify({ error: '结果过大已截断', bytes: raw.length, omitted, preview: JSON.stringify(cur).slice(0, Math.max(0, maxChars - 160)) }),
      truncated: true, omitted,
    };
  }
  const out = Object.assign({}, cur);
  if (omitted > 0) {
    out.omitted = (obj.omitted || 0) + omitted;
    out.truncated = true;
    out.next = '结果过大已截断；可缩小范围（card / chunkK / topN / 更精确 q）续查';
  }
  const finalStr = JSON.stringify(out);
  if (finalStr.length > maxChars) {
    // 标记字段把长度顶超时，退回 preview 包装并精确控制长度。
    const preview = JSON.stringify(cur).slice(0, Math.max(0, maxChars - 200));
    return {
      out: JSON.stringify({ error: '结果过大已截断', bytes: raw.length, omitted, preview }),
      truncated: true, omitted,
    };
  }
  return { out: finalStr, truncated: omitted > 0, omitted };
}

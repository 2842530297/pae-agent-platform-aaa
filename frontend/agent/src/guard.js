/**
 * guard.js — 工具回包守卫：执行前检查（去重/累计预算/无关查询），执行后裁剪与计数。
 * DOM 无关，可在 Node 单测。facts 抽取复用 summary.js。
 */
import { TOOL_RESULT_MAX_CHARS, TOOL_CUM_MAX_CHARS, DEDUPE_WINDOW_ASKS, QUERY_STR_MAX, QUERY_DENY, truncateJson, canonicalArgs, countChars } from './context.js';
import { factsFromJson } from './summary.js';

/** 查询类工具的防御性校验：超长直接拒绝；凭据类词整词命中才拒绝（不误拦合法算子名）。 */
export function rejectQuery(q, denyList) {
  const s = String(q == null ? '' : q).trim();
  if (!s) return '查询串为空';
  if (s.length > QUERY_STR_MAX) return '查询串过长（≤' + QUERY_STR_MAX + ' 字符），请用更精确的子串';
  const deny = denyList || QUERY_DENY;
  const lower = s.toLowerCase();
  const hit = deny.find((w) => new RegExp('\\b' + w + '\\b').test(lower));
  if (hit) return '该查询不在平台分析能力范围内（含保留词 ' + hit + '），不执行';
  return null;
}

export class ToolGuard {
  constructor(opts) {
    const o = opts || {};
    this.maxSingle = o.maxSingle || TOOL_RESULT_MAX_CHARS;
    this.maxCum = o.maxCum || TOOL_CUM_MAX_CHARS;
    this.dedupeWindow = o.dedupeWindow || DEDUPE_WINDOW_ASKS;
    this.metrics = o.metrics || null;
    this.run = null;
    // 会话级缓存：toolName+canonicalArgs -> {ask, out, bytes}
    this.sessionCache = new Map();
    this.askIndex = 0;
  }

  beginRun() {
    this.run = { cum: 0, calls: [] };
    this.askIndex += 1;
  }

  endRun() {
    this.run = null;
  }

  _log(rec) {
    if (this.metrics && typeof this.metrics.record === 'function') {
      this.metrics.record('tool', rec);
    }
  }

  _queryWhy(name, args, opts) {
    if (!opts || !opts.queryCheck) return null;
    return rejectQuery(String((args && (args.q || args.name)) || ''), opts.denyList);
  }

  /**
   * 执行前：拒绝无关/非法查询、累计预算用尽、同工具同参去重。
   * @returns {null|{out:string,bytes:number,deduped:boolean,blocked:string|null,facts:object[]}}
   *          返回非 null 表示无需执行工具，直接把 out 交给模型。
   */
  precheck(toolName, args, opts) {
    const why = this._queryWhy(toolName, args, opts);
    if (why) {
      const out = JSON.stringify({ error: why, q: (args && (args.q || args.name)) || '' });
      const rec = { out, bytes: countChars(out), deduped: false, blocked: 'reject', facts: [] };
      this._log({ name: toolName, args, bytes: rec.bytes, deduped: false, blocked: why });
      return rec;
    }
    if (this.run && this.run.cum >= this.maxCum && this.run.calls.length > 0) {
      const out = JSON.stringify({
        error: '工具结果累计预算已用尽（' + this.maxCum + ' 字符），请直接基于已有结果作答，或新开一轮',
        cum_bytes: this.run.cum,
      });
      const rec = { out, bytes: countChars(out), deduped: false, blocked: 'cum', facts: [] };
      this._log({ name: toolName, args, bytes: rec.bytes, deduped: false, blocked: 'cum' });
      return rec;
    }
    if (!(opts && opts.noDedupe) && this.sessionCache) {
      const key = toolName + '|' + canonicalArgs(args);
      const hit = this.sessionCache.get(key);
      if (hit && this.askIndex - hit.ask <= this.dedupeWindow && hit.out) {
        this._log({ name: toolName, args, bytes: hit.bytes, deduped: true });
        return { out: hit.out, bytes: hit.bytes, deduped: true, blocked: null, facts: [] };
      }
    }
    return null;
  }

  /** 执行后：单次裁剪、累计计数、写入去重缓存、抽取事实。 */
  complete(toolName, args, rawString, opts) {
    const raw = String(rawString == null ? '' : rawString);
    let res = raw;
    let omitted = 0;
    if (countChars(raw) > this.maxSingle) {
      const t = truncateJson(raw, this.maxSingle);
      res = t.out;
      omitted = t.omitted;
      this._log({ name: toolName, args, bytes: countChars(raw), truncatedTo: this.maxSingle, omitted });
    }
    const bytes = countChars(res);
    if (this.run) {
      this.run.cum += bytes;
      this.run.calls.push({ name: toolName, bytes });
    }
    if (!(opts && opts.noDedupe) && this.sessionCache) {
      const key = toolName + '|' + canonicalArgs(args);
      this.sessionCache.set(key, { ask: this.askIndex, out: res, bytes });
      if (this.sessionCache.size > 400) {
        const first = this.sessionCache.keys().next().value;
        if (first) this.sessionCache.delete(first);
      }
    }
    let facts = [];
    try {
      facts = factsFromJson(toolName, args, JSON.parse(res));
    } catch (e) { facts = []; }
    this._log({ name: toolName, args, bytes, deduped: false, omitted });
    return { out: res, bytes, deduped: false, omitted, blocked: null, facts };
  }

  /** 兼容便捷入口：先 precheck，命中直接返回，否则 complete。 */
  guard(toolName, args, rawString, opts) {
    const pre = this.precheck(toolName, args, opts);
    if (pre) return pre;
    return this.complete(toolName, args, rawString, opts);
  }

  /** 清理会话缓存（切组/换数据集时调用，防止旧组查询被当成当前组结果去重返回）。 */
  resetSessionCache() {
    this.sessionCache.clear();
  }
}

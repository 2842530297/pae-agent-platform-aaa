/**
 * metrics.js — 轻量指标采集：浏览器测试读取 globalThis.__paeAgentMetrics；
 * Node/生产环境未初始化时为空操作（不产生副作用）。
 */
const GLOBAL_KEY = '__paeAgentMetrics';
const MAX_RECORDS = 2000;

export function makeMetrics() {
  return {
    record(kind, payload) {
      try {
        const g = typeof globalThis !== 'undefined' ? globalThis : null;
        if (!g) return;
        let arr = g[GLOBAL_KEY];
        if (!Array.isArray(arr)) { arr = []; g[GLOBAL_KEY] = arr; }
        if (arr.length >= MAX_RECORDS) arr.shift();
        arr.push({ t: Date.now(), kind: String(kind), payload: payload == null ? null : payload });
      } catch (e) { /* 指标不能影响业务 */ }
    },
  };
}

export function readMetrics() {
  try {
    const g = typeof globalThis !== 'undefined' ? globalThis : null;
    return g && Array.isArray(g[GLOBAL_KEY]) ? g[GLOBAL_KEY] : [];
  } catch (e) {
    return [];
  }
}

/* vllm_scheduler.js — 调度仿真查询桥（get_context / simulate）。
 * 计算仍走页内 VPE.simulate；本文件只暴露给 PA.query.register('scheduler')。
 * 助手数字只能来自 simulate 返回的 metrics，不要手编 TTFT / TPOT。
 */
(function (global) {
  "use strict";

  function expose() {
    var app = global.VPA;
    if (!app || typeof app.getState !== "function") return false;
    global.PA = global.PA || {};
    var api = {
      get_context: function () {
        try { return app.getState(); }
        catch (e) { return { error: String((e && e.message) || e), phase: "state" }; }
      },
      simulate: function (args) {
        args = (args && typeof args === "object") ? args : {};
        try {
          if (typeof app.applyParams !== "function") return { error: "仿真页未就绪", phase: "form" };
          var cur = app.getState && app.getState();
          if (!cur || !cur.mounted || !cur.mounted.plot) {
            return { error: "当前数据组未挂载请求分布图", phase: "empty" };
          }
          var st = app.applyParams(args);
          if (!st || !st.ready) return { error: (st && st.error) || "尚未完成仿真", phase: "empty" };
          return st;
        } catch (e) {
          return { error: String((e && e.message) || e), phase: "simulate" };
        }
      }
    };
    global.PA.scheduler = api;
    var bus = global.PA.query;
    if (bus && typeof bus.register === "function") bus.register("scheduler", api);
    try {
      var pbus = typeof window !== "undefined" && window.parent && window.parent !== window
        && window.parent.PA && window.parent.PA.query;
      if (pbus && typeof pbus.register === "function") pbus.register("scheduler", api);
    } catch (e) { /* 独立打开或宿主尚未加载 */ }
    return true;
  }

  function start() { expose(); }
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
    else start();
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = { expose: expose };
  }
})(typeof globalThis !== "undefined" ? globalThis : window);

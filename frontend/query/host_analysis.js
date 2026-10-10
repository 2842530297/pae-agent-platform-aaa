/* host_analysis.js — Host 线程分析查询桥（get_context）。
 * 数字只来自页内已解析结果，不要手编时长。
 */
(function (global) {
  "use strict";

  function expose() {
    var app = global.HA && global.HA.app;
    if (!app || typeof app.getState !== "function") return false;
    global.PA = global.PA || {};
    var api = {
      get_context: function () {
        try { return app.getState(); }
        catch (e) { return { error: String((e && e.message) || e), phase: "state" }; }
      }
    };
    global.PA.hostcpu = api;
    var bus = global.PA.query;
    if (bus && typeof bus.register === "function") bus.register("hostcpu", api);
    try {
      var pbus = typeof window !== "undefined" && window.parent && window.parent !== window
        && window.parent.PA && window.parent.PA.query;
      if (pbus && typeof pbus.register === "function") pbus.register("hostcpu", api);
    } catch (e) { /* standalone */ }
    return true;
  }

  function start() { expose(); }
  if (typeof document !== "undefined") {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
    else start();
  }
  if (typeof module !== "undefined" && module.exports) module.exports = { expose: expose };
})(typeof globalThis !== "undefined" ? globalThis : window);

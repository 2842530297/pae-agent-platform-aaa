/* kpi.js — §B 计算器结果:KPI tiles(仅标签+数值)。 */
;(function (global) {
  "use strict";
  const KVC = (global.KVC = global.KVC || {});
  const F = KVC.format;
  const { dget } = KVC.util;

  function tileHtml(label, value, opts) {
    opts = opts || {};
    let meter = "";
    if (opts.meterPct !== undefined && opts.meterPct !== null) {
      const pct = Math.max(0, Math.min(100, opts.meterPct * 100));
      meter = `<div class="meter"><div style="width:${pct.toFixed(1)}%"></div></div>`;
    }
    return `<div class="kpi">
      <span class="kpi-label">${F.escapeHtml(label)}</span>
      <span class="kpi-value ${opts.hero ? "hero" : ""}">${F.escapeHtml(value)}</span>
      ${meter}
    </div>`;
  }

  function render(kv) {
    const c = kv.combinations[0];
    const tiles = [];
    const budgetPct = c.vllm_budget_gb > 0 ? c.available_kv_gb / c.vllm_budget_gb : 0;
    tiles.push(tileHtml("KV Cache Memory", F.fmtGiB(c.available_kv_gb),
      { hero: true, meterPct: budgetPct }));
    tiles.push(tileHtml("KV Cache Size", F.fmtTokens(c.kv_cache_size)));
    // Max Concurrency:无 prefix cache(命中率 0)下的最大并发
    const ec = dget(c, "effective_concurrency", null);
    const noPrefixConc = (ec && ec.sweep && ec.sweep.length)
      ? ec.sweep[0].effective_concurrency : c.max_concurrency_memory;
    tiles.push(tileHtml("Max Concurrency", String(noPrefixConc)));
    tiles.push(tileHtml("Per Token Size", F.fmtBytes(kv.kv_bytes_per_token)));
    tiles.push(tileHtml("Block Size", String(c.block_size)));
    if (!(kv.v4_structural || kv.glm_dsa_structural)) {
      tiles.push(tileHtml("每请求 blocks", String(c.per_request_blocks)));
      tiles.push(tileHtml("每请求 KV", F.fmtGiB(c.per_request_kv_gb, 3)));
    }
    document.getElementById("kpi-tiles").innerHTML = tiles.join("");
  }

  function renderError() {
    const names = ["KV Cache Memory", "KV Cache Size", "Max Concurrency", "Per Token Size", "Block Size"];
    const tiles = names.map((n) =>
      `<div class="kpi muted"><span class="kpi-label">${n}</span><span class="kpi-value">—</span></div>`);
    document.getElementById("kpi-tiles").innerHTML = tiles.join("");
  }

  KVC.kpi = { render, renderError };
})(globalThis);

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
    const tag = opts.tag ? ` <span class="kpi-tag">${F.escapeHtml(opts.tag)}</span>` : "";
    return `<div class="kpi">
      <span class="kpi-label">${F.escapeHtml(label)}</span>
      <span class="kpi-value ${opts.hero ? "hero" : ""}">${F.escapeHtml(value)}${tag}</span>
      ${meter}
    </div>`;
  }

  function render(kv) {
    const c = kv.combinations[0];
    // 服务化日志实测锚点:存在时 KPI tile 用实测值(标注「日志实测」)
    const prof = (KVC.app && KVC.app.state && KVC.app.state.profiling) || null;
    const num = (v) => (v !== null && v !== undefined && Number.isFinite(Number(v))) ? Number(v) : null;
    const mAvail = prof ? num(prof.kv_avail_gib) : null;
    const mTokens = prof ? num(prof.kv_tokens) : null;
    const mConc = prof ? num(prof.max_conc) : null;
    const tiles = [];
    const budgetPct = c.vllm_budget_gb > 0 ? c.available_kv_gb / c.vllm_budget_gb : 0;
    const hero = mAvail !== null
      ? { hero: true, meterPct: budgetPct, tag: "日志实测" }
      : { hero: true, meterPct: budgetPct };
    tiles.push(tileHtml("KV Cache Memory",
      mAvail !== null ? F.fmtGiB(mAvail) : F.fmtGiB(c.available_kv_gb), hero));
    tiles.push(tileHtml("KV Cache Size",
      mTokens !== null ? F.fmtTokens(mTokens) : F.fmtTokens(c.kv_cache_size),
      mTokens !== null ? { tag: "日志实测" } : undefined));
    // Max Concurrency:无 prefix cache(命中率 0)下的最大并发
    const ec = dget(c, "effective_concurrency", null);
    const noPrefixConc = (ec && ec.sweep && ec.sweep.length)
      ? ec.sweep[0].effective_concurrency : c.max_concurrency_memory;
    tiles.push(tileHtml("Max Concurrency",
      mConc !== null ? F.fmtNum(mConc, 2) + "x" : String(noPrefixConc),
      mConc !== null ? { tag: "日志实测" } : undefined));
    // GLM-DSA 的 kv_bytes_per_token 是"每层平均"口径,展示层换算为全模型口径(×有效层数)
    let bpt = kv.kv_bytes_per_token;
    const glmLay = kv.glm_dsa_structural;
    if (glmLay && glmLay.num_layers) bpt = bpt * (glmLay.num_layers + (glmLay.mtp_layers || 0));
    tiles.push(tileHtml("Per Token Size", F.fmtBytes(bpt)));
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

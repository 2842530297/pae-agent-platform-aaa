/* kpi.js — §B 计算器结果:KPI tiles + 预算链明细表。 */
;(function (global) {
  "use strict";
  const KVC = (global.KVC = global.KVC || {});
  const F = KVC.format;
  const { dget } = KVC.util;

  function tileHtml(label, value, sub, opts) {
    opts = opts || {};
    const cls = opts.hero ? "hero" : "";
    const muted = opts.muted ? " muted" : "";
    let meter = "";
    if (opts.meterPct !== undefined && opts.meterPct !== null) {
      const pct = Math.max(0, Math.min(100, opts.meterPct * 100));
      meter = `<div class="meter"><div style="width:${pct.toFixed(1)}%"></div></div>`;
    }
    const badge = opts.source ? F.badgeHtml(opts.source) : "";
    return `<div class="kpi${muted}">
      <span class="kpi-label">${F.escapeHtml(label)}${badge}</span>
      <span class="kpi-value ${cls}">${F.escapeHtml(value)}</span>
      ${sub ? `<span class="kpi-sub">${F.escapeHtml(sub)}</span>` : ""}
      ${meter}
    </div>`;
  }

  function render(kv) {
    const c = kv.combinations[0];
    const isV4 = Boolean(kv.v4_structural);
    const isDsa = Boolean(kv.glm_dsa_structural);

    // ---------- 容量行 ----------
    const tiles = [];
    const budgetPct = c.vllm_budget_gb > 0 ? c.available_kv_gb / c.vllm_budget_gb : 0;
    tiles.push(tileHtml("可用 KV 缓存 (每 rank)", F.fmtGiB(c.available_kv_gb),
      `${F.fmtPctUI(budgetPct)} of vLLM 预算 ${F.fmtGiB(c.vllm_budget_gb)}`,
      { hero: true, meterPct: budgetPct }));
    tiles.push(tileHtml("KV 池 tokens", F.fmtTokens(c.kv_pool_tokens),
      `${F.fmtNum(c.num_blocks, 0)} blocks × ${c.block_size}`));
    tiles.push(tileHtml("每 token KV", F.fmtBytes(kv.kv_bytes_per_token),
      isV4 || isDsa ? "结构口径(信息值)" : "", { source: kv.kv_bytes_source }));
    tiles.push(tileHtml("block_size", String(c.block_size),
      isV4 ? `launch=${dget(kv.v4_structural, "launch_block_size", null) ?? "缺省→32"}` : ""));
    if (isV4 || isDsa) {
      tiles.push(tileHtml("每请求 blocks (admission)", String(c.num_blocks_per_request),
        `@mml=${F.fmtTokens(kv.max_model_len)}`));
      tiles.push(tileHtml("每请求 blocks (typical)", String(c.typical_num_blocks_per_request),
        `@seq=${F.fmtTokens(kv.input_len + kv.output_len)}`));
    } else {
      tiles.push(tileHtml("每请求 blocks", String(c.per_request_blocks),
        `含 overhead ${c.overhead_blocks}`));
      tiles.push(tileHtml("每请求 KV", F.fmtGiB(c.per_request_kv_gb, 3), "线性口径(审计)"));
    }

    // ---------- 并发行 ----------
    tiles.push(tileHtml("vLLM 口径并发", F.fmtNum(c.max_concurrency_vllm, 2),
      "×DP 为全系统", { hero: false }));
    if (isV4 || isDsa) {
      tiles.push(tileHtml("典型占用并发", String(c.max_concurrency_typical), "×DP,typical 口径"));
    }
    tiles.push(tileHtml("admission 并发", String(c.max_concurrency_memory),
      "×DP,保守下界(mml 口径)"));
    tiles.push(tileHtml("线性并发 (审计)", String(c.max_concurrency_memory_linear), "available/per_req×DP"));
    tiles.push(tileHtml("max_num_seqs", String(kv.max_num_seqs),
      "运行时并发上限(每引擎)", { muted: true }));

    document.getElementById("kpi-tiles").innerHTML = tiles.join("");
  }

  function renderError() {
    const tiles = [];
    const names = ["可用 KV 缓存", "KV 池 tokens", "每 token KV", "block_size", "每请求 blocks",
      "vLLM 口径并发", "admission 并发", "max_num_seqs"];
    for (const n of names) tiles.push(`<div class="kpi muted"><span class="kpi-label">${n}</span><span class="kpi-value">—</span></div>`);
    document.getElementById("kpi-tiles").innerHTML = tiles.join("");
  }

  KVC.kpi = { render, renderError };
})(globalThis);

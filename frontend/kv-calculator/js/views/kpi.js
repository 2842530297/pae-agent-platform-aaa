/* kpi.js — §B 计算器结果:KPI tiles。
   KV Cache Memory / KV Cache Size 单行显示:有日志且口径对齐 → 日志实测(标「日志」);
   有日志且参数偏离 → 混合值(日志实测锚点 + 当前参数的引擎运行,标「预估」;
   无可锚定组件时退纯预估);无日志 → 纯预估(标「预估」)。
   Max Concurrency 恒为引擎预估值(vllm admission 口径;日志 Maximum concurrency
   为 burst/admission cap 口径,不采用)。 */
;(function (global) {
  "use strict";
  const KVC = (global.KVC = global.KVC || {});
  const F = KVC.format;
  const { dget } = KVC.util;

  /** tileHtml(label, rows):rows = [{value, tag, tagCls, hero, mid}](首行主值,其余 sub 行)。 */
  function tileHtml(label, rows) {
    const body = rows.map((r, i) =>
      `<div class="kpi-row${i > 0 ? " sub" : ""}">` +
      `<span class="kpi-value${r.hero ? " hero" : (r.mid ? " mid" : "")}">${F.escapeHtml(r.value)}</span>` +
      (r.tag ? `<span class="kpi-tag ${r.tagCls || ""}">${F.escapeHtml(r.tag)}</span>` : "") +
      `</div>`).join("");
    return `<div class="kpi">
      <span class="kpi-label">${F.escapeHtml(label)}</span>
      ${body}
    </div>`;
  }

  function render(kv) {
    const c = kv.combinations[0];
    // 服务化日志锚点(仅 KV Cache Memory / KV Cache Size 双行用)
    const log = (KVC.app && KVC.app.state && KVC.app.state.servicelog) || null;
    const diverged = !!(KVC.app && KVC.app.state && KVC.app.state.logDiverged);
    const hybrid = (KVC.app && KVC.app.state && KVC.app.state.logHybrid) || null;
    const ch = (hybrid && hybrid.result && hybrid.result.combinations
      && hybrid.result.combinations[0]) || null;
    const num = (v) => (v !== null && v !== undefined && Number.isFinite(Number(v))) ? Number(v) : null;
    // 手动指定的 KV Cache Memory 优先于日志实测口径
    const kvMemOverride = (KVC.app && KVC.app.state) ? num(KVC.app.state.kvMemOverride) : null;
    const mAvail = log ? num(log.kv_avail_gib) : null;
    const tiles = [];

    // KV Cache Memory(28px)单行:对齐=日志实测;偏离=混合;无日志/无锚点=预估
    const memRows = [];
    if (mAvail !== null && !diverged && kvMemOverride === null) {
      memRows.push({ value: F.fmtGiB(mAvail), tag: "日志", tagCls: "log", hero: true });
    } else if (ch) {
      memRows.push({ value: F.fmtGiB(ch.available_kv_gb), tag: "预估", tagCls: "est", hero: true });
    } else {
      memRows.push({ value: F.fmtGiB(c.available_kv_gb), tag: "预估", tagCls: "est", hero: true });
    }
    // 每卡权重不再作为 KPI 展示(权重分片面板仍保留明细)
    // 顺序:KV Cache Memory → KV Cache Size → Per Token Size → Max Concurrency
    tiles.push(tileHtml("KV Cache Memory", memRows));

    // KV Cache Size:池 token 数(vLLM 的"满长度请求等效 token"口径)
    const mTokens = log ? num(log.kv_tokens) : null;
    const sizeRows = [];
    if (mTokens !== null && !diverged) {
      sizeRows.push({ value: F.fmtTokens(mTokens), tag: "日志", tagCls: "log", mid: true });
    } else if (ch) {
      sizeRows.push({ value: F.fmtTokens(ch.kv_cache_size), tag: "预估", tagCls: "est", mid: true });
    } else {
      sizeRows.push({ value: F.fmtTokens(c.kv_cache_size), tag: "预估", tagCls: "est", mid: true });
    }
    tiles.push(tileHtml("KV Cache Size", sizeRows));

    // GLM-DSA 的 kv_bytes_per_token 是"每层平均"口径,展示层换算为全模型口径(×有效层数)
    let bpt = kv.kv_bytes_per_token;
    const glmLay = kv.glm_dsa_structural;
    if (glmLay && glmLay.num_layers) bpt = bpt * (glmLay.num_layers + (glmLay.mtp_layers || 0));
    tiles.push(tileHtml("Per Token Size", [{ value: F.fmtBytes(bpt), tag: "预估", tagCls: "est" }], {}));

    // Max Concurrency:命中率 0%(无前缀共享)的最大并发,且不超过 max_num_seqs
    const ec = dget(c, "effective_concurrency", null);
    const noPrefixConc = (ec && ec.sweep && ec.sweep.length)
      ? ec.sweep[0].effective_concurrency : Math.floor(c.max_concurrency_vllm);
    // ec.max_num_seqs 在 evaluate 里已按 DP 扩成总槽位；DP=1 时与原值相同。
    const mns = (ec && ec.max_num_seqs != null)
      ? num(ec.max_num_seqs) : num(kv.max_num_seqs);
    const conc = (mns !== null && noPrefixConc > mns) ? mns : noPrefixConc;
    tiles.push(tileHtml("Max Concurrency", [{ value: String(conc), tag: "预估", tagCls: "est" }], {}));

    if (!(kv.v4_structural || kv.glm_dsa_structural)) {
      tiles.push(tileHtml("每请求 blocks", [{ value: String(c.per_request_blocks) }], {}));
      tiles.push(tileHtml("每请求 KV", [{ value: F.fmtGiB(c.per_request_kv_gb, 3) }], {}));
    }

    document.getElementById("kpi-tiles").innerHTML = tiles.join("");
  }

  function renderError() {
    const names = ["KV Cache Memory", "Max Concurrency", "Per Token Size", "KV Cache Size"];
    const tiles = names.map((n) =>
      `<div class="kpi muted"><span class="kpi-label">${n}</span><span class="kpi-value">—</span></div>`);
    document.getElementById("kpi-tiles").innerHTML = tiles.join("");
  }

  KVC.kpi = { render, renderError };
})(globalThis);

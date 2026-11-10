/* kpi.js — §B 计算器结果:KPI tiles。
   四个主结论全部来自引擎预估(服务化日志只预填表单参数,不参与计算口径):
   KV Cache Memory / KV Cache Size / Per Token Size / Max Concurrency。 */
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
    const num = (v) => (v !== null && v !== undefined && Number.isFinite(Number(v))) ? Number(v) : null;
    const tiles = [];

    // KV Cache Memory:引擎预算链(或手动指定 KV Cache Memory)
    const memRows = [{ value: F.fmtGiB(c.available_kv_gb), tag: "预估", tagCls: "est", hero: true }];
    // 每卡权重不再作为 KPI 展示(权重分片面板仍保留明细)
    // 顺序:KV Cache Memory → KV Cache Size → Per Token Size → Max Concurrency
    tiles.push(tileHtml("KV Cache Memory", memRows));

    // KV Cache Size:池 token 数(vLLM 的"满长度请求等效 token"口径)
    tiles.push(tileHtml("KV Cache Size",
      [{ value: F.fmtTokens(c.kv_cache_size), tag: "预估", tagCls: "est", mid: true }]));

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

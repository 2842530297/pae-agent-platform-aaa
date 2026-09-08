/* structure.js — C4 结构分解:按分支渲染(V4 六组页 / GLM 双页型 / legacy 布局)+ 权重拆解表。 */
;(function (global) {
  "use strict";
  const KVC = (global.KVC = global.KVC || {});
  const F = KVC.format;
  const { dget } = KVC.util;

  function esc(s) { return F.escapeHtml(String(s)); }

  function render(kv) {
    const c = kv.combinations[0];
    let html = "";

    // ---------- 分支结构 ----------
    if (kv.v4_structural) {
      const v = kv.v4_structural;
      const groups = dget(v, "groups", null) || {};
      const gdefs = [
        ["g0_mla_cr4", "G0 MLA cr=4 (main+indexer)"],
        ["g1_mla_cr128", "G1 MLA cr=128"],
        ["g2_swa_mtp", "G2 SWA (含 MTP)"],
        ["g3_swa_sub", "G3 SWA sub"],
        ["g4_c4_state", "G4 c4 压缩态"],
        ["g5_c128_state", "G5 c128 压缩态"],
      ];
      const maxPage = Math.max(...gdefs.map(([k]) => (groups[k] ? groups[k].sum_page : 0)), 1);
      const rows = gdefs.map(([k, label]) => {
        const g = groups[k] || { max_pages: 0, sum_page: 0 };
        const pct = (g.sum_page / maxPage) * 100;
        return `<tr><td style="text-align:left">${esc(label)}</td>` +
          `<td><span class="microbar"><div style="width:${pct.toFixed(1)}%"></div></span> ${F.fmtBytes(g.sum_page)}</td>` +
          `<td>${F.fmtNum(g.max_pages, 0)}</td></tr>`;
      }).join("");
      const rc = v.ratio_counts || {};
      html += `<h3>V4 分层结构(compress_ratios)</h3>
        <table class="data"><thead><tr><th style="text-align:left">cache-spec 组</th><th>组页和/块</th><th>max_pages @mml</th></tr></thead>
        <tbody>${rows}</tbody></table>
        <p class="hint">层构成:r0=${rc.r0} / r4=${rc.r4} / r128=${rc.r128};层元组 ${v.num_layer_tuples} × ${F.fmtBytes(v.layer_tuple_page_bytes)} = pool_bpb ${F.fmtBytes(v.pool_bytes_per_block)};steady=${c.steady_blocks_per_request},transient=${c.transient_blocks_per_pool}(×mcb${c.max_concurrent_batches}=${c.transient_blocks_runtime});launch block=${v.launch_block_size ?? "缺省"} → 生效 ${v.block_size_resolved}(${v.device_family})。</p>`;
    } else if (kv.glm_dsa_structural) {
      const g = kv.glm_dsa_structural;
      const ic = g.indexer_counts || {};
      html += `<h3>GLM-DSA 结构(MLA + sparse indexer)</h3>
        <table class="data"><thead><tr><th style="text-align:left">页型</th><th>层数</th><th>每层页/块</th><th>小计</th></tr></thead>
        <tbody>
          <tr><td style="text-align:left">full(含 indexer K)</td><td>${ic.full}</td><td>${F.fmtBytes(g.full_page_bytes)}</td><td>${F.fmtBytes((ic.full || 0) * g.full_page_bytes)}</td></tr>
          <tr><td style="text-align:left">shared(复用 indexer)</td><td>${ic.shared}</td><td>${F.fmtBytes(g.shared_page_bytes)}</td><td>${F.fmtBytes((ic.shared || 0) * g.shared_page_bytes)}</td></tr>
          <tr><td style="text-align:left">MTP(运行时启用)</td><td>${g.mtp_layers}</td><td>${F.fmtBytes(g.shared_page_bytes)}</td><td>${F.fmtBytes((g.mtp_layers || 0) * g.shared_page_bytes)}</td></tr>
        </tbody></table>
        <p class="hint">Σ页/块 = ${F.fmtBytes(g.sum_page_bytes_per_block)};MLA latent ${g.main_per_token_bytes} B/token + indexer K ${g.indexer_k_per_token_bytes} B/token(c8=${g.c8_mode});MLA 复制不 ÷TP,池为 per-rank。</p>`;
    } else {
      html += `<h3>块布局(GQA 单常数)</h3>
        <table class="data"><thead><tr><th style="text-align:left">项</th><th>值</th></tr></thead><tbody>
        <tr><td style="text-align:left">KV 层数 / 总层数</td><td>${esc(kv.num_kv_layers)} / ${esc(kv.num_hidden_layers)}(${esc(kv.num_kv_layers_source)})</td></tr>
        <tr><td style="text-align:left">hybrid 线性层</td><td>${esc(kv.num_linear_attn_layers)} 层,${esc(kv.num_linear_groups)} 组(kv_group_size=${esc(kv.kv_group_size)})</td></tr>
        <tr><td style="text-align:left">block_size</td><td>${c.block_size}${kv.kv_page_alignment_factor ? ",页对齐 ×" + F.fmtNum(kv.kv_page_alignment_factor, 5) : ""}</td></tr>
        <tr><td style="text-align:left">每请求 overhead</td><td>sizing ${c.overhead_blocks} / runtime ${kv.overhead_blocks_runtime}(${esc(kv.overhead_source)})</td></tr>
        <tr><td style="text-align:left">mamba 模式</td><td>${esc(kv.mamba_cache_mode === null ? "—" : kv.mamba_cache_mode)}</td></tr>
        </tbody></table>`;
    }

    // ---------- 权重拆解 ----------
    const split = dget(c, "weight_per_rank_split", null);
    if (split && Object.keys(split).length) {
      const rows = Object.keys(split).map((k) => {
        const item = split[k];
        const perRank = item[0], rule = item[1], full = item.length > 2 ? item[2] : null;
        return `<tr><td style="text-align:left">${esc(k)}</td><td>${F.fmtGiB(perRank, 3)}</td>` +
          `<td style="text-align:left">${esc(rule)}</td>` +
          `<td>${full === null || full === undefined ? "—" : F.fmtGiB(full, 2)}</td></tr>`;
      }).join("");
      html += `<h3>权重分片(每 rank)</h3>
        <table class="data"><thead><tr><th style="text-align:left">组件</th><th>每 rank</th><th style="text-align:left">分片规则</th><th>全量</th></tr></thead>
        <tbody>${rows}</tbody></table>`;
    }
    const wb = dget(kv, "weight_breakdown", null);
    if (wb && Object.keys(wb).length) {
      const pick = ["weight_gb", "weight_gb_marketed_only", "quant_ffn_gb", "full_attn_gb", "linear_attn_gb",
        "embedding_lm_head_gb", "mtp_gb", "vision_gb", "router_gate_gb", "w4a8_scale_offset_gb"];
      const rows = pick.filter((k) => wb[k] !== undefined && wb[k] !== null)
        .map((k) => `<tr><td style="text-align:left">${esc(k)}</td><td>${esc(String(wb[k]))}</td></tr>`).join("");
      if (rows) html += `<h3>权重推导明细(weight_breakdown)</h3>
        <table class="data"><thead><tr><th style="text-align:left">字段</th><th style="text-align:left">值</th></tr></thead><tbody>${rows}</tbody></table>`;
    }

    document.getElementById("structure").innerHTML = html;
  }

  KVC.structure = { render };
})(globalThis);

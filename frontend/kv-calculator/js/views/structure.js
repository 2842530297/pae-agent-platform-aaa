/* structure.js — C4 结构分解:按分支渲染(V4 六组页 / GLM 双页型 / legacy 布局)+ 权重拆解表。 */
;(function (global) {
  "use strict";
  const KVC = (global.KVC = global.KVC || {});
  const F = KVC.format;
  const { dget } = KVC.util;

  function esc(s) { return F.escapeHtml(String(s)); }

  function render(kv) {
    const c = kv.combinations[0];
    const G = (x) => F.fmtBytes(x);
    // row(项, 公式, 计算, 值):公式列 muted 小字说明"如何算";计算列为实际数字算式
    const row = (name, formula, calc, val, strong) =>
      `<tr${strong ? ' class="total-row"' : ""}><td style="text-align:left">${name}</td>` +
      `<td class="f-sym">${formula}</td>` +
      `<td style="text-align:left">${calc}</td><td>${strong ? `<b>${val}</b>` : val}</td></tr>`;
    const blockHtml = (rows) => `
      <table class="data"><thead><tr><th style="text-align:left">项</th><th style="text-align:left">公式</th>` +
      `<th style="text-align:left">计算</th><th>值</th></tr></thead>
      <tbody>${rows.join("")}</tbody></table>`;
    let html = "";

    // ---------- Per Token Size 预估 ----------
    const bpt = kv.kv_bytes_per_token;
    if (kv.v4_structural) {
      const v = kv.v4_structural;
      const blk = v.block_size_resolved || 32;
      // 页大小直接取引擎解析后的 pad1/pad2(A5 fp8 压缩页 ≠ bf16 main 页,不能用
      // block×head_dim×2 反推,否则 A5 的 indexer 页会被算成 0)。
      const mainPage = v.page_t2_bytes || (blk * (kv.num_key_value_heads || 1) * (kv.head_dim || 0) * 2);
      const idxPage = (v.page_t1_bytes !== undefined && v.page_t1_bytes !== null)
        ? v.page_t1_bytes : Math.max(0, (v.layer_tuple_page_bytes || 0) - mainPage);
      const kvDt = v.kv_cache_dtype || "bf16";
      html += blockHtml([
        row("主/状态页 (pad2)", `芯片页表 · ${kvDt}`,
          `page_t2`, G(mainPage)),
        row("Indexer 页 (pad1)", "indexer K + scale",
          `page_t1`, G(idxPage)),
        row("层元组页", "pad2 + pad1",
          `${G(mainPage)} + ${G(idxPage)}`, G(v.layer_tuple_page_bytes)),
        row("pool_bpb", "层元组页 × 层数元组",
          `${G(v.layer_tuple_page_bytes)} × ${v.num_layer_tuples}`, G(v.pool_bytes_per_block)),
        row("Per Token Size", "pool_bpb ÷ block",
          `${G(v.pool_bytes_per_block)} ÷ ${blk}`, G(bpt), true),
      ]);
    } else if (kv.glm_dsa_structural) {
      const g = kv.glm_dsa_structural;
      const ic = g.indexer_counts || {};
      const blk = g.block_size_resolved || 128;
      const idxTok = g.indexer_k_per_token_bytes + g.indexer_scale_per_token_bytes;
      const lora = dget(kv, "kv_lora_rank", null), rope = dget(kv, "qk_rope_head_dim", null);
      const mainCalc = (lora && rope) ? `(${lora} + ${rope}) × 2 B` : `${g.main_per_token_bytes / 2} × 2 B`;
      const mtpN = g.mtp_layers || 0;
      html += blockHtml([
        row("MLA 主页", "(kv_lora_rank + qk_rope) × dtype", mainCalc,
          `${g.main_per_token_bytes} B`),
        row("indexer", "index_head_dim × int8 + scale × fp16",
          `${g.indexer_k_per_token_bytes} × 1 B + ${g.indexer_scale_per_token_bytes} B`, `${idxTok} B`),
        row(`full 层 × ${ic.full}`, "block × (主页 + indexer)",
          `${blk} × (${g.main_per_token_bytes} + ${idxTok})`, G(g.full_page_bytes)),
        row(`shared 层 × ${ic.shared}`, "block × 主页(共享 KV,无 indexer)",
          `${blk} × ${g.main_per_token_bytes}`, G(g.shared_page_bytes)),
        ...(mtpN ? [row(`MTP 层 × ${mtpN}`, "block × 主页",
          `${blk} × ${g.main_per_token_bytes}`, G(mtpN * g.shared_page_bytes))] : []),
        row("Σ页/块", "full数 × full页 + (shared+MTP)数 × shared页",
          `${ic.full} × ${G(g.full_page_bytes)} + ${ic.shared + mtpN} × ${G(g.shared_page_bytes)}`,
          G(g.sum_page_bytes_per_block), true),
        row("Per Token Size", "Σ页/块 ÷ block",
          `${G(g.sum_page_bytes_per_block)} ÷ ${blk}`, G(g.sum_page_bytes_per_block / blk), true),
      ]);
    } else {
      const denom = 2 * (kv.num_key_value_heads || 0) * (kv.head_dim || 0) * 2;
      const layersEq = denom ? bpt / denom : 0;
      const rows = [
        row("Per Token Size", "2(K+V) × KV层数 × kv_heads × head_dim × dtype",
          `2 × ${F.fmtNum(layersEq, 0)} × ${kv.num_key_value_heads} × ${kv.head_dim} × 2 B`, G(bpt), true),
      ];
      if (kv.kv_page_alignment_factor && kv.kv_page_alignment_factor !== 1) {
        rows.push(row("页对齐", "Per Token × 页对齐因子",
          `${G(bpt)} × ${F.fmtNum(kv.kv_page_alignment_factor, 5)}`, "—"));
      }
      html += blockHtml(rows);
    }

    document.getElementById("structure").innerHTML = html;
  }

  /** KV Cache Size 预估(独立面板 #kv-size):num_gpu_blocks → 准入块数 → 准入并发 → KV Cache Size。 */
  function renderKvSize(kv) {
    const host = document.getElementById("kv-size");
    if (!host) return;
    const c = kv.combinations[0];
    const G = (x) => F.fmtBytes(x);
    const row = (name, formula, calc, val, strong) =>
      `<tr${strong ? ' class="total-row"' : ""}><td style="text-align:left">${name}</td>` +
      `<td class="f-sym">${formula}</td>` +
      `<td style="text-align:left">${calc}</td><td>${strong ? `<b>${val}</b>` : val}</td></tr>`;
    const nb = dget(c, "num_blocks", null);
    const mc = dget(c, "max_concurrency_vllm", null);
    const kvs = dget(c, "kv_cache_size", null);
    const mml = dget(kv, "max_model_len", null);
    if (!(nb && mc && kvs && mml)) { host.innerHTML = ""; return; }
    const v4 = dget(c, "v4_layout", null);
    const v41 = dget(c, "v41_layout", null);
    // V4.1 直接用引擎算出的准入块数(required),其余分支按 num_blocks ÷ 准入并发反算
    const nbpr = (v41 && dget(c, "num_blocks_per_request", null))
      ? Math.trunc(c.num_blocks_per_request)
      : Math.round(nb / mc);
    const perBlock = v4 ? v4.pool_bytes_per_block
      : (v41 ? v41.pool_bytes_per_block : c.block_size * (kv.kv_bytes_per_token || 0));
    host.innerHTML = `
      <table class="data"><thead><tr><th style="text-align:left">项</th><th style="text-align:left">公式</th>` +
      `<th style="text-align:left">计算</th><th>值</th></tr></thead><tbody>${[
        row("num_gpu_blocks", "⌊可用 KV ÷ 每 block 字节⌋",
          `${F.fmtGiB(c.available_kv_gb)} ÷ ${G(perBlock)}`, String(nb)),
        row("每请求准入块数", "Σ_组 ⌈满长度请求字节 ÷ 组页字节⌉",
          v4 ? "6 组求和（window 组取 window−1+in_flight）"
            : (v41 ? "cdiv(prompt, block) + 1 + 11 × swa 窗口组" : "num_blocks ÷ 准入并发（反算）"),
          String(nbpr)),
        row("准入并发", "num_gpu_blocks ÷ 每请求准入块数",
          `${nb} ÷ ${nbpr}`, F.fmtNum(mc, 3)),
        row("KV Cache Size", "准入并发 × max_model_len",
          `${F.fmtNum(mc, 3)} × ${F.fmtTokens(mml)}`, F.fmtTokens(kvs), true),
      ].join("")}</tbody></table>`;
  }

  /** 权重分片表(独立面板 #weight-split)。列:组件 / 全量权重 / 分片规则 / 每卡权重。 */
  function renderWeightSplit(kv) {
    const host = document.getElementById("weight-split");
    if (!host) return;
    const c = kv.combinations[0];
    // 文档风格逐模块表:模块 / 计算式 / 全模型 B / 分片 / 每卡 B
    const wr = dget(c, "weight_rows", null);
    if (wr && Array.isArray(wr.rows) && wr.rows.length) {
      const byte = (v) => Math.trunc(Number(v || 0)).toLocaleString("en-US");
      // 固定列宽(见 style.css #weight-split):窄窗口下公式列换行,表格不撑破面板
      const headW =
        `<table class="data"><colgroup><col style="width:22%"><col style="width:32%">` +
        `<col style="width:15%"><col style="width:15%"><col style="width:16%"></colgroup>` +
        `<thead><tr><th style="text-align:left">模块</th>` +
        `<th style="text-align:left">计算式</th><th>全模型 B</th>` +
        `<th style="text-align:left">分片</th><th>每卡 B</th></tr></thead><tbody>`;
      const body = wr.rows.map((r) =>
        `<tr><td style="text-align:left">${esc(r.module)}</td>` +
        `<td style="text-align:left"><code>${esc(r.formula)}</code></td>` +
        `<td>${byte(r.full_bytes)}</td>` +
        `<td style="text-align:left">${esc(r.shard)}</td>` +
        `<td>${byte(r.per_bytes)}</td></tr>`).join("");
      const totalW = `<tr class="total-row"><td style="text-align:left">合计</td><td></td>` +
        `<td>${byte(wr.total_full_bytes)}（${F.fmtGiB(wr.total_full_bytes / 1073741824, 3)}）</td>` +
        `<td></td><td>${byte(wr.total_per_bytes)}（${F.fmtGiB(wr.total_per_bytes / 1073741824, 4)}）</td></tr>`;
      const noteW = `<p class="hint">结构合计 ${F.fmtGiB(wr.total_per_bytes / 1073741824, 4)}；` +
        `当前每卡权重 ${F.fmtGiB(c.weight_per_npu_gb, 2)}（若来自日志锚点，差额为加载对齐/运行时缓冲）。</p>`;
      host.innerHTML = headW + body + totalW + `</tbody></table>` + noteW;
      return;
    }
    const split = dget(c, "weight_per_rank_split", null);
    const head =
      `<table class="data"><colgroup><col style="width:24%"><col style="width:16%">` +
      `<col style="width:40%"><col style="width:20%"></colgroup>` +
      `<thead><tr><th style="text-align:left">组件</th>` +
      `<th>全量权重</th><th style="text-align:left">分片规则</th><th>每卡权重</th></tr></thead><tbody>`;
    if (split && Object.keys(split).length) {
      const wb = dget(kv, "weight_breakdown", null);
      const sb = (wb && dget(wb, "w4a8_scale_offset_breakdown", null)) || null;
      // 全量推导:引擎 3 元组直接用;2 元组按规则反推(÷EP×N / ÷TP×N / 复制×1);
      // ep-split/随组件 的混合分片从 weight_breakdown 补,取不到则 "—"。
      const fullOf = (key, item) => {
        if (item.length > 2 && item[2] !== null && item[2] !== undefined) return item[2];
        const per = item[0], rule = String(item[1] || "");
        if (rule.includes("随组件")) {
          return wb ? (dget(wb, "w4a8_scale_offset_gb", null) ?? null) : null;
        }
        if (rule.includes("ep-split")) {   // "MTP 头":mtp + w4a8 scale 的 mtp 份
          if (!wb) return null;
          return (dget(wb, "mtp_gb", null) || 0)
            + ((sb ? dget(sb, "mtp_gb", null) : null) || 0);
        }
        let m = rule.match(/÷EP(\d+)/);
        if (m) return per * parseInt(m[1], 10);
        m = rule.match(/÷TP(\d+)/);
        if (m) return per * parseInt(m[1], 10);
        if (rule === "复制") return per;
        return null;
      };
      const rows = Object.keys(split).map((k) => {
        const item = split[k];
        const per = item[0], rule = item[1];
        const full = fullOf(k, item);
        return { full, html: `<tr><td style="text-align:left">${esc(k)}</td>` +
          `<td>${full === null || full === undefined ? "—" : F.fmtGiB(full, 2)}</td>` +
          `<td style="text-align:left">${esc(rule)}</td>` +
          `<td>${F.fmtGiB(per, 3)}</td></tr>` };
      });
      // 合计行:全量 = 可推导行的全量之和(有 "—" 行时加 ≈);每卡 = weight_per_npu_gb
      const fulls = rows.map((r) => r.full).filter((v) => v !== null && v !== undefined);
      const hasMissing = fulls.length < rows.length;
      const totalFull = fulls.reduce((a, b) => a + b, 0);
      const totalRow = `<tr class="total-row"><td style="text-align:left">合计</td>` +
        `<td>${hasMissing ? "≈ " : ""}${F.fmtGiB(totalFull, 2)}</td>` +
        `<td></td>` +
        `<td>${F.fmtGiB(c.weight_per_npu_gb)}</td></tr>`;
      host.innerHTML = head + rows.map((r) => r.html).join("") + totalRow +
        `</tbody></table>`;
    } else {
      host.innerHTML = `<p class="hint">无组件分片数据,朴素口径 weight_gb/TP = ${F.fmtGiB(c.weight_per_npu_gb)}。</p>`;
    }
  }

  KVC.structure = { render, renderWeightSplit, renderKvSize };
})(globalThis);

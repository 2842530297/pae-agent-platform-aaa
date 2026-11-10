/* host_memory.js — 单卡显存构成(移植 Eco-Sphere/infer-memory-visualizer 的显存台账)。
 *
 * 原工具口径:权重(safetensors header 求和)+ KV 需求(tokens×并发)+ 激活 + HCCL
 *   + ACLGraph + CANN + Device OS。
 * 本页按 vLLM worker 的实际记账口径修正:
 *   权重      → 逐模块结构推导(vLLM-Ascend 并行类),不用通用 ÷TP;
 *   KV        → vLLM 块池(num_gpu_blocks × 每 block 字节),不用 tokens×并发需求;
 *   激活      → 引擎实测校准值(原公式漏 attention workspace / draft);
 *   非 torch  → 引擎 non-torch(已含 CANN/HCCL/torch 非托管),HCCL 各项作参考明细;
 *   ACLGraph  → V4 用实测 1.11 GiB,其余按 graph_count÷5×0.27 GB;
 *   Device OS → 引擎 OS 预留(名义 HBM − 设备可见);
 * 并在末尾给出 prefix cache = 0 的最大并发推导(原工具没有并发预估)。 */
;(function (global) {
  "use strict";
  const KVC = (global.KVC = global.KVC || {});
  const F = KVC.format;
  const { dget } = KVC.util;


  /** 当前模型/自定义 config(拍平 text_config 等嵌套)。 */
  function innerConfig() {
    const st = KVC.app && KVC.app.state;
    if (!st) return null;
    const raw = (st.currentModel && st.currentModel.model_config) || null;
    if (!raw) return null;
    let inner = KVC.profile.unwrapModelConfig(raw);
    for (const nest of ["text_config", "llm_config", "language_config"]) {
      if (inner && typeof inner[nest] === "object" && inner[nest] !== null) { inner = inner[nest]; break; }
    }
    return (inner && typeof inner === "object") ? inner : null;
  }

  const num = (v) => (v !== null && v !== undefined && Number.isFinite(Number(v))) ? Number(v) : null;

  /** Max Concurrency 之后的显存组成卡片:与 KPI 同在一个 4 列栅格里,追加在末尾。 */
  function renderMetrics(items, total) {
    const host = document.getElementById("kpi-tiles");
    if (!host) return;
    const cards = items.map((it) => {
      const label = String(it[0]);
      const val = Number(it[1]) || 0;
      const color = it[2];
      const pct = total > 0 ? (val / total * 100).toFixed(1) : "0.0";
      return `<div class="kpi mem-kpi" style="--accent:${color}">` +
        `<span class="kpi-label">${F.escapeHtml(label)}</span>` +
        `<div class="kpi-row"><span class="kpi-value mid">${total > 0 ? F.fmtNum(val, 3) + " GiB" : "0"}</span></div>` +
        `<div class="kpi-row sub"><span class="kpi-sub">${pct}% of total</span></div>` +
        `</div>`;
    }).join("");
    if (typeof host.insertAdjacentHTML === "function") host.insertAdjacentHTML("beforeend", cards);
    else host.innerHTML += cards;
  }

  function render(kv) {
    const host = document.getElementById("host-memory");
    if (!host) return;
    const c = (kv.combinations && kv.combinations[0]) || null;
    if (!c) { host.innerHTML = ""; return; }
    // 权重清单加载中:所有结果显示为 0
    if (KVC.app && KVC.app.state && KVC.app.state.zeroMode) {
      const hero = document.getElementById("hero-memory");
      const modelName = (KVC.app && KVC.app.state && KVC.app.state.currentModel
        && KVC.app.state.currentModel.name) || "";
      if (hero) {
        hero.innerHTML = `<span class="hero-eyebrow">Estimated KV Cache Memory</span>` +
          `<div class="hero-total"><strong>0</strong><span>GiB</span></div>` +
          `<p class="hero-sub">${F.escapeHtml(modelName)}</p>`;
      }
      renderMetrics([
        ["权重占用", 0, "var(--pie-weight)"],
        ["KV + Index Cache", 0, "var(--pie-kv)"],
        ["激活占用", 0, "var(--pie-act)"],
        ["HCCL buffer", 0, "var(--pie-nontorch)"],
        ["ACLGraph 占用", 0, "var(--pie-os)"],
        ["CANN + PTA + 算子", 0, "var(--seq-2)"],
        ["Device OS", 0, "var(--pie-rest)"],
      ], 0);
      const cc = document.getElementById("concurrency");
      if (cc) {
        cc.innerHTML = `<table class="data"><thead><tr><th style="text-align:left">项目</th>` +
          `<th>值</th></tr></thead><tbody>` +
          ["num_gpu_blocks", "每请求块数（运行时）", "max_num_seqs", "最大并发"]
            .map((k) => `<tr><td style="text-align:left">${k}</td><td>0</td></tr>`).join("") +
          `</tbody></table>`;
      }
      const sh0 = document.getElementById("mem-stack");
      if (sh0) sh0.innerHTML = "";
      const zeroBoxes = ["KV + Index Cache", "激活占用", "HCCL buffer",
        "ACLGraph 占用", "CANN + PTA + 算子", "Device OS"].map((k) =>
        `<div class="mem-detail"><div class="md-head"><span class="md-label">${k}</span>` +
        `<span class="md-value">0</span></div><div class="md-pct">0.0% of total</div></div>`).join("");
      host.innerHTML = `<div class="mem-details">${zeroBoxes}</div>`;
      const mt0 = document.getElementById("mem-total");
      if (mt0) mt0.textContent = "0 GiB";
      const wt0 = document.getElementById("weight-split-total");
      if (wt0) wt0.textContent = "0 GiB";
      return;
    }

    const dp = Math.max(1, Math.trunc(c.dp || 1));
    const tp = Math.max(1, Math.trunc(c.tp || 1));
    const ep = Math.max(1, Math.trunc(c.ep || c.tp || 1));
    const deviceHbm = num(kv.npu_hbm_gb) || 0;
    const mnbts = num(c.max_num_batched_tokens) || 8192;
    const maxBS = Math.trunc(c.max_num_seqs || (c.effective_concurrency && c.effective_concurrency.max_num_seqs) || 64);
    const GIB = 1024 * 1024 * 1024, MB = 1024 * 1024;

    // ---- visualizer 口径的运行时组件 ----
    const cfg = innerConfig() || {};
    const hidden = num(cfg.hidden_size) || 0;
    const layers = num(cfg.num_hidden_layers) || 0;
    const hd = num(cfg.head_dim) || num(cfg.head_size) || (hidden && cfg.num_attention_heads ? hidden / cfg.num_attention_heads : 0);
    const kvh = num(cfg.num_key_value_heads) || 1;
    const topk = num(cfg.num_experts_per_tok) || num(cfg.moe_topk) || 0;
    const nExp = num(cfg.n_routed_experts) || num(cfg.num_experts) || num(cfg.num_local_experts) || 0;
    const localExp = nExp ? nExp / ep : 0;
    const kvTokens = 131072, kvSeqs = 8;   // visualizer 默认:128k tokens × 8 并发
    let kvBytes = 0, idxBytes = 0;
    let kvFormula = "", idxFormula = "";
    const fmtN = (v) => Number(v).toLocaleString("en-US");
    const ratios = Array.isArray(cfg.compress_ratios) ? cfg.compress_ratios : null;
    if (ratios && ratios.length && hd) {
      const window = num(cfg.sliding_window) || 128;
      const ihd = num(cfg.index_head_dim) || 128;
      const L = ratios.slice(0, layers || ratios.length);
      let slidingElements = 0, compressedElements = 0;
      L.forEach((r) => { slidingElements += window; if (r > 0) compressedElements += Math.floor(kvTokens / r); });
      kvBytes = kvSeqs * (slidingElements + compressedElements) * hd * 1 / tp;
      const nR4 = L.filter((r) => r === 4).length;
      idxBytes = kvSeqs * nR4 * Math.floor(kvTokens / 4) * ihd;
      kvFormula = `seqs(${kvSeqs}) × [Σsliding_window(${fmtN(slidingElements)}) + Σ⌊tokens(${fmtN(kvTokens)})÷ratio⌋(${fmtN(compressedElements)})] × head_dim(${hd}) × 1 B ÷ TP(${tp})`;
      idxFormula = `seqs(${kvSeqs}) × ratio4_layers(${nR4}) × ⌊tokens÷4⌋(${fmtN(Math.floor(kvTokens / 4))}) × index_head_dim(${ihd}) × 1 B`;
    } else if (layers && hd) {
      kvBytes = kvSeqs * kvTokens * layers * 2 * Math.max(1, kvh / tp) * hd * 2;
      kvFormula = `seqs(${kvSeqs}) × tokens(${fmtN(kvTokens)}) × layers(${layers}) × 2 × max(1, kv_heads(${kvh})÷TP(${tp})) × head_dim(${hd}) × 2 B`;
    }
    const kvIndex = (kvBytes + idxBytes) / GIB;
    // 激活 / HCCL / ACLGraph / CANN 与引擎预算链共用 infer-memory-visualizer 公式
    const mem = KVC.memModel
      ? KVC.memModel.compute({ hidden, topk, nExp, dp, tp, ep, mnbts, maxBS })
      : { activation: 0, hccl: 0, aclgraph: 0, cann: 0, os: 4.25 };
    const activation = mem.activation;
    const hccl = mem.hccl;
    const graph = mem.aclgraph;
    const cann = mem.cann;
    const osReserved = mem.os;

    // 权重:优先用权重分片表(实读 checkpoint)的每卡合计,保证两个面板一致
    const ckW = (KVC.app && KVC.app.state && KVC.app.state.checkpointWeightBytes) || 0;
    const weight = ckW > 0 ? ckW / GIB : (num(c.weight_per_npu_gb) || 0);
    const total = weight + kvIndex + activation + hccl + graph + cann + osReserved;
    const g = (x) => F.fmtGiB(x, 3);
    const pct = deviceHbm ? ((total / deviceHbm) * 100).toFixed(1) : "—";
    // Hero
    {
      const hero = document.getElementById("hero-memory");
      const modelName = (KVC.app && KVC.app.state && KVC.app.state.currentModel
        && KVC.app.state.currentModel.name) || "";
      if (hero) {
        const kvMem = Number(c.available_kv_gb) || 0;
        const kvPct = deviceHbm ? (kvMem / deviceHbm * 100).toFixed(1) : "—";
        hero.innerHTML =
          `<span class="hero-eyebrow">Estimated KV Cache Memory</span>` +
          `<div class="hero-total"><strong>${F.fmtNum(kvMem, 2)}</strong><span>GiB</span></div>` +
          `<p class="hero-sub">${F.escapeHtml(modelName)} · TP${tp} / DP${dp} / EP${ep}` +
          ` · 占设备 HBM ${deviceHbm ? deviceHbm.toFixed(0) : "?"} GiB 的 ${kvPct}%</p>`;
      }
    }
    // 分步计算(参考 infer-memory-visualizer:每个分量若干步,每步给出代入值与中间结果)。
    // 权重占用由「权重分片」子方框承载,这里不再单列。
    const B = (x) => `${Math.round(x).toLocaleString("en-US")} B`;
    const steps = [];
    // ---- KV + Index Cache ----
    {
      const st = [];
      if (ratios && ratios.length && hd) {
        const window = num(cfg.sliding_window) || 128;
        const ihd = num(cfg.index_head_dim) || 128;
        const L = ratios.slice(0, layers || ratios.length);
        let sliding = 0, compressed = 0;
        L.forEach((r) => { sliding += window; if (r > 0) compressed += Math.floor(kvTokens / r); });
        const elems = sliding + compressed;
        const nR4 = L.filter((r) => r === 4).length;
        st.push(["① 缓存元素数",
          `seqs(${kvSeqs}) × [Σsliding_window(${fmtN(sliding)}) + Σ⌊tokens(${fmtN(kvTokens)}) ÷ ratio⌋(${fmtN(compressed)})]`,
          fmtN(kvSeqs * elems)]);
        st.push(["② KV 字节",
          `元素数(${fmtN(kvSeqs * elems)}) × head_dim(${hd}) × 1 B ÷ TP(${tp})`,
          B(kvBytes)]);
        st.push(["③ Index 字节",
          `seqs(${kvSeqs}) × ratio4_layers(${nR4}) × ⌊tokens ÷ 4⌋(${fmtN(Math.floor(kvTokens / 4))}) × index_head_dim(${ihd}) × 1 B`,
          B(idxBytes)]);
      } else if (layers && hd) {
        st.push(["① KV 字节",
          `seqs(${kvSeqs}) × tokens(${fmtN(kvTokens)}) × layers(${layers}) × 2 × max(1, kv_heads(${kvh}) ÷ TP(${tp})) × head_dim(${hd}) × 2 B`,
          B(kvBytes)]);
      }
      steps.push({ label: "KV + Index Cache", value: kvIndex, color: "var(--pie-kv)", steps: st });
    }
    // ---- 激活占用 ----
    {
      const actBase = 2 * 2 * hidden * mnbts;
      const actMoe = topk > 0 ? 4 * 2 * dp * mnbts * topk / ep * hidden : 0;
      const st = [["① 基础项", `2 × 2 B × hidden(${hidden}) × mnbts(${mnbts})`, B(actBase)]];
      if (actMoe > 0) {
        st.push(["② MoE 路由项",
          `4 × 2 B × DP(${dp}) × mnbts(${mnbts}) × top_k(${topk}) ÷ EP(${ep}) × hidden(${hidden})`,
          B(actMoe)]);
      }
      steps.push({ label: "激活占用", value: activation, color: "var(--pie-act)", steps: st });
    }
    // ---- HCCL buffer ----
    {
      const align = (v, a) => Math.ceil(v / a) * a;
      const dpBuf = Math.max(Math.ceil((dp + 1) * 4 / MB), 50) * 2 * MB;
      const mc2 = 2 * (localExp * maxBS * ep * align(align(2 * hidden, 32) + 64, 512)
        + topk * maxBS * align(2 * hidden, 512));
      const st = [
        ["① DP 通信缓冲", `max(⌈(DP(${dp})+1) × 4 B ÷ 1 MiB⌉, 50) × 2 MiB`, B(dpBuf)],
        ["② 固定开销", `800 MiB`, B(800 * MB)],
      ];
      if (mc2 > 0) {
        st.push(["③ MC2 专家通信",
          `2 × (local_exp(${localExp}) × max_bs(${maxBS}) × EP(${ep}) × align512(align32(2×hidden)+64) + top_k(${topk}) × max_bs × align512(2×hidden))`,
          B(mc2)]);
      }
      steps.push({ label: "HCCL buffer", value: hccl, color: "var(--pie-nontorch)", steps: st });
    }
    const gibv = (x) => `${F.fmtNum(x, 3)} GiB`;
    steps.push({ label: "ACLGraph 占用", value: graph, color: "var(--pie-os)",
      steps: [["① 图捕获", `0.27 GB × graph(5) ÷ 5`, gibv(graph)]] });
    steps.push({ label: "CANN + PTA + 算子", value: cann, color: "var(--seq-2)",
      steps: [["① 常量项", `CANN context + PTA + 算子`, gibv(cann)]] });
    steps.push({ label: "Device OS", value: osReserved, color: "var(--pie-rest)",
      steps: [["① 常量项", `Device OS 预留`, gibv(osReserved)]] });

    // 指标卡:权重占用 + 各分量(MEMORY MAP 里权重由「权重分片」方框承载,这里保留卡片)
    renderMetrics([["权重占用", weight, "var(--pie-weight)"]]
      .concat(steps.map((d) => [d.label, d.value, d.color])), total);
    const segs = [
      ["权重", weight, "var(--pie-weight)"],
      ["KV + Index", kvIndex, "var(--pie-kv)"],
      ["激活", activation, "var(--pie-act)"],
      ["HCCL", hccl, "var(--pie-nontorch)"],
      ["ACLGraph", graph, "var(--pie-os)"],
      ["CANN", cann, "var(--seq-2)"],
      ["Device OS", osReserved, "var(--pie-rest)"],
    ].filter((s) => s[1] > 0 && total > 0);
    const stackHtml = `<div class="mem-stack" aria-label="显存构成比例">` +
      segs.map((s) => `<div style="width:${(s[1] / total * 100).toFixed(2)}%;background:${s[2]}" title="${s[0]}: ${g(s[1])}"></div>`).join("") +
      `</div><div class="mem-legend">` +
      segs.map((s) => `<span><i style="background:${s[2]}"></i>${s[0]} ${g(s[1])}</span>`).join("") +
      `</div>`;
    const boxHtml = `<div class="mem-details">` + steps.map((d) => {
      const pctD = total > 0 ? (d.value / total * 100).toFixed(1) : "0.0";
      const stepRows = d.steps.map((st) =>
        `<div class="md-step"><span class="md-step-k">${F.escapeHtml(st[0])}</span>` +
        `<code>${F.escapeHtml(st[1])}</code>` +
        `<span class="md-step-v">${F.escapeHtml(st[2])}</span></div>`).join("");
      return `<div class="mem-detail">` +
        `<div class="md-head"><span class="md-label"><i style="background:${d.color}"></i>${F.escapeHtml(d.label)}</span>` +
        `<span class="md-value">${F.fmtNum(d.value, 3)} GiB</span></div>` +
        `<div class="md-pct">${pctD}% of total</div>` +
        stepRows +
        `</div>`;
    }).join("") + `</div>`;
    const mt = document.getElementById("mem-total");
    if (mt) mt.textContent = `${F.fmtNum(total, 3)} GiB · ${pct}%`;
    const wt = document.getElementById("weight-split-total");
    if (wt) wt.textContent = `${F.fmtNum(weight, 3)} GiB`;
    // 并发(引擎口径)
    const ec = dget(c, "effective_concurrency", null);
    const sw0 = ec && ec.sweep && ec.sweep.length ? ec.sweep[0] : null;
    const nb = num(c.num_blocks) || 0;
    const mns = ec && ec.max_num_seqs != null ? Number(ec.max_num_seqs) : num(c.max_num_seqs);
    const conc = sw0 ? sw0.effective_concurrency : null;
    const cc = document.getElementById("concurrency");
    if (cc) {
      const row = (name, val) =>
        `<tr><td style="text-align:left">${name}</td><td>${val}</td></tr>`;
      cc.innerHTML =
        `<table class="data"><thead><tr><th style="text-align:left">项目</th><th>值</th></tr></thead><tbody>` +
        row("num_gpu_blocks", String(nb)) +
        row("每请求块数（运行时）",
          c.v4_layout
            ? `稳态 ${sw0 ? sw0.steady_blocks : "—"} + 瞬态 ${c.transient_blocks_runtime}`
            : (c.per_request_blocks != null ? String(c.per_request_blocks) : "—"))
        + row("max_num_seqs", String(mns != null ? mns : "—"))
        + row("最大并发", String(conc != null ? conc : "—"))
        + `</tbody></table>`;
    }
    const stackHost = document.getElementById("mem-stack");
    if (stackHost) stackHost.innerHTML = stackHtml;
    host.innerHTML = boxHtml;
  }

  KVC.hostMemory = { render };
})(globalThis);

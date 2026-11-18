/* host_memory.js — 单卡显存构成(移植 Eco-Sphere/infer-memory-visualizer 的显存台账)。
 *
 * 原工具口径:权重(safetensors header 求和)+ KV 需求(tokens×并发)+ peak activation + HCCL
 *   + NPU graph memory + CANN + Device OS。
 * 本页按 vLLM worker 的实际记账口径修正:
 *   权重      → 逐模块结构推导(vLLM-Ascend 并行类),不用通用 ÷TP;
 *   KV        → vLLM 块池(num_gpu_blocks × 每 block 字节),不用 tokens×并发需求;
 *   peak activation → 引擎实测校准值(原公式漏 attention workspace / draft);
 *   非 torch  → 引擎 non-torch(已含 CANN/HCCL/torch 非托管),HCCL 各项作参考明细;
 *   NPU graph → 按 npu_graph_count÷5×0.27 GB(实测 950DT 8 卡 ≈3.89 GiB);
 *   Device OS → 引擎 OS 预留(名义 HBM − 设备可见);
 * 并在末尾给出 prefix cache = 0 的最大并发推导(原工具没有并发预估)。 */
;(function (global) {
  "use strict";
  const KVC = (global.KVC = global.KVC || {});
  const F = KVC.format;
  const { dget } = KVC.util;


  /** 当前模型/自定义 config(拍平 text_config 等嵌套)。
   *  目录模型(visualizer_catalog)用 ModelScope 实读 config 替换拍平配置,
   *  与 buildEffInput 同口径 —— 否则会丢掉 indexer_types / sparse_attention_config
   *  这类 catalog 生成物没带的字段。 */
  function innerConfig() {
    const st = KVC.app && KVC.app.state;
    if (!st) return null;
    const m = st.currentModel || null;
    const raw = (m && m.synthetic)
      ? (st.repoConfig || (st.currentVariant && st.currentVariant.config) || m.model_config || null)
      : ((m && m.model_config) || null);
    if (!raw) return null;
    let inner = KVC.profile.unwrapModelConfig(raw);
    for (const nest of ["text_config", "llm_config", "language_config"]) {
      if (inner && typeof inner[nest] === "object" && inner[nest] !== null) { inner = inner[nest]; break; }
    }
    return (inner && typeof inner === "object") ? inner : null;
  }

  const num = (v) => (v !== null && v !== undefined && Number.isFinite(Number(v))) ? Number(v) : null;

  /** Max Concurrency 之后的显存组成卡片:与 KPI 同在一个 4 列栅格里,追加在末尾。
   *  item = [label, value, color, display?, sub?];后两项可覆盖默认的 GiB / 百分比。 */
  function renderMetrics(items, total) {
    const host = document.getElementById("kpi-tiles");
    if (!host) return;
    const cards = items.map((it) => {
      const label = String(it[0]);
      const val = Number(it[1]) || 0;
      const color = it[2];
      const pct = total > 0 ? (val / total * 100).toFixed(1) : "0.0";
      const display = it[3] !== undefined ? String(it[3])
        : (total > 0 ? F.fmtNum(val, 3) + " GiB" : "0");
      const sub = it[4] !== undefined ? String(it[4]) : `${pct}% of total`;
      return `<div class="kpi mem-kpi" style="--accent:${color}">` +
        `<span class="kpi-label">${F.escapeHtml(label)}</span>` +
        `<div class="kpi-row"><span class="kpi-value mid">${F.escapeHtml(display)}</span></div>` +
        (sub ? `<div class="kpi-row sub"><span class="kpi-sub">${F.escapeHtml(sub)}</span></div>` : "") +
        `</div>`;
    }).join("");
    if (typeof host.insertAdjacentHTML === "function") host.insertAdjacentHTML("beforeend", cards);
    else host.innerHTML += cards;
  }

  /** V4.1 每 rank 能容纳的并发:1 + ⌊(N − required − shared) / running_held⌋。
   *  与引擎 layout_v41.v41MaxConcurrency 同一式子。 */
  function byBlocksV41(nb, required, shared, held) {
    if (!(held > 0)) return 0;
    return Math.max(0, 1 + Math.floor(Math.max(0, nb - required - shared) / held));
  }

  /** 最大并发预估(步骤表)。zero=true 时沿用同一套结构、所有数值置 0(加载中占位)。 */
  function renderConcurrency(kv, c, zero) {
    const cc = document.getElementById("concurrency");
    if (!cc) return;
    const ec = dget(c, "effective_concurrency", null);
    const sw0 = ec && ec.sweep && ec.sweep.length ? ec.sweep[0] : null;
    const isV4 = Boolean(c.v4_layout);
    // V4.1 走 full-sequence 准入：required(856) + running 集合物理平均持有(153)
    const isV41 = Boolean(c.v41_layout);
    const dpEff = Math.max(1, Math.trunc(c.dp || 1));
    const nb = zero ? 0 : (num(c.num_blocks) || 0);
    const mns = zero ? 0
      : (ec && ec.max_num_seqs != null ? Number(ec.max_num_seqs) : num(c.max_num_seqs));
    const conc = zero ? 0 : (sw0 ? sw0.effective_concurrency : null);
    const bs = zero ? 0 : (num(c.block_size) || 0);
    const bpb = zero ? 0 : (num(c.bytes_per_block) || 0);
    const steady = zero ? 0
      : (sw0 ? num(sw0.steady_blocks) || 0 : (num(c.per_request_blocks) || 0));
    const trans = zero ? 0 : (isV4 ? (num(c.transient_blocks_runtime) || 0) : 0);
    const shared = zero ? 0 : (sw0 ? (num(sw0.shared_prefix_blocks) || 0) : 0);
    const promptLen = zero ? 0
      : (sw0 && sw0.private_len != null ? Number(sw0.private_len)
        : ((num(kv.input_len) || 0) + (num(kv.output_len) || 0)));
    const usableNb = zero ? 0 : (nb > 0 ? nb - 1 : 0);
    const byBlocks = zero ? 0 : (steady > 0
      ? (isV41
        ? byBlocksV41(usableNb, num(c.admission_required_blocks) || 0, shared,
          num(c.running_held_blocks_per_request) || steady)
        : (isV4 ? 1 + Math.floor(Math.max(0, usableNb - trans - shared) / steady) : Math.floor(Math.max(0, usableNb - shared) / steady)))
      : 0);
    const fnum = (id, fb) => {
      const node = document.getElementById(id);
      if (!node || node.value === "" || node.value === null) return fb;
      const v = Number(node.value);
      return Number.isFinite(v) ? v : fb;
    };
    const mnbts = zero ? 0 : fnum("f-max_num_batched_tokens", 8192);
    const inputLen = zero ? 0 : (num(kv.input_len) || 0);
    const numTxt = (v) => Number(v || 0).toLocaleString("en-US");

    const step = (name, expr, value) =>
      `<tr><td style="text-align:left">${F.escapeHtml(name)}</td>` +
      `<td style="text-align:left"><code>${F.escapeHtml(expr)}</code></td>` +
      `<td><b>${F.escapeHtml(value)}</b></td></tr>`;
    const rows = [];
    rows.push(step("KV Cache block数",
      `available_kv_gb(${F.fmtNum(zero ? 0 : (num(c.available_kv_gb) || 0), 2)})`
      + ` ÷ bytes_per_block(${F.fmtNum(bpb / (1024 * 1024), 2)} MiB)`,
      `${numTxt(nb)} 块`));
    if (isV41) {
      const v41 = c.v41_layout || {};
      const admReq = zero ? 0 : (num(c.admission_required_blocks) || 0);
      const held = zero ? 0 : (num(c.running_held_blocks_per_request)
        || num(sw0 && sw0.running_held_blocks) || steady);
      const stateTerm = zero ? 0 : (num(v41.state_blocks_per_request) || 0);
      const fullAttn = zero ? 0 : (num(v41.full_attention_blocks_per_request) || steady);
      // 组数由引擎按 config 推导后写入 layout，这里不再给硬编码兜底
      const swaGroups = zero ? 0 : (num(v41.sliding_window_groups) || 0);
      const swaCap = zero ? 0 : (num(v41.sliding_window_blocks_per_request) || 66);
      const prefillChunk = zero ? 0 : (num(c.prefill_chunk_blocks_per_request) || 0);
      const specTok = zero ? 0 : Math.max(0, Math.trunc(num(kv.num_speculative_tokens) || 0));
      const heldDetail = (v41.running_held_detail && !zero) ? v41.running_held_detail : null;
      const finalCtx = heldDetail ? Math.trunc(heldDetail.final_context_tokens)
        : Math.trunc(promptLen || 0);
      rows.push(step("FullAttention 组 block数",
        `cdiv(full_num_tokens(prompt_tokens ${numTxt(inputLen)}), block_size(${bs}))`,
        `${numTxt(fullAttn)} 块`));
      rows.push(step("SlidingWindow 组 block数(每组)",
        `cdiv(min(sliding_window(${zero ? 0 : (num(v41.sliding_window) || 128)}) − 1`
        + ` + max_in_flight_tokens(${zero ? 0 : (num(v41.in_flight_tokens) || 0)}),`
        + ` max_model_len(${numTxt(num(kv.max_model_len) || 0)})),`
        + ` block_size(${bs})) + 1`,
        `${numTxt(swaCap)} 块 × ${numTxt(swaGroups)} 组`));
      rows.push(step("准入需求 block数",
        `FullAttention(${numTxt(fullAttn)}) + state_blocks_per_request(${numTxt(stateTerm)})`
        + ` + ${numTxt(swaGroups)} × SlidingWindow(${numTxt(swaCap)})`,
        `${numTxt(admReq)} 块`));
      rows.push(step("每请求prefill分块block数",
        `cdiv(min(prompt_tokens(${numTxt(inputLen)}), max_num_batched_tokens(${numTxt(mnbts)}) - draft_slots)`
        + ` + lookahead(${numTxt(specTok)}),`
        + ` block_size(${bs})) × ${numTxt(1 + swaGroups)} + state_blocks_per_request(${numTxt(stateTerm)})`,
        `${numTxt(prefillChunk)} 块`));
      rows.push(step("每请求decode占用block数(终态)",
        `cdiv(final_context_tokens(${numTxt(finalCtx)})`
        + ` + 2 × spec_tokens(${numTxt(specTok)}), block_size(${bs}))`
        + ` + state_blocks_per_request(${numTxt(stateTerm)})`
        + ` + ${numTxt(swaGroups)} × [ cdiv(final_context_tokens(${numTxt(finalCtx)})`
        + ` + 2 × spec_tokens(${numTxt(specTok)}), block_size(${bs}))`
        + ` − ⌊max(0, final_context_tokens(${numTxt(finalCtx)})`
        + ` − 2 − spec_tokens(${numTxt(specTok)})`
        + ` − sliding_window(${zero ? 0 : (num(v41.sliding_window) || 128)}) + 1)`
        + ` ÷ block_size(${bs})⌋ ]`,
        `${numTxt(held)} 块`));
      rows.push(step("KV Cache限制最大并发",
        `1 + ⌊(usable_blocks(${numTxt(usableNb)} = ${numTxt(nb)}−1) − admission_required_blocks(${numTxt(admReq)})`
        + ` − shared_prefix_blocks(${numTxt(shared)}))`
        + ` ÷ running_held_blocks_per_request(${numTxt(held)})⌋`,
        `${numTxt(byBlocksV41(usableNb, admReq, shared, held))} 个`));
    } else if (isV4) {
      const specTok = zero ? 0 : Math.max(0, Math.trunc(num(kv.num_speculative_tokens) || 0));
      const inFlight = specTok > 0 ? 1 + specTok : 0;
      rows.push(step("每请求decode占用block数",
        `Σ_kv_groups(6) ⌈(context_len_tokens(${numTxt(promptLen)})`
        + ` + lookahead_factor(2) × spec_tokens(${numTxt(specTok)})) ÷ group_block_size_g⌉`
        + ` − Σ_windowed_groups ⌊max(0, context_len_tokens(${numTxt(promptLen)})`
        + ` − in_flight_tokens(${numTxt(inFlight)}) − window_g) ÷ group_block_size_g⌋`,
        `${numTxt(steady)} 块`));
      // 6 个 KV 组的 block_size / window 逐项列值(公式里的 group_block_size_g / window_g)
      const sd = dget(c.v4_layout, "steady_dims", null) || {};
      const gb = (v) => numTxt(num(v) || 0);
      if (sd.mla_block) {
        rows.push(`<tr class="conc-groups"><td></td><td colspan="2" style="text-align:left">`
          + `<code>group_block_size_g</code> = 主 MLA c4(${gb(sd.mla_block * 4)})`
          + ` / 主 MLA c128(${gb(sd.mla_block * 128)}) / SWA(${gb(sd.swa_block)}, ×2)`
          + ` / c4 状态(${gb(sd.c4_block)}) / c128 状态(${gb(sd.c128_block)})<br>`
          + `<code>window_g</code> = SWA window(${gb(sd.window)})`
          + ` / c4 window(${gb(sd.c4_window)}) / c128 window(${gb(sd.c128_window)})`
          + `</td></tr>`);
      }
      rows.push(step("每请求prefill占用block数",
        `Σ_mla(2) ⌈private_prompt(${numTxt(inputLen)}) ÷ bs_g⌉`
        + ` + Σ_win(4) ⌈min(prompt(${numTxt(inputLen)}), max_concurrent_batches(${numTxt(num(c.max_concurrent_batches) || 2)}) × mnbts(${numTxt(mnbts)})) ÷ bs_g⌉`,
        `${numTxt(trans)} 块`));
      rows.push(step("KV Cache限制最大并发",
        `1 + ⌊(usable_blocks(${numTxt(usableNb)} = ${numTxt(nb)}−1) − transient_blocks_per_request(${numTxt(trans)})`
        + ` − shared_prefix_blocks(${numTxt(shared)})) ÷ steady_blocks_per_request(${numTxt(steady)})⌋`,
        `${numTxt(byBlocks)} 个`));
    } else {
      rows.push(step("每请求占用block数",
        `⌈context_len_tokens(${numTxt(promptLen)}) ÷ block_size(${bs})⌉`,
        `${numTxt(steady)} 块`));
      rows.push(step("KV Cache限制最大并发",
        `⌊(usable_blocks(${numTxt(usableNb)} = ${numTxt(nb)}−1) − shared_prefix_blocks(${numTxt(shared)})) ÷ blocks_per_request(${numTxt(steady)})⌋`,
        `${numTxt(byBlocks)} 个`));
    }
    // effective_concurrency / max_num_seqs 是 DP 总量,块数是每卡口径:DP>1 时先 ×DP 再取小
    const mnsTxt = mns != null ? numTxt(mns) : "—";
    const capExpr = dpEff > 1
      ? `min(blocks_fit_per_rank(${numTxt(byBlocks)}) × DP(${dpEff}), max_num_seqs(${mnsTxt}))`
      : `min(blocks_fit_per_rank(${numTxt(byBlocks)}), max_num_seqs(${mnsTxt}))`;
    // GLM / legacy 分支的 sweep[0].effective_concurrency 未按 max_num_seqs 封顶(只在 KPI 封),
    // 这里统一封一次,保证「实际最大并发」的值与计算式一致。
    const concCapped = (conc != null && mns != null) ? Math.min(conc, mns) : conc;
    rows.push(step("实际最大并发", capExpr,
      `${concCapped != null ? numTxt(concCapped) : "—"} 个`));

    cc.innerHTML =
      `<table class="data budget-table conc-table"><colgroup><col style="width:21%"><col style="width:57%">` +
      `<col style="width:22%"></colgroup><thead><tr>` +
      `<th style="text-align:left">参数</th><th style="text-align:left">计算式</th>` +
      `<th>值</th></tr></thead><tbody>${rows.join("")}</tbody></table>` +
      (function singleMaxHtml() {
        const mml = zero ? 0 : (num(kv.max_model_len) || num(c.max_model_len) || 0);
        const poolTokens = nb * bs;
        const singleMax = mml > 0 ? Math.min(poolTokens, mml) : poolTokens;
        const expr = mml > 0
          ? `min(num_blocks(${numTxt(nb)}) × block_size(${bs}) = ${numTxt(poolTokens)},`
            + ` max_model_len(${numTxt(mml)})) = ${numTxt(singleMax)} tokens`
          : `num_blocks(${numTxt(nb)}) × block_size(${bs}) = ${numTxt(poolTokens)} tokens`;
        return `<div class="single-max">` +
          `<div class="sm-head">可容纳最长token</div>` +
          `<div class="sm-value">${numTxt(singleMax)}</div>` +
          `<div class="sm-formula"><code>${F.escapeHtml(expr)}</code></div>` +
          `</div>`;
      })();
  }

  function render(kv) {
    const host = document.getElementById("host-memory");
    if (!host) return;
    const c = (kv.combinations && kv.combinations[0]) || null;
    if (!c) { host.innerHTML = ""; return; }
    // 权重清单加载中:沿用同一套渲染结构,所有数值置 0(不要单独的占位分支)
    const zero = Boolean(KVC.app && KVC.app.state && KVC.app.state.zeroMode);

    const dp = Math.max(1, Math.trunc(c.dp || 1));
    const tp = Math.max(1, Math.trunc(c.tp || 1));
    const ep = Math.max(1, Math.trunc(c.ep || c.tp || 1));
    const deviceHbm = num(kv.npu_hbm_gb) || 0;
    const GIB = 1024 * 1024 * 1024, MB = 1024 * 1024;
    // 表单值优先(与预算链的 memComponents 同源);引擎结果不回收 mnbts
    const formNum = (id, fb) => {
      const node = document.getElementById(id);
      if (!node) return fb;
      const raw = node.value;
      if (raw === "" || raw === null) return fb;
      const v = Number(raw);
      return Number.isFinite(v) ? v : fb;
    };
    const mnbts = zero ? 0
      : formNum("f-max_num_batched_tokens", num(c.max_num_batched_tokens) || 8192);
    const maxBS = Math.trunc(formNum("f-max_num_seqs",
      c.max_num_seqs || (c.effective_concurrency && c.effective_concurrency.max_num_seqs) || 64));

    // ---- visualizer 口径的运行时组件 ----
    const cfg = innerConfig() || {};
    const isMoeModel = Boolean(num(cfg.num_experts_per_tok) || num(cfg.moe_topk));
    const hidden = zero ? 0 : (num(cfg.hidden_size) || 0);
    const topk = num(cfg.num_experts_per_tok) || num(cfg.moe_topk) || 0;
    const nExp = num(cfg.n_routed_experts) || num(cfg.num_experts) || num(cfg.num_local_experts) || 0;
    const localExp = nExp ? nExp / ep : 0;
    const kvTokens = 131072, kvSeqs = 8;   // visualizer 默认:128k tokens × 8 并发

    // ---- KV + Index Cache:只对 visualizer 支持集合里的模型计算/展示 ----
    // 不支持(集合外)的模型彻底移除该分量的计算与展示。
    // 支持集合按「结构」判定:部分模型(如 DeepSeek-R1)的显示名不在集合里,
    // 但 compute_name 指向同构模型(DeepSeek-V3),结构完全一致 → 用 compute_name 兜底。
    const modelObj = (KVC.app && KVC.app.state && KVC.app.state.currentModel) || null;
    const modelName = (modelObj && modelObj.name) || "";
    const computeName = (modelObj && modelObj.compute_name) || "";
    const kvSupported = Boolean(KVC.kvIndex
      && (KVC.kvIndex.supports(modelName) || KVC.kvIndex.supports(computeName)));
    const kvDtypeNode = document.getElementById("f-kv_cache_dtype");
    const kvDtVal = kvDtypeNode ? String(kvDtypeNode.value).toLowerCase() : "auto";
    const devFam = KVC.device ? KVC.device.normalizeDeviceFamily(kv.device_type || "") : "";
    const isV4Family = Boolean(kv.v4_structural || c.v41_layout);
    const kvB = kvDtVal === "fp8" ? 1
      : (kvDtVal === "bf16" ? 2
        : ((isV4Family && devFam === "A5") ? 1 : 2));
    // DSA li_c8 已无 UI 开关,跟随模型参考默认(如 GLM-5.2 = int8 index)
    const modelDefaults = (KVC.app && KVC.app.state && KVC.app.state.currentModel
      && KVC.app.state.currentModel.defaults) || {};
    const idxB = modelDefaults.enable_sparse_li_c8 ? 1 : kvB;
    // 加载中:seqs=0 → 同一套公式行、所有字节为 0
    const kvIdx = (kvSupported && KVC.kvIndex)
      ? KVC.kvIndex.compute(cfg, {
        tokens: kvTokens, sequences: zero ? 0 : kvSeqs, tp: Math.max(1, tp),
        kvBytesPerElem: kvB, indexBytesPerElem: idxB,
        // 用能命中支持集合的名字(R1→V3),保证分支选择与支持判定一致
        modelName: KVC.kvIndex.supports(modelName) ? modelName : computeName,
      })
      : null;
    const kvIndex = kvIdx ? kvIdx.total / GIB : 0;

    // peak activation / HCCL / NPU graph / CANN 与引擎预算链共用 infer-memory-visualizer 公式;
    // NPU graph 张数与 CANN+PTA+算子预估来自「服务参数」表单。
    const graphCount = zero ? 0 : formNum("f-aclgraph_count", 5);
    const cannGB = zero ? 0 : formNum("f-cann_gb", 1);
    const epNode = document.getElementById("f-ep");
    const enableEp = isMoeModel && !(epNode && String(epNode.value).trim() === "0");
    // 上游经验值「5 张 ≈ 0.27 GB」换算成 GiB 展示(0.27 GB = 0.251 GiB)
    const aclBaseGiB = (KVC.memModel && KVC.memModel.ACLGRAPH_BASE_GIB)
      ? KVC.memModel.ACLGRAPH_BASE_GIB : (0.27 * 1e9 / GIB);
    const mem = zero
      ? { activation: 0, hccl: 0, hcclDP: 0, hcclTP: 0, hcclEP: 0, hcclMC2: 0,
        aclgraph: 0, cann: 0, os: 0 }
      : (KVC.memModel
        ? KVC.memModel.compute({
          hidden, topk, nExp, dp, tp, ep, mnbts, maxBS, graphCount, cannGB,
          isMoe: isMoeModel, enableEp, deviceType: kv.device_type || "",
        })
        : { activation: 0, hccl: 0, hcclDP: 0, hcclTP: 0, hcclEP: 0, hcclMC2: 0,
          aclgraph: 0, cann: 0, os: devFam === "A5" && String(kv.device_type || "").toUpperCase() === "950DT" ? 4.25 : 3.5 });
    const activation = mem.activation;
    const hccl = mem.hccl;
    const graph = mem.aclgraph;
    const cann = mem.cann;
    const osReserved = mem.os;

    // 权重:引擎已优先采用 checkpoint 实读值(evaluate.js 的 checkpoint_weight_gb_per_npu),
    // 这里与「KV Cache Memory 预估」用同一个数,保证两个面板一致。
    // 只有引擎没有该值(如加载失败)时才回退到 checkpoint 字节。
    const weight = zero ? 0 : (num(c.weight_per_npu_gb) || 0);
    const total = weight + kvIndex + activation + hccl + graph + cann + osReserved;
    // 单并发可容纳最长 token:单请求可用满 KV 池,再受 max_model_len 限制
    const poolBlocks = num(c.num_blocks) || 0;
    const poolBlockSize = num(c.block_size) || 0;
    const maxModelLen = num(kv.max_model_len) || num(c.max_model_len) || 0;
    const poolTokens = poolBlocks * poolBlockSize;
    const singleMaxTokens = zero ? 0
      : (maxModelLen > 0 ? Math.min(poolTokens, maxModelLen) : poolTokens);
    const g = (x) => F.fmtGiB(x, 3);
    const pct = deviceHbm ? ((total / deviceHbm) * 100).toFixed(1) : "—";
    // Hero
    {
      const hero = document.getElementById("hero-memory");
      if (hero) {
        const kvMem = zero ? 0 : (Number(c.available_kv_gb) || 0);
        hero.innerHTML =
          `<span class="hero-eyebrow">Estimated KV Cache Memory</span>` +
          `<div class="hero-total"><strong>${F.fmtNum(kvMem, 2)}</strong><span>GiB</span></div>`;
      }
    }
    // 分步计算(参考 infer-memory-visualizer:每个分量若干步,每步给出代入值与中间结果)。
    // 权重占用由「权重分片」子方框承载,这里不再单列。
    const B = (x) => `${Math.round(x).toLocaleString("en-US")} B`;
    const steps = [];
    // ---- KV + Index Cache(仅支持集合内的模型)----
    if (kvIdx) {
      const st = kvIdx.rows.map((r) =>
        [r.k, r.expr, (r.bytes !== null && r.bytes !== undefined) ? B(r.bytes) : String(r.text)]);
      steps.push({ label: "KV + Index Cache", value: kvIndex, color: "var(--pie-kv)", steps: st });
    }
    // ---- peak activation ----
    {
      const actBase = 2 * 2 * hidden * mnbts;
      const actMoe = topk > 0 ? 4 * 2 * dp * mnbts * topk / ep * hidden : 0;
      const st = [["① 基础项",
        `hidden_residual_buffers(2) × activation_dtype_bytes(2 B)`
        + ` × hidden_size(${hidden}) × max_num_batched_tokens(${mnbts})`,
        B(actBase)]];
      if (isMoeModel) {
        st.push(["② MoE 路由项",
          `moe_activation_buffers(4) × activation_dtype_bytes(2 B) × DP(${dp})`
          + ` × max_num_batched_tokens(${mnbts}) × top_k(${topk}) ÷ EP(${ep}) × hidden_size(${hidden})`,
          B(actMoe)]);
      }
      steps.push({ label: "peak activation", value: activation, color: "var(--pie-act)", steps: st });
    }
    // ---- HCCL buffer（直接复用 KVC.memModel 计算分项，避免公式漂移） ----
    {
      const dpBuf = zero ? 0 : Math.round(mem.hcclDP * GIB);
      const tpBuf = zero ? 0 : Math.round(mem.hcclTP * GIB);
      const epBuf = zero ? 0 : Math.round(mem.hcclEP * GIB);
      const mc2 = zero ? 0 : Math.round(mem.hcclMC2 * GIB);
      const st = [
        ["① DP buffer",
          dp > 1
            ? `max(⌈(DP(${dp}) + 1) × 4 B ÷ 1 MiB⌉, 50) × 1 MiB`
            : `DP(${dp}) ≤ 1 → 无 DP 通信域`, B(dpBuf)],
        ["② TP buffer",
          tp > 1 ? `hccl_tp_buffer(200 MiB)` : `TP(${tp}) ≤ 1 → 无 TP 通信域`, B(tpBuf)],
        ["③ EP buffer",
          (isMoeModel && enableEp && ep > 1)
            ? `hccl_ep_buffer(200 MiB)` : `未启用 EP(ep=${ep}) → 0`, B(epBuf)],
      ];
      if (isMoeModel) {
        st.push(["④ MC2 buffer",
          (enableEp && ep > 1)
            ? `mc2_buffer_count(2) × (local_experts(${localExp}) × max_num_seqs(${maxBS}) × EP(${ep})`
              + ` × align512(align32(2 B × hidden(${hidden})) + 64)`
              + ` + top_k(${topk}) × max_num_seqs(${maxBS}) × align512(2 B × hidden(${hidden})))`
            : `未启用 EP(ep=${ep}) → 0`,
          B(mc2)]);
        st.push(["⑤ 合计", `① + ② + ③ + ④`, B(dpBuf + tpBuf + epBuf + mc2)]);
      } else {
        st.push(["④ 合计", `① + ② + ③`, B(dpBuf + tpBuf + epBuf)]);
      }
      steps.push({ label: "HCCL buffer", value: hccl, color: "var(--pie-nontorch)", steps: st });
    }
    const gibv = (x) => `${F.fmtNum(x, 3)} GiB`;
    steps.push({ label: "NPU graph memory", value: graph, color: "var(--pie-os)",
      steps: [["① 图捕获",
        `npu_graph_base_gib(${F.fmtNum(aclBaseGiB, 3)}) ÷ npu_graph_base_graphs(5 张)`
        + ` × npu_graph_count(${graphCount})`,
        gibv(graph)]] });
    steps.push({ label: "CANN + PTA + 算子", value: cann, color: "var(--seq-2)",
      steps: [["① 常量项", `CANN context + PTA + 算子（预估 ${F.fmtNum(cannGB, 2)} GiB）`, gibv(cann)]] });
    steps.push({ label: "Device OS", value: osReserved, color: "var(--pie-rest)",
      steps: [["① 常量项", `Device OS 预留`, gibv(osReserved)]] });

    // 指标卡:权重占用 + 各分量(MEMORY MAP 里权重由「权重分片」方框承载,这里保留卡片)
    renderMetrics([["权重占用", weight, "var(--pie-weight)"]]
      .concat(steps.map((d) => [d.label, d.value, d.color]))
      .concat([["可容纳最长token", singleMaxTokens, "var(--seq-3)",
        `${F.fmtTokens(singleMaxTokens)}`, ""]]), total);
    const segs = [
      ["权重", weight, "var(--pie-weight)"],
      ...(kvIdx ? [["KV + Index", kvIndex, "var(--pie-kv)"]] : []),
      ["peak activation", activation, "var(--pie-act)"],
      ["HCCL", hccl, "var(--pie-nontorch)"],
      ["NPU graph", graph, "var(--pie-os)"],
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
    renderConcurrency(kv, c, zero);
    const stackHost = document.getElementById("mem-stack");
    if (stackHost) stackHost.innerHTML = stackHtml;
    host.innerHTML = boxHtml;
  }

  KVC.hostMemory = { render };
})(globalThis);

/* layout_v4.js — 移植自 kv-cache-analyse/scripts/kvcap/layout_v4.py
   DeepSeek-V4 分层结构 KV 布局(compress_ratios 驱动)+ checkpoint 逐模块权重推导。 */
;(function (global) {
  "use strict";
  const KVC = (global.KVC = global.KVC || {});
  const { cdiv, dget } = KVC.util;

  // DSV4_BLOCK_SIZES[block_size] = [[mla, swa, c4_state, c128_state], [pad1, pad2]]
  // 仅 32/64/128 有效。三张表对应 vllm-ascend get_dsv4_block_sizes():
  //   base      —— A2/A3(非 950),main MLA 固定 bf16 页 32,768 @bs32
  //   A5(fv8)   —— 950PR/950DT + DSV4_COMPRESSED_CACHE(默认),main fp8 页 19,456
  //   A5_BF16   —— 950 上显式 bf16 KV(--kv-cache-dtype bf16),main 页回到 32,768
  // pad1 = indexer / c4-indexer-state 页;pad2 = main MLA / SWA / c4·c128 状态页。
  const DSV4_BLOCK_SIZES = {
    32: [[32, 32, 2, 8], [4160, 32768]],
    64: [[64, 64, 4, 16], [8320, 65536]],
    128: [[128, 128, 8, 32], [16640, 131072]],
  };
  const DSV4_BLOCK_SIZES_A5 = {
    32: [[32, 32, 2, 4], [4224, 19456]],
    64: [[64, 64, 4, 8], [8448, 38912]],
    128: [[128, 128, 8, 16], [16896, 77824]],
  };
  const DSV4_BLOCK_SIZES_A5_BF16 = {
    32: [[32, 32, 2, 4], [4224, 32768]],
    64: [[64, 64, 4, 8], [8448, 65536]],
    128: [[128, 128, 8, 16], [16896, 131072]],
  };

  /** 选 DSV4 页表。kvCacheDtype: 'auto' | 'fp8' | 'bf16'。
   *  A5: auto/fp8 → 压缩表;bf16 → A5_BF16。非 A5: 恒用 base(A2/A3 主 KV 固定 bf16)。 */
  function dsv4BlockSizes(blockSize, deviceFamily, kvCacheDtype) {
    // 显式 --block-size ∈ [32,64,128] 保留;缺失/非法 → 32。
    const bs = (blockSize === 32 || blockSize === 64 || blockSize === 128) ? blockSize : 32;
    const fam = String(deviceFamily || "").toUpperCase();
    const dtype = String(kvCacheDtype || "auto").toLowerCase();
    let table = DSV4_BLOCK_SIZES;
    if (fam === "A5") table = dtype === "bf16" ? DSV4_BLOCK_SIZES_A5_BF16 : DSV4_BLOCK_SIZES_A5;
    return table[bs] || null;
  }

  function swaBlocksPerRequest(seq, window, block, inFlight) {
    const n = Math.min(window - 1 + inFlight, seq);
    return cdiv(n, block) + 1;
  }

  /** 量化 → 每模块的字节口径。返回 null = 该量化没有结构模型(走 marketed fallback)。
   *  attnC 用 attention 量化;routed/shared experts 用 expert 量化(可与 attention 不同,
   *  例如 0731:fp8 权重 + FP4 experts)。 */
  function v4QuantModuleSpec(quantization, expertDtype) {
    const norm = (q) => String(q || "").toLowerCase().replace(/[^a-z0-9+]/g, "");
    const q = norm(quantization);
    const ed = norm(expertDtype || q);
    function one(s) {
      // fp4+fp8 混合:attention 走 fp8、experts 走 fp4。必须先于单 fp4 判断。
      if (s.includes("fp4+fp8") || s.includes("fp4fp8") || s.includes("mixedfp4fp8")) return "mixed";
      if (s.includes("fp4") || s.includes("w4a4")) return "fp4";
      if (s.includes("fp8")) return "fp8";
      if (s.includes("w8a8") || s.includes("int8")) return "w8a8";
      // w4a8 / bf16 暂无逐模块锚点:保持 Python 源的 marketed + 设备校准路径。
      return null;
    }
    const attnKind = one(q);
    const expertKind = one(ed);
    if (attnKind === "mixed") {
      return { attn: "fp8", expert: (expertKind && expertKind !== "mixed") ? expertKind : "fp4" };
    }
    if (!attnKind) return null;
    if (expertKind === "mixed") return { attn: attnKind, expert: "fp4" };
    if (!expertKind) return null;
    return { attn: attnKind, expert: expertKind };
  }

  /** Checkpoint 逐模块 per-rank 权重。支持 w8a8 / fp8 / w4a8 / fp4 / bf16,
   *  attention 与 experts 可分别取不同量化。缺 dims 或未知量化 → null(走 marketed)。
   *  PP stage:调用方传切片视图(compress_ratios 已切、非末级 mtp=0);
   *  emb 首级、lm_head 末级由 stageFirst/stageLast 摆位。 */
  function v4WeightPerRankStructural(profile, tp, ep, quantization, stageFirst, stageLast, opts) {
    if (quantization === undefined) quantization = "";
    if (stageFirst === undefined) stageFirst = true;
    if (stageLast === undefined) stageLast = true;
    if (opts === undefined) opts = {};
    // experts 不设置 = 与 quantization 相同(不读 config 的 expert_dtype)。
    const expertDtype = opts.expertDtype || quantization;
    const spec = v4QuantModuleSpec(quantization, expertDtype);
    if (!spec) return null;
    const iv = (k, fb) => Math.trunc(dget(profile, k, null) || fb || 0);
    const H = iv("hidden_size");
    const V = iv("vocab_size");
    const QL = iv("q_lora_rank");
    const heads = iv("num_attention_heads");
    const headDim = iv("head_dim");
    const E = iv("n_routed_experts");
    const NS = iv("n_shared_experts");
    const MI = iv("moe_intermediate_size");
    const ihd = iv("index_head_dim", 128);
    const inh = iv("index_n_heads", 64);
    const ratiosAll = (dget(profile, "compress_ratios", null) || []).slice();
    if (!(H && V && QL && heads && headDim && E && MI && ratiosAll.length)) return null;
    const nLayersCfg = Math.trunc(dget(profile, "num_hidden_layers", null) || ratiosAll.length);
    const ratios = ratiosAll.slice(0, nLayersCfg);
    const nR4 = ratios.filter((r) => r === 4).length;
    const nR128 = ratios.filter((r) => r === 128).length;
    const N = ratios.length;
    if (N === 0) return null;

    function bf16(o, i) { return o * i * 2; }
    function f32(o, i) { return o * i * 4; }
    // 量化模块字节:
    //   w8a8 = I8 + F32 scale + F32 offset;fp8 = 1 B(块 scale 可忽略);
    //   w4a8 = 4 bit + 每输出 8 B scale/offset;fp4 = 0.5 B + 1/32 B E8M0 块 scale = 0.53125。
    function mod(o, i, kind) {
      if (kind === "w8a8") return o * i + 2 * o * 4;
      if (kind === "fp8") return o * i;
      if (kind === "w4a8") return o * i * 0.5 + 2 * o * 4;
      if (kind === "fp4") return o * i * 0.537;   // 4 bit + 1/32 E8M0 scale + 打包 padding
      if (kind === "bf16") return o * i * 2;
      return o * i;
    }
    const attnQ = spec.attn;
    const expertQ = spec.expert;

    // DSA CP(vLLM additional-config enable_dsa_cp,DSV4 默认开):
    //   开 → wq_b 走 ReplicatedLinear,TP 复制(全量);
    //   关 → wq_b 走 ColumnParallelLinear,按 TP 切分。
    // wq_a / wkv 恒复制(num_key_value_heads=1,无法按头切)。
    const dsaCp = opts.dsaCp === undefined ? true : Boolean(opts.dsaCp);
    const wqaB = mod(QL, H, attnQ);
    const wkvB = mod(512, H, attnQ);
    const wqbB = mod(heads * headDim, QL, attnQ);
    const attnC = wqaB + wkvB + wqbB;                       // 每层 attention 全量字节
    const wqbDiv = dsaCp ? 1 : tp;
    const attnPerRankLayer = wqaB + wkvB + wqbB / wqbDiv;   // 每层 attention 每卡字节
    const wo = bf16(2 * H, H) + bf16(H, 2 * H);
    const gate = bf16(E, H) + E * 4;
    const shared = NS ? (mod(MI, H, expertQ) + mod(H, MI, expertQ) + mod(MI, H, expertQ)) : 0;
    const experts = E * (mod(MI, H, expertQ) + mod(H, MI, expertQ) + mod(MI, H, expertQ));
    const comp4 = f32(Math.floor(H / 4), H) * 2 + 4 * Math.floor(H / 4) * 4;
    const comp128 = f32(Math.floor(H / 8), H) * 2 + Math.floor(H / 32) * Math.floor(H / 8) * 4;
    const idx = (mod(inh * ihd, QL, attnQ) + bf16(Math.floor(H / 64), H)
      + f32(Math.floor(H / 16), H) * 2 + 4 * Math.floor(H / 16) * 4);
    const wqbAll = N * wqbB;
    // 复制桶(不含 wq_b,便于 breakdown 与表格区分 DSA CP 开关)
    const replNoWqb = N * (wqaB + wkvB + gate) + nR4 * (comp4 + idx) + nR128 * comp128;
    const repl = replNoWqb + wqbAll;                        // 全量口径(表格/审计用)
    const routed = N * experts;
    const sharedB = N * shared;
    const woB = N * wo;
    const emb = stageFirst ? bf16(V, H) : 0;
    const lmHead = stageLast ? f32(V, H) : 0;
    const mainPerRank = (replNoWqb + wqbAll / wqbDiv
      + routed / ep + sharedB + woB / tp + (emb + lmHead) / tp);

    let mtpPerRank = 0.0;
    let mtpFull = 0.0;
    // checkpoint 的 compress_ratios 比 num_hidden_layers 多出的条目就是 draft/MTP 层:
    // 普通 MTP 多 1 条;DeepSeek-V4-Flash-0731 的 DSpark 多 3 条(dspark_target_layer_ids 长度)。
    // PP 分 stage 的切片会丢掉尾部条目,以 pp.stageViews 的 _pp_draft_layers 为准。
    const _ppDraftW = dget(profile, "_pp_draft_layers", null);
    const draftLayersCfg = (_ppDraftW !== null && _ppDraftW !== undefined)
      ? Math.trunc(_ppDraftW)
      : ((nLayersCfg > 0 && ratiosAll.length > nLayersCfg) ? ratiosAll.length - nLayersCfg : 0);
    const specOn = Math.trunc(dget(profile, "runtime_spec_tokens", null) || 0) > 0;
    if (stageLast && specOn) {
      const mtpLayerTerm = attnPerRankLayer + gate + experts / ep + shared + wo / tp
        + 2 * bf16(H, H)            // e_proj + h_proj
        + 2 * bf16(V, H) / tp;      // draft emb + head (BF16, /TP)
      if (draftLayersCfg > 1) {
        // ---- DSpark(0731):checkpoint 里还有 1 个 MTP 层 + 3 个 mtp.N draft 层。
        // draft 复用 target 层(dspark_target_layer_ids [40,41,42])的 MoE,新增的是:
        //   · draftLayersCfg 层 attention(TP 复制)
        //   · main_proj:[target_layers×H] → H,ReplicatedLinear(量化)
        //   · markov head:markov_w1(embedding,BF16)+ markov_w2(量化 LM head),两者
        //     **都不切 TP**(qwen3_dspark.py:48 注释 "Both weights are replicated")
        //   · 独立的 embed_tokens(BF16)/ lm_head(F32),按 TP 切
        const markovRank = 256;          // 0731 config dspark_markov_rank
        const targetLayerIds = 3;        // 0731 config dspark_target_layer_ids [40,41,42]
        const dsparkExtra = draftLayersCfg * attnPerRankLayer        // draft 层 attention
          + mod(H, targetLayerIds * H, attnQ)                        // main_proj(复制、量化)
          + bf16(V, markovRank) + mod(V, markovRank, attnQ)          // markov_w1 + w2(复制)
          + (bf16(V, H) + f32(V, H)) / tp;                           // 独立 embed + lm_head
        mtpPerRank = mtpLayerTerm + dsparkExtra;
        mtpFull = (attnC + gate + experts + shared + wo + 2 * bf16(H, H) + 2 * bf16(V, H))
          + draftLayersCfg * attnC + mod(H, targetLayerIds * H, attnQ)
          + bf16(V, markovRank) + mod(V, markovRank, attnQ) + bf16(V, H) + f32(V, H);
      } else if (dget(profile, "mtp_num_layers", null)) {
        // ---- 普通 MTP(1 层):整层权重都算在 draft 上
        mtpPerRank = mtpLayerTerm;
        mtpFull = (attnC + gate + experts + shared + wo
          + 2 * bf16(H, H) + 2 * bf16(V, H));
      }
    }

    const perRankBytes = mainPerRank + mtpPerRank;
    const G = Math.pow(2, 30);
    // 文档风格逐模块表（B）：模块 / 计算式 / 全模型 B / 分片 / 每卡 B。
    const rows = [];
    const addRow = (module, formula, fullBytes, shard, perBytes) => rows.push({
      module, formula,
      full_bytes: Math.round(fullBytes),
      shard,
      per_bytes: Math.round(perBytes === undefined ? fullBytes : perBytes),
    });
    const f = (x) => Math.trunc(x).toLocaleString("en-US");
    addRow("wq_a",
      `attention_weight_bytes(q_lora_rank(${QL}), hidden_size(${H}), quant=${attnQ}) × num_hidden_layers(${N})`,
      mod(QL, H, attnQ) * N, "全量");
    addRow("wkv",
      `attention_weight_bytes(kv_lora_rank(512), hidden_size(${H}), quant=${attnQ}) × num_hidden_layers(${N})`,
      mod(512, H, attnQ) * N, "全量");
    addRow("wq_b",
      `attention_weight_bytes(num_attention_heads(${heads}) × head_dim(${headDim}), q_lora_rank(${QL}), quant=${attnQ}) × num_hidden_layers(${N})` +
      (dsaCp ? "" : " · DSA CP 关 → ColumnParallel"),
      wqbAll, dsaCp ? "全量" : `÷tensor_parallel_size(${tp})`, wqbAll / wqbDiv);
    addRow("wo_a",
      `bf16_bytes(2 × hidden_size(${H}), hidden_size(${H})) × num_hidden_layers(${N})`,
      bf16(2 * H, H) * N, `÷tensor_parallel_size(${tp})`, bf16(2 * H, H) * N / tp);
    addRow("wo_b",
      `bf16_bytes(hidden_size(${H}), 2 × hidden_size(${H})) × num_hidden_layers(${N})`,
      bf16(H, 2 * H) * N, `÷tensor_parallel_size(${tp})`, bf16(H, 2 * H) * N / tp);
    addRow("gate.weight",
      `n_routed_experts(${E}) × hidden_size(${H}) × bf16_bytes(2 B/param) × num_hidden_layers(${N})`,
      bf16(E, H) * N, "全量");
    addRow("gate.bias",
      `n_routed_experts(${E}) × fp32_bytes(4 B) × num_hidden_layers(${N})`,
      E * 4 * N, "全量");
    addRow("compressor_c4",
      `compressor_c4_bytes(${f(comp4)}) × ratio_4_layers(${nR4})`,
      comp4 * nR4, "全量");
    addRow("compressor_c128",
      `compressor_c128_bytes(${f(comp128)}) × ratio_128_layers(${nR128})`,
      comp128 * nR128, "全量");
    addRow("indexer",
      `indexer_bytes(${f(idx)}) × ratio_4_layers(${nR4})`,
      idx * nR4, "全量");
    addRow("shared_experts.w1",
      `shared_w1_bytes(${f(mod(MI, H, expertQ))}) × num_hidden_layers(${N})`,
      mod(MI, H, expertQ) * N, "全量");
    addRow("shared_experts.w2",
      `shared_w2_bytes(${f(mod(H, MI, expertQ))}) × num_hidden_layers(${N})`,
      mod(H, MI, expertQ) * N, "全量");
    addRow("shared_experts.w3",
      `shared_w3_bytes(${f(mod(MI, H, expertQ))}) × num_hidden_layers(${N})`,
      mod(MI, H, expertQ) * N, "全量");
    addRow("routed_experts.w1",
      `routed_w1_bytes(${f(E * mod(MI, H, expertQ))}) × num_hidden_layers(${N})`,
      E * mod(MI, H, expertQ) * N, `÷expert_parallel_size(${ep})`, E * mod(MI, H, expertQ) * N / ep);
    addRow("routed_experts.w2",
      `routed_w2_bytes(${f(E * mod(H, MI, expertQ))}) × num_hidden_layers(${N})`,
      E * mod(H, MI, expertQ) * N, `÷expert_parallel_size(${ep})`, E * mod(H, MI, expertQ) * N / ep);
    addRow("routed_experts.w3",
      `routed_w3_bytes(${f(E * mod(MI, H, expertQ))}) × num_hidden_layers(${N})`,
      E * mod(MI, H, expertQ) * N, `÷expert_parallel_size(${ep})`, E * mod(MI, H, expertQ) * N / ep);
    addRow("embed",
      `vocab_size(${V}) × hidden_size(${H}) × bf16_bytes(2 B/param)`,
      emb, `÷tensor_parallel_size(${tp})`, emb / tp);
    addRow("lm_head",
      `vocab_size(${V}) × hidden_size(${H}) × fp32_bytes(4 B/param)`,
      lmHead, `÷tensor_parallel_size(${tp})`, lmHead / tp);
    if (mtpFull > 0) {
      addRow("MTP / DSpark",
        `mtp_full_bytes(${f(mtpFull)})`,
        mtpFull, "混合（EP/TP/复制）", mtpPerRank);
    }
    const totalFullRows = rows.reduce((a, r) => a + r.full_bytes, 0);
    const totalPerRows = rows.reduce((a, r) => a + r.per_bytes, 0);

    return [perRankBytes / G, {
      // replicated 桶:DSA CP 开时含 wq_b(全模型复制);关时 wq_b 进 attn_tp
      replicated: (replNoWqb + (dsaCp ? wqbAll : 0)) / G,
      attn_tp: dsaCp ? 0 : wqbAll / tp / G,
      routed_ep: routed / ep / G,
      shared_replicated: sharedB / G,
      wo_tp: woB / tp / G,
      embed_lmhead_tp: (emb + lmHead) / tp / G,
      mtp: mtpPerRank / G,
      replicated_full: repl / G,
      attn_tp_full: dsaCp ? 0 : wqbAll / G,
      routed_full: routed / G,
      shared_full: sharedB / G,
      wo_full: woB / G,
      embed_lmhead_full: (emb + lmHead) / G,
      mtp_full: mtpFull / G,
      total_full: (repl + routed + sharedB + woB + emb + lmHead + mtpFull) / G,
      dsa_cp: dsaCp,
      rule: "ckpt-analytic: repl + wq_b(DSA CP 开复制/关÷TP) + routed/EP + shared(repl) + wo/TP + emb,head/TP (+MTP)",
    }, { rows, total_full_bytes: totalFullRows, total_per_bytes: totalPerRows }];
  }

  /** vllm/v1/core/kv_cache_utils.py:1588 _approximate_gcd 对译。 */
  function approximateGcd(values, lowerBound) {
    const minD = Math.max(1, lowerBound !== null && lowerBound !== undefined ? lowerBound : 1);
    const maxD = Math.max(...values);
    if (minD > maxD) return minD;
    let bestD = minD, bestPad = null;
    for (let d = minD; d <= maxD; d++) {
      let pad = 0;
      for (const x of values) pad += (d - (x % d)) % d;
      if (bestPad === null || pad < bestPad || (pad === bestPad && d > bestD)) {
        bestPad = pad; bestD = d;
      }
    }
    return bestD;
  }

  function v4kvLayout(profile, defaults, blockSize, seqLen, opts) {
    if (opts === undefined) opts = {};
    const maxNumBatchedTokens = "maxNumBatchedTokens" in opts ? opts.maxNumBatchedTokens : null;
    const maxModelLen = "maxModelLen" in opts ? opts.maxModelLen : null;
    const runtimeSpecTokens = opts.runtimeSpecTokens || 0;
    const deviceFamily = "deviceFamily" in opts ? opts.deviceFamily : null;
    const kvCacheDtype = "kvCacheDtype" in opts ? opts.kvCacheDtype : "auto";

    const compressRatios = dget(profile, "compress_ratios", null);
    if (!compressRatios || compressRatios.length === 0) return null;
    const headDim = Math.trunc(dget(profile, "head_dim", null) || 0);
    const window = Math.trunc(dget(profile, "sliding_window", null) || 128);
    const indexHeadDim = Math.trunc(dget(profile, "index_head_dim", null) || 128);
    // checkpoint 的 compress_ratios 比 num_hidden_layers 多出的条目 = draft/MTP 层数
    // (普通 MTP 1 条;0731 的 DSpark 3 条)。spec 关闭时 draft 层不建 KV。
    // PP 分 stage 时切片会丢掉尾部条目,由 pp.stageViews 用 _pp_draft_layers 带过来。
    const nHidden = Math.trunc(dget(profile, "num_hidden_layers", null) || 0);
    const _ppDraft = dget(profile, "_pp_draft_layers", null);
    const draftLayersCfg = (_ppDraft !== null && _ppDraft !== undefined)
      ? Math.trunc(_ppDraft)
      : ((nHidden > 0 && compressRatios.length > nHidden) ? compressRatios.length - nHidden : 0);
    const mtpLayers = runtimeSpecTokens > 0
      ? (draftLayersCfg || Math.trunc(dget(profile, "mtp_num_layers", null) || 0)) : 0;

    const bsizes = dsv4BlockSizes(blockSize, deviceFamily, kvCacheDtype);
    if (!bsizes || !headDim) return null;
    const [mlaBlock, swaBlock, c4Block, c128Block] = bsizes[0];
    const [pad1, pad2] = bsizes[1];

    const ratios = compressRatios.slice();
    const L = seqLen;

    const mnbts = maxNumBatchedTokens
      || Math.trunc(dget(defaults, "v4_max_num_batched_tokens", 8192));
    const inFlight = mnbts;

    const LAdmission = Math.trunc(maxModelLen || seqLen || 0);

    const nR0 = ratios.filter((r) => r === 0).length;
    const nR4 = ratios.filter((r) => r === 4).length;
    const nR128 = ratios.filter((r) => r === 128).length;
    const nAll = nR0 + nR4 + nR128;
    const nCompressed = nR4 + nR128;

    // --- 每 spec page_size_bytes（V4 一律取页表 pad，不再按 head_dim×dtype 推算）---
    // pad2 已经是芯片/精度相关的实际页（A2 bf16 32,768；A5 fp8 19,456；A5 bf16 32,768）。
    const mainMlaPage = pad2;
    const indexerPage = pad1;
    const swaPage = pad2;
    const c4CompPage = pad2;
    const c4IndexerStatePage = pad1;
    const c128CompPage = pad2;

    // --- pool_bpb(packed-tuple stride) ---
    // 层元组数：按 vLLM 的真实布局算——
    //   阶段 1：gcd 输入 = [c4, c128, 全部 SWA 层(主层 + draft), c4 状态, c128 状态]
    //   阶段 2：SWA 按 d 切成 cdiv(nAll,d) 个子组；名字含 mtp 的 draft 层从桶中抽出，
    //          最后 num_layer_tuples = max(普通桶) + draft 层数。
    // spec 关闭时 draft 层不建 KV，沿用只对主层算 gcd 的旧口径。
    const mainRatios = nHidden > 0 ? ratios.slice(0, nHidden) : ratios;
    const tR4 = mainRatios.filter((r) => r === 4).length;
    const tR128 = mainRatios.filter((r) => r === 128).length;
    let numLayerTuples;
    if (mtpLayers > 0) {
      const nAllLayers = mainRatios.length + mtpLayers;
      const perGroup = [tR4, tR128, nAllLayers, tR4, tR128];
      const d = approximateGcd(perGroup, perGroup[0]) || 1;
      const numTupleGroups = Math.max(1, cdiv(nAllLayers, d));
      let maxNormalBucket = Math.max(tR4, tR128);
      for (let g = 0; g < numTupleGroups; g++) {
        let layers = 0;
        let mtpInGroup = 0;
        for (let idx = g; idx < nAllLayers; idx += numTupleGroups) {
          layers += 1;
          if (idx >= nAllLayers - mtpLayers) mtpInGroup += 1;
        }
        maxNormalBucket = Math.max(maxNormalBucket, layers - mtpInGroup);
      }
      numLayerTuples = maxNormalBucket + mtpLayers;
    } else {
      const perGroup = [tR4, tR128, mainRatios.length, tR4, tR128];
      numLayerTuples = approximateGcd(perGroup, perGroup[0]);
    }
    numLayerTuples = Math.trunc(dget(defaults, "v4_num_layer_tuples", null) || numLayerTuples);
    const layerTuplePageBytes = mainMlaPage + indexerPage;
    const poolBpb = layerTuplePageBytes * numLayerTuples;

    // --- 双占用口径:admission(@max_model_len)与 typical(@seq) ---
    function _mlaBlocks(Lv, cr) { return Lv ? cdiv(Lv, mlaBlock * cr) : 0; }
    function _swaBlocksAdm(Lv, win, blk) { return Lv ? cdiv(Math.min(win - 1 + inFlight, Lv), blk) + 1 : 0; }
    function _swaBlocksTyp(Lv, win, blk) { return Lv ? cdiv(Math.min(win, Lv), blk) + 1 : 0; }

    const La = LAdmission;
    const gMlaA = nCompressed ? Math.max(_mlaBlocks(La, 4), _mlaBlocks(La, 128)) : 0;
    const gSwaA = _swaBlocksAdm(La, window, swaBlock);
    const coff4 = 2; const c4Window = coff4 * 4; const c128Window = 1 * 128;
    const gC4A = nR4 ? _swaBlocksAdm(La, c4Window, c4Block) : 0;
    const gC128A = nR128 ? _swaBlocksAdm(La, c128Window, c128Block) : 0;
    const numBlocksPerRequest = gMlaA + gSwaA + gC4A + gC128A;

    const Lt = seqLen;
    const gMlaT = nCompressed ? Math.max(_mlaBlocks(Lt, 4), _mlaBlocks(Lt, 128)) : 0;
    const gSwaT = _swaBlocksTyp(Lt, window, swaBlock);
    const gC4T = nR4 ? _swaBlocksTyp(Lt, c4Window, c4Block) : 0;
    const gC128T = nR128 ? _swaBlocksTyp(Lt, c128Window, c128Block) : 0;
    const typicalNumBlocksPerRequest = gMlaT + gSwaT + gC4T + gC128T;

    // --- nbpr_vllm(6-group 口径,legacy audit) ---
    const g0Max = nR4 ? _mlaBlocks(La, 4) : 0;
    const g1Max = nR128 ? _mlaBlocks(La, 128) : 0;
    const g2Max = _swaBlocksAdm(La, window, swaBlock);
    const g3Max = g2Max;
    const g4Max = gC4A;
    const g5Max = gC128A;
    const g0Page = nR4 * mainMlaPage + nR4 * indexerPage;
    const g1Page = nR128 * mainMlaPage;
    const swaSplit = numLayerTuples ? cdiv(nAll, numLayerTuples) : 1;
    const g2Page = (Math.floor(nAll / swaSplit) + (nAll % swaSplit ? 1 : 0)) * swaPage;
    const g3Page = Math.floor(nAll / swaSplit) * swaPage;
    const g4Page = nR4 * c4CompPage + nR4 * c4IndexerStatePage;
    const g5Page = nR128 * c128CompPage;
    const vllmGroups = [
      [g0Max, g0Page], [g1Max, g1Page],
      [g2Max, g2Page], [g3Max, g3Page],
      [g4Max, g4Page], [g5Max, g5Page],
    ];
    const sumMaxMem = vllmGroups.reduce((acc, [mp, sp]) => acc + mp * sp, 0);
    const nbprVllm = g0Page ? cdiv(sumMaxMem, g0Page) : 0;

    // --- v0.23.0-final steady/transient 并发公式 ---
    function _swaSteady(Lv, win, blk) { return Lv ? cdiv(Math.min(win - 1, Lv), blk) + 1 : 0; }
    const g2St = _swaSteady(La, window, swaBlock);
    const g3St = g2St;
    const g4St = nR4 ? _swaSteady(La, c4Window, c4Block) : 0;
    const g5St = nR128 ? _swaSteady(La, c128Window, c128Block) : 0;
    const steadyPagesPerGroup = [g0Max, g1Max, g2St, g3St, g4St, g5St];
    const maxPagesPerGroup = [g0Max, g1Max, g2Max, g3Max, g4Max, g5Max];
    const transientPagesPerGroup = maxPagesPerGroup.map((mx, i) => mx - steadyPagesPerGroup[i]);
    const steadyBlocksPerRequest = steadyPagesPerGroup.reduce((a, b) => a + b, 0);
    const transientBlocksPerPool = transientPagesPerGroup.reduce((a, b) => a + b, 0);
    const sumStride = Math.max(g0Page, g1Page, g2Page, g3Page, g4Page, g5Page);

    const effBpt = mlaBlock ? poolBpb / Math.max(1, mlaBlock) : 0.0;

    return {
      is_v4: true,
      block_size_resolved: mlaBlock,
      launch_block_size: blockSize,
      device_family: String(deviceFamily || "A2").toUpperCase(),
      // 页表实际取值(pad1=indexer/状态页,pad2=main/SWA/状态页);展示层据此解释
      page_t1_bytes: indexerPage,
      page_t2_bytes: mainMlaPage,
      kv_cache_dtype: String(deviceFamily || "").toUpperCase() === "A5"
        ? (String(kvCacheDtype || "auto").toLowerCase() === "bf16" ? "bf16" : "fp8")
        : "bf16",
      num_layers: ratios.length,
      ratio_counts: { r0: nR0, r4: nR4, r128: nR128 },
      num_blocks_per_request: numBlocksPerRequest,
      typical_num_blocks_per_request: typicalNumBlocksPerRequest,
      admission_length: LAdmission,
      typical_length: seqLen,
      pool_bytes_per_block: poolBpb,
      layer_tuple_page_bytes: layerTuplePageBytes,
      num_layer_tuples: numLayerTuples,
      sum_stride_bytes: sumStride,
      unify_pad_factor: 1.0,
      effective_bytes_per_token: effBpt,
      in_flight_tokens: inFlight,
      max_num_batched_tokens: mnbts,
      nbpr_vllm: nbprVllm,
      nbpr_vllm_source: "legacy_rc1_per_request",
      steady_blocks_per_request: steadyBlocksPerRequest,
      transient_blocks_per_pool: transientBlocksPerPool,
      steady_pages_per_group: steadyPagesPerGroup,
      steady_dims: {
        mla_block: mlaBlock, swa_block: swaBlock,
        c4_block: c4Block, c128_block: c128Block,
        window: window, c4_window: c4Window, c128_window: c128Window,
      },
      groups: {
        g0_mla_cr4: { max_pages: g0Max, sum_page: g0Page },
        g1_mla_cr128: { max_pages: g1Max, sum_page: g1Page },
        g2_swa_mtp: { max_pages: g2Max, sum_page: g2Page, window: window },
        g3_swa_sub: { max_pages: g3Max, sum_page: g3Page, window: window },
        g4_c4_state: { max_pages: g4Max, sum_page: g4Page, window: c4Window },
        g5_c128_state: { max_pages: g5Max, sum_page: g5Page, window: c128Window },
      },
      typical_groups: {
        mla: gMlaT, swa: gSwaT, c4_comp: gC4T, c128_comp: gC128T,
      },
    };
  }

  KVC.layoutV4 = {
    DSV4_BLOCK_SIZES, DSV4_BLOCK_SIZES_A5, DSV4_BLOCK_SIZES_A5_BF16,
    dsv4BlockSizes, swaBlocksPerRequest, v4QuantModuleSpec,
    v4WeightPerRankStructural, approximateGcd, v4kvLayout,
  };
})(globalThis);

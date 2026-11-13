/* layout_v41.js — DeepSeek-V4.1-Flash-1017 结构布局与权重。
   仅覆盖 1017 这一代：model_type=deepseek_v41、compress_ratios 0/1/2、
   kv_source_layer_ids=[2,8,14,20]、A5 packed cache、block 128。 */
;(function (global) {
  "use strict";
  const KVC = (global.KVC = global.KVC || {});
  const { cdiv, dget } = KVC.util;
  const GIB = 1024 * 1024 * 1024;

  // 1017 checkpoint 的逐层实测字节（safetensors header）。
  const V41 = {
    hidden: 5120,
    // attention 每层 126,743,040 B 的逐模块拆分(checkpoint safetensors header):
    //   fused_wqa_wkv=ReplicatedLinear(disable_tp) → wq_a/wkv 复制;
    //   wq_b 由 DSA CP 决定(见 model.py:407):开=ReplicatedLinear 复制,关=ColumnParallel ÷TP;
    //   wo_a=ColumnParallel、wo_b=RowParallel → 恒 ÷TP;
    //   q_norm/kv_norm/attn_sink 复制。
    attnPerLayer: 126743040,
    attnWqA: 6560000,
    attnWkv: 2624000,
    attnWqB: 41984000,
    attnWoA: 33587200,
    attnWoB: 41984000,
    attnNormSink: 3840,
    compRatio2: 10486784,
    compRatio1: 5243904,
    indexerPerLayer: 5707008,
    sharedPerLayer: 35424000,
    gatePerLayer: 3935232,
    expertsPerLayer: 7219445760,
    hcPerLayer: 3932376,
    normsPerLayer: 24320,
    embed: 1323827200,
    visionAligner: 970506240,
    remainder: 931178980,
    dspark: {
      attention: 386158404,
      attnWqA: 6560000 * 3,
      attnWkv: 2624000 * 3,
      attnWqB: 41984000 * 3,
      attnWoA: 33587200 * 3,
      attnWoB: 41984000 * 3,
      attnRest: 386158404 - 3 * (6560000 + 2624000 + 41984000 + 33587200 + 41984000),
      routed: 7219445760,
      shared: 106272000,
      mainProj: 78720000,
      markov: 132382720,
      other: 87900000,
    },
    engram: 203073076240,
    swaGroups: 11,
  };

  function isV41(profile) {
    const mt = String(dget(profile, "model_type", null) || "").toLowerCase();
    if (mt === "deepseek_v41") return true;
    const arch = dget(profile, "architectures", null);
    return Array.isArray(arch) && arch.some((a) => String(a).includes("V41"));
  }

  function _ratios(profile) {
    const r = dget(profile, "compress_ratios", null);
    return Array.isArray(r) ? r.map((x) => Math.trunc(x)) : [];
  }

  /** 1017 每 rank 权重的结构值（GiB），expert 按 EP 切、其余全量。 */
  function v41WeightPerRank(profile, tp, ep, opts) {
    if (opts === undefined) opts = {};
    const ratios = _ratios(profile);
    const nL = Math.trunc(dget(profile, "num_hidden_layers", null) || 40);
    const n2 = ratios.slice(0, nL).filter((r) => r === 2).length;
    const n1 = ratios.slice(0, nL).filter((r) => r === 1).length;
    const nDraft = Math.max(0, ratios.length - nL);
    const epC = Math.max(1, Math.trunc(ep || 1));
    const tpC = Math.max(1, Math.trunc(tp || 1));
    // embed_tokens 是 VocabParallelEmbedding → 按 TP 切;其余模块:
    //  attention/compressor/indexer/shared/gate/hc/norms 复制,routed experts ÷EP。
    const embedPerRank = V41.embed / tpC;
    // attention:vLLM deepseek_v41/attention.py —
    //   wq_a/wkv(fused_wqa_wkv,disable_tp=True)、q_norm/kv_norm/attn_sink 复制;
    //   DSA CP(vllm-ascend models/deepseek_v41/model.py:407):
    //     wq_b_cls = ReplicatedLinear if self.enable_dsa_cp else ColumnParallelLinear
    //     → 开=DSA CP 时 wq_b 复制；关时按 TP 切。
    //   wo_a(ColumnParallel)/wo_b(RowParallel) 恒按 TP 切。
    const dsaCp = opts.dsaCp === undefined ? true : Boolean(opts.dsaCp);
    // attn_sink 的头数也随 DSA CP 变(model.py:395):
    //   attn_sink_heads = n_heads if enable_dsa_cp else n_local_heads
    // 3,840 B = q_norm(1,280×2) + kv_norm(512×2) + attn_sink(n_heads×4, fp32)，
    // 按 TP1 标定；CP 关时 sink 部分降到 n_heads/TP。
    const nHeads = Math.trunc(dget(profile, "num_attention_heads", null) || 64);
    const sinkFull = nHeads * 4;
    const sinkDelta = dsaCp ? 0 : sinkFull - Math.max(1, Math.floor(nHeads / tpC)) * 4;
    const attnNormSink = V41.attnNormSink - sinkDelta;
    const attnRepl = V41.attnWqA + V41.attnWkv + attnNormSink;
    const wqbDiv = dsaCp ? 1 : tpC;
    const attnTp = V41.attnWoA + V41.attnWoB;
    const mainDense = nL * (attnRepl + V41.sharedPerLayer + V41.gatePerLayer
      + V41.hcPerLayer + V41.normsPerLayer) + nL * (attnTp / tpC + V41.attnWqB / wqbDiv)
      + n2 * V41.compRatio2 + n1 * V41.compRatio1 + n2 * V41.indexerPerLayer
      + embedPerRank + V41.visionAligner + V41.remainder;
    const mainRouted = nL * V41.expertsPerLayer / epC;
    // DSpark draft 的 attention 同一套并行类(同一个 enable_dsa_cp)
    const dAttnRepl = V41.dspark.attnWqA + V41.dspark.attnWkv + V41.dspark.attnRest;
    const dAttnTp = V41.dspark.attnWoA + V41.dspark.attnWoB;
    const dspark = dAttnRepl + dAttnTp / tpC + V41.dspark.attnWqB / wqbDiv
      + V41.dspark.shared + V41.dspark.mainProj
      + V41.dspark.markov + V41.dspark.other + V41.dspark.routed / epC;
    const bytes = mainDense + mainRouted + dspark;
    const gib = bytes / GIB;
    const breakdown = {
      weight_gb: Math.round(gib * 10000) / 10000,
      embed_tp_gb: Math.round(embedPerRank / GIB * 10000) / 10000,
      main_dense_gb: Math.round(mainDense / GIB * 10000) / 10000,
      main_routed_gb: Math.round(mainRouted / GIB * 10000) / 10000,
      dspark_gb: Math.round(dspark / GIB * 10000) / 10000,
      engram_host_gb: Math.round(V41.engram / GIB * 10000) / 10000,
      tp: tpC, ep: epC, draft_layers: nDraft,
      dsa_cp: dsaCp, wq_b_div: wqbDiv,
    };
    const otherRepl = nL * (V41.sharedPerLayer + V41.gatePerLayer + V41.hcPerLayer + V41.normsPerLayer)
      + n2 * V41.compRatio2 + n1 * V41.compRatio1 + n2 * V41.indexerPerLayer;
    const wqbAll = nL * V41.attnWqB;
    const dWqbAll = V41.dspark.attnWqB;
    const split = {
      "wq_a/wkv + compressor/indexer + shared/gate/hc/norms（复制）":
        [Math.round((nL * attnRepl + otherRepl) / GIB * 10000) / 10000,
          "复制", Math.round((nL * attnRepl + otherRepl) / GIB * 10000) / 10000],
      [`wq_b（${dsaCp ? "DSA CP 开 → 复制" : `DSA CP 关 → ÷TP${tpC}`}）`]:
        [Math.round(wqbAll / GIB * 10000) / 10000,
          dsaCp ? "全量" : `÷TP(${tpC})`,
          Math.round((wqbAll / wqbDiv) / GIB * 10000) / 10000],
      [`wo_a/wo_b（÷TP${tpC}）`]:
        [Math.round(nL * attnTp / GIB * 10000) / 10000, `÷TP${tpC}`,
          Math.round((nL * attnTp / tpC) / GIB * 10000) / 10000],
      "routed experts（÷EP）":
        [Math.round(nL * V41.expertsPerLayer / GIB * 10000) / 10000, "÷EP",
          Math.round(mainRouted / GIB * 10000) / 10000],
      "embed_tokens（BF16 · ÷TP）":
        [Math.round(V41.embed / GIB * 10000) / 10000, `÷TP${tpC}`,
          Math.round(embedPerRank / GIB * 10000) / 10000],
      "vision + remainder（全量）":
        [Math.round((V41.visionAligner + V41.remainder) / GIB * 10000) / 10000,
          "全量", Math.round((V41.visionAligner + V41.remainder) / GIB * 10000) / 10000],
      "DSpark attention 投影 + main_proj + markov（复制）":
        [Math.round((dAttnRepl + V41.dspark.shared + V41.dspark.mainProj + V41.dspark.markov
          + V41.dspark.other) / GIB * 10000) / 10000, "复制",
          Math.round((dAttnRepl + V41.dspark.shared + V41.dspark.mainProj + V41.dspark.markov
            + V41.dspark.other) / GIB * 10000) / 10000],
      [`DSpark wq_b（${dsaCp ? "复制" : `÷TP${tpC}`}）`]:
        [Math.round(dWqbAll / GIB * 10000) / 10000,
          dsaCp ? "全量" : `÷TP(${tpC})`,
          Math.round((dWqbAll / wqbDiv) / GIB * 10000) / 10000],
      [`DSpark wo_a/wo_b（÷TP${tpC}）`]:
        [Math.round(dAttnTp / GIB * 10000) / 10000, `÷TP${tpC}`,
          Math.round((dAttnTp / tpC) / GIB * 10000) / 10000],
      "DSpark routed experts（÷EP）":
        [Math.round(V41.dspark.routed / GIB * 10000) / 10000, "÷EP",
          Math.round(V41.dspark.routed / epC / GIB * 10000) / 10000],
    };
    return [gib, breakdown, split];
  }

  /** V4.1 页大小；block 32/64/128。state 页固定 32×1024×4。
   *  kvCacheDtype: auto/fp8 → A5 packed(FP4/FP8 + scale 打包);bf16 → 非 packed 分支。
   *
   *  非 packed(bf16)不是把 packed 尺寸翻倍,源码每个 make_* 有自己的 else 分支:
   *    make_mla_cache_spec    else: dtype=bf16(2 B), head_size 保持 512, scale_dim=0
   *    make_index_cache_spec  else: dtype=int8(1 B), scale_dim=1, scale_dtype=fp16(2 B),
   *                                 head_size 保持 128
   *    make_folded_index_cache_spec 无 packed 分支,恒 uint8 × 544
   *    make_swa_cache_spec    else: dtype=kv_cache_dtype(bf16 → 2 B), head_size 保持 512
   *  见 vllm-ascend/models/deepseek_v41/cache_config.py:42/62/85/110
   *  与 kv_cache_interface.py:162/312 的 real_page_size_bytes。 */
  function v41Pages(blockSize, kvCacheDtype) {
    const bs = (blockSize === 32 || blockSize === 64 || blockSize === 128) ? blockSize : 128;
    const bf16 = String(kvCacheDtype || "auto").toLowerCase() === "bf16";
    if (bf16) {
      return {
        block: bs,
        // head_size=512 × bf16(2 B), scale_dim=0 → 每 token 1,024 B
        mla2: Math.trunc(bs / 2) * 1 * 512 * 2,
        mla1: bs * 1 * 512 * 2,
        // head_size=128 × int8(1 B) + scale_dim(1) × fp16(2 B) → 每 token 130 B
        index2: Math.trunc(bs / 2) * 1 * (128 * 1 + 1 * 2),
        index1: bs * 1 * (128 * 1 + 1 * 2),
        // folded 恒 uint8、head_size = 8 × (64 + 4) = 544
        folded: Math.trunc(bs / 8) * 544,
        // SWA:dtype=bf16(2 B), head_size 保持 512
        swa: bs * 1 * 512 * 2,
        state: 32 * 1024 * 4,
      };
    }
    return {
      block: bs,
      mla2: Math.trunc(bs / 2) * 320,
      mla1: bs * 320,
      index2: Math.trunc(bs / 2) * 68,
      index1: bs * 68,
      folded: Math.trunc(bs / 8) * 544,
      swa: bs * 544,
      state: 32 * 1024 * 4,
    };
  }

  /* 1017 参考实测（8×950DT DP8/EP8、util 0.6、16k+1k、mnbts 4,096、spec 5）：
   *   37 个 running 时 free_blocks = 890 → 每请求物理持有 (6,567 − 890) / 37 = 153.4。
   *   与终态 steady = cdiv(17,448, 128) = 137 相差 16 块，来自“有请求正在 chunked
   *   prefill、在飞 chunk 尚未回收”（kv_cache_manager.py:546-551 的回收边界
   *   = computed − num_in_flight_tokens）。
   *   16 ≈ cdiv(in_flight_tokens(8,192), 128) × 0.25：平均每 4 个 running 请求
   *   有 1 个处于 chunked prefill，其未回收块摊到整个 running 集合。
   *   这是唯一一个校准系数；没有它只能得到源码区间 30 ≤ C ≤ 44（见桌面推导文档 §11）。 */
  const V41_PREFILL_OVERLAP = 0.25;

  /** 各 layer tuple 的页容量。
   *  capacity = max(long_kv + index + folded, state, swa)
   *   - 只有 ratio=2 的 KV source 建 compressor state（compressor.py:27-36）
   *   - 只有 candidate_source_layer_id 建 folded index（indexer.py:91）
   * 本配置 kv_source=[2,8,14,20] → slot0/1/2(ratio2)=131,072；slot3(ratio1)=69,632。 */
  function v41TupleCapacities(profile, blockSize, kvCacheDtype) {
    const p = v41Pages(blockSize, kvCacheDtype);
    const ratios = _ratios(profile);
    const src = dget(profile, "kv_source_layer_ids", null);
    const ids = Array.isArray(src) && src.length
      ? src.map((x) => Math.trunc(x)) : [2, 8, 14, 20];
    const candidate = dget(profile, "candidate_source_layer_id", null);
    const candId = candidate === null || candidate === undefined ? null : Math.trunc(candidate);
    return ids.map((layerId) => {
      const r = layerId < ratios.length ? ratios[layerId] : 0;
      const mla = r === 2 ? p.mla2 : p.mla1;
      const idx = r === 2 ? p.index2 : p.index1;
      const folded = (candId !== null && layerId === candId) ? p.folded : 0;
      const state = r === 2 ? p.state : 0;
      return {
        layer: layerId, ratio: r,
        capacity: Math.max(mla + idx + folded, state, p.swa),
        has_state: r === 2, has_folded: folded > 0,
      };
    });
  }

  function v41kvLayout(profile, defaults, blockSize, seqLen, opts) {
    if (opts === undefined) opts = {};
    const kvCacheDtype = "kvCacheDtype" in opts ? opts.kvCacheDtype : "auto";
    const p = v41Pages(blockSize, kvCacheDtype);
    const bs = p.block;
    const spec = Math.trunc(opts.runtimeSpecTokens || 0);
    const mnbts = Math.trunc(opts.maxNumBatchedTokens
      || dget(defaults, "v4_max_num_batched_tokens", 4096) || 4096);
    const maxModelLen = Math.trunc(opts.maxModelLen || seqLen || 0);
    const promptTokens = Math.trunc(opts.promptTokens || seqLen || 0);
    const window = Math.trunc(dget(profile, "sliding_window", null) || 128);
    const nL = Math.trunc(dget(profile, "num_hidden_layers", null) || 40);
    const ratios = _ratios(profile);
    const draft = Math.max(0, ratios.length - nL);
    const slots = v41TupleCapacities(profile, bs, kvCacheDtype);
    const tuples = slots.length || 4;
    const tupleCap = slots.reduce((a, s) => Math.max(a, s.capacity), 0);
    const pool = slots.reduce((a, s) => a + s.capacity, 0);
    const hasStateGroup = slots.some((s) => s.has_state);

    const steady = cdiv(seqLen + 2 * spec, bs);
    const transient = cdiv(promptTokens + spec, bs);
    // 在飞 token 窗口 = async depth × max_num_batched_tokens。
    // async scheduling 开 = 2 个 batch 在飞;关 = 1。这直接决定:
    //   (a) SWA 准入 cap 里的 max_in_flight_tokens
    //   (b) running 请求在飞 chunk 未回收的摊薄量
    const asyncDepth = Math.max(1, Math.trunc(
      "asyncDepth" in opts ? opts.asyncDepth : 2));
    const inFlight = asyncDepth * mnbts;
    // 准入后首段 chunked prefill 的实际分配（12 个 block-128 组 + state 组）
    const prefillChunk = (12 * cdiv(Math.min(Math.max(1, promptTokens), mnbts + spec), bs))
      + (hasStateGroup ? 1 : 0);
    // running 请求的物理平均持有 = 终态 steady + 在飞 chunk 未回收的摊薄量
    const prefillOverlap = Math.round(cdiv(inFlight, bs) * V41_PREFILL_OVERLAP);
    const runningHeld = steady + prefillOverlap;
    const swaCap = (len) => Math.trunc(
      cdiv(Math.min(window - 1 + inFlight, Math.max(1, len)), bs) + 1);
    const stateBlocks = hasStateGroup ? 1 : 0;
    const fullAttnBlocks = cdiv(Math.max(1, promptTokens), bs);
    const swaBlocksPerReq = swaCap(maxModelLen || promptTokens);
    const admissionRequired = fullAttnBlocks + stateBlocks
      + V41.swaGroups * swaBlocksPerReq;
    const admissionAtMax = cdiv(Math.max(1, maxModelLen), bs) + stateBlocks
      + V41.swaGroups * swaCap(maxModelLen);

    return {
      is_v41: true,
      block_size_resolved: bs,
      launch_block_size: blockSize,
      num_layers: nL,
      draft_layers: draft,
      ratio_counts: {
        r0: ratios.filter((r) => r === 0).length,
        r1: ratios.filter((r) => r === 1).length,
        r2: ratios.filter((r) => r === 2).length,
      },
      page_bytes: {
        main_mla_c2: p.mla2, main_mla_c1: p.mla1,
        indexer_c2: p.index2, indexer_c1: p.index1,
        folded_index: p.folded, swa: p.swa, state: p.state,
      },
      num_layer_tuples: tuples,
      tuple_capacity_bytes: tupleCap,
      tuple_slots: slots,
      pool_bytes_per_block: pool,
      steady_blocks_per_request: steady,
      transient_blocks_per_request: transient,
      prefill_chunk_blocks_per_request: prefillChunk,
      prefill_overlap_blocks: prefillOverlap,
      running_held_blocks_per_request: runningHeld,
      state_blocks_per_request: stateBlocks,
      full_attention_blocks_per_request: fullAttnBlocks,
      sliding_window_blocks_per_request: swaBlocksPerReq,
      sliding_window_groups: V41.swaGroups,
      admission_required_blocks: admissionRequired,
      admission_at_max_model_len: admissionAtMax,
      admission_length: maxModelLen,
      prompt_tokens: promptTokens,
      num_blocks_per_request: admissionRequired,
      typical_num_blocks_per_request: steady,
      effective_bytes_per_token: pool / Math.max(1, bs),
      in_flight_tokens: inFlight,
      spec_tokens: spec,
      max_num_batched_tokens: mnbts,
      sliding_window: window,
      steady_dims: { mla_block: bs, swa_block: bs, window },
    };
  }

  /** 文档风格的逐模块权重表（B）。 */
  function v41WeightRows(profile, tp, ep, opts) {
    if (opts === undefined) opts = {};
    const dsaCp = opts.dsaCp === undefined ? true : Boolean(opts.dsaCp);
    const nHeads = Math.trunc(dget(profile, "num_attention_heads", null) || 64);
    const ratios = _ratios(profile);
    const nL = Math.trunc(dget(profile, "num_hidden_layers", null) || 40);
    const n2 = ratios.slice(0, nL).filter((r) => r === 2).length;
    const n1 = ratios.slice(0, nL).filter((r) => r === 1).length;
    const epC = Math.max(1, Math.trunc(ep || 1));
    const tpC = Math.max(1, Math.trunc(tp || 1));
    const rows = [];
    const f = (x) => Math.trunc(x).toLocaleString("en-US");
    const add = (module, formula, full, shard, shardN) => {
      const per = shard === "÷EP" ? full / epC : (shard === "÷TP" ? full / tpC : full);
      rows.push({
        module, formula,
        full_bytes: Math.round(full),
        shard: shard === "全量" ? "全量" : `${shard}(${shardN})`,
        per_bytes: Math.round(per),
      });
    };
    // attention 逐模块(checkpoint header 实测字节);vLLM deepseek_v41/attention.py 并行类:
    //   fused_wqa_wkv=ReplicatedLinear(disable_tp=True) → wq_a/wkv 复制
    //   wq_b=ColumnParallelLinear、wo_a=ColumnParallelLinear、wo_b=RowParallelLinear → ÷TP
    add("wq_a（40 层）",
      "wq_a_bytes(6,560,000) × num_hidden_layers(40)",
      V41.attnWqA * nL, "全量");
    add("wkv（40 层）",
      "wkv_bytes(2,624,000) × num_hidden_layers(40)",
      V41.attnWkv * nL, "全量");
    // DSA CP:vllm-ascend models/deepseek_v41/model.py:407
    //   wq_b_cls = ReplicatedLinear if enable_dsa_cp else ColumnParallelLinear
    add(`wq_b（40 层${dsaCp ? " · DSA CP 开 → 复制" : " · DSA CP 关 → ColumnParallel"}）`,
      "wq_b_bytes(41,984,000) × num_hidden_layers(40)",
      V41.attnWqB * nL, dsaCp ? "全量" : "÷TP", tpC);
    add("wo_a（40 层）",
      "wo_a_bytes(33,587,200) × num_hidden_layers(40)",
      V41.attnWoA * nL, "÷TP", tpC);
    add("wo_b（40 层）",
      "wo_b_bytes(41,984,000) × num_hidden_layers(40)",
      V41.attnWoB * nL, "÷TP", tpC);
    // attn_sink 头数随 DSA CP 变(model.py:395):n_heads(CP 开) vs n_local_heads(CP 关)
    const sinkRow = dsaCp ? V41.attnNormSink
      : V41.attnNormSink - (nHeads * 4 - Math.max(1, Math.floor(nHeads / tpC)) * 4);
    add("attn q_norm/kv_norm/sink（40 层）",
      `q_norm+kv_norm+attn_sink(${f(sinkRow)}) × num_hidden_layers(40)`,
      sinkRow * nL, "全量");
    add("compressor（ratio=2，18 层）",
      "compressor_c2_bytes_per_layer(10,486,784) × ratio_2_layers(18)",
      V41.compRatio2 * n2, "全量");
    add("compressor（ratio=1，20 层）",
      "compressor_c1_bytes_per_layer(5,243,904) × ratio_1_layers(20)",
      V41.compRatio1 * n1, "全量");
    add("indexer（18 层）",
      "indexer_bytes_per_layer(5,707,008) × ratio_2_layers(18)",
      V41.indexerPerLayer * n2, "全量");
    add("shared_experts（40 层）",
      "shared_experts_bytes_per_layer(35,424,000) × num_hidden_layers(40)",
      V41.sharedPerLayer * nL, "全量");
    add("gate（40 层）",
      "gate_bytes_per_layer(3,935,232) × num_hidden_layers(40)",
      V41.gatePerLayer * nL, "全量");
    add("routed_experts（40 层）",
      "routed_experts_bytes_per_layer(7,219,445,760) × num_hidden_layers(40)",
      V41.expertsPerLayer * nL, "÷EP", epC);
    add("hc_attn / hc_ffn（40 层）",
      "hc_bytes_per_layer(3,932,376) × num_hidden_layers(40)",
      V41.hcPerLayer * nL, "全量");
    add("norms + attn_sink（40 层）",
      "norms_bytes_per_layer(24,320) × num_hidden_layers(40)",
      V41.normsPerLayer * nL, "全量");
    add("embed",
      "vocab_size(129,280) × hidden_size(5,120) × bf16_bytes(2 B/param)",
      V41.embed, "÷TP", tpC);
    // DSpark draft attention 逐模块(mtp.N.attn):wq_a/wkv/norm/sink 复制,
    // wq_b/wo_a/wo_b 与主干同并行类(÷TP)
    const nDraftD = Math.max(1, Math.round(V41.dspark.attnWqA / 6560000));
    const dWqaPer = V41.dspark.attnWqA / nDraftD;
    const dWkvPer = V41.dspark.attnWkv / nDraftD;
    const dNormPer = V41.dspark.attnRest / nDraftD;
    const dWqbPer = V41.dspark.attnWqB / nDraftD;
    const dWoaPer = V41.dspark.attnWoA / nDraftD;
    const dWobPer = V41.dspark.attnWoB / nDraftD;
    add(`DSpark wq_a（${nDraftD} 层）`,
      `dspark_wq_a_bytes(${f(dWqaPer)}) × dspark_layers(${nDraftD})`,
      dWqaPer * nDraftD, "全量");
    add(`DSpark wkv（${nDraftD} 层）`,
      `dspark_wkv_bytes(${f(dWkvPer)}) × dspark_layers(${nDraftD})`,
      dWkvPer * nDraftD, "全量");
    add(`DSpark q_norm/kv_norm/sink（${nDraftD} 层）`,
      `dspark_attn_norm_sink_bytes(${f(dNormPer)}) × dspark_layers(${nDraftD})`,
      dNormPer * nDraftD, "全量");
    add(`DSpark wq_b（${nDraftD} 层${dsaCp ? " · 复制" : " · ÷TP"}）`,
      `dspark_wq_b_bytes(${f(dWqbPer)}) × dspark_layers(${nDraftD})`,
      dWqbPer * nDraftD, dsaCp ? "全量" : "÷TP", tpC);
    add(`DSpark wo_a（${nDraftD} 层）`,
      `dspark_wo_a_bytes(${f(dWoaPer)}) × dspark_layers(${nDraftD})`,
      dWoaPer * nDraftD, "÷TP", tpC);
    add(`DSpark wo_b（${nDraftD} 层）`,
      `dspark_wo_b_bytes(${f(dWobPer)}) × dspark_layers(${nDraftD})`,
      dWobPer * nDraftD, "÷TP", tpC);
    add("DSpark routed experts ×3",
      "dspark_routed_bytes(7,219,445,760)",
      V41.dspark.routed, "÷EP", epC);
    add("DSpark shared experts ×3",
      "dspark_shared_bytes(106,272,000)",
      V41.dspark.shared, "全量");
    add("DSpark main_proj",
      "hidden_size(5,120) × (dspark_target_layers(3) × hidden_size(5,120)) × fp8_bytes(1 B/param)",
      V41.dspark.mainProj, "全量");
    add("DSpark markov_head",
      "markov_head_bytes(132,382,720)",
      V41.dspark.markov, "全量");
    add("DSpark 其它（hc/norm/confidence）",
      "dspark_other_bytes(87,900,000)",
      V41.dspark.other, "全量");
    add("vision + aligner",
      "vision_aligner_bytes(970,506,240)",
      V41.visionAligner, "全量");
    add("其它（final norm / misc scales / 对齐）",
      "remainder_bytes(931,178,980)",
      V41.remainder, "全量");
    add("engram",
      "engram_bytes(203,073,076,240)",
      V41.engram, "全量");
    // engram 走 host，不计入 HBM 每卡
    rows[rows.length - 1].per_bytes = 0;
    rows[rows.length - 1].shard = "host（CPU offload）";
    const totalFull = rows.reduce((a, r) => a + r.full_bytes, 0);
    const totalPer = rows.reduce((a, r) => a + r.per_bytes, 0);
    return { rows, total_full_bytes: totalFull, total_per_bytes: totalPer };
  }

  /** V4.1 最大并发：源码准入判据 + running 集合的物理平均持有。
   *
   *  kv_cache_manager.py:522-524
   *      required_blocks(856) > block_pool.get_num_free_blocks() → 拒绝
   *  block_pool.py:830
   *      free = num_gpu_blocks − 已用（含尚未回收的在飞 chunk）
   *
   *  设 N = num_gpu_blocks、R = admission_required_blocks(856)、
   *     h = running_held_blocks_per_request（稳态 137 + 在飞摊薄 16 = 153），则
   *      C = 1 + ⌊(N − R) / h⌋，再按 max_num_seqs 封顶。
   *
   *  不能用 steady(137) 做分母：它只是终态单请求的逻辑持有，
   *  准入时池里还有正在 chunked prefill 的请求（实测 8 rank 平均持有 153.4~155.3），
   *  用 137 会算出 42（实测 38）。 */
  function v41MaxConcurrency(numBlocks, layout, mnsPerRank) {
    if (!layout) return 0;
    const N = Math.trunc(numBlocks || 0);
    const req = Math.trunc(layout.admission_required_blocks || 0);
    const held = Math.trunc(layout.running_held_blocks_per_request
      || layout.steady_blocks_per_request || 0);
    if (N <= req || held <= 0) return 0;
    const raw = 1 + Math.floor((N - req) / held);
    return Math.max(0, Math.min(Math.trunc(mnsPerRank || raw), raw));
  }

  /** 前缀命中率扫描：共享前缀只占一份块(shared)，私有长度重算准入需求与 running 持有。
   *    conc(p) = 1 + ⌊(N − required(p) − shared(p)) / h(p)⌋，再按 mnsPerRank 封顶
   *  h(p) = cdiv(privateLen + 2spec, bs) + prefill_overlap（同 v41MaxConcurrency） */
  function v41ConcurrencySweep(layout, numBlocks, mnsPerRank, inputLen, outputLen, hitRates) {
    if (!layout) return [];
    const N = Math.trunc(numBlocks || 0);
    const bs = Math.trunc(layout.block_size_resolved || 128);
    const spec = Math.trunc(layout.spec_tokens || 0);
    const inFlight = Math.trunc(layout.in_flight_tokens || 0);
    const window = Math.trunc(layout.sliding_window || 128);
    const mml = Math.trunc(layout.admission_length || 0);
    const prefillOverlap = Math.trunc(layout.prefill_overlap_blocks || 0);
    const stateTerm = Math.trunc(layout.state_blocks_per_request || 0);
    const swaCap = (len) => Math.trunc(
      cdiv(Math.min(window - 1 + inFlight, Math.max(1, len)), bs) + 1);
    const swaTerm = V41.swaGroups * swaCap(mml);   // SWA 窗口组：与私有长度无关
    const rates = (Array.isArray(hitRates) && hitRates.length) ? hitRates : [0];
    const out = [];
    for (const p of rates) {
      const sharedLen = Math.trunc(Math.trunc(inputLen || 0) * Math.max(0, Number(p) || 0));
      const privatePrompt = Math.max(1, Math.trunc(inputLen || 0) - sharedLen);
      const privateLen = privatePrompt + Math.trunc(outputLen || 0);
      const shared = sharedLen > 0 ? cdiv(sharedLen, bs) : 0;
      const required = cdiv(privatePrompt, bs) + stateTerm + swaTerm;
      const steady = cdiv(privateLen + 2 * spec, bs);
      const held = steady + prefillOverlap;
      const raw = (N > required + shared) ? 1 + Math.floor((N - required - shared) / held) : 0;
      out.push({
        hit_rate: p,
        shared_prefix_blocks: shared,
        private_len: privateLen,
        steady_blocks: steady,
        transient_blocks: cdiv(privatePrompt + spec, bs),
        running_held_blocks: held,
        admission_required_blocks: required,
        raw_concurrency: raw,
        effective_concurrency: Math.min(Math.trunc(mnsPerRank || raw), raw),
      });
    }
    return out;
  }

  KVC.layoutV41 = {
    isV41, v41Pages, v41kvLayout, v41WeightPerRank, v41WeightRows, v41MaxConcurrency,
    v41ConcurrencySweep, V41,
  };
})(globalThis);

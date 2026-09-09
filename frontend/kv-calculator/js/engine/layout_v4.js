/* layout_v4.js — 移植自 kv-cache-analyse/scripts/kvcap/layout_v4.py
   DeepSeek-V4 分层结构 KV 布局(compress_ratios 驱动)+ checkpoint 逐模块权重推导。 */
;(function (global) {
  "use strict";
  const KVC = (global.KVC = global.KVC || {});
  const { cdiv, dget } = KVC.util;

  // DSV4_BLOCK_SIZES[block_size] = [[mla, swa, c4_state, c128_state], [pad1, pad2]]
  // 仅 32/64/128 有效。A5 变体:c128_state 减半、pad 不同。
  const DSV4_BLOCK_SIZES = {
    32: [[32, 32, 2, 8], [4160, 32768]],
    64: [[64, 64, 4, 16], [8320, 65536]],
    128: [[128, 128, 8, 32], [16640, 131072]],
  };
  const DSV4_BLOCK_SIZES_A5 = {
    32: [[32, 32, 2, 4], [4224, 20480]],
    64: [[64, 64, 4, 8], [8448, 40960]],
    128: [[128, 128, 8, 16], [16896, 81920]],
  };

  function dsv4BlockSizes(blockSize, deviceFamily) {
    // 显式 --block-size ∈ [32,64,128] 保留;缺失/非法 → 32。
    const bs = (blockSize === 32 || blockSize === 64 || blockSize === 128) ? blockSize : 32;
    const table = String(deviceFamily || "").toUpperCase() === "A5" ? DSV4_BLOCK_SIZES_A5 : DSV4_BLOCK_SIZES;
    return table[bs] || null;
  }

  function swaBlocksPerRequest(seq, window, block, inFlight) {
    const n = Math.min(window - 1 + inFlight, seq);
    return cdiv(n, block) + 1;
  }

  /** Checkpoint 逐模块 w8a8 per-rank 权重。非 w8a8 或缺 dims → null(走 marketed)。
   *  PP stage:调用方传切片视图(compress_ratios 已切、非末级 mtp=0);
   *  emb 首级、lm_head 末级由 stageFirst/stageLast 摆位。 */
  function v4WeightPerRankStructural(profile, tp, ep, quantization, stageFirst, stageLast) {
    if (quantization === undefined) quantization = "";
    if (stageFirst === undefined) stageFirst = true;
    if (stageLast === undefined) stageLast = true;
    const qkey = (quantization || "").toLowerCase();
    if (!qkey.includes("w8a8")) return null;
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

    function w8a8(o, i) { return o * i + 2 * o * 4; }   // I8 + F32 scale + F32 offset
    function bf16(o, i) { return o * i * 2; }
    function f32(o, i) { return o * i * 4; }

    const attnC = w8a8(QL, H) + w8a8(512, H) + w8a8(heads * headDim, QL);  // wq_a + wkv + wq_b
    const wo = bf16(2 * H, H) + bf16(H, 2 * H);
    const gate = bf16(E, H) + E * 4;
    const shared = NS ? (w8a8(MI, H) + w8a8(H, MI) + w8a8(MI, H)) : 0;
    const experts = E * (w8a8(MI, H) + w8a8(H, MI) + w8a8(MI, H));
    const comp4 = f32(Math.floor(H / 4), H) * 2 + 4 * Math.floor(H / 4) * 4;
    const comp128 = f32(Math.floor(H / 8), H) * 2 + Math.floor(H / 32) * Math.floor(H / 8) * 4;
    const idx = (w8a8(inh * ihd, QL) + bf16(Math.floor(H / 64), H)
      + f32(Math.floor(H / 16), H) * 2 + 4 * Math.floor(H / 16) * 4);
    const repl = N * (attnC + gate) + nR4 * (comp4 + idx) + nR128 * comp128;
    const routed = N * experts;
    const sharedB = N * shared;
    const woB = N * wo;
    const emb = stageFirst ? bf16(V, H) : 0;
    const lmHead = stageLast ? f32(V, H) : 0;
    const mainPerRank = (repl + routed / ep + sharedB + woB / tp + (emb + lmHead) / tp);

    let mtpPerRank = 0.0;
    let mtpFull = 0.0;
    if (stageLast && Math.trunc(dget(profile, "runtime_spec_tokens", null) || 0) > 0
        && dget(profile, "mtp_num_layers", null)) {
      mtpPerRank = (attnC + gate + experts / ep + shared + wo / tp
        + 2 * bf16(H, H)            // e_proj + h_proj
        + 2 * bf16(V, H) / tp);     // draft emb + head (BF16, /TP)
      mtpFull = (attnC + gate + experts + shared + wo
        + 2 * bf16(H, H) + 2 * bf16(V, H));
    }

    const perRankBytes = mainPerRank + mtpPerRank;
    const G = Math.pow(2, 30);
    return [perRankBytes / G, {
      replicated: repl / G,
      routed_ep: routed / ep / G,
      shared_replicated: sharedB / G,
      wo_tp: woB / tp / G,
      embed_lmhead_tp: (emb + lmHead) / tp / G,
      mtp: mtpPerRank / G,
      replicated_full: repl / G,
      routed_full: routed / G,
      shared_full: sharedB / G,
      wo_full: woB / G,
      embed_lmhead_full: (emb + lmHead) / G,
      mtp_full: mtpFull / G,
      total_full: (repl + routed + sharedB + woB + emb + lmHead + mtpFull) / G,
      rule: "ckpt-analytic w8a8: repl + routed/EP + shared(repl) + wo/TP + emb,head/TP (+MTP)",
    }];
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

    const compressRatios = dget(profile, "compress_ratios", null);
    if (!compressRatios || compressRatios.length === 0) return null;
    const headDim = Math.trunc(dget(profile, "head_dim", null) || 0);
    const kvHeads = Math.trunc(dget(profile, "num_key_value_heads", null) || 1);
    const window = Math.trunc(dget(profile, "sliding_window", null) || 128);
    const indexHeadDim = Math.trunc(dget(profile, "index_head_dim", null) || 128);
    const mtpLayers = runtimeSpecTokens > 0
      ? Math.trunc(dget(profile, "mtp_num_layers", null) || 0) : 0;
    const dtypeB = Math.trunc(dget(defaults, "kv_dtype_bytes_default", 2));

    const bsizes = dsv4BlockSizes(blockSize, deviceFamily);
    if (!bsizes || !headDim) return null;
    const [mlaBlock, swaBlock, c4Block, c128Block] = bsizes[0];
    const [c4Pad, c128Pad] = bsizes[1];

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

    // --- 每 spec page_size_bytes ---
    const mainMlaPage = mlaBlock * kvHeads * (headDim * dtypeB);
    const indexerPage = c4Pad;
    const swaPage = swaBlock * kvHeads * headDim * dtypeB;
    const c4CompPage = c128Pad;
    const c4IndexerStatePage = c4Pad;
    const c128CompPage = c128Pad;

    // --- pool_bpb(packed-tuple stride) ---
    const perGroup = [nR4, nR128, nAll, nR4, nR128];
    const gcd = approximateGcd(perGroup, perGroup[0]);
    const numLayerTuples = Math.trunc(dget(defaults, "v4_num_layer_tuples", null) || (gcd + mtpLayers));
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
    DSV4_BLOCK_SIZES, DSV4_BLOCK_SIZES_A5, dsv4BlockSizes, swaBlocksPerRequest,
    v4WeightPerRankStructural, approximateGcd, v4kvLayout,
  };
})(globalThis);

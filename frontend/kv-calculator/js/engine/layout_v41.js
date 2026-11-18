/* layout_v41.js — DeepSeek-V4.1-Flash-1017 结构布局与权重。
   仅覆盖 1017 这一代：model_type=deepseek_v41、compress_ratios 0/1/2、
   kv_source_layer_ids=[2,8,14,20]、A5 packed cache、block 128。 */
;(function (global) {
  "use strict";
  const KVC = (global.KVC = global.KVC || {});
  const { cdiv, dget } = KVC.util;
  const GIB = 1024 * 1024 * 1024;

  /** SWA 组数 —— 由 config 推导，不存常量。
   *
   *  vllm_ascend/models/deepseek_v41/cache_config.py:209-220
   *    swa_columns = [每个 layer tuple 里的非 draft SWA 层]   （共 len(kv_source) 个 tuple）
   *    for names in zip(*swa_columns): groups.append(...)     （组数 = 每个 tuple 的 SWA 层数）
   *    draft_names 非空时再追加 1 组                          （3 个 draft SWA 合成一组）
   *
   *  每个主层都建一个 SWA cache（swa_cache_layer 对所有层创建），
   *  按 target_swa[slot :: len(full)] 分到各 tuple → 每个 tuple 有
   *  cdiv(num_hidden_layers, num_tuples) 个。
   *
   *  1017：num_hidden_layers(40) / num_tuples(4) = 10 组 + draft(3 层) 1 组 = 11 */
  function swaGroupCount(profile) {
    const nL = Math.trunc(dget(profile, "num_hidden_layers", null) || 0);
    const src = dget(profile, "kv_source_layer_ids", null);
    const tuples = Array.isArray(src) && src.length ? src.length : 4;
    const ratios = _ratios(profile);
    const ppDraft = dget(profile, "_pp_draft_layers", null);
    const draft = (ppDraft !== null && ppDraft !== undefined)
      ? Math.max(0, Math.trunc(ppDraft))
      : Math.max(0, ratios.length - nL);
    if (!nL || !tuples) return 0;
    return Math.ceil(nL / tuples) + (draft > 0 ? 1 : 0);
  }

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

  /** 终态 decode 每请求持有块数 —— 纯源码推导，无校准系数。
   *
   *  三类组的回收行为不同，必须分开算：
   *    ① FullAttention 组（1 个）：不回收，持有 = 已分配
   *         ← 基类 get_num_skipped_tokens 恒返回 0（single_type_kv_cache_manager.py:720-731）
   *    ② 环形 state 组（1 个）：恒占 1 块 ← :1218
   *    ③ SlidingWindow 组（swaGroupCount(profile) 个，参数相同）：持有 = 已分配 − 已回收
   *
   *      need_slot = final_context_tokens + 2 × spec_tokens
   *                  ← kv_cache_manager.py:526-529
   *                      num_tokens_need_slot = (context − 1) + (1 + spec) + spec
   *      alloc     = cdiv(need_slot, block_size)        ← single_type_kv_cache_manager.py:211
   *      processed = max(0, final_context_tokens − 2 − spec_tokens)
   *                  ← kv_cache_manager.py:540-544
   *                      回收边界 = total_computed_tokens − num_in_flight_tokens
   *                      = (context − 1) − (1 + spec)
   *      skipped   = ⌊max(0, processed − sliding_window_tokens + 1) / block_size⌋
   *                  ← single_type_kv_cache_manager.py:1178-1181 + :712
   *      swa_held  = alloc − skipped                    ← :243-246
   *      total     = alloc + 1 + swaGroupCount(profile) × swa_held
   *                  （FullAttention 用 alloc，state 用 1，SWA 用 swa_held）
   *
   *  注意 skipped 的基准是 processed 而不是 need_slot：两者相差 2 × spec + 2 个 token，
   *  在 block_size 较小时会落进不同块。 */
  function v41RunningHeldTerminal(finalContextTokens, blockSize, specTokens, windowTokens, swaGroups) {
    const ctx = Math.max(1, Math.trunc(finalContextTokens || 0));
    const bs = Math.max(1, Math.trunc(blockSize || 0));
    const spec = Math.max(0, Math.trunc(specTokens || 0));
    const window = Math.max(1, Math.trunc(windowTokens || 0));
    const needSlot = ctx + 2 * spec;
    const alloc = cdiv(needSlot, bs);
    const processed = Math.max(0, ctx - 2 - spec);
    const skippedTokens = Math.max(0, processed - window + 1);
    const skipped = Math.floor(skippedTokens / bs);
    const swaHeld = Math.max(0, alloc - skipped);
    return {
      final_context_tokens: ctx,
      need_slot_tokens: needSlot,
      alloc_blocks: alloc,
      processed_computed_tokens: processed,
      skipped_tokens: skippedTokens,
      skipped_blocks: skipped,
      swa_held_blocks: swaHeld,
      state_held_blocks: 1,
      total_blocks: alloc + 1 + Math.max(0, Math.trunc(swaGroups || 0)) * swaHeld,
    };
  }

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
    //   (b) 准入判据可用块数（与本节 running_held 无关）
    const asyncDepth = Math.max(1, Math.trunc(
      "asyncDepth" in opts ? opts.asyncDepth : 2));
    const inFlight = asyncDepth * mnbts;
    const swaGroups = swaGroupCount(profile);
    // DSpark drafting additional slots = K - 1 (vllm/config/speculative.py:1865); MTP = 0
    const specMethod = String(opts.specMethod || "").toLowerCase();
    const hasDsparkCfg = Boolean(dget(profile, "dspark_markov_rank", null)
      || (Array.isArray(dget(profile, "dspark_target_layer_ids", null))
        && dget(profile, "dspark_target_layer_ids", null).length));
    const isDspark = spec > 0 && (specMethod === "dspark" || (!specMethod && hasDsparkCfg));
    const draftSlots = isDspark ? Math.max(0, spec - 1) : 0;
    // 准入后首段 chunked prefill 的实际分配（(1 + swaGroups) 个 block-128 组 + state 组）
    // input_budget - draft_slots (vllm/v1/core/sched/scheduler.py:1035), 再加 lookahead=spec
    const firstChunkMain = Math.min(Math.max(1, promptTokens), Math.max(1, mnbts - draftSlots));
    const prefillChunk = ((1 + swaGroups) * cdiv(Math.min(Math.max(1, maxModelLen || (firstChunkMain + spec)), firstChunkMain + spec), bs))
      + (hasStateGroup ? 1 : 0);
    // running 请求的终态持有：纯源码式（(1 + swaGroups × group_held) + 1），无校准系数
    const outputTokens = Math.max(0, Math.trunc(opts.outputTokens || 0));
    const finalContext = Math.max(1, promptTokens) + outputTokens;
    const heldInfo = v41RunningHeldTerminal(finalContext, bs, spec, window, swaGroups);
    const runningHeld = heldInfo.total_blocks;
    const swaCap = (len) => Math.trunc(
      cdiv(Math.min(window - 1 + inFlight, Math.max(1, len)), bs) + 1);
    const stateBlocks = hasStateGroup ? 1 : 0;
    // 全序列闸门对每个组都用同一个 full_num_tokens = min(request.num_tokens, max_model_len)
    // （kv_cache_manager.py:508-510）
    const fullNumTokens = Math.min(Math.max(1, promptTokens),
      Math.max(1, maxModelLen || promptTokens));
    const fullAttnBlocks = cdiv(fullNumTokens, bs);
    const swaBlocksPerReq = Math.min(fullAttnBlocks, swaCap(fullNumTokens));
    const admissionGateBlocks = fullAttnBlocks + stateBlocks + swaGroups * swaBlocksPerReq;
    const admissionRequired = Math.max(admissionGateBlocks, prefillChunk);
    const admissionAtMax = cdiv(Math.max(1, maxModelLen), bs) + stateBlocks
      + swaGroups * Math.min(cdiv(Math.max(1, maxModelLen), bs), swaCap(maxModelLen));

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
      running_held_blocks_per_request: runningHeld,
      running_held_detail: heldInfo,
      state_blocks_per_request: stateBlocks,
      full_attention_blocks_per_request: fullAttnBlocks,
      sliding_window_blocks_per_request: swaBlocksPerReq,
      sliding_window_groups: swaGroups,
      admission_required_blocks: admissionRequired,
      admission_gate_blocks: admissionGateBlocks,
      admission_at_max_model_len: admissionAtMax,
      admission_length: maxModelLen,
      prompt_tokens: promptTokens,
      num_blocks_per_request: admissionRequired,
      typical_num_blocks_per_request: steady,
      effective_bytes_per_token: pool / Math.max(1, bs),
      in_flight_tokens: inFlight,
      draft_slots: draftSlots,
      spec_tokens: spec,
      max_num_batched_tokens: mnbts,
      sliding_window: window,
      steady_dims: { mla_block: bs, swa_block: bs, window },
    };
  }


  /** 按准入峰值与终态稳态双边界求每 rank KV 池最大并发（扣 null_block 后取小）。
   *  当 output_len >> input_len 时 running_held > required，只算准入会在 decode 末期爆池。 */
  function v41CapByBlocks(usableN, required, shared, held, mnsPerRank) {
    if (usableN < required + shared) return 0;
    if (held <= 0) return Math.max(0, Math.trunc(mnsPerRank || 0));
    if (usableN < held + shared) return 0;
    const byAdmission = 1 + Math.floor((usableN - required - shared) / held);
    const bySteady = Math.floor((usableN - shared) / held);
    return Math.max(0, Math.min(byAdmission, bySteady));
  }

  /** V4.1 最大并发：源码准入判据 + 每请求终态持有（含 BlockPool 扣除 1 个 null_block）。
   *
   *  block_pool.py:193
   *      null_block = free_block_queue.popleft() → usable = max(0, num_gpu_blocks - 1)
   *  kv_cache_manager.py:522-524
   *      required_blocks > block_pool.get_num_free_blocks() → 拒绝
   *
   *  设 usableN = max(0, N - 1)、R = admission_required_blocks、h = running_held_blocks_per_request，
   *  C = min(1 + ⌊(usableN − R) / h⌋, ⌊usableN / h⌋)，再按 max_num_seqs 封顶。 */
  function v41MaxConcurrency(numBlocks, layout, mnsPerRank) {
    if (!layout) return 0;
    const N = Math.trunc(numBlocks || 0);
    const usableN = N > 0 ? N - 1 : 0;
    const req = Math.trunc(layout.admission_required_blocks || 0);
    const held = Math.trunc(layout.running_held_blocks_per_request
      || layout.steady_blocks_per_request || 0);
    if (held <= 0) return 0;
    const raw = v41CapByBlocks(usableN, req, 0, held, mnsPerRank);
    return Math.max(0, Math.min(Math.trunc(mnsPerRank || raw), raw));
  }

  /** 前缀命中率扫描：共享前缀只占一份块(shared)，全序列闸门仍用 prompt 的 full_num_tokens，
   *  SWA 窗口组不受前缀命中缩短私有长度影响（single_type_kv_cache_manager.py:211-246）。
   *    usableN = max(0, N - 1)  (扣除 null_block)
   *    conc(p) = min(1 + ⌊(usableN − required(p) − shared(p)) / h(p)⌋, ⌊(usableN − shared(p)) / h(p)⌋)，按 mnsPerRank 封顶 */
  function v41ConcurrencySweep(layout, numBlocks, mnsPerRank, inputLen, outputLen, hitRates) {
    if (!layout) return [];
    const N = Math.trunc(numBlocks || 0);
    const usableN = N > 0 ? N - 1 : 0;
    const bs = Math.trunc(layout.block_size_resolved || 128);
    const spec = Math.trunc(layout.spec_tokens || 0);
    const draftSlots = Math.trunc(layout.draft_slots || 0);
    const mnbts = Math.trunc(layout.max_num_batched_tokens || 4096);
    const inFlight = Math.trunc(layout.in_flight_tokens || 0);
    const window = Math.trunc(layout.sliding_window || 128);
    const mml = Math.trunc(layout.admission_length || 0);
    const stateTerm = Math.trunc(layout.state_blocks_per_request || 0);
    const swaCap = (len) => Math.trunc(
      cdiv(Math.min(window - 1 + inFlight, Math.max(1, len)), bs) + 1);
    const swaGroups = Math.trunc(layout.sliding_window_groups || 0);
    const fullPromptNumTokens = Math.min(Math.max(1, Math.trunc(inputLen || 0)),
      Math.max(1, mml || Math.trunc(inputLen || 0) || 1));
    const swaTerm = swaGroups * Math.min(cdiv(fullPromptNumTokens, bs), swaCap(fullPromptNumTokens));
    const rates = (Array.isArray(hitRates) && hitRates.length) ? hitRates : [0];
    const out = [];
    for (const p of rates) {
      const sharedLen = Math.trunc(Math.trunc(inputLen || 0) * Math.max(0, Number(p) || 0));
      const privatePrompt = Math.max(1, Math.trunc(inputLen || 0) - sharedLen);
      const privateLen = privatePrompt + Math.trunc(outputLen || 0);
      const shared = sharedLen > 0 ? Math.floor(sharedLen / bs) : 0;
      const fullAttnNew = Math.max(0, cdiv(fullPromptNumTokens, bs) - shared);
      const chunkMain = Math.min(Math.max(1, privatePrompt), Math.max(1, mnbts - draftSlots));
      const prefillChunk = (1 + swaGroups) * cdiv(chunkMain + spec, bs) + stateTerm;
      const required = Math.max(fullAttnNew + stateTerm + swaTerm, prefillChunk);
      const steady = cdiv(privateLen + 2 * spec, bs);
      const held = v41RunningHeldTerminal(privateLen, bs, spec, window, swaGroups).total_blocks;
      const raw = v41CapByBlocks(usableN, required, shared, held, mnsPerRank);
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
    isV41, v41Pages, v41kvLayout, v41MaxConcurrency,
    v41ConcurrencySweep, v41RunningHeldTerminal, swaGroupCount,
  };
})(globalThis);

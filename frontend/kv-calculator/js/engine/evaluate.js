/* evaluate.js — 移植自 kv-cache-analyse/scripts/kvcap/evaluate.py
   evaluateCombo(三分支:V4 / GLM-DSA / legacy)+ evaluateFromParallelJson 编排
   + evaluateFromConfig(preset input 直入,deploy-config.md 解析已前移至构建期)。 */
;(function (global) {
  "use strict";
  const KVC = (global.KVC = global.KVC || {});
  const { cdiv, roundN, dget } = KVC.util;
  const { GIB, DEVICE_HBM_GB, loadMemoryDefaults, kvBytesPerToken, normalizeModelKey } = KVC.common;
  const { normalizeDeviceFamily, resolveWorldSize, deviceHbmKey: resolveDeviceHbmKey } = KVC.device;
  const { resolveBlockLayout, resolveHybridBlockSize } = KVC.layout;
  const { v4kvLayout, v4WeightPerRankStructural } = KVC.layoutV4;
  const { glmDsaLayout } = KVC.layoutGlm;
  const { effectiveConcurrency, epAwareWeightPerNpu } = KVC.analysis;

  /** Python repr(str) 近似(错误消息对拍用)。 */
  function pyRepr(s) {
    return "'" + String(s).replace(/\\/g, "\\\\").replace(/'/g, "\\'") + "'";
  }
  /** Python f"{x:+g}" 近似(residual 日志用)。 */
  function fmtGsigned(x) {
    const s = String(Number(x.toPrecision(6)));
    return (x >= 0 ? "+" : "") + s;
  }

  function deviceMapLookup(defaults, key, fallback, fallbackKey) {
    if (fallback === undefined) fallback = null;
    if (fallbackKey === undefined) fallbackKey = null;
    const devKey = String(dget(defaults, "device_hbm_key", null) || "");
    for (const mapKey of [key, fallbackKey]) {
      if (!mapKey) continue;
      const m = dget(defaults, mapKey, null) || {};
      for (const alias of Object.keys(m)) {
        if (devKey === alias || devKey.startsWith(alias)) return m[alias];
      }
    }
    return fallback;
  }

  /** 单组合评估。opts 与 Python 关键字参数同名(驼峰转换:runtime_spec_tokens→runtimeSpecTokens 等)。 */
  function evaluateCombo(combo, opts) {
    const tp = Math.trunc(combo.tp);
    const dp = Math.trunc(combo.dp);
    const contextLen = opts.contextLen !== undefined ? opts.contextLen : null;
    const inputLen = opts.inputLen, outputLen = opts.outputLen;
    const defaults = opts.defaults;
    const v4Layout = opts.v4Layout || null;
    const glmDsa = opts.glmDsa || null;
    const blockLayout = opts.blockLayout || null;
    const runtimeSpecTokens = opts.runtimeSpecTokens || 0;
    const asyncScheduling = opts.asyncScheduling !== undefined ? opts.asyncScheduling : null;
    const pipelineParallelSize = opts.pipelineParallelSize !== undefined ? opts.pipelineParallelSize : null;
    const weightSplit = opts.weightSplit || null;
    const weightPerNpuSource = opts.weightPerNpuSource || "";
    const profile = opts.profile || null;
    const maxModelLen = opts.maxModelLen !== undefined ? opts.maxModelLen : null;
    const maxNumSeqs = opts.maxNumSeqs !== undefined ? opts.maxNumSeqs : null;
    const quantization = opts.quantization || "";
    const ctx = contextLen !== null ? contextLen : (inputLen + outputLen);

    // GQA TP 分片 / MLA 复制例外
    const kvHeads = Math.trunc(opts.numKeyValueHeads || 0);
    const isMla = Boolean(profile && dget(profile, "attention_type", null) === "mla");
    let kvBptPerRank = opts.kvBpt;
    let kvShard;
    if (isMla) {
      kvBptPerRank = opts.kvBpt;
      kvShard = 1;
    } else if (kvHeads) {
      const kvhPerRank = Math.max(1, Math.floor(kvHeads / tp));
      kvShard = kvHeads / kvhPerRank;
      kvBptPerRank = opts.kvBpt / kvShard;
    } else {
      kvBptPerRank = opts.kvBpt;
      kvShard = 1;
    }

    const mnsSource = opts.maxNumSeqsSource;
    const mns = Math.max(1, Math.trunc(maxNumSeqs
      || dget(defaults, "max_num_seqs_default", null) || 128));
    const hrs = (opts.hitRates && opts.hitRates.length)
      ? opts.hitRates.slice()
      : (dget(defaults, "prefix_cache_hit_rates", null) || [0.0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0]).slice();

    // 显存预算名义链
    const hbm = parseFloat(dget(defaults, "npu_hbm_gb", null) !== null ? defaults.npu_hbm_gb : 64);
    const osRes = parseFloat(dget(defaults, "os_reserved_gb", null) !== null ? defaults.os_reserved_gb : 3.5);
    const util = parseFloat(dget(defaults, "gpu_memory_utilization", null) !== null ? defaults.gpu_memory_utilization : 0.9);
    // 日志实测锚点(JS-only 扩展,Python 引擎无此键;golden 输入不含 → 对拍不变):
    // 混合口径下依赖组未偏离的组件直接采用服务化日志实测值
    const logActAnchor = dget(defaults, "log_anchor_peak_activation_gb", null);
    const hasLogActAnchor = logActAnchor !== null && logActAnchor !== undefined;
    let peakAct, peakActSrc;
    if (hasLogActAnchor) {
      peakAct = parseFloat(logActAnchor);
      peakActSrc = "log_anchor";
    } else if (opts.peakActivationOverride !== null && opts.peakActivationOverride !== undefined) {
      peakAct = parseFloat(opts.peakActivationOverride);
      peakActSrc = "family_override";
    } else if (v4Layout) {
      peakAct = parseFloat(dget(defaults, "peak_activation_gb_v4", null) !== null ? defaults.peak_activation_gb_v4 : 1.1);
      peakActSrc = "memory_defaults_v4";
    } else {
      peakAct = parseFloat(dget(defaults, "peak_activation_gb", null) !== null ? defaults.peak_activation_gb : 1.8);
      peakActSrc = "memory_defaults_default";
    }
    const nonTorchOverride = opts.nonTorchOverride !== undefined ? opts.nonTorchOverride : null;
    const logNtAnchor = dget(defaults, "log_anchor_non_torch_gb", null);
    const hasLogNtAnchor = logNtAnchor !== null && logNtAnchor !== undefined;
    let nonTorch = hasLogNtAnchor
      ? parseFloat(logNtAnchor)
      : (nonTorchOverride !== null
        ? parseFloat(nonTorchOverride)
        : parseFloat(deviceMapLookup(defaults, "non_torch_gb_by_device",
          parseFloat(dget(defaults, "non_torch_gb", null) !== null ? defaults.non_torch_gb : 0.1))));

    // EP-aware per-rank 权重;日志实测锚点优先于一切推导(实测为权威值,
    // 锚定后跳过 v4 replicated / quant residual 等校准追加)
    const logWeightAnchor = dget(defaults, "log_anchor_weight_gb_per_npu", null);
    const hasLogWeightAnchor = logWeightAnchor !== null && logWeightAnchor !== undefined;
    let weightPerNpu, weightSrc;
    if (hasLogWeightAnchor) {
      weightPerNpu = parseFloat(logWeightAnchor);
      weightSrc = "log_anchor";
    } else if (opts.weightPerNpuOverride !== null && opts.weightPerNpuOverride !== undefined) {
      weightPerNpu = parseFloat(opts.weightPerNpuOverride);
      weightSrc = weightPerNpuSource || "ep_aware";
    } else {
      weightPerNpu = opts.weightGb / tp;
      weightSrc = "weight_gb/TP";
    }
    // V4 replicated-modules 校准项
    if (!hasLogWeightAnchor && v4Layout && !(weightPerNpuSource || "").startsWith("cli_override")
        && !(weightPerNpuSource || "").startsWith("v4_ckpt_analytic")) {
      const v4RepMap = dget(defaults, "v4_replicated_modules_gb_by_device", null) || {};
      const devKey = String(dget(defaults, "device_hbm_key", null) || "");
      for (const alias of Object.keys(v4RepMap)) {
        if (devKey === alias || devKey.startsWith(alias)) {
          weightPerNpu += parseFloat(v4RepMap[alias]);
          weightSrc += `+v4_replicated(${alias})`;
          break;
        }
      }
    }
    // 量化格式 weight residual 钩子
    const residualMap = dget(defaults, "weight_residual_gb_per_rank_by_quant", null) || {};
    const quantKey = normalizeModelKey(quantization || "");
    let weightResidual = 0.0;
    for (const alias of Object.keys(residualMap)) {
      if (quantKey.includes(alias) || quantKey.startsWith(alias)) {
        weightResidual = parseFloat(residualMap[alias]);
        break;
      }
    }
    if (weightResidual && !hasLogWeightAnchor) {
      weightPerNpu += weightResidual;
      weightSrc += `+residual(${fmtGsigned(weightResidual)})`;
    }

    const freeHbm = hbm - osRes;
    const vllmBudget = freeHbm * util;
    let budgetPerNpu = vllmBudget - weightPerNpu - peakAct - nonTorch;
    let availableKvDp = Math.max(0.0, budgetPerNpu);   // per-rank,不 × TP
    const perReq = (inputLen + outputLen) * kvBptPerRank / GIB;
    let poolBytes = availableKvDp * GIB;

    // ---------- V4 分层结构分支 ----------
    if (v4Layout) {
      if (nonTorchOverride === null && !hasLogNtAnchor) {
        const v4Nt = dget(defaults, "v4_non_torch_gb", null);
        if (v4Nt !== null && v4Nt !== undefined) nonTorch = parseFloat(v4Nt);
      }
      budgetPerNpu = vllmBudget - weightPerNpu - peakAct - nonTorch;
      availableKvDp = Math.max(0.0, budgetPerNpu);
      poolBytes = availableKvDp * GIB;
      const poolBpb = Math.trunc(v4Layout.pool_bytes_per_block) || 0;
      const nbpr = Math.trunc(v4Layout.num_blocks_per_request) || 0;
      const nbprTyp = Math.trunc(dget(v4Layout, "typical_num_blocks_per_request", null) || nbpr) || 0;
      const nbprVllm = Math.trunc(dget(v4Layout, "nbpr_vllm", null) || 0);
      const steadyBpr = Math.trunc(dget(v4Layout, "steady_blocks_per_request", null) || 0);
      const transientPool = Math.trunc(dget(v4Layout, "transient_blocks_per_pool", null) || 0);
      const maxModelLenV4 = Math.trunc(dget(v4Layout, "admission_length", null) || 0);
      const numBlocks = poolBpb ? Math.floor(poolBytes / poolBpb) : 0;
      const maxConc = nbpr ? Math.floor(numBlocks / nbpr) * dp : 0;
      const maxConcTyp = nbprTyp ? Math.floor(numBlocks / nbprTyp) * dp : 0;
      const ppSize = Math.trunc(pipelineParallelSize || 1);
      const asyncOn = asyncScheduling === null ? true : Boolean(asyncScheduling);
      const maxConcurrentBatches = asyncOn ? ppSize + 1 : ppSize;
      const transientRuntime = transientPool * maxConcurrentBatches;
      const maxConcVllm = steadyBpr ? (numBlocks - transientRuntime) / steadyBpr : 0.0;
      const peakKvCacheSize = maxModelLenV4 ? Math.trunc(maxConcVllm * maxModelLenV4) : 0;
      const blockSize = Math.trunc(v4Layout.block_size_resolved);
      const kvPoolTokens = numBlocks * blockSize;
      let v4Kvsize, v4KvsizeSrc;
      if (peakKvCacheSize) {
        v4Kvsize = peakKvCacheSize;
        v4KvsizeSrc = "v4_peak_kv_cache_size";
      } else {
        v4Kvsize = kvPoolTokens;
        v4KvsizeSrc = "kv_pool_tokens_fallback";
      }
      const sd = dget(v4Layout, "steady_dims", null) || {};
      const ilW = Math.trunc(inputLen || 0), olW = Math.trunc(outputLen || 0);
      function _v4SteadyPages(L) {
        if (!sd || Object.keys(sd).length === 0 || L <= 0) return 0;
        const g0 = cdiv(L, sd.mla_block * 4);
        const g1 = cdiv(L, sd.mla_block * 128);
        const g2 = cdiv(Math.min(sd.window - 1, L), sd.swa_block) + 1;
        const g4 = cdiv(Math.min(sd.c4_window - 1, L), sd.c4_block) + 1;
        const g5 = cdiv(Math.min(sd.c128_window - 1, L), sd.c128_block) + 1;
        return g0 + g1 + 2 * g2 + g4 + g5;
      }
      let v4Ec;
      if (sd && Object.keys(sd).length > 0) {
        const sweep = [];
        for (const p of hrs) {
          const shared = p > 0
            ? (cdiv(ilW * p, sd.mla_block * 4) + cdiv(ilW * p, sd.mla_block * 128)) : 0;
          const Lp = ilW * (1 - p) + olW;
          const st = _v4SteadyPages(Lp);
          const raw = st ? (numBlocks - transientRuntime - shared) / st : 0.0;
          sweep.push({
            hit_rate: p,
            shared_prefix_blocks: shared,
            private_len: Lp,
            steady_blocks: st,
            raw_concurrency: roundN(raw, 4),
            effective_concurrency: st ? Math.floor(raw) : mns,
          });
        }
        v4Ec = {
          kv_cache_size: v4Kvsize,
          kv_cache_size_source: v4KvsizeSrc,
          max_num_seqs: mns,
          max_num_seqs_source: mnsSource,
          input_len: ilW,
          output_len: olW,
          hit_rates: hrs.slice(),
          sweep: sweep,
          max_concurrent_batches: maxConcurrentBatches,
          transient_blocks_runtime: transientRuntime,
          formula: "v4_steady_transient_prefix_mcb: (nb−mcb×T−shared(p))/steady(L')",
        };
      } else {
        v4Ec = effectiveConcurrency(v4Kvsize, inputLen, outputLen, mns, hrs,
          { kvCacheSizeSource: v4KvsizeSrc, maxNumSeqsSource: mnsSource });
      }
      return Object.assign({}, combo, {
        context_len: ctx,
        weight_per_npu_gb: roundN(weightPerNpu, 4),
        weight_per_npu_source: weightSrc,
        weight_per_rank_split: weightSplit || null,
        os_reserved_gb: roundN(osRes, 4),
        gpu_memory_utilization: roundN(util, 4),
        free_hbm_gb: roundN(freeHbm, 4),
        vllm_budget_gb: roundN(vllmBudget, 4),
        peak_activation_gb: roundN(peakAct, 4),
        non_torch_gb: roundN(nonTorch, 4),
        budget_per_npu_gb: roundN(budgetPerNpu, 4),
        available_kv_gb: roundN(availableKvDp, 4),
        kv_bytes_per_token: v4Layout.effective_bytes_per_token,
        kv_bytes_source: "v4_structural_layered",
        per_request_kv_gb: roundN(perReq, 6),
        max_concurrency_memory_linear: perReq > 0 ? Math.trunc(Math.floor(availableKvDp / perReq)) * dp : 0,
        block_size: blockSize,
        bytes_per_block: poolBpb,
        num_blocks: numBlocks,
        num_blocks_per_request: nbpr,
        typical_num_blocks_per_request: nbprTyp,
        overhead_blocks: 0,
        per_request_blocks: nbpr,
        kv_pool_tokens: kvPoolTokens,
        max_concurrency_memory: Math.max(0, maxConc),
        max_concurrency_typical: Math.max(0, maxConcTyp),
        nbpr_vllm: nbprVllm,
        steady_blocks_per_request: steadyBpr,
        transient_blocks_per_pool: transientPool,
        max_concurrent_batches: maxConcurrentBatches,
        transient_blocks_runtime: transientRuntime,
        max_concurrency_vllm: roundN(maxConcVllm, 4),
        peak_kv_cache_size: peakKvCacheSize,
        kv_cache_size: v4Kvsize,
        kv_cache_size_source: v4KvsizeSrc,
        effective_concurrency: v4Ec,
        v4_layout: {
          num_layers: v4Layout.num_layers,
          ratio_counts: v4Layout.ratio_counts,
          num_blocks_per_request: nbpr,
          typical_num_blocks_per_request: nbprTyp,
          nbpr_vllm: nbprVllm,
          steady_blocks_per_request: steadyBpr,
          transient_blocks_per_pool: transientPool,
          steady_dims: dget(v4Layout, "steady_dims", null),
          admission_length: dget(v4Layout, "admission_length", null),
          typical_length: dget(v4Layout, "typical_length", null),
          pool_bytes_per_block: poolBpb,
          layer_tuple_page_bytes: v4Layout.layer_tuple_page_bytes,
          num_layer_tuples: v4Layout.num_layer_tuples,
          sum_stride_bytes: v4Layout.sum_stride_bytes,
          unify_pad_factor: v4Layout.unify_pad_factor,
          in_flight_tokens: v4Layout.in_flight_tokens,
          block_size_resolved: blockSize,
        },
      });
    }

    // ---------- GLM-DSA 分支 ----------
    if (glmDsa) {
      const sumPage = Math.trunc(glmDsa.sum_page_bytes_per_block) || 0;
      const blockSize = Math.trunc(glmDsa.block_size_resolved);
      const nbpr = Math.trunc(glmDsa.num_blocks_per_request) || 0;
      const nbprTyp = Math.trunc(dget(glmDsa, "typical_num_blocks_per_request", null) || nbpr) || 0;
      const mml = Math.trunc(dget(glmDsa, "admission_length", null) || maxModelLen || 0);
      const numBlocks = sumPage ? Math.floor(poolBytes / sumPage) : 0;
      const maxConc = nbpr ? Math.floor(numBlocks / nbpr) * dp : 0;
      const maxConcTyp = nbprTyp ? Math.floor(numBlocks / nbprTyp) * dp : 0;
      const maxConcVllm = nbpr ? (numBlocks / nbpr) : 0.0;
      const peakKvCacheSize = mml ? Math.trunc(maxConcVllm * mml) : 0;
      const kvPoolTokens = numBlocks * blockSize;
      let dsaKvsize, dsaKvsizeSrc;
      if (peakKvCacheSize) {
        dsaKvsize = peakKvCacheSize;
        dsaKvsizeSrc = "glm_dsa_peak_kv_cache_size";
      } else {
        dsaKvsize = kvPoolTokens;
        dsaKvsizeSrc = "kv_pool_tokens_fallback";
      }
      const ilG = Math.trunc(inputLen || 0), olG = Math.trunc(outputLen || 0);
      const glmBlk = Math.trunc(dget(glmDsa, "block_size_resolved", null) || 128);
      const dsaSweep = [];
      for (const p of hrs) {
        const denom = ilG * (1 - p) + olG;
        const raw = denom > 0 ? (dsaKvsize - ilG * p) / denom : dsaKvsize;
        const Lp = Math.trunc(ilG * (1 - p) + olG);
        dsaSweep.push({
          hit_rate: p,
          shared_prefix_blocks: p > 0 ? cdiv(Math.trunc(ilG * p), glmBlk) : 0,
          private_len: Lp,
          steady_blocks: cdiv(Lp, glmBlk),
          raw_concurrency: roundN(raw, 4),
          effective_concurrency: raw >= 0 ? Math.floor(raw) : 0,
        });
      }
      const dsaEc = {
        kv_cache_size: dsaKvsize,
        kv_cache_size_source: dsaKvsizeSrc,
        max_num_seqs: mns,
        max_num_seqs_source: mnsSource,
        input_len: ilG,
        output_len: olG,
        hit_rates: hrs.slice(),
        sweep: dsaSweep,
        formula: "glm_dsa_token (equiv to workload): (kvs−input×p)/L'",
      };
      return Object.assign({}, combo, {
        context_len: ctx,
        weight_per_npu_gb: roundN(weightPerNpu, 4),
        weight_per_npu_source: weightSrc,
        weight_per_rank_split: weightSplit || null,
        os_reserved_gb: roundN(osRes, 4),
        gpu_memory_utilization: roundN(util, 4),
        free_hbm_gb: roundN(freeHbm, 4),
        vllm_budget_gb: roundN(vllmBudget, 4),
        peak_activation_gb: roundN(peakAct, 4),
        non_torch_gb: roundN(nonTorch, 4),
        budget_per_npu_gb: roundN(budgetPerNpu, 4),
        available_kv_gb: roundN(availableKvDp, 4),
        kv_bytes_per_token: glmDsa.effective_bytes_per_token,
        kv_bytes_source: "glm_dsa_structural_layered",
        per_request_kv_gb: roundN(perReq, 6),
        max_concurrency_memory_linear: perReq > 0 ? Math.trunc(Math.floor(availableKvDp / perReq)) * dp : 0,
        block_size: blockSize,
        bytes_per_block: sumPage,
        num_blocks: numBlocks,
        num_blocks_per_request: nbpr,
        typical_num_blocks_per_request: nbprTyp,
        overhead_blocks: 0,
        per_request_blocks: nbpr,
        kv_pool_tokens: kvPoolTokens,
        max_concurrency_memory: Math.max(0, maxConc),
        max_concurrency_typical: Math.max(0, maxConcTyp),
        max_concurrency_vllm: roundN(maxConcVllm, 4),
        peak_kv_cache_size: peakKvCacheSize,
        kv_cache_size: dsaKvsize,
        kv_cache_size_source: dsaKvsizeSrc,
        effective_concurrency: dsaEc,
        glm_dsa_layout: {
          num_layers: glmDsa.num_layers,
          mtp_layers: glmDsa.mtp_layers,
          indexer_counts: glmDsa.indexer_counts,
          sum_page_bytes_per_block: sumPage,
          full_page_bytes: glmDsa.full_page_bytes,
          shared_page_bytes: glmDsa.shared_page_bytes,
          main_per_token_bytes: glmDsa.main_per_token_bytes,
          indexer_k_per_token_bytes: glmDsa.indexer_k_per_token_bytes,
          indexer_scale_per_token_bytes: glmDsa.indexer_scale_per_token_bytes,
          c8_mode: glmDsa.c8_mode,
          admission_length: dget(glmDsa, "admission_length", null),
          typical_length: dget(glmDsa, "typical_length", null),
          block_size_resolved: blockSize,
        },
      });
    }

    // ---------- Legacy 单常数 block 模型 ----------
    let bl = blockLayout || {};
    let blockSize = Math.trunc(dget(bl, "block_size", null) || 16);
    if (dget(bl, "has_linear_attention", null)) {
      const [derivedBs, bsSrc, align_] = resolveHybridBlockSize(
        profile || {}, tp, defaults, runtimeSpecTokens);
      if (derivedBs) {
        blockSize = derivedBs;
        bl = Object.assign({}, bl, { block_size: blockSize, block_size_source: bsSrc });
      }
      let align = align_;
      if (align === null || align === undefined) {
        align = parseFloat(dget(defaults, "kv_page_alignment_factor_hybrid", null) || 1.0);
      }
      kvBptPerRank *= align;
      bl = Object.assign({}, bl, { kv_page_alignment_factor: align });
    }
    const overheadBlocks = Math.trunc(dget(bl, "overhead_blocks", null) || 0);
    const overheadRt = Math.trunc(dget(bl, "overhead_blocks_runtime", null) || overheadBlocks);
    const bytesPerBlock = kvBptPerRank ? blockSize * Math.trunc(kvBptPerRank) : 0;
    const workloadLen = Math.trunc(inputLen) + Math.trunc(outputLen);
    const perRequestBlocks = cdiv(workloadLen, blockSize) + overheadRt;
    const numBlocks = bytesPerBlock ? Math.floor(poolBytes / bytesPerBlock) : 0;
    const maxConc = perRequestBlocks > 0 ? Math.floor(numBlocks / perRequestBlocks) * dp : 0;
    const kvPoolTokens = numBlocks * blockSize;

    let prbMl, kvCacheSize, kvCacheSizeSource, maxConcVllm;
    if (maxModelLen && blockSize) {
      prbMl = cdiv(Math.trunc(maxModelLen), blockSize) + Math.trunc(overheadBlocks || 0);
      maxConcVllm = prbMl ? roundN(numBlocks / prbMl, 4) : null;
      kvCacheSize = maxConcVllm ? Math.trunc(maxConcVllm * Math.trunc(maxModelLen)) : 0;
      kvCacheSizeSource = "qwen35_admission";
    } else {
      prbMl = null;
      kvCacheSize = kvPoolTokens;
      kvCacheSizeSource = "kv_pool_tokens_fallback";
      maxConcVllm = null;
    }

    let legEc;
    if (blockSize) {
      const ilW = Math.trunc(inputLen || 0), olW = Math.trunc(outputLen || 0);
      const sweep = [];
      for (const p of hrs) {
        const shared = p > 0 ? cdiv(Math.trunc(ilW * p), blockSize) : 0;
        const Lp = Math.trunc(ilW * (1 - p) + olW);
        const st = cdiv(Lp, blockSize) + overheadRt;
        const raw = st ? (numBlocks - shared) / st : 0.0;
        sweep.push({
          hit_rate: p,
          shared_prefix_blocks: shared,
          private_len: Lp,
          steady_blocks: st,
          raw_concurrency: roundN(raw, 4),
          effective_concurrency: st ? Math.floor(raw) : mns,
        });
      }
      legEc = {
        kv_cache_size: kvCacheSize,
        kv_cache_size_source: kvCacheSizeSource,
        max_num_seqs: mns,
        max_num_seqs_source: mnsSource,
        input_len: ilW,
        output_len: olW,
        hit_rates: hrs.slice(),
        sweep: sweep,
        formula: "qwen35_workload: (nb−shared(p))/(cdiv(L',blk)+overhead_runtime)",
      };
    } else {
      legEc = effectiveConcurrency(kvCacheSize, inputLen, outputLen, mns, hrs,
        { kvCacheSizeSource: kvCacheSizeSource, maxNumSeqsSource: mnsSource });
    }

    return Object.assign({}, combo, {
      context_len: ctx,
      weight_per_npu_gb: roundN(weightPerNpu, 4),
      weight_per_rank_split: weightSplit || null,
      os_reserved_gb: roundN(osRes, 4),
      gpu_memory_utilization: roundN(util, 4),
      free_hbm_gb: roundN(freeHbm, 4),
      vllm_budget_gb: roundN(vllmBudget, 4),
      peak_activation_gb: roundN(peakAct, 4),
      non_torch_gb: roundN(nonTorch, 4),
      budget_per_npu_gb: roundN(budgetPerNpu, 4),
      available_kv_gb: roundN(availableKvDp, 4),
      kv_bytes_per_token: opts.kvBpt,
      per_request_kv_gb: roundN(perReq, 6),
      max_concurrency_memory_linear: perReq > 0 ? Math.trunc(Math.floor(availableKvDp / perReq)) * dp : 0,
      block_size: blockSize,
      bytes_per_block: bytesPerBlock,
      kv_page_alignment_factor: dget(bl, "kv_page_alignment_factor", null),
      num_blocks: numBlocks,
      overhead_blocks: overheadBlocks,
      per_request_blocks: perRequestBlocks,
      kv_pool_tokens: kvPoolTokens,
      kv_cache_size: kvCacheSize,
      kv_cache_size_source: kvCacheSizeSource,
      per_request_blocks_at_max_model_len: prbMl,
      max_concurrency_vllm: maxConcVllm,
      effective_concurrency: legEc,
      max_concurrency_memory: Math.max(0, maxConc),
    });
  }

  /** 编排器。parallel/opts 与 Python 同名(驼峰参数名)。 */
  function evaluateFromParallelJson(parallel, defaults, opts) {
    if (defaults === undefined || defaults === null) defaults = loadMemoryDefaults();
    if (opts === undefined) opts = {};
    const contextLen = "contextLen" in opts ? opts.contextLen : null;
    const maxModelLenArg = "maxModelLen" in opts ? opts.maxModelLen : null;
    const maxNumSeqsArg = "maxNumSeqs" in opts ? opts.maxNumSeqs : null;
    const maxNumBatchedTokens = "maxNumBatchedTokens" in opts ? opts.maxNumBatchedTokens : null;
    const numSpeculativeTokens = "numSpeculativeTokens" in opts ? opts.numSpeculativeTokens : null;
    const gpuMemoryUtilization = "gpuMemoryUtilization" in opts ? opts.gpuMemoryUtilization : null;
    const enableSparseSfaC8 = opts.enableSparseSfaC8 || false;
    const enableSparseLiC8 = opts.enableSparseLiC8 || false;
    const asyncScheduling = "asyncScheduling" in opts ? opts.asyncScheduling : null;
    const pipelineParallelSize = "pipelineParallelSize" in opts ? opts.pipelineParallelSize : null;
    const enablePrefixCaching = "enablePrefixCaching" in opts ? opts.enablePrefixCaching : null;

    const deviceType = String(dget(parallel, "device_type", null) || "").toLowerCase();
    const deviceHbmKey_ = resolveDeviceHbmKey(deviceType) || deviceType;
    const deviceHbm = Object.prototype.hasOwnProperty.call(DEVICE_HBM_GB, deviceHbmKey_)
      ? DEVICE_HBM_GB[deviceHbmKey_] : null;
    if (deviceHbm !== null || gpuMemoryUtilization !== null || deviceHbmKey_) {
      defaults = Object.assign({}, defaults);
      if (deviceHbm !== null) defaults.npu_hbm_gb = deviceHbm;
      if (gpuMemoryUtilization !== null) defaults.gpu_memory_utilization = parseFloat(gpuMemoryUtilization);
      defaults.device_hbm_key = deviceHbmKey_;
    }

    const profile = dget(parallel, "profile", null) || {};
    let runtimeSpec, specSource;
    if (numSpeculativeTokens !== null && numSpeculativeTokens !== undefined) {
      runtimeSpec = Math.trunc(numSpeculativeTokens);
      specSource = "cli_arg(--speculative-config)";
    } else if (dget(profile, "runtime_spec_tokens", null) !== null
        && dget(profile, "runtime_spec_tokens", null) !== undefined) {
      runtimeSpec = Math.trunc(dget(profile, "runtime_spec_tokens", null) || 0);
      specSource = "parallel_strategies_profile(find-stage)";
    } else {
      runtimeSpec = Math.trunc(dget(defaults, "mtp_num_speculative_tokens", null) !== null
        ? (defaults.mtp_num_speculative_tokens || 3) : 3);
      specSource = "memory_defaults_default";
    }
    const model = dget(parallel, "model", null) || "";
    const weightGb = parseFloat(dget(profile, "weight_gb", null) || 0);
    const inputLen = Math.trunc(dget(parallel, "input_len", null) || 0);
    const outputLen = Math.trunc(dget(parallel, "output_len", null) || 0);
    const kvRes = kvBytesPerToken(profile, model, defaults, runtimeSpec);
    const kvBpt = kvRes.bpt, kvSource = kvRes.source;

    const prefixOn = enablePrefixCaching === null ? true : Boolean(enablePrefixCaching);
    const blockLayout = resolveBlockLayout(profile, defaults, runtimeSpec, prefixOn);

    const seqLen = (inputLen && outputLen) ? (inputLen + outputLen) : (contextLen || 0);
    const maxPos = Math.trunc(dget(profile, "max_position_embeddings", null) || 0);
    const v4MaxModelLen = Math.trunc(maxPos || seqLen || 0);
    const resolvedMaxModelLen = Math.trunc(maxModelLenArg || v4MaxModelLen || 0);
    const resolvedMaxNumSeqs = Math.trunc(maxNumSeqsArg
      || dget(defaults, "max_num_seqs_default", null) || 128);
    const mnsSource = (maxNumSeqsArg !== null && maxNumSeqsArg !== undefined)
      ? "cli_arg" : "memory_defaults_default";
    const hitRates = (dget(defaults, "prefix_cache_hit_rates", null)
      || [0.0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0]).slice();

    const v4LaunchBs = dget(parallel, "launch_block_size", null);
    const v4Layout = v4kvLayout(profile, defaults, v4LaunchBs, seqLen, {
      maxNumBatchedTokens: maxNumBatchedTokens,
      maxModelLen: resolvedMaxModelLen,
      runtimeSpecTokens: runtimeSpec,
      deviceFamily: normalizeDeviceFamily(deviceType),
    });
    const glmDsa = glmDsaLayout(profile, defaults, blockLayout.block_size, seqLen, {
      maxModelLen: resolvedMaxModelLen,
      runtimeSpecTokens: runtimeSpec,
      enableSparseSfaC8: enableSparseSfaC8,
      enableSparseLiC8: enableSparseLiC8,
      deviceFamily: normalizeDeviceFamily(deviceType),
    });

    const results = [];
    const famActMap = dget(defaults, "peak_activation_by_family", null) || {};
    const famKey = normalizeModelKey(model);
    let famPeakOverride = null;
    for (const alias of Object.keys(famActMap)) {
      if (famKey.includes(alias) || famKey.startsWith(alias)) {
        famPeakOverride = parseFloat(famActMap[alias]);
        break;
      }
    }
    const peakActivationOverride = famPeakOverride;
    // PP stage 权重分解需要的 config 级字段(经 profile 传递;与 Python pp_inner 同构)
    const ppInner = {
      hidden_size: dget(profile, "hidden_size", null),
      vocab_size: dget(profile, "vocab_size", null),
      tie_word_embeddings: dget(profile, "tie_word_embeddings", null),
      first_k_dense_replace: dget(profile, "first_k_dense_replace", null),
      num_experts: dget(profile, "n_routed_experts", null),
      n_routed_experts: dget(profile, "n_routed_experts", null),
    };

    for (const combo of (dget(parallel, "combinations", null) || [])) {
      // ---- PP 分stage:切片视图 → 每 stage 全链路评估 → 瓶颈聚合 ----
      const pp = Math.trunc(dget(combo, "pp", null)
        || dget(parallel, "pipeline_parallel_size", null) || 1);
      if (pp > 1) {
        const totalLayers = Math.trunc(dget(profile, "num_hidden_layers", null) || 0);
        const partition = KVC.pp.resolvePartition(
          dget(parallel, "pp_layer_partition", null), totalLayers, pp);
        const views = KVC.pp.stageViews(profile, partition);
        const stageResults = [];
        for (const view of views) {
          const st = view._pp_stage;
          const viewBd = KVC.pp.stageWeightBreakdown(profile, view, ppInner);
          view.weight_breakdown = viewBd;
          view.weight_gb = dget(viewBd || {}, "weight_gb", weightGb);
          let [sEpWeight, sEpSrc, sEpSplit] = epAwareWeightPerNpu(view, combo);
          if (v4Layout) {
            const sw = v4WeightPerRankStructural(
              view, Math.trunc(combo.tp),
              Math.trunc(dget(combo, "ep", null) || combo.tp),
              String(dget(parallel, "quantization", null) || ""),
              st.first, st.last);
            if (sw !== null) {
              sEpWeight = sw[0];
              sEpSrc = "v4_ckpt_analytic_structural";
              const tpC = Math.trunc(combo.tp);
              const epC = Math.trunc(dget(combo, "ep", null) || combo.tp);
              const b4 = sw[1] || {};
              if (Object.keys(b4).length > 0) {
                sEpSplit = {
                  "attention 侧投影（wq_a/wkv/wq_b）+ router gate + compressor/indexer": [
                    dget(b4, "replicated", null), "复制", dget(b4, "replicated_full", null)],
                  "routed experts（w8a8）": [
                    dget(b4, "routed_ep", null), `÷EP${epC}`, dget(b4, "routed_full", null)],
                  "shared experts": [
                    dget(b4, "shared_replicated", null), "复制", dget(b4, "shared_full", null)],
                  "wo_a/wo_b（BF16）": [
                    dget(b4, "wo_tp", null), `÷TP${tpC}`, dget(b4, "wo_full", null)],
                  "embed_tokens（BF16）+ lm_head（F32）": [
                    dget(b4, "embed_lmhead_tp", null), `÷TP${tpC}`, dget(b4, "embed_lmhead_full", null)],
                  "MTP draft（attn 复制 + experts ÷EP + e/h_proj 复制 + emb,head ÷TP）": [
                    dget(b4, "mtp", null), "混合", dget(b4, "mtp_full", null)],
                };
              } else {
                sEpSplit = {};
              }
            }
          }
          const sKv = kvBytesPerToken(view, model, defaults, runtimeSpec);
          const sBl = resolveBlockLayout(view, defaults, runtimeSpec, prefixOn);
          const sV4 = v4Layout ? v4kvLayout(view, defaults, v4LaunchBs, seqLen, {
            maxNumBatchedTokens: maxNumBatchedTokens,
            maxModelLen: resolvedMaxModelLen,
            runtimeSpecTokens: runtimeSpec,
            deviceFamily: normalizeDeviceFamily(deviceType),
          }) : null;
          const sGlm = glmDsa ? glmDsaLayout(view, defaults, sBl.block_size, seqLen, {
            maxModelLen: resolvedMaxModelLen,
            runtimeSpecTokens: runtimeSpec,
            enableSparseSfaC8: enableSparseSfaC8,
            enableSparseLiC8: enableSparseLiC8,
            deviceFamily: normalizeDeviceFamily(deviceType),
          }) : null;
          stageResults.push(evaluateCombo(combo, {
            weightGb: view.weight_gb,
            kvBpt: sKv.bpt,
            inputLen: inputLen,
            outputLen: outputLen,
            defaults: defaults,
            contextLen: contextLen,
            blockLayout: sBl,
            v4Layout: sV4,
            glmDsa: sGlm,
            maxModelLen: resolvedMaxModelLen,
            maxNumSeqs: resolvedMaxNumSeqs,
            hitRates: hitRates,
            maxNumSeqsSource: mnsSource,
            weightPerNpuOverride: sEpWeight,
            weightPerNpuSource: sEpSrc,
            weightSplit: sEpSplit,
            numKeyValueHeads: dget(view, "num_key_value_heads", null),
            profile: view,
            runtimeSpecTokens: runtimeSpec,
            quantization: dget(parallel, "quantization", null) || "",
            peakActivationOverride: peakActivationOverride,
            asyncScheduling: asyncScheduling,
            pipelineParallelSize: pipelineParallelSize,
          }));
        }
        // 聚合:binding stage = 可用 KV 最小级;并发/kvs = 各 stage 最小值
        let bindingI = 0;
        for (let i = 1; i < stageResults.length; i++) {
          if ((stageResults[i].available_kv_gb || 0) < (stageResults[bindingI].available_kv_gb || 0)) bindingI = i;
        }
        const binding = stageResults[bindingI];
        const final = Object.assign({}, binding);
        for (const f of ["max_concurrency_memory", "max_concurrency_typical",
          "max_concurrency_vllm", "max_concurrency_memory_linear",
          "kv_cache_size", "peak_kv_cache_size"]) {
          const vals = stageResults.map((r) => r[f]).filter((v) => v !== undefined && v !== null);
          if (vals.length) final[f] = Math.min(...vals);
        }
        const sweeps = stageResults.map((r) => dget(r, "effective_concurrency", null))
          .filter((ec) => ec && ec.sweep);
        if (sweeps.length && sweeps.every((s) => s.sweep.length === sweeps[0].sweep.length)) {
          const agg = [];
          for (let i = 0; i < sweeps[0].sweep.length; i++) {
            const row = Object.assign({}, sweeps[0].sweep[i]);
            row.effective_concurrency = Math.min(...sweeps.map((s) => s.sweep[i].effective_concurrency));
            const raws = sweeps.map((s) => s.sweep[i].raw_concurrency)
              .filter((v) => v !== undefined && v !== null);
            if (raws.length) row.raw_concurrency = Math.min(...raws);
            agg.push(row);
          }
          final.effective_concurrency = Object.assign({}, binding.effective_concurrency, { sweep: agg });
        }
        final.pipeline_parallel_size = pp;
        final.pp_layer_partition = partition;
        final.pp_binding_stage = bindingI;
        final.pp_stages = views.map((view, i) => ({
          index: view._pp_stage.index,
          layers: view._pp_stage.end - view._pp_stage.start,
          layer_range: [view._pp_stage.start, view._pp_stage.end],
          weight_per_npu_gb: stageResults[i].weight_per_npu_gb,
          available_kv_gb: stageResults[i].available_kv_gb,
          num_blocks: stageResults[i].num_blocks,
          max_concurrency_memory: stageResults[i].max_concurrency_memory,
          max_concurrency_vllm: stageResults[i].max_concurrency_vllm,
          kv_cache_size: dget(stageResults[i], "kv_cache_size", null),
        }));
        results.push(final);
        continue;
      }

      let [epWeight, epSrc, epSplit] = epAwareWeightPerNpu(profile, combo);
      if (v4Layout) {
        const sw = v4WeightPerRankStructural(
          profile, Math.trunc(combo.tp),
          Math.trunc(dget(combo, "ep", null) || combo.tp),
          String(dget(parallel, "quantization", null) || ""));
        if (sw !== null) {
          epWeight = sw[0];
          epSrc = "v4_ckpt_analytic_structural";
          const tpC = Math.trunc(combo.tp);
          const epC = Math.trunc(dget(combo, "ep", null) || combo.tp);
          const b4 = sw[1] || {};
          if (Object.keys(b4).length > 0) {
            epSplit = {
              "attention 侧投影（wq_a/wkv/wq_b）+ router gate + compressor/indexer":
                [dget(b4, "replicated", null), "复制", dget(b4, "replicated_full", null)],
              "routed experts（w8a8）":
                [dget(b4, "routed_ep", null), `÷EP${epC}`, dget(b4, "routed_full", null)],
              "shared experts":
                [dget(b4, "shared_replicated", null), "复制", dget(b4, "shared_full", null)],
              "wo_a/wo_b（BF16）":
                [dget(b4, "wo_tp", null), `÷TP${tpC}`, dget(b4, "wo_full", null)],
              "embed_tokens（BF16）+ lm_head（F32）":
                [dget(b4, "embed_lmhead_tp", null), `÷TP${tpC}`, dget(b4, "embed_lmhead_full", null)],
              "MTP draft（attn 复制 + experts ÷EP + e/h_proj 复制 + emb,head ÷TP）":
                [dget(b4, "mtp", null), "混合", dget(b4, "mtp_full", null)],
            };
          } else {
            epSplit = {};
          }
        }
      }
      results.push(evaluateCombo(combo, {
        weightGb: weightGb,
        kvBpt: kvBpt,
        inputLen: inputLen,
        outputLen: outputLen,
        defaults: defaults,
        contextLen: contextLen,
        blockLayout: blockLayout,
        v4Layout: v4Layout,
        glmDsa: glmDsa,
        maxModelLen: resolvedMaxModelLen,
        maxNumSeqs: resolvedMaxNumSeqs,
        hitRates: hitRates,
        maxNumSeqsSource: mnsSource,
        weightPerNpuOverride: epWeight,
        weightPerNpuSource: epSrc,
        weightSplit: epSplit,
        numKeyValueHeads: dget(profile, "num_key_value_heads", null),
        profile: profile,
        runtimeSpecTokens: runtimeSpec,
        quantization: dget(parallel, "quantization", null) || "",
        peakActivationOverride: peakActivationOverride,
        asyncScheduling: asyncScheduling,
        pipelineParallelSize: pipelineParallelSize,
      }));
    }

    const kvPageAlignFactor = dget(profile, "has_linear_attention", null)
      ? ((results.length && dget(results[0], "kv_page_alignment_factor", null))
        ? dget(results[0], "kv_page_alignment_factor", null)
        : dget(defaults, "kv_page_alignment_factor_hybrid", null))
      : dget(defaults, "kv_page_alignment_factor", null);

    return {
      model: model,
      quantization: dget(parallel, "quantization", null),
      device_type: dget(parallel, "device_type", null),
      npu_hbm_gb: dget(defaults, "npu_hbm_gb", null),
      input_len: inputLen,
      output_len: outputLen,
      max_model_len: resolvedMaxModelLen,
      max_num_seqs: resolvedMaxNumSeqs,
      num_speculative_tokens: runtimeSpec,
      num_speculative_tokens_source: specSource,
      mtp_runtime_enabled: runtimeSpec > 0,
      enable_prefix_caching: prefixOn,
      prefix_caching_source: enablePrefixCaching === null ? "vllm_default(True)" : "explicit",
      weight_breakdown: v4Layout ? null : (dget(profile, "weight_breakdown", null) || null),
      kv_bytes_per_token: glmDsa ? glmDsa.effective_bytes_per_token
        : (v4Layout ? v4Layout.effective_bytes_per_token : kvBpt),
      kv_bytes_source: glmDsa ? "glm_dsa_structural_layered"
        : (v4Layout ? "v4_structural_layered" : kvSource),
      num_kv_layers: dget(profile, "num_kv_layers", null),
      num_kv_layers_source: dget(profile, "num_kv_layers_source", null),
      head_dim: dget(profile, "head_dim", null),
      head_dim_source: dget(profile, "head_dim_source", null),
      num_key_value_heads: dget(profile, "num_key_value_heads", null),
      mtp_num_layers: dget(profile, "mtp_num_layers", null),
      num_linear_attn_layers: dget(profile, "num_linear_attn_layers", null),
      has_linear_attention: dget(profile, "has_linear_attention", null),
      num_linear_groups: dget(profile, "num_linear_groups", null),
      kv_group_size: dget(profile, "kv_group_size", null),
      kv_padding_waste: dget(profile, "kv_padding_waste", null),
      compress_ratios: dget(profile, "compress_ratios", null),
      index_head_dim: dget(profile, "index_head_dim", null),
      kv_lora_rank: dget(profile, "kv_lora_rank", null),
      qk_rope_head_dim: dget(profile, "qk_rope_head_dim", null),
      qk_nope_head_dim: dget(profile, "qk_nope_head_dim", null),
      v_head_dim: dget(profile, "v_head_dim", null),
      sliding_window: dget(profile, "sliding_window", null),
      index_topk: dget(profile, "index_topk", null),
      index_n_heads: dget(profile, "index_n_heads", null),
      indexer_types: dget(profile, "indexer_types", null),
      v4_structural: !v4Layout ? null : {
        is_v4: true,
        num_layers: v4Layout.num_layers,
        ratio_counts: v4Layout.ratio_counts,
        num_blocks_per_request: v4Layout.num_blocks_per_request,
        typical_num_blocks_per_request: dget(v4Layout, "typical_num_blocks_per_request", null),
        nbpr_vllm: dget(v4Layout, "nbpr_vllm", null),
        admission_length: dget(v4Layout, "admission_length", null),
        typical_length: dget(v4Layout, "typical_length", null),
        pool_bytes_per_block: v4Layout.pool_bytes_per_block,
        layer_tuple_page_bytes: v4Layout.layer_tuple_page_bytes,
        num_layer_tuples: v4Layout.num_layer_tuples,
        sum_stride_bytes: v4Layout.sum_stride_bytes,
        unify_pad_factor: v4Layout.unify_pad_factor,
        block_size_resolved: v4Layout.block_size_resolved,
        launch_block_size: dget(v4Layout, "launch_block_size", null),
        device_family: dget(v4Layout, "device_family", "A2"),
        steady_blocks_per_request: dget(v4Layout, "steady_blocks_per_request", null),
        transient_blocks_per_pool: dget(v4Layout, "transient_blocks_per_pool", null),
        steady_dims: dget(v4Layout, "steady_dims", null),
        in_flight_tokens: v4Layout.in_flight_tokens,
        groups: dget(v4Layout, "groups", null),
        kv_bytes_source: "v4_structural_layered",
      },
      glm_dsa_structural: !glmDsa ? null : {
        is_glm_dsa: true,
        num_layers: glmDsa.num_layers,
        mtp_layers: glmDsa.mtp_layers,
        indexer_counts: glmDsa.indexer_counts,
        sum_page_bytes_per_block: glmDsa.sum_page_bytes_per_block,
        full_page_bytes: glmDsa.full_page_bytes,
        shared_page_bytes: glmDsa.shared_page_bytes,
        main_per_token_bytes: glmDsa.main_per_token_bytes,
        indexer_k_per_token_bytes: glmDsa.indexer_k_per_token_bytes,
        indexer_scale_per_token_bytes: glmDsa.indexer_scale_per_token_bytes,
        effective_bytes_per_token: glmDsa.effective_bytes_per_token,
        c8_mode: glmDsa.c8_mode,
        num_blocks_per_request: glmDsa.num_blocks_per_request,
        typical_num_blocks_per_request: dget(glmDsa, "typical_num_blocks_per_request", null),
        admission_length: dget(glmDsa, "admission_length", null),
        typical_length: dget(glmDsa, "typical_length", null),
        block_size_resolved: glmDsa.block_size_resolved,
        kv_bytes_source: "glm_dsa_structural_layered",
      },
      block_size: blockLayout.block_size,
      overhead_blocks: blockLayout.overhead_blocks,
      overhead_blocks_runtime: dget(blockLayout, "overhead_blocks_runtime", null),
      overhead_source: blockLayout.overhead_source,
      mamba_cache_mode: dget(blockLayout, "mamba_cache_mode", null),
      kv_page_alignment_factor: kvPageAlignFactor,
      memory_defaults: {
        npu_hbm_gb: dget(defaults, "npu_hbm_gb", null),
        os_reserved_gb: dget(defaults, "os_reserved_gb", null),
        gpu_memory_utilization: dget(defaults, "gpu_memory_utilization", null),
        peak_activation_gb: dget(defaults, "peak_activation_gb", null),
        peak_activation_gb_v4: dget(defaults, "peak_activation_gb_v4", null),
        non_torch_gb: dget(defaults, "non_torch_gb", null),
        npu_graph_gb: dget(defaults, "npu_graph_gb", null),
        kv_block_size: dget(defaults, "kv_block_size", null),
        mtp_num_speculative_tokens: dget(defaults, "mtp_num_speculative_tokens", null),
        kv_page_alignment_factor: dget(defaults, "kv_page_alignment_factor", null),
        kv_page_alignment_factor_hybrid: dget(defaults, "kv_page_alignment_factor_hybrid", null),
        v4_unify_pad_factor: dget(defaults, "v4_unify_pad_factor", 1.0),
      },
      combinations: results,
    };
  }

  /** preset input 直入(md 解析已前移至构建期;overrides 对应 Python CLI 覆盖层)。 */
  function evaluateFromConfig(input, overrides) {
    if (overrides === undefined) overrides = {};
    const ov = (k) => (k in overrides && overrides[k] !== null && overrides[k] !== undefined)
      ? overrides[k] : undefined;
    const serving = dget(input, "serving", null) || {};
    const model = dget(input, "model", null);
    const quantization = dget(input, "quantization", null);
    const numNpus = Math.trunc(dget(input, "num_npus", null) || 0);
    const deviceType = dget(input, "device_type", null) || "";
    const inputLen = Math.trunc(dget(input, "input_len", null) || 0);
    const outputLen = Math.trunc(dget(input, "output_len", null) || 0);
    if (!(model && quantization && numNpus && deviceType)) {
      throw new Error(
        "deploy-config.md missing basic params (model/quantization/"
        + `num_npus/device_type): model=${pyRepr(model)} quant=${pyRepr(quantization)} `
        + `npus=${numNpus} device=${pyRepr(deviceType)}`);
    }

    // 运行时 MTP:overrides → serving → 0
    const runtimeSpec = ov("num_speculative_tokens") !== undefined
      ? Math.trunc(overrides.num_speculative_tokens)
      : Math.trunc(dget(serving, "num_speculative_tokens", null) || 0);

    const profile = KVC.profile.buildModelProfile(
      model, quantization, dget(input, "model_config", null), runtimeSpec);

    const topo = resolveWorldSize(numNpus, deviceType);
    const worldSize = Math.trunc(topo.world_size || numNpus);
    const tp = ov("tp") !== undefined ? Math.trunc(overrides.tp)
      : Math.trunc(dget(serving, "tp", null) || worldSize);
    if (worldSize % tp !== 0) {
      throw new Error(
        `TP=${tp} does not divide world_size=${worldSize} `
        + `(num_npus=${numNpus}, device=${deviceType})`);
    }
    // PP: world = dp × tp × pp(vLLM pipeline grid);pp>1 时 dp 除以 tp×pp
    const pp = Math.trunc(dget(serving, "pipeline_parallel_size", null) || 1);
    const partitionRaw = dget(serving, "pp_layer_partition", null);
    let dp;
    if (pp > 1) {
      if ((Math.floor(worldSize / tp)) % pp !== 0) {
        throw new Error(
          `PP=${pp} does not divide remaining ranks ${Math.floor(worldSize / tp)} `
          + `(world_size=${worldSize}, tp=${tp}, num_npus=${numNpus}, device=${deviceType})`);
      }
      dp = Math.floor(worldSize / (tp * pp));
    } else {
      dp = Math.floor(worldSize / tp);
    }
    // serving.dp 显式指定时须与卡数一致(world = dp×tp×pp),否则报错提醒。
    // Python 引擎不读 serving.dp(恒按 world÷TP÷PP 推导),此校验为表单独立
    // 扩展口径,与下方 serving.ep 校验同构;golden 输入的 dp 均与推导一致。
    const dpCfg = dget(serving, "dp", null);
    if (dpCfg) {
      const dpUser = Math.trunc(dpCfg);
      if (dpUser * tp * pp !== worldSize) {
        throw new Error(
          `DP=${dpUser} 与卡数不匹配: DP×TP×PP=${dpUser * tp * pp} ≠ world_size=${worldSize} `
          + `(tp=${tp}, pp=${pp}, num_npus=${numNpus}, device=${deviceType});`
          + `应为 DP=${dp} 或留空(=world÷TP÷PP)`);
      }
    }
    const isMoe = Boolean(profile.is_moe);
    let ep = null;
    if (isMoe) {
      // serving.ep 显式指定时用之(须整除 DP×TP);缺省保持引擎口径 dp×tp(golden 对拍兼容)
      const epCfg = dget(serving, "ep", null);
      ep = epCfg ? Math.trunc(epCfg) : dp * tp;
      if (epCfg && (dp * tp) % ep !== 0) {
        throw new Error(`EP=${ep} 必须整除 DP×TP=${dp * tp} (world_size=${worldSize})`);
      }
    }
    const label = `DP${dp}TP${tp}` + (pp > 1 ? `PP${pp}` : "") + (isMoe ? `EP${ep}` : "");
    const combo = { dp: dp, tp: tp, ep: ep, label: label };
    if (pp > 1) combo.pp = pp;
    const combinations = [combo];

    const parallel = {
      model: model,
      quantization: quantization,
      device_type: deviceType,
      num_npus: numNpus,
      num_cards: numNpus,
      dies_per_card: dget(topo, "dies_per_card", 1),
      world_size: worldSize,
      input_len: inputLen,
      output_len: outputLen,
      launch_block_size: dget(serving, "block_size", null),
      profile: profile,
      combinations: combinations,
      current: { dp: dp, tp: tp },
      pipeline_parallel_size: pp,
    };
    if (pp > 1) parallel.pp_layer_partition = partitionRaw;

    // c8 / prefix:overrides(UI 表单)优先,否则 preset 构建期已解析的值
    const enableSfaC8 = ov("enable_sparse_sfa_c8") !== undefined
      ? Boolean(overrides.enable_sparse_sfa_c8)
      : Boolean(dget(input, "enable_sparse_sfa_c8", false));
    const enableLiC8 = ov("enable_sparse_li_c8") !== undefined
      ? Boolean(overrides.enable_sparse_li_c8)
      : Boolean(dget(input, "enable_sparse_li_c8", false));
    const enablePrefixCaching = ov("enable_prefix_caching") !== undefined
      ? overrides.enable_prefix_caching
      : ("enable_prefix_caching" in input ? input.enable_prefix_caching : null);

    function cliOrServing(key) {
      if (ov(key) !== undefined) return overrides[key];
      return dget(serving, key, null);
    }

    return evaluateFromParallelJson(parallel,
      (overrides && overrides.defaults) ? overrides.defaults : undefined, {
      contextLen: ov("context_len") !== undefined ? overrides.context_len : null,
      maxModelLen: cliOrServing("max_model_len"),
      maxNumSeqs: cliOrServing("max_num_seqs"),
      maxNumBatchedTokens: cliOrServing("max_num_batched_tokens"),
      numSpeculativeTokens: runtimeSpec,
      gpuMemoryUtilization: cliOrServing("gpu_memory_utilization"),
      enableSparseSfaC8: enableSfaC8,
      enableSparseLiC8: enableLiC8,
      asyncScheduling: ov("async_scheduling") !== undefined ? overrides.async_scheduling
        : dget(serving, "async_scheduling", null),
      pipelineParallelSize: cliOrServing("pipeline_parallel_size"),
      enablePrefixCaching: enablePrefixCaching,
    });
  }

  KVC.evaluate = { deviceMapLookup, evaluateCombo, evaluateFromParallelJson, evaluateFromConfig };
})(globalThis);

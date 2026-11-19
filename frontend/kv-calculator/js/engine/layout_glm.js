/* layout_glm.js — 移植自 kv-cache-analyse/scripts/kvcap/layout_glm.py
   GLM-5.2 / DS-V3.2 DSA 结构 KV 布局(MLA latent + sparse indexer 逐层页求和)。 */
;(function (global) {
  "use strict";
  const KVC = (global.KVC = global.KVC || {});
  const { cdiv, dget } = KVC.util;

  function glmDsaLayout(profile, defaults, blockSize, seqLen, opts) {
    if (opts === undefined) opts = {};
    const maxModelLen = opts.maxModelLen !== undefined ? opts.maxModelLen : null;
    const runtimeSpecTokens = opts.runtimeSpecTokens || 0;
    const enableSparseSfaC8 = opts.enableSparseSfaC8 || false;
    const enableSparseLiC8 = opts.enableSparseLiC8 || false;
    const deviceFamily = opts.deviceFamily !== undefined ? opts.deviceFamily : null;
    const kvCacheDtype = opts.kvCacheDtype !== undefined ? opts.kvCacheDtype : "auto";

    // A5 (Ascend950):sparse c8 + DSA-CP 不支持 —— 照抄 vllm-ascend platform.py 报错语义。
    if (String(deviceFamily || "").toUpperCase() === "A5" && (enableSparseSfaC8 || enableSparseLiC8)) {
      throw new Error(
        "enable_sparse_sfa_c8/enable_sparse_li_c8 are not supported on A5 "
        + "(Ascend950): vllm-ascend platform.py:726 raises on sparse C8 + DCP; "
        + "A5 uses the fused CKV quant sparse attention path, which this tool "
        + "does not model. Remove the c8 flags or run on A2/A3.");
    }
    const indexTopk = dget(profile, "index_topk", null);
    const indexHeadDim = Math.trunc(dget(profile, "index_head_dim", null) || 0);
    const mt = String(dget(profile, "model_type", null) || "").toLowerCase();
    const isDsaModel = Boolean(indexTopk)
      || ((mt === "glm_moe_dsa" || mt === "deepseek_v32") && indexHeadDim > 0);
    if (!isDsaModel) return null;
    const kvLoraRank = Math.trunc(dget(profile, "kv_lora_rank", null) || 0);
    const qkRopeHeadDim = Math.trunc(dget(profile, "qk_rope_head_dim", null) || 0);
    const numLayers = Math.trunc(dget(profile, "num_hidden_layers", null) || 0);
    if (!(kvLoraRank && numLayers)) return null;

    // indexer_types 计数(fallback: 全 full)。Python 切片 [:num_layers]。
    const indexerTypes = dget(profile, "indexer_types", null) || [];
    let nFull, nShared;
    if (indexerTypes.length >= numLayers) {
      nFull = indexerTypes.slice(0, numLayers)
        .filter((t) => String(t).toLowerCase() === "full").length;
      nShared = numLayers - nFull;
    } else {
      nFull = numLayers;
      nShared = 0;
    }

    // MTP 层:仅在运行时启用时计入。
    const mtpLayers = runtimeSpecTokens > 0
      ? Math.trunc(dget(profile, "mtp_num_layers", null) || 0) : 0;

    // KV 缓存精度:--kv-cache-dtype 对所有模型生效(fp8 时 KV 元素减半)。
    const baseDtypeB = Math.trunc(dget(defaults, "kv_dtype_bytes_default", 2));
    const dtypeB = KVC.common.kvDtypeBytes
      ? KVC.common.kvDtypeBytes(kvCacheDtype, baseDtypeB)
      : baseDtypeB;
    const c8KDtypeB = 1;    // int8 (A2)
    const c8ScaleDtypeB = 2; // fp16 (A2)
    const replicatedIndexerSize = 1;

    const block = Math.trunc(blockSize);

    // 每层 page_size_bytes(block × 1 head × per-token dims)。k=kv_lora_rank,v=qk_rope。
    let mainPerTok = (kvLoraRank + qkRopeHeadDim) * dtypeB;
    let indexerKPerTok = indexHeadDim * replicatedIndexerSize * c8KDtypeB;
    let indexerScalePerTok = replicatedIndexerSize * c8ScaleDtypeB;

    if (enableSparseSfaC8) {
      mainPerTok = (kvLoraRank + qkRopeHeadDim) * c8KDtypeB;
      const idxDtypeB = enableSparseLiC8 ? c8KDtypeB : dtypeB;
      indexerKPerTok = indexHeadDim * replicatedIndexerSize * idxDtypeB;
      indexerScalePerTok = (enableSparseLiC8 && indexHeadDim > 0)
        ? replicatedIndexerSize * c8ScaleDtypeB : 0;
    } else if (!enableSparseLiC8) {
      // plain(无 c8):indexer K = 主 dtype,无 scale。
      indexerKPerTok = indexHeadDim * replicatedIndexerSize * dtypeB;
      indexerScalePerTok = 0;
    }

    const fullPage = block * (mainPerTok + indexerKPerTok + indexerScalePerTok);
    const sharedPage = block * mainPerTok;
    const mtpPage = block * mainPerTok;

    const sumPageBytes = nFull * fullPage + nShared * sharedPage + mtpLayers * mtpPage;

    const effBpt = block ? sumPageBytes / block : 0.0;

    const mml = Math.trunc(maxModelLen || seqLen || 0);
    const nbprAdmission = block ? cdiv(mml, block) : 0;
    const nbprTypical = block ? cdiv(Math.trunc(seqLen || 0), block) : 0;

    return {
      is_glm_dsa: true,
      block_size_resolved: block,
      num_layers: numLayers,
      mtp_layers: mtpLayers,
      indexer_counts: { full: nFull, shared: nShared },
      sum_page_bytes_per_block: sumPageBytes,
      full_page_bytes: fullPage,
      shared_page_bytes: sharedPage,
      main_per_token_bytes: mainPerTok,
      indexer_k_per_token_bytes: nFull ? indexerKPerTok : 0,
      indexer_scale_per_token_bytes: nFull ? indexerScalePerTok : 0,
      effective_bytes_per_token: effBpt,
      admission_length: mml,
      typical_length: seqLen,
      num_blocks_per_request: nbprAdmission,
      typical_num_blocks_per_request: nbprTypical,
      c8_mode: enableSparseSfaC8 ? "sfa+li" : (enableSparseLiC8 ? "li" : "none"),
      dtypes: { main: dtypeB, indexer_k: c8KDtypeB, indexer_scale: c8ScaleDtypeB },
    };
  }

  KVC.layoutGlm = { glmDsaLayout };
})(globalThis);

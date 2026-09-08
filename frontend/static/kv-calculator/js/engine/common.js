/* common.js — 移植自 kv-cache-analyse/scripts/kvcap/common.py
   单常数 per-token KV 公式(含 MLA override 表)、GIB、DEVICE_HBM_GB。 */
;(function (global) {
  "use strict";
  const KVC = (global.KVC = global.KVC || {});
  const { dget } = KVC.util;

  // vLLM reports HBM in GiB (2^30). HBM↔bytes 用 2^30(非 1e9),num_blocks 才与
  // vLLM "Available KV cache memory" / "# GPU blocks" 对齐。
  const GIB = Math.pow(2, 30);

  // Per-device HBM (GiB),budget 按 die/rank 口径。A2-280T=64G/卡(单 die);
  // A3-560T=128G/卡÷2 die=64G/die;A5 单 die:950PR=128G / 950DT=96G。
  const DEVICE_HBM_GB = { a2: 64, a3: 64, a5: 128, "a5-dt": 96 };

  function loadMemoryDefaults() {
    return KVC.DATA.memoryDefaults;
  }

  /** 对应 common.py normalize_model_key:strip/lower/_→-/去掉一层 org/ 前缀。
   *  与 profile.js 的 normalizeModelKeyProfile 语义不同,严禁合并。 */
  function normalizeModelKey(name) {
    let s = (name || "").trim().toLowerCase().replace(/_/g, "-");
    s = s.replace(/^[^/]+\//, "");
    return s;
  }

  /** 单常数 per-token KV(字节),返回 { bpt, source }。
   *  per-token KV = 2(K,V) × (full_attention 层数 + MTP 层数[仅 runtime spec>0])
   *  × kv_heads × head_dim × dtype。linear/mamba 层持有固定 per-request state,
   *  另走 block overhead 口径。 */
  function kvBytesPerToken(profile, model, defaults, runtimeSpecTokens) {
    if (runtimeSpecTokens === undefined) runtimeSpecTokens = 0;
    const overrides = dget(defaults, "mla_kv_bytes_per_token_overrides", null) || {};
    const key = normalizeModelKey(model);
    for (const alias of Object.keys(overrides)) {
      const val = overrides[alias];
      if (key.includes(alias) || key.startsWith(alias)) {
        return { bpt: parseFloat(val), source: "mla_override:" + alias };
      }
    }

    const baseLayers = dget(profile, "num_kv_layers", null) || dget(profile, "num_hidden_layers", null);
    // MTP 仅在运行时启用(spec_tokens>0)才计入 per-token KV。
    const mtpLayers = runtimeSpecTokens > 0 ? Math.trunc(dget(profile, "mtp_num_layers", null) || 0) : 0;
    const effLayers = (baseLayers ? Math.trunc(baseLayers) : 0) + mtpLayers;
    const kvHeads = dget(profile, "num_key_value_heads", null);
    const headDim = dget(profile, "head_dim", null);
    const dtypeB = parseFloat(dget(defaults, "kv_dtype_bytes_default", 2));
    if (effLayers && kvHeads && headDim) {
      let bpt = 2 * Math.trunc(effLayers) * Math.trunc(kvHeads) * Math.trunc(headDim) * dtypeB;
      // hybrid(linear/mamba)的 page 对齐因子 TP 相关,由 evaluate_combo 内
      // resolve_hybrid_block_size 逐组合推导;此处返回 RAW 值。
      const factor = parseFloat(dget(defaults, "kv_page_alignment_factor", null) || 1.0);
      bpt *= factor;
      let src;
      if (dget(profile, "has_linear_attention", null)) {
        src = mtpLayers ? "mha_formula_full_attn+mtp(raw,page_align_per_combo)" : "mha_formula(raw,page_align_per_combo)";
      } else {
        src = mtpLayers ? "mha_formula_full_attn+mtp" : "mha_formula";
      }
      return { bpt: parseFloat(bpt), source: src };
    }

    // 缺 dims 的保守回退 ~128KiB/token
    return { bpt: 131072.0, source: "fallback_default_128KiB" };
  }

  KVC.common = { GIB, DEVICE_HBM_GB, loadMemoryDefaults, normalizeModelKey, kvBytesPerToken };
})(globalThis);

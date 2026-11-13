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

  // chat 模板的固定 token 开销。取值来自 2026-10-30 在 vllm-ascend v0.30.0 +
  // DeepSeek-V4 上的实测（渲染空内容即得，与用户内容无关）：
  //   none             —— 裸 prompt（/v1/completions），不加 token
  //   chat-thinking    —— /v1/chat/completions 默认（thinking 开）= 1 BOS + 79 提示词 + 3 特殊 token
  //   chat-no-thinking —— chat 模板 + enable_thinking=false = BOS + 两个角色标记 + </think>
  // 只对 DSV4 的模板成立；其它模型请按各自 tokenizer 核对后再启用。
  const CHAT_TEMPLATE_TOKENS = { none: 0, "chat-thinking": 83, "chat-no-thinking": 4 };

  /** 模板模式 → 固定 token 增量；未知模式按 0（裸 prompt）处理。 */
  function chatTemplateTokens(mode) {
    const key = String(mode || "none");
    return Object.prototype.hasOwnProperty.call(CHAT_TEMPLATE_TOKENS, key)
      ? CHAT_TEMPLATE_TOKENS[key] : 0;
  }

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

  /** KV 缓存精度的字节数:auto 按设备(dtypeB)解析;显式 fp8=1、bf16=2。
   *  vLLM 的 --kv-cache-dtype 对所有模型统一生效(fp8 时 KV 元素减半),
   *  因此这里不能只在 V4 分支用。 */
  function kvDtypeBytes(kvCacheDtype, defaultBytes) {
    const t = String(kvCacheDtype || "auto").toLowerCase();
    if (t === "fp8" || t === "fp8_e4m3" || t === "fp8_e5m2") return 1;
    if (t === "bf16" || t === "bfloat16" || t === "fp16" || t === "float16") return 2;
    return defaultBytes;
  }

  /** 单常数 per-token KV(字节),返回 { bpt, source }。
   *  per-token KV = 2(K,V) × (full_attention 层数 + MTP 层数[仅 runtime spec>0])
   *  × kv_heads × head_dim × dtype。linear/mamba 层持有固定 per-request state,
   *  另走 block overhead 口径。
   *  kvCacheDtype: --kv-cache-dtype 的解析结果,对所有模型生效。 */
  function kvBytesPerToken(profile, model, defaults, runtimeSpecTokens, kvCacheDtype) {
    if (runtimeSpecTokens === undefined) runtimeSpecTokens = 0;
    const overrides = dget(defaults, "mla_kv_bytes_per_token_overrides", null) || {};
    const baseDtypeB = parseFloat(dget(defaults, "kv_dtype_bytes_default", 2));
    const dtypeB = kvDtypeBytes(kvCacheDtype, baseDtypeB);
    const key = normalizeModelKey(model);
    for (const alias of Object.keys(overrides)) {
      const val = overrides[alias];
      if (key.includes(alias) || key.startsWith(alias)) {
        // override 表是按默认精度(16-bit)标定的常数:显式 fp8 时按比例减半,
        // 否则会出现「选了 fp8 但 MLA 模型的 KV 一点没变」。
        const scaled = (dtypeB === baseDtypeB) ? parseFloat(val)
          : parseFloat(val) * (dtypeB / baseDtypeB);
        return {
          bpt: scaled,
          source: "mla_override:" + alias + (dtypeB === baseDtypeB ? "" : `×${dtypeB}/${baseDtypeB}`),
        };
      }
    }

    const baseLayers = dget(profile, "num_kv_layers", null) || dget(profile, "num_hidden_layers", null);
    // MTP 仅在运行时启用(spec_tokens>0)才计入 per-token KV。
    const mtpLayers = runtimeSpecTokens > 0 ? Math.trunc(dget(profile, "mtp_num_layers", null) || 0) : 0;
    const effLayers = (baseLayers ? Math.trunc(baseLayers) : 0) + mtpLayers;
    const kvHeads = dget(profile, "num_key_value_heads", null);
    const headDim = dget(profile, "head_dim", null);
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
      if (dtypeB !== baseDtypeB) src += `×kv_cache_dtype(${dtypeB}B)`;
      return { bpt: parseFloat(bpt), source: src };
    }

    // 缺 dims 的保守回退 ~128KiB/token
    return { bpt: 131072.0, source: "fallback_default_128KiB" };
  }

  KVC.common = { GIB, DEVICE_HBM_GB, loadMemoryDefaults, normalizeModelKey, kvBytesPerToken,
    kvDtypeBytes, CHAT_TEMPLATE_TOKENS, chatTemplateTokens };
})(globalThis);

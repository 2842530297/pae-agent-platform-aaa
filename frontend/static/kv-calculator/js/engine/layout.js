/* layout.js — 移植自 kv-cache-analyse/scripts/kvcap/layout.py
   block 布局:默认/hybrid GDN block_size 推导 + 每请求 overhead 双口径。 */
;(function (global) {
  "use strict";
  const KVC = (global.KVC = global.KVC || {});
  const { cdiv, dget } = KVC.util;

  function resolveBlockLayout(profile, defaults, runtimeSpecTokens, enablePrefixCaching) {
    if (runtimeSpecTokens === undefined) runtimeSpecTokens = 0;
    if (enablePrefixCaching === undefined) enablePrefixCaching = null;
    const hasLinear = Boolean(dget(profile, "has_linear_attention", null));
    const blockSize = Math.trunc(dget(defaults, "kv_block_size", null) || 16);
    const override = dget(defaults, "kv_per_request_overhead_blocks", null);
    const prefixOn = enablePrefixCaching === null ? true : Boolean(enablePrefixCaching);
    const numGroups = Math.trunc(dget(profile, "num_linear_groups", null) || 0);
    const specTokens = Math.trunc(runtimeSpecTokens || 0);
    let overhead, overheadRt, src;
    if (override !== null && override !== undefined) {
      overhead = Math.trunc(override);
      overheadRt = Math.trunc(override);
      src = "memory_defaults_override";
    } else if (hasLinear) {
      const mode = prefixOn ? "align" : "none";
      const statePages = prefixOn ? (2 + specTokens) : (1 + specTokens);
      overhead = numGroups * statePages;
      // RUNTIME 驻留态恒为 groups×(1+spec);align(2+spec)是 sizing 预留
      // (copy-on-write 安全块),只出现在 kvs 日志,不进实际驻留。
      overheadRt = numGroups * (1 + specTokens);
      src = `formula:num_linear_groups(${numGroups})×(${statePages} sizing/${1 + specTokens} runtime) [mamba_cache_mode=${mode}]`;
    } else {
      overhead = 0;
      overheadRt = 0;
      src = "none(non-hybrid)";
    }
    return {
      block_size: blockSize,
      overhead_blocks: overhead,
      overhead_blocks_runtime: overheadRt,
      overhead_source: src,
      has_linear_attention: hasLinear,
      mamba_cache_mode: hasLinear ? (prefixOn ? "align" : "none") : null,
    };
  }

  /** Hybrid GDN 注意力 block_size 推导(Ascend patch_mamba_config 公式)。
   *  返回 [block_size, source, align|null]。 */
  function resolveHybridBlockSize(profile, tp, defaults, runtimeSpecTokens) {
    if (runtimeSpecTokens === undefined) runtimeSpecTokens = 0;
    const nvh = dget(profile, "linear_num_value_heads", null);
    const vdim = dget(profile, "linear_value_head_dim", null);
    const kdim = dget(profile, "linear_key_head_dim", null);
    const nkh = dget(profile, "linear_num_key_heads", null);
    const ck = dget(profile, "linear_conv_kernel_dim", null);
    const headDim = dget(profile, "head_dim", null);
    let kvHeads = dget(profile, "num_key_value_heads", null);
    const spec = Math.trunc(runtimeSpecTokens || 0);
    if (!(nvh && vdim && kdim && nkh && ck && headDim && kvHeads)) {
      return [Math.trunc(dget(defaults, "kv_block_size", null) || 16),
        "kv_block_size_default(no linear dims, cannot derive)", null];
    }
    tp = Math.max(1, Math.trunc(tp));
    kvHeads = Math.trunc(kvHeads);
    const convDim = Math.trunc(kdim) * Math.trunc(nkh) * 2 + Math.trunc(vdim) * Math.trunc(nvh);
    const convSize = cdiv(convDim, tp) * (Math.trunc(ck) - 1 + spec) * 2;        // bf16
    const temporalSize = cdiv(Math.trunc(nvh), tp) * Math.trunc(vdim) * Math.trunc(kdim) * 4;  // fp32
    const ssmBlockPage = Math.max(convSize, temporalSize);
    // GQA replica 语义:per-rank KV heads = max(1, kv_heads // tp)。
    const attnKvh = Math.max(1, Math.floor(kvHeads / tp));
    const attnKPage1tok = Math.trunc(headDim) * attnKvh * 2;                     // K-only, bf16
    const K = 128;
    const blockSize = K * cdiv(ssmBlockPage, K * attnKPage1tok);
    const attnTokenKv = 2 * Math.trunc(headDim) * attnKvh * 2;                   // K+V, bf16
    const align = 1.0 + convSize / (blockSize * attnTokenKv);
    return [blockSize, "ascend_hybrid_derived(ssm_page_fp32,K-only,128)", align];
  }

  KVC.layout = { resolveBlockLayout, resolveHybridBlockSize };
})(globalThis);

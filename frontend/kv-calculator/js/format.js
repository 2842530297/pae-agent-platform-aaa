/* format.js — 数字/单位格式化 + source 徽标中文映射。 */
;(function (global) {
  "use strict";
  const KVC = (global.KVC = global.KVC || {});
  const { roundN } = KVC.util;

  function fmtNum(x, digits) {
    if (x === null || x === undefined || Number.isNaN(x)) return "—";
    if (digits === undefined) digits = 2;
    const v = Number(x);
    if (Number.isInteger(v)) return String(v);
    const s = roundN(v, digits);
    return String(s);
  }

  function fmtGiB(x, digits) {
    if (x === null || x === undefined) return "—";
    return fmtNum(x, digits === undefined ? 2 : digits) + " GiB";
  }

  function fmtBytes(x) {
    if (x === null || x === undefined) return "—";
    const v = Number(x);
    if (v >= 1073741824) return fmtNum(v / 1073741824, 2) + " GiB";
    if (v >= 1048576) return fmtNum(v / 1048576, 2) + " MiB";
    if (v >= 1024) return fmtNum(v / 1024, 2) + " KiB";
    return fmtNum(v, 0) + " B";
  }

  function fmtTokens(x) {
    if (x === null || x === undefined) return "—";
    const v = Number(x);
    if (v >= 1e8) return fmtNum(v / 1e8, 2) + "亿";
    if (v >= 1e4) return fmtNum(v / 1e4, 2) + "万";
    return String(v);
  }

  function fmtPctUI(x) {
    if (x === null || x === undefined) return "—";
    return fmtNum(x * 100, 1) + "%";
  }

  /** source 字符串 → 中文说明(显示于徽标 title)。 */
  const SOURCE_ZH = {
    "mha_formula": "公式:2×层数×kv_heads×head_dim×dtype",
    "mha_formula_full_attn+mtp": "公式(仅 full-attn 层 + 运行时 MTP 层)",
    "mha_formula(raw,page_align_per_combo)": "公式原始值(hybrid 页对齐因子逐组合另乘)",
    "mha_formula_full_attn+mtp(raw,page_align_per_combo)": "公式原始值(+MTP,页对齐逐组合)",
    "fallback_default_128KiB": "缺维度,保守回退 128KiB/token",
    "v4_structural_layered": "V4 分层结构推导(6 cache-spec 组)",
    "glm_dsa_structural_layered": "GLM-DSA 结构推导(MLA+indexer 双页型)",
    "qwen35_admission": "admission 口径:nb/prb@mml×mml",
    "v4_peak_kv_cache_size": "V4 peak:max_conc_vllm×mml",
    "glm_dsa_peak_kv_cache_size": "DSA peak:max_conc_vllm×mml",
    "kv_pool_tokens_fallback": "缺 max_model_len,回退池 tokens(高估)",
    "weight_gb/TP": "朴素 weight/TP(无 breakdown)",
    "weight_gb/TP(no breakdown)": "无 breakdown,朴素 weight/TP",
    "v4_ckpt_analytic_structural": "V4 checkpoint 逐模块字节推导(w8a8)",
    "cli_arg(--speculative-config)": "来自 --speculative-config",
    "parallel_strategies_profile(find-stage)": "profile 固定值",
    "memory_defaults_default": "memory_defaults 默认",
    "memory_defaults_override": "memory_defaults 覆盖",
    "vllm_default(True)": "vLLM V1 默认开启",
    "explicit": "显式配置",
    "none(non-hybrid)": "非 hybrid,无每请求 overhead",
    "all_layers": "全部层记为 KV 层",
    "layer_types": "按 layer_types 拆分(full-attn 记 KV)",
    "full_attention_interval": "按 full_attention_interval 推导",
    "layer_types_all_nonkv_fallback": "layer_types 无识别层,保守全记",
    "model_params_b.json": "内置参数量表",
    "name_suffix": "模型名后缀(如 27B)",
    "hf_config_estimate": "按 HF config 估算",
    "explicit_head": "—",
    "marketed_only": "marketed 口径:params×quant_bytes",
    "v4_marketed_gb": "V4/MLA marketed 口径(GB)",
    "component_refined": "组件级逐件计价(GiB)",
    "family_override": "模型族激活值覆盖",
    "memory_defaults_v4": "V4 默认激活值",
    "memory_defaults_default_act": "默认激活值",
  };

  function sourceZh(s) {
    if (!s) return "";
    if (SOURCE_ZH[s]) return SOURCE_ZH[s];
    // 动态前缀
    if (s.startsWith("mla_override:")) return "MLA 覆盖表:" + s.slice("mla_override:".length);
    if (s.startsWith("formula:num_linear_groups")) return "hybrid:mamba 组数×状态页(sizing/runtime 双口径)";
    if (s.startsWith("ascend_hybrid_derived")) return "Ascend hybrid 公式推导(SSM page fp32,K-only,128 对齐)";
    if (s.startsWith("kv_block_size_default")) return "缺 linear 维度,用默认 block_size";
    if (s.startsWith("v4_marketed:routed")) return "V4 marketed:routed/EP+rest/TP+emb+MTP(ep-split)";
    if (s.startsWith("component:routed")) return "组件级:routed/EP+其余/TP+emb/vision 规则+MTP";
    if (s.startsWith("+v4_replicated")) return "含 V4 replicated 模块校准项";
    return s;
  }

  function badgeHtml(s) {
    if (!s) return "";
    const zh = sourceZh(s);
    return `<span class="badge" title="${escapeAttr(s)}${zh && zh !== s ? " — " + escapeAttr(zh) : ""}">${escapeHtml(s)}</span>`;
  }

  function escapeHtml(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }
  function escapeAttr(s) {
    return escapeHtml(s).replace(/"/g, "&quot;");
  }

  KVC.format = { fmtNum, fmtGiB, fmtBytes, fmtTokens, fmtPctUI, sourceZh, badgeHtml, escapeHtml, escapeAttr };
})(globalThis);

/* data.js — 由 tools/build_presets.py 生成,勿手改 */
;(function (global) { "use strict";
  const KVC = (global.KVC = global.KVC || {});
  KVC.DATA = {
 "version": "1",
 "sourceRepo": "D:\\work\\auto_tune\\kv-cache-analyse",
 "sourceCommit": "unknown",
 "contentHash": "25f7482bfaf362ae1e9d1b0a18d138ec6348adfb09539940eb289d21f6094bbd",
 "memoryDefaults": {
  "npu_hbm_gb": 64,
  "os_reserved_gb": 3.5,
  "gpu_memory_utilization": 0.9,
  "peak_activation_gb": 1.8,
  "peak_activation_gb_v4": 1.14,
  "non_torch_gb": 0.1,
  "v4_non_torch_gb": 0.51,
  "non_torch_gb_by_device": {
   "a2": 0.5
  },
  "os_reserved_gb_by_device": {
   "a5-dt": 4.25
  },
  "v4_peak_activation_gb_by_device": {
   "a5-dt": 2.89
  },
  "v4_non_torch_gb_by_device": {
   "a5-dt": 3.01
  },
  "kv_dtype_bytes_default": 2,
  "kv_block_size": 128,
  "kv_per_request_overhead_blocks": null,
  "mtp_num_speculative_tokens": 3,
  "kv_page_alignment_factor": 1.0,
  "kv_page_alignment_factor_hybrid": 1.023,
  "v4_unify_pad_factor": 1.0,
  "max_num_seqs_default": 128,
  "prefix_cache_hit_rates": [
   0.0,
   0.1,
   0.2,
   0.3,
   0.4,
   0.5,
   0.6,
   0.7,
   0.8,
   0.9,
   1.0
  ],
  "mla_kv_bytes_per_token_overrides": {
   "deepseek-v3.2": 140544,
   "deepseek-v3": 140544,
   "glm-5.2-w4a8c8": 65536,
   "glm-5.1": 131072,
   "glm-5": 131072,
   "kimi-k2": 140544,
   "kimi-k2.5": 140544,
   "kimi-k2.6": 140544
  },
  "peak_activation_by_family": {
   "qwen3.6": 1.76,
   "qwen3.5-397b": 3.92,
   "qwen3.5": 1.75
  },
  "weight_residual_gb_per_rank_by_quant": {},
  "_notes": {
   "deepseek-v4-flash": "V4 不走 mla_kv_bytes_per_token_overrides. 用 evaluate_kv_capacity.py 的 v4_kv_layout() 分层结构公式. 源码核实 vllm-ascend f4a08bd + vllm/v1/kv_cache_interface.py: pool_bpb = total_num_bytes_per_block = Σ_buckets(page×slots) = 32768×n_all + 8256×n_compressed. peak_kv_cache_size = max_concurrency × max_model_len (vLLM kv_cache_utils.py:1744), max_concurrency = num_blocks / nbpr_vllm (5-group: main_mla/indexer/swa/c4/c128, indexer 单独成组 per AscendSFAIndexerCacheSpec FullAttentionManager). 纯结构推导. available_kv 用 weight_gb/TP 保守估算 (vLLM 运行时 profiled 加载权重, EP8 分片使 weight_per_rank 非均匀, 离线为保守上界).",
   "defaults": "peak_activation_gb=1.8 (dense/hybrid 通用, Qwen3.6-35B 实测 1.76 取整) / peak_activation_gb_v4=1.14 + v4_non_torch_gb=0.51 (V4 族实测拆账, vllm_wqh_26 启动日志: Actual usage 38.56 weights / 1.14 peak activation / 0.51 non-torch / 1.41 NPU graph——npu graph 不参与 avail 扣减; npu_graph 项默认不计) / non_torch_gb=0.1 为通用默认 (非 V4 分支; A2 设备表覆盖为 0.5). budget 基数 = (npu_hbm − os_reserved) × util 名义链 (设备上报 total 的 60.96 口径已退役, 见 budget_device_total_gb_by_device 注记). max_num_seqs_default=128 / prefix_cache_hit_rates 为 effective_concurrency 公式的 max_num_seqs 兜底与命中率扫描点 (优先被 serving 块或 CLI --max-num-seqs 覆盖).",
   "budget_device_total_gb_by_device": "【已退役 2026-09-01】budget 基数统一回归名义链 (npu_hbm − os_reserved) × gpu_memory_utilization（用户指令：不依赖设备读取值，保证跨设备可移植；曾用 a2=60.96 设备上报值，与名义链差 0.46 GiB）。特定设备精确锚定走 CLI --npu-hbm-override（读的是该机 device total）。",
   "non_torch_gb_by_device": "设备级 non-torch 常量 (GiB/die, CANN context/workspace, torch allocator 之外)。A2 同机实测 0.48–0.53 (qwen3.5 0.48 / qwen3.6 0.53 / dsv4 0.51), 取 0.5; 与 HCCL_BUFFSIZE 无关 (512/1024 两配置同为 ~0.5)。覆盖全局 non_torch_gb=0.1 (旧默认偏低)。V4 分支仍用 v4_non_torch_gb=0.51。",
   "peak_activation_by_family": "按模型族实测校准的激活峰值 (GiB/rank)。键为 normalize_model_key 后的别名, 匹配规则同 mla_kv_bytes_per_token_overrides (alias in key, **先到先得——特异键须排在通用键前**, 如 qwen3.5-397b 在 qwen3.5 前), 命中即覆盖 peak_activation_gb / _v4。已锚定: qwen3.6=1.76 (Qwen3.6-35B-A3B TP2 实测), qwen3.5=1.75 (Qwen3.5-27B dense TP2, 2026-08-31 启动日志), qwen3.5-397b=3.92 (Qwen3.5-397B-A17B **MoE** TP8, 2026-09-01 日志 '3.92 GiB for peak activation'——MoE dispatch/路由缓冲使激活为 dense 的 2.2×, dense 族别名不外推)。注意: 若某族的实测 activation 同时被用于吸收 budget 残差 (如 DSV4 用 _v4=1.1 吸收 ~1.7GiB/rank weight 残差), 该吸收值应留在 _v4/基础默认里, 不进本表 —— 本表只放『纯 activation、无残差吸收』的锚定值。",
   "weight_residual_gb_per_rank_by_quant": "weight 结构推导残差校准钩子 (GiB/rank, 加到 weight_per_npu 上)。键为量化格式别名 (w4a8/w8a8/...)。结构推导 (refine_weight_gb) 对 w4a8 的 packed/scale/offset 字节模型尚无实测锚点 (GLM-5.2 与 Qwen3.5-397B 均标注待实测); 拿到容器实测 weight profiling 值后, 残差 = 实测 − 推导, 固化到本表并回填 golden 锚点。",
   "glm-5.2-w4a8c8": "GLM-5.2-w4a8c8 (Eco-Tech, GlmMoeDsaForCausalLM = MLA + DSA indexer, 78层 kv_lora_rank=512/qk_rope_head_dim=64/index 32x128, 结构同 GLM-5/5.1) 走 mla_kv_bytes_per_token_overrides. bf16 override=131072 (glm-5 键, 含 MLA latent ~91008 + DSA indexer ~40064, 校准自 GLM-5.1 W8A8C16). w4a8c8 的 c8=int8 KV: 源码 AscendC8KVCacheAttentionMethod (modelslim_config.py:650 is_c8_quant_layer 由 checkpoint quant_description kv_cache_type==C8 + k_proj.kv_cache_scale 触发; kv_c8.py:121-125 设 kv_cache_torch_dtype=torch.int8, 条件 not is_kv_producer 单节点无PD成立) 把主 MLA latent 量化 int8; enable_sparse_li_c8 把 DSA indexer K 量化 int8. 两者都 int8 → per-token KV 精确减半 131072/2=65536 (scale per-token 可忽略, peak_act 吸收). 匹配键须排在 glm-5 之前 (glm-5 是 glm-5.2-w4a8c8 子串会先命中). 仅 w4a8c8 变体用 65536; GLM-5.2-w8a8(c16)/bf16 仍 131072. 注意 v4_marketed weight 口径有 GB/GiB 残差 (~±1GiB/rank), w4a8 int4 scale 开销可能使实测 weight 偏高 → available_kv 偏乐观, 建议容器实测校准 (178.110.22.2).",
   "v4_replicated_modules_gb_by_device": "【已退役为 fallback】V4 w8a8 的 weight 现走 v4_weight_per_rank_structural（checkpoint 逐模块解析推导，纯逻辑零校准：replicated 投影 + routed/EP + shared(replicated, use_sequence_parallel_moe) + wo/TP + emb,head/TP + MTP；DSV4-Flash w8a8 TP8/EP8 推导 38.5301 vs _26 日志 38.56，−0.08%）。本表仅对 structural 路径不覆盖的量化格式（w4a8 等）作为 marketed 残差桶 fallback：a5=9.9（A5-DT PD 双 TP 点代数分解）；a2=0.235（_26 反解，仅 fallback 用）。a3 未设。"
  },
  "v4_replicated_modules_gb_by_device": {
   "a2": 0.235,
   "a5": 9.9
  }
 },
 "paramsTable": {
  "glm-5.1": 744.0,
  "glm-5.1-744b": 744.0,
  "glm-5.2": 744.0,
  "glm-5": 744.0,
  "glm-5.1-106b": 106.0,
  "deepseek-v3.2": 671.0,
  "deepseek-v3": 671.0,
  "deepseek-v4-flash": 284.0,
  "deepseekv4-flash": 284.0,
  "deepseek-v4-flash-284b": 284.0,
  "qwen3.5-0.8b": 0.8,
  "qwen3.5-9b": 9.0,
  "qwen3.5-27b": 27.0,
  "qwen3-32b": 32.0,
  "qwen3.5-35b": 35.0,
  "qwen2.5-72b": 72.0,
  "qwen3.5-122b": 122.0,
  "qwen3.5-397b": 397.0,
  "qwen3.5-397b-a17b": 397.0,
  "minimax-m2.5": 230.0,
  "minimax-m2.5-230b": 230.0,
  "qwen3.8-2.4t-a95b": 2400.0,
  "minimax-m2": 230.0,
  "minimax-m2.1": 230.0,
  "minimax-m2.7": 230.0
 },
 "toolOverrides": {
  "kimi-k2": 140544,
  "kimi-k2.5": 140544,
  "kimi-k2.6": 140544
 }
};
})(globalThis);

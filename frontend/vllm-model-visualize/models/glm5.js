/* GLM5.2 / GLM5.3 是同一个模型，算子路径只写一份。
 * 对照源码：/root/vllm-ascend，按当前树的 vLLM 0.30 发布线
 * （vllm_version_is("0.30.0")，patch_deepseek_v2.py 里 “0.30+”）。
 * 入口：models/__init__.py 注册 GlmMoeDsaForCausalLM
 *   → models/deepseek_mtp.py AscendGlmMoeDsaForCausalLM。
 * 层配方：78 层注意力都走 SFA。前 3 层后半是 FFN，且都会跑 LI。
 * 后 75 层后半是 MoE，indexer_types 为 shared/full 交替：
 * 每四层只有一层（L7、L11、…、L75）会跑 LI，其余复用 top-k。
 * 不从 glm5next 取算子。浏览器不解析 Python。
 */
(function (root) {
  var SFA = 'vllm_ascend/attention/sfa_v1.py';
  var IDX = 'vllm_ascend/attention/indexer.py';
  var PATCH = 'vllm_ascend/patch/worker/patch_deepseek_v2.py';
  var DEV = 'vllm_ascend/device/device_op.py';
  var W8 = 'vllm_ascend/quantization/methods/w8a8/w8a8_dynamic.py';
  var ACT = 'vllm_ascend/ops/activation.py';
  var LN = 'vllm_ascend/ops/layernorm.py';
  var DISP = 'vllm_ascend/ops/fused_moe/token_dispatcher.py';
  var ROUTER = 'vllm_ascend/ops/fused_moe/router/fused_topk_router.py';
  var COMM = 'vllm_ascend/ops/fused_moe/moe_comm_method.py';
  var EXP = 'vllm_ascend/ops/fused_moe/routed_experts.py';
  var MMLP = 'vllm_ascend/ops/fused_moe/moe_mlp.py';
  var VEMB = 'vllm_ascend/ops/vocab_parallel_embedding.py';
  var RUN = 'vllm_ascend/worker/model_runner_v1.py';
  var SAMP = 'vllm_ascend/sample/sampler.py';

  function node(id, kind, name, shape, file, symbol, detail, col, row) {
    return {
      id: id,
      kind: kind,
      name: name,
      shape: shape,
      file: file,
      symbol: symbol,
      detail: detail,
      col: col,
      row: row
    };
  }

  var sfaNodes = [
    node('h', 'tensor', 'hidden_states', '[T, hidden]', SFA, 'AscendSparseFlashAttention.forward', '', 0, 0),
    node('w_mla', 'weight', 'MLA weights', '[hidden → q_lora, kv_lora]', SFA, 'AscendSparseFlashAttention._sfa_preprocess_prolog_v3', '入口两段：weight_dq 是 [hidden → q_lora_rank]，weight_dkv_kr 是 [hidden → kv_lora_rank + qk_rope_head_dim]。weight_uq_qr、weight_uk 在融合内部，各自也是 [入 → 出]。外加 q/kv RMSNorm gamma。', 1, 0),
    node('prolog', 'fusion', 'npu_mla_prolog_v3', 'ql_nope, q_pe, kv cache', SFA, 'AscendSparseFlashAttention._sfa_preprocess_prolog_v3', 'Q/KV 投影、RMSNorm、RoPE、W_UK 和 cache 写入收成这一次调用。W8A8 时调用前还有 npu_dynamic_quant。点开查看内部。', 0, 1),
    node('ql', 'tensor', 'ql_nope', '[T, local_heads, kv_lora_rank]', SFA, 'AscendSparseFlashAttention._sfa_preprocess_prolog_v3', '', 0, 2),
    node('qpe', 'tensor', 'q_pe', '[T, local_heads, qk_rope_head_dim]', SFA, 'AscendSparseFlashAttention._sfa_preprocess_prolog_v3', '', 1, 2),
    node('kv', 'cache', 'kv cache', 'k_nope, k_pe', SFA, 'AscendSparseFlashAttention._sfa_preprocess_prolog_v3', 'npu_kv_rmsnorm_rope_cache 按 slot 写入的分页 KV。sparse flash 再按 topk 读回来。', 2, 2),
    node('topk', 'tensor', 'topk_indices', '[T, 2048]', PATCH, '_should_skip_indexer_init', '本层 indexer_types 为 shared，不建 Indexer，复用前面跑过 LI 的层写入的 top-k。', 3, 2),
    node('sfa', 'op', 'npu_sparse_flash_attention', '[T, local_heads, kv_lora_rank]', DEV, 'DeviceOperator.execute_sparse_flash_attention_process', '吃 ql_nope、q_pe、kv cache 和 topk。sparse_block_size = 1，sparse_mode = 3。', 0, 3),
    node('ao', 'tensor', 'attn_out', '[T, local_heads, kv_lora_rank]', SFA, 'AscendSparseFlashAttention._execute_sparse_flash_attention_process', '', 0, 4),
    node('wo', 'weight', 'W_UV', '[kv_lora_rank → v_head_dim]', SFA, 'AscendSparseFlashAttention._v_up_proj', '', 1, 4),
    node('vup', 'op', 'npu_transpose_batchmatmul', '[T, local_heads × v_head_dim]', SFA, 'AscendSparseFlashAttention._v_up_proj', '用 W_UV 把 V 从 kv_lora_rank 升到 v_head_dim。', 0, 5),
    node('vu', 'tensor', 'v', '[T, local_heads × v_head_dim]', SFA, 'AscendSparseFlashAttention._v_up_proj', '', 0, 6),
    node('ow', 'weight', 'o_proj', '[local_heads × v_head_dim → hidden]', W8, 'AscendW8A8DynamicLinearMethod.apply', '输出投影的 Linear 权重。', 1, 6),
    node('o', 'op', 'npu_quant_matmul', '[T, hidden]', W8, 'AscendW8A8DynamicLinearMethod.apply', '_finalize_o_proj 里是 self.o_proj(attn_output)。W8A8 dynamic 先 npu_dynamic_quant，再这一次 npu_quant_matmul。', 0, 7),
    node('out', 'tensor', 'hidden_states', '[T, hidden]', SFA, 'AscendSparseFlashAttention.forward', '', 0, 7)
  ];
  var sfaEdges = [
    ['h', 'prolog'], ['w_mla', 'prolog'],
    ['prolog', 'ql'], ['prolog', 'qpe'], ['prolog', 'kv'],
    ['ql', 'sfa'], ['qpe', 'sfa'], ['kv', 'sfa'], ['topk', 'sfa'],
    ['sfa', 'ao'], ['ao', 'vup'], ['wo', 'vup'], ['vup', 'vu'], ['vu', 'o'], ['ow', 'o'], ['o', 'out']
  ];

  var dsaNodes = [
    node('h', 'tensor', 'hidden_states', '[T, hidden]', SFA, 'AscendSparseFlashAttention.forward', '', 0, 0),
    node('w_mla', 'weight', 'MLA weights', '[hidden → q_lora, kv_lora]', SFA, 'AscendSparseFlashAttention._sfa_preprocess_prolog_v3', '入口两段：weight_dq 是 [hidden → q_lora_rank]，weight_dkv_kr 是 [hidden → kv_lora_rank + qk_rope_head_dim]。weight_uq_qr、weight_uk 在融合内部，各自也是 [入 → 出]。', 1, 0),
    node('prolog', 'fusion', 'npu_mla_prolog_v3', 'ql_nope, q_pe, q_c, kv cache', SFA, 'AscendSparseFlashAttention._sfa_preprocess_prolog_v3', 'Q/KV 投影、RMSNorm、RoPE、W_UK 和 cache 写入收成这一次调用。query_norm 打开时分出 q_c。点开查看内部。', 0, 1),
    node('ql', 'tensor', 'ql_nope', '[T, local_heads, kv_lora_rank]', SFA, 'AscendSparseFlashAttention._sfa_preprocess_prolog_v3', '', 0, 2),
    node('qpe', 'tensor', 'q_pe', '[T, local_heads, qk_rope_head_dim]', SFA, 'AscendSparseFlashAttention._sfa_preprocess_prolog_v3', '', 1, 2),
    node('kv', 'cache', 'kv cache', 'k_nope, k_pe', SFA, 'AscendSparseFlashAttention._sfa_preprocess_prolog_v3', 'npu_kv_rmsnorm_rope_cache 按 slot 写入的分页 KV。sparse flash 再按 topk 读回来。', 2, 2),
    node('qc', 'tensor', 'q_c', '[T, q_lora_rank]', SFA, 'AscendSparseFlashAttention._sfa_preprocess_prolog_v3', '只供给外挂的 Indexer，不进 sparse flash。', 3, 1),
    node('wk', 'weight', 'wk / wq_b', '[hidden → 128 + 32], [q_lora → 32 × 128]', IDX, 'AscendSFAIndexer.forward_k', 'wk_weights_proj 从 hidden 一次投出 k_li（index_head_dim 128）和 indexer weights（index_n_heads 32）。wq_b 把 q_c 从 q_lora_rank 投成 q_li（32 × 128）。', 4, 1),
    node('qli', 'tensor', 'q_li', '[T, 32, 128]', IDX, 'AscendSFAIndexer.forward', 'wq_b，量化时走 npu_quant_matmul，再 RoPE。index_n_heads = 32，index_head_dim = 128。', 3, 2),
    node('kli', 'tensor', 'k_li', '[T, 1, 128]', IDX, 'AscendSFAIndexer.forward_k', 'k_norm 之后的 indexer K，下一步写入 Indexer cache。', 4, 2),
    node('kcache', 'cache', 'kv cache', 'k_li', IDX, 'AscendSFAIndexer.write_cache', 'scatter_cache 按 slot 写入 Indexer 自己的 k_cache。npu_lightning_indexer 读的是这份 cache。', 4, 3),
    node('li', 'op', 'npu_lightning_indexer', '[T, 2048]', DEV, 'DeviceOperator.indexer_select_post_process', 'torch_npu.npu_lightning_indexer，一次调用。sparse_count = 2048，sparse_mode = 3。', 3, 3),
    node('topk', 'tensor', 'topk_indices', '[T, 2048]', DEV, 'DeviceOperator.indexer_select_post_process', '写进 topk_indices_buffer，后面 shared SFA 层直接复用。', 3, 4),
    node('sfa', 'op', 'npu_sparse_flash_attention', '[T, local_heads, kv_lora_rank]', DEV, 'DeviceOperator.execute_sparse_flash_attention_process', '与 SFA 层同一个 sparse flash，topk 从旁边的 Indexer 汇入。', 0, 4),
    node('ao', 'tensor', 'attn_out', '[T, local_heads, kv_lora_rank]', SFA, 'AscendSparseFlashAttention._execute_sparse_flash_attention_process', '', 0, 5),
    node('wo', 'weight', 'W_UV', '[kv_lora_rank → v_head_dim]', SFA, 'AscendSparseFlashAttention._v_up_proj', '', 1, 5),
    node('vup', 'op', 'npu_transpose_batchmatmul', '[T, local_heads × v_head_dim]', SFA, 'AscendSparseFlashAttention._v_up_proj', '', 0, 6),
    node('vu', 'tensor', 'v', '[T, local_heads × v_head_dim]', SFA, 'AscendSparseFlashAttention._v_up_proj', '', 0, 7),
    node('ow', 'weight', 'o_proj', '[local_heads × v_head_dim → hidden]', W8, 'AscendW8A8DynamicLinearMethod.apply', '输出投影的 Linear 权重。', 1, 7),
    node('o', 'op', 'npu_quant_matmul', '[T, hidden]', W8, 'AscendW8A8DynamicLinearMethod.apply', '_finalize_o_proj 里是 self.o_proj(attn_output)。W8A8 dynamic 先 npu_dynamic_quant，再这一次 npu_quant_matmul。', 0, 8),
    node('out', 'tensor', 'hidden_states', '[T, hidden]', SFA, 'AscendSparseFlashAttention.forward', '', 0, 8)
  ];
  var dsaEdges = [
    ['h', 'prolog'], ['w_mla', 'prolog'],
    ['prolog', 'ql'], ['prolog', 'qpe'], ['prolog', 'kv'], ['prolog', 'qc'],
    ['qc', 'qli'], ['wk', 'qli'], ['wk', 'kli'],
    ['qli', 'li'], ['kli', 'kcache'], ['kcache', 'li'], ['li', 'topk'],
    ['ql', 'sfa'], ['qpe', 'sfa'], ['kv', 'sfa'], ['topk', 'sfa'],
    ['sfa', 'ao'], ['ao', 'vup'], ['wo', 'vup'], ['vup', 'vu'], ['vu', 'o'], ['ow', 'o'], ['o', 'out']
  ];

  var liNodes = [
    node('qc', 'tensor', 'q_c', '[T, q_lora_rank]', SFA, 'AscendSparseFlashAttention._sfa_preprocess_prolog_v3', 'query_norm 打开时才有。只供给外挂 Indexer，不进 sparse flash。', 0, 0),
    node('wk', 'weight', 'wk / wq_b', '[hidden → 128 + 32], [q_lora → 32 × 128]', IDX, 'AscendSFAIndexer.forward_k', 'wk_weights_proj 从 hidden 一次投出 k_li（index_head_dim 128）和 indexer weights（index_n_heads 32）。wq_b 把 q_c 从 q_lora_rank 投成 q_li（32 × 128）。量化时 q 侧走 npu_quant_matmul。', 1, 0),
    node('qli', 'tensor', 'q_li', '[T, 32, 128]', IDX, 'AscendSFAIndexer.forward', 'wq_b 之后再 RoPE。index_n_heads = 32，index_head_dim = 128。', 0, 1),
    node('kli', 'tensor', 'k_li', '[T, 1, 128]', IDX, 'AscendSFAIndexer.forward_k', 'k_norm 和 RoPE 之后的 indexer K。', 1, 1),
    node('kcache', 'cache', 'kv cache', 'k_li', IDX, 'AscendSFAIndexer.write_cache', 'DeviceOperator.scatter_cache 按 slot 写入 Indexer 自己的 k_cache。npu_lightning_indexer 读的是这份 cache，不是刚算出的 k_li。', 1, 2),
    node('li', 'op', 'npu_lightning_indexer', '[T, 2048]', DEV, 'DeviceOperator.indexer_select_post_process', 'torch_npu.npu_lightning_indexer，一次调用。sparse_count = 2048，sparse_mode = 3。', 0, 2),
    node('topk', 'tensor', 'topk_indices', '[T, 2048]', DEV, 'DeviceOperator.indexer_select_post_process', '写入 topk_indices_buffer，从侧面送进 sparse flash。同组里不跑 LI 的层直接复用这份 top-k。', 0, 3)
  ];
  var liEdges = [
    ['qc', 'qli'], ['wk', 'qli'], ['wk', 'kli'],
    ['qli', 'li'], ['kli', 'kcache'], ['kcache', 'li'], ['li', 'topk']
  ];

  var ffnNodes = [
    node('h', 'tensor', 'hidden_states', '[T, hidden]', W8, 'AscendW8A8DynamicLinearMethod.apply', '前 3 层后半，W8A8 dynamic。', 0, 0),
    node('wgu', 'weight', 'gate_up_proj', '[hidden → 2 × intermediate]', W8, 'AscendW8A8DynamicLinearMethod.apply', 'int8 权重，加载后转置。', 1, 1),
    node('gu', 'op', 'npu_quant_matmul', '[T, 2 × intermediate]', W8, 'AscendW8A8DynamicLinearMethod.apply', '先 npu_dynamic_quant，再量化矩阵乘。', 0, 1),
    node('swiglu', 'op', 'npu_swiglu', '[T, intermediate]', ACT, 'AscendSiluAndMul.forward', 'torch_npu.npu_swiglu。', 0, 2),
    node('wd', 'weight', 'down_proj', '[intermediate → hidden]', W8, 'AscendW8A8DynamicLinearMethod.apply', '', 1, 3),
    node('down', 'op', 'npu_quant_matmul', '[T, hidden]', W8, 'AscendW8A8DynamicLinearMethod.apply', '', 0, 3),
    node('out', 'tensor', 'hidden_states', '[T, hidden]', W8, 'AscendW8A8DynamicLinearMethod.apply', '这一层的第一个返回值，MLP 的输出。还没和 residual 相加。', 0, 4),
    node('res', 'tensor', 'residual', '[T, hidden]', PATCH, '_patched_forward', '第 1 层进来时 residual 是空的，把 Embedding 的 hidden_states 抄成第一份。之后每一层收到的都是上一层交回来的这份和。本层 MLP 还没加进去。', 1, 4)
  ];
  var ffnEdges = [
    ['h', 'gu'], ['wgu', 'gu'], ['gu', 'swiglu'], ['swiglu', 'down'], ['wd', 'down'], ['down', 'out']
  ];

  var moeNodes = [
    node('h', 'tensor', 'hidden_states', '[T, hidden]', ROUTER, 'AscendFusedMoERouter._compute_routing', '第 4 层起的后半段。', 0, 0),
    node('wg', 'weight', 'gate.weight', '[hidden → num_experts]', ROUTER, 'AscendFusedMoERouter._compute_routing', '', 1, 0),
    node('topk', 'op', 'moe_gating_top_k', 'topk_ids, topk_weights', DEV, 'torch.ops._C_ascend.moe_gating_top_k', 'A2/A3 走这个算子。A5 的同名入口是 torch_npu.npu_moe_gating_top_k。', 0, 1),
    node('ids', 'tensor', 'topk_ids', '[T, top_k]', ROUTER, 'AscendFusedMoERouter._compute_routing', '选中的专家号。送进 dispatch_ffn_combine：dispatch 按它派发，combine 也按它把专家输出收回 token 序。', 0, 2),
    node('wts', 'tensor', 'topk_weights', '[T, top_k]', ROUTER, 'AscendFusedMoERouter._compute_routing', '选中专家的权重。送进 dispatch_ffn_combine，combine 时按它把专家输出加回 token。', 1, 2),
    node('w1', 'weight', 'expert w1', '[hidden → 2 × moe_intermediate]', EXP, 'AscendUnquantizedFusedMoEMethod.apply_gmm1', 'w13_weight，含 scale。', 1, 3),
    node('gmm1', 'op', 'npu_grouped_matmul', '[n, 2 × moe_intermediate]', EXP, 'AscendUnquantizedFusedMoEMethod.apply_gmm1', '按 topk 派到专家后的第一段 GEMM。', 0, 3),
    node('up', 'tensor', 'gate_up', '[n, 2 × moe_intermediate]', EXP, 'AscendUnquantizedFusedMoEMethod.apply_gmm1', '', 0, 4),
    node('swiglu', 'op', 'npu_swiglu', '[n, moe_intermediate]', MMLP, 'apply_moe_mlp', 'torch_npu.npu_swiglu。', 0, 5),
    node('act', 'tensor', 'expert_act', '[n, moe_intermediate]', MMLP, 'apply_moe_mlp', '', 0, 6),
    node('w2', 'weight', 'expert w2', '[moe_intermediate → hidden]', EXP, 'AscendUnquantizedFusedMoEMethod.apply_gmm2', '', 1, 7),
    node('gmm2', 'op', 'npu_grouped_matmul', '[n, hidden]', EXP, 'AscendUnquantizedFusedMoEMethod.apply_gmm2', '', 0, 7),
    node('fuse', 'fusion', 'dispatch_ffn_combine', '[T, hidden]', COMM, 'MoECommMethod.fused_experts', '一次调用里做完 dispatch、gmm1、npu_swiglu、gmm2、combine。use_mega_moe 时改走 mega_moe。点开查看内部。', 0, 8),
    node('out', 'tensor', 'hidden_states', '[T, hidden]', COMM, 'MoECommMethod.fused_experts', '这一层的第一个返回值，MLP 的输出。还没和 residual 相加。', 0, 9),
    node('res', 'tensor', 'residual', '[T, hidden]', PATCH, '_patched_forward', '第 1 层进来时 residual 是空的，把 Embedding 的 hidden_states 抄成第一份。之后每一层收到的都是上一层交回来的这份和。本层 MLP 还没加进去。', 1, 9)
  ];
  var moeEdges = [
    ['h', 'topk'], ['wg', 'topk'], ['topk', 'ids'], ['topk', 'wts'],
    ['ids', 'gmm1'], ['h', 'gmm1'], ['w1', 'gmm1'],
    ['gmm1', 'up'], ['up', 'swiglu'], ['swiglu', 'act'],
    ['act', 'gmm2'], ['w2', 'gmm2'], ['gmm2', 'fuse'], ['ids', 'fuse'], ['wts', 'fuse'], ['fuse', 'out']
  ];

  var INSIDE = '这一步收在外面的融合核里，未融合时单独是这个算子。';
  var prologInner = {
    nodes: [
      node('h', 'tensor', 'hidden_states', '[T, hidden]', SFA, 'npu_mla_prolog_v3', '', 1, 0),
      node('wdq', 'weight', 'weight_dq', '[hidden → q_lora_rank]', SFA, 'AscendSparseFlashAttention._process_weights_for_fused_prolog_v3', 'fused_qkv_a_proj 的 q 段，NZ。对应 Linear q_a_proj。', 0, 1),
      node('qdown', 'op', 'npu_quant_matmul', '[T, q_lora_rank]', SFA, 'torch_npu.npu_quant_matmul', INSIDE + '吃 weight_dq。', 1, 1),
      node('kvdown', 'op', 'npu_quant_matmul', '[T, kv_lora_rank + qk_rope_head_dim]', SFA, 'torch_npu.npu_quant_matmul', INSIDE + '吃 weight_dkv_kr。', 2, 1),
      node('wdkv', 'weight', 'weight_dkv_kr', '[hidden → kv_lora_rank + qk_rope_head_dim]', SFA, 'AscendSparseFlashAttention._process_weights_for_fused_prolog_v3', 'fused_qkv_a_proj 的 kv 段，NZ。对应 Linear kv_a_proj。', 3, 1),
      node('qlora', 'tensor', 'q_lora', '[T, q_lora_rank]', SFA, 'npu_mla_prolog_v3', '', 1, 2),
      node('kvpack', 'tensor', 'kv_lora, k_rope', '[T, kv_lora_rank + qk_rope_head_dim]', SFA, 'npu_mla_prolog_v3', '', 2, 2),
      node('qrms', 'op', 'npu_rms_norm', '[T, q_lora_rank]', LN, 'torch_npu.npu_rms_norm', INSIDE + 'gamma 是 rmsnorm_gamma_cq，模块名 q_a_layernorm。', 1, 3),
      node('kvcache', 'op', 'npu_kv_rmsnorm_rope_cache', '[T, kv_lora_rank + qk_rope_head_dim]', SFA, 'torch_npu.npu_kv_rmsnorm_rope_cache', INSIDE + '未融合路径是 exec_kv 这一次调用：nope 段 rmsnorm、k 的 RoPE，然后按 slot 写入下面的 kv cache。cache_mode = PA。', 2, 3),
      node('kstore', 'cache', 'kv cache', 'k_nope, k_pe', SFA, 'torch_npu.npu_kv_rmsnorm_rope_cache', '写入分页 KV cache。k_nope 进 kv_cache[0]，k_pe 进 kv_cache[1]。sparse flash 按 topk 从这里读。', 2, 4),
      node('qc', 'tensor', 'q_c', '[T, q_lora_rank]', SFA, 'npu_mla_prolog_v3', 'query_norm 打开时分给 Lightning Indexer。', 1, 4),
      node('wuq', 'weight', 'weight_uq_qr', '[q_lora_rank → local_heads × qk_head_dim]', SFA, 'AscendSparseFlashAttention._process_weights_for_fused_prolog_v3', 'q_proj 的权重，NZ。乘完再拆成 q_nope 和 q_rope。', 0, 5),
      node('qup', 'op', 'npu_quant_matmul', '[T, local_heads, qk_head_dim]', SFA, 'torch_npu.npu_quant_matmul', INSIDE + '吃 weight_uq_qr。', 1, 5),
      node('qnope', 'tensor', 'q_nope', '[T, local_heads, qk_nope_head_dim]', SFA, 'npu_mla_prolog_v3', '', 0, 6),
      node('wuk', 'weight', 'weight_uk', '[qk_nope_head_dim → kv_lora_rank]', SFA, 'AscendSparseFlashAttention._process_weights_for_fused_prolog_v3', 'W_UK_T。把 q_nope 从 qk_nope_head_dim 投到 kv_lora_rank。', 1, 6),
      node('qrope', 'tensor', 'q_rope', '[T, local_heads, qk_rope_head_dim]', SFA, 'npu_mla_prolog_v3', '', 2, 6),
      node('uk', 'op', 'npu_transpose_batchmatmul', '[T, local_heads, kv_lora_rank]', SFA, 'torch_npu.npu_transpose_batchmatmul', INSIDE + '吃 weight_uk。', 0, 7),
      node('qroper', 'op', 'npu_interleave_rope', '[T, local_heads, qk_rope_head_dim]', SFA, 'torch_npu.npu_interleave_rope', INSIDE + '未融合路径是 rope_single。', 2, 7),
      node('ql', 'tensor', 'ql_nope', '[T, local_heads, kv_lora_rank]', SFA, 'npu_mla_prolog_v3', '', 0, 8),
      node('qpe', 'tensor', 'q_pe', '[T, local_heads, qk_rope_head_dim]', SFA, 'npu_mla_prolog_v3', '', 2, 8)
    ],
    edges: [
      ['h', 'qdown'], ['h', 'kvdown'], ['wdq', 'qdown'], ['wdkv', 'kvdown'],
      ['qdown', 'qlora'], ['qlora', 'qrms'], ['qrms', 'qc'], ['qc', 'qup'], ['wuq', 'qup'],
      ['qup', 'qnope'], ['qup', 'qrope'], ['qnope', 'uk'], ['wuk', 'uk'], ['uk', 'ql'],
      ['qrope', 'qroper'], ['qroper', 'qpe'],
      ['kvdown', 'kvpack'], ['kvpack', 'kvcache'], ['kvcache', 'kstore']
    ]
  };
  var moeInner = {
    nodes: [
      node('h', 'tensor', 'hidden_states', '[T, hidden]', COMM, 'MoECommMethod.fused_experts', '', 0, 0),
      node('ids', 'tensor', 'topk_ids', '[T, top_k]', COMM, 'MoECommMethod.fused_experts', '和外层是同一张。dispatch 和 combine 都吃它，未融合时参数名是 expert_ids。', 1, 0),
      node('disp', 'op', 'npu_moe_distribute_dispatch_v2', '[T, hidden]', DISP, 'torch_npu.npu_moe_distribute_dispatch_v2', INSIDE + '按 topk_ids 把 token 派到专家。', 0, 1),
      node('gmm1', 'op', 'npu_grouped_matmul', '[n, 2 × moe_intermediate]', EXP, 'torch_npu.npu_grouped_matmul', INSIDE + '权重 weight1，含 scale1、bias1。', 0, 2),
      node('up', 'tensor', 'gate_up', '[n, 2 × moe_intermediate]', COMM, 'dispatch_ffn_combine', '', 0, 3),
      node('swiglu', 'op', 'npu_swiglu', '[n, moe_intermediate]', MMLP, 'torch_npu.npu_swiglu', INSIDE + 'swiglu_limit 来自 moe config。', 0, 4),
      node('act', 'tensor', 'expert_act', '[n, moe_intermediate]', COMM, 'dispatch_ffn_combine', '', 0, 5),
      node('gmm2', 'op', 'npu_grouped_matmul', '[n, hidden]', EXP, 'torch_npu.npu_grouped_matmul', INSIDE + '权重 weight2，含 scale2、bias2。', 0, 6),
      node('wts', 'tensor', 'topk_weights', '[T, top_k]', COMM, 'MoECommMethod.fused_experts', '和外层是同一张。未融合时 combine 的参数名是 expert_scales。', 1, 7),
      node('comb', 'op', 'npu_moe_distribute_combine_v2', '[T, hidden]', DISP, 'torch_npu.npu_moe_distribute_combine_v2', INSIDE + '按 topk_ids 收回 token 序，再按 topk_weights 加权。', 0, 7),
      node('out', 'tensor', 'hidden_states', '[T, hidden]', COMM, 'MoECommMethod.fused_experts', '', 0, 8)
    ],
    edges: [
      ['h', 'disp'], ['ids', 'disp', 'down', '', 70], ['ids', 'comb', 'skirt', 'right'],
      ['disp', 'gmm1'], ['gmm1', 'up'], ['up', 'swiglu'], ['swiglu', 'act'],
      ['act', 'gmm2'], ['gmm2', 'comb'], ['wts', 'comb'], ['comb', 'out']
    ]
  };

  function attachInner(list, id, inner) {
    for (var i = 0; i < list.length; i++) if (list[i].id === id) list[i].inner = inner;
  }
  attachInner(sfaNodes, 'prolog', prologInner);
  attachInner(dsaNodes, 'prolog', prologInner);
  attachInner(moeNodes, 'fuse', moeInner);

  function pushLayers(layers, n, attn, mlp, title) {
    for (var i = 0; i < n; i++) layers.push({ attn: attn, mlp: mlp, title: title });
  }

  var layers = [];
  pushLayers(layers, 3, 'dsa', 'ffn', 'DSA + FFN');
  for (var c = 0; c < 18; c++) {
    pushLayers(layers, 3, 'sfa', 'moe', 'SFA + MoE');
    pushLayers(layers, 1, 'dsa', 'moe', 'DSA + MoE');
  }
  pushLayers(layers, 3, 'sfa', 'moe', 'SFA + MoE');

  var graph = {
    source: '算子顺序来自 /root/vllm-ascend 的 AscendGlmMoeDsaForCausalLM forward。版本线 0.30。',
    shapeTerms: [
      { key: 'T', text: '这一步的 token 数。Prefill 是本步序列长度，decode 通常每个请求是 1。' },
      { key: 'hidden', text: 'hidden_size，GLM5.2 / 5.3 是 6144。' },
      { key: 'local_heads', text: '本卡的 query 头数。模型 num_attention_heads = 64，张量并行后再切开。' },
      { key: 'kv_lora_rank', text: 'MLA 压缩后的 KV 宽度，配置值 512。' },
      { key: 'q_lora_rank', text: 'Q 的低秩宽度，配置值 2048。' },
      { key: 'qk_rope_head_dim', text: '每个头里做 RoPE 的那一段，配置值 64。' },
      { key: 'qk_nope_head_dim', text: '每个头里不做 RoPE 的那一段，配置值 192。' },
      { key: 'qk_head_dim', text: 'qk_nope_head_dim 加 qk_rope_head_dim，配置值 256。' },
      { key: 'v_head_dim', text: 'V 每个头的宽度，配置值 256。' },
      { key: 'intermediate', text: '前 3 层稠密 FFN 的中间宽度，intermediate_size = 12288。' },
      { key: 'moe_intermediate', text: '专家 FFN 的中间宽度，moe_intermediate_size = 2048。' },
      { key: 'top_k', text: '每个 token 选中的专家数，num_experts_per_tok = 8。' },
      { key: 'num_experts', text: '路由专家总数，n_routed_experts = 256。' },
      { key: 'vocab', text: '词表大小，vocab_size = 154880。' },
      { key: 'n', text: '按专家派发之后的行数。一个 token 会复制到它选中的每个专家上，所以通常大于 T。' },
      { key: '2048', text: 'index_topk。Lightning Indexer 为每个 token 选出的历史位置个数。' },
      { key: '128', text: 'index_head_dim。Indexer 每个头的宽度，q_li 和 k_li 都是这个宽度。' },
      { key: '32', text: 'index_n_heads。Indexer 的 query 头数。wk 里的 128 + 32 是 k_li 的宽度再拼上 indexer weights。' },
      { key: '1', text: 'Indexer 的 K 只有 1 个头。' },
      { key: '2', text: 'gate 和 up 拼在同一张量里，所以这一维是两倍中间宽度。' }
    ],
    bookends: {
      head: [{ id: 'embed', label: 'Embedding' }],
      tail: [
        { id: 'fnorm', label: 'Final Norm' },
        { id: 'lmhead', label: 'LM Head' }
      ]
    },
    sections: [
      {
        title: 'SFA + FFN',
        from: 0,
        to: 2,
        note: '3 层同构，都会跑 LI',
        attn: 'sfa',
        li: 'all',
        mlp: 'ffn'
      },
      {
        title: 'SFA + MoE',
        from: 3,
        to: 77,
        note: '75 层同构，每四层只有一层跑 LI',
        attn: 'sfa',
        li: 'some',
        mlp: 'moe'
      }
    ],
    layers: layers,
    modules: {
      sfa: {
        label: 'SFA',
        title: 'Sparse Flash Attention',
        summary: '没有本层 Indexer 权重，复用共享 top-k，再做 sparse flash。',
        nodes: sfaNodes,
        edges: sfaEdges
      },
      li: {
        label: 'LI',
        title: 'Lightning Indexer',
        summary: '外挂在 SFA 旁边。q_c 产出 q_li 直接进 top-k 核；k_li 先写入 Indexer 的 kv cache，核再从 cache 读。',
        nodes: liNodes,
        edges: liEdges
      },
      dsa: {
        label: 'DSA',
        title: 'Lightning Indexer + Sparse Flash Attention',
        summary: '本层建 Indexer，算出 top-k，再做同一条 sparse flash。',
        nodes: dsaNodes,
        edges: dsaEdges
      },
      ffn: {
        label: 'FFN',
        title: 'QuantMatmul FFN',
        summary: '前 3 层的稠密 FFN，W8A8 dynamic 的 npu_quant_matmul。',
        nodes: ffnNodes,
        edges: ffnEdges
      },
      moe: {
        label: 'MoE',
        title: 'GatingTopK + DispatchFFNCombine',
        summary: 'router 选出专家后，dispatch_ffn_combine 一次做完专家 FFN。',
        nodes: moeNodes,
        edges: moeEdges
      },
      resid: {
        label: 'Residual',
        title: 'Residual',
        summary: '每层两次残差 norm。量化描述里带 norm.bias 时，每次归一化后面再单独加一次 bias，然后才进 Attention 或 MLP。',
        nodes: [
          node('hprev', 'tensor', 'hidden_states', '[T, hidden]', PATCH, '_patched_forward', '上一层 MLP 的输出。第 1 层这里是 Embedding 的输出。', 0, 0),
          node('rprev', 'tensor', 'residual', '[T, hidden]', PATCH, '_patched_forward', '上一层交回的 residual。第 1 层进来时是空的，层内把它抄成 Embedding 的 hidden_states。', 1, 0),
          node('ninw', 'weight', 'input_layernorm', '[hidden → hidden]', LN, 'AscendRMSNorm', '注意力前 RMSNorm 的 gamma，按元素乘，宽度不变。', 2, 1),
          node('nin', 'op', 'npu_add_rms_norm_bias', '[T, hidden]', LN, 'AscendRMSNorm.forward_oot', '层入口。L1 没有 residual，这一次是 npu_rms_norm，profiling 里是 RmsNorm。L2 起把上一层 MLP 输出加进 residual，profiling 里是 AddRmsNormBias。加完的和继续当 residual。归一化后的 hidden 再加 bias。', 1, 1),
          node('ninb', 'weight', 'input_layernorm.bias', '[hidden → hidden]', LN, 'AscendRMSNorm', '量化描述里带 norm.bias 时才有。加在入口 RMSNorm 之后，宽度不变。', 2, 2),
          node('ninadd', 'op', 'Add', '[T, hidden]', LN, 'AscendRMSNorm.forward_oot', '入口 RMSNorm 之后的 bias。有 residual 时它是 npu_add_rms_norm_bias 的 bias 参数，profiling 里紧跟 AddRmsNorm 单独出现；L1 是 npu_rms_norm 之后的 x.add_(bias)。没有这份 bias 就没有这一步。加完送进 Attention。', 1, 2),
          node('npostw', 'weight', 'post_attention_layernorm', '[hidden → hidden]', LN, 'AscendRMSNorm', '注意力后 RMSNorm 的 gamma，按元素乘，宽度不变。', 2, 3),
          node('npost', 'op', 'npu_add_rms_norm_bias', '[T, hidden]', LN, 'AscendRMSNorm.forward_oot', '注意力输出加进 residual，再 RMSNorm。profiling 里这一下是 FFN/MoE 半层的起点 AddRmsNormBias。residual 绕过后面的 Add 和 MLP，交到层尾。', 1, 3),
          node('npostb', 'weight', 'post_attention_layernorm.bias', '[hidden → hidden]', LN, 'AscendRMSNorm', '量化描述里带 norm.bias 时才有。加在注意力后 RMSNorm 之后，宽度不变。', 2, 4),
          node('npostadd', 'op', 'Add', '[T, hidden]', LN, 'AscendRMSNorm.forward_oot', '注意力后 RMSNorm 的 bias，profiling 里是 AddRmsNorm 后面单独的 Add。加在送进 FFN 或 MoE 的 hidden 上，不加进 residual。', 1, 4)
        ],
        edges: [
          ['hprev', 'nin'], ['rprev', 'nin'], ['ninw', 'nin'],
          ['nin', 'ninadd'], ['ninb', 'ninadd'],
          ['nin', 'npost'], ['npostw', 'npost'],
          ['npost', 'npostadd'], ['npostb', 'npostadd']
        ]
      },
      embed: {
        label: 'Embedding',
        title: 'Embedding',
        summary: '前处理：Index 取出 token id，词表切分时做掩码，GatherV2 查表。',
        nodes: [
          node('idx', 'op', 'Index', '[T]', RUN, 'torch.index_select', '前处理。从 batch 的 token 表里取出本步 id。设备核 aclnnIndex，在查表之前。', 0, 0),
          node('ids', 'tensor', 'input_ids', '[T]', PATCH, '_patched_forward', '本步 token id。', 0, 1),
          node('ge', 'op', 'GreaterEqual', '[T]', VEMB, 'AscendVocabParallelEmbedding._mask_input_for_vocab_range', '词表切分时的范围掩码。input >= 本卡词表起点。单卡整表不做这一步。', 0, 2),
          node('lt', 'op', 'Less', '[T]', VEMB, 'AscendVocabParallelEmbedding._mask_input_for_vocab_range', 'input < 本卡词表终点。', 0, 3),
          node('land', 'op', 'LogicalAnd', '[T]', VEMB, 'AscendVocabParallelEmbedding._mask_input_for_vocab_range', '两端比较合成 vocab_mask。', 0, 4),
          node('sub', 'op', 'Sub', '[T]', VEMB, 'AscendVocabParallelEmbedding._mask_input_for_vocab_range', '把 id 减去本卡词表起点。', 0, 5),
          node('mul', 'op', 'Mul', '[T]', VEMB, 'AscendVocabParallelEmbedding._mask_input_for_vocab_range', '掩码乘上偏移后的 id，范围外变成 0。', 0, 6),
          node('ew', 'weight', 'embed_tokens', '[vocab → hidden]', VEMB, 'AscendVocabParallelEmbedding', '词表权重，按 vocab 维切到各卡。', 1, 7),
          node('emb', 'op', 'GatherV2', '[T, hidden]', VEMB, 'UnquantizedEmbeddingMethod.embedding', '查表。调用是 F.embedding，设备核是 GatherV2（aclnnEmbedding）。', 0, 7),
          node('eh', 'tensor', 'hidden_states', '[T, hidden]', VEMB, 'AscendVocabParallelEmbedding.forward', '查表结果，送进第 1 层的 input_layernorm。', 0, 8)
        ],
        edges: [
          ['idx', 'ids'], ['ids', 'ge'], ['ge', 'lt'], ['lt', 'land'], ['land', 'sub'], ['sub', 'mul'],
          ['mul', 'emb'], ['ew', 'emb'], ['emb', 'eh']
        ]
      },
      fnorm: {
        label: 'Final Norm',
        title: 'Final Norm',
        summary: '两个输入都是 L78 的返回值。左边是 MLP 输出，中间是层里带出的残差，加法在这个核里完成。',
        nodes: [
          node('nh', 'tensor', 'L78 hidden_states', '[T, hidden]', PATCH, '_patched_forward', '最后一层 layer() 的第一个返回值，是这一层 MLP 的输出。这一支还没加回残差。', 0, 0),
          node('nr', 'tensor', 'L78 residual', '[T, hidden]', PATCH, '_patched_forward', '最后一层 layer() 的第二个返回值。从第 1 层起每层都把残差带出来，MLP 这一支要到这里才加回去。', 1, 0),
          node('ng', 'weight', 'norm', '[hidden → hidden]', LN, 'AscendRMSNorm', 'model.norm 的 gamma，按元素乘，宽度不变。', 2, 0),
          node('nn', 'op', 'npu_add_rms_norm_bias', '[T, hidden]', LN, 'AscendRMSNorm.forward_oot', 'self.norm(hidden_states, residual) 走到这里，调用 torch.ops._C_ascend.npu_add_rms_norm_bias。设备核是 AddRmsNormBias。', 1, 1),
          node('nb', 'weight', 'norm.bias', '[hidden → hidden]', LN, 'AscendRMSNorm', '量化描述里带 norm.bias 时才有。加在最终 RMSNorm 之后，宽度不变。', 2, 2),
          node('nadd', 'op', 'Add', '[T, hidden]', LN, 'AscendRMSNorm.forward_oot', '最终 RMSNorm 的 bias。profiling 里是 AddRmsNorm 后面单独的 Add。没有这份 bias 就没有这一步。', 1, 2),
          node('no', 'tensor', 'hidden_states', '[T, hidden]', PATCH, '_patched_forward', '加完残差、RMSNorm 和 bias，送给 LM head。', 1, 3)
        ],
        edges: [
          ['nh', 'nn'], ['nr', 'nn'], ['ng', 'nn'], ['nn', 'nadd'], ['nb', 'nadd'], ['nadd', 'no']
        ]
      },
      lmhead: {
        label: 'LM Head',
        title: 'LM Head',
        summary: '最后一个 PP rank 把隐状态投到词表，greedy 采样再做一次 ArgMax。',
        nodes: [
          node('lh', 'tensor', 'hidden_states', '[T, hidden]', VEMB, 'AscendLogitsProcessor._apply_head', 'final norm 的输出。', 0, 0),
          node('lw', 'weight', 'lm_head', '[hidden → vocab]', VEMB, 'ParallelLMHead', '词表方向切分的输出权重。', 1, 0),
          node('lg', 'op', 'F.linear', '[T, vocab]', VEMB, 'AscendLogitsProcessor._apply_head', '默认 quant_method 是 UnquantizedEmbeddingMethod，apply 就是 NPU 上的 F.linear。lm_head 被量化时改走 npu_quant_matmul。', 0, 1),
          node('lo', 'tensor', 'logits', '[T, vocab]', VEMB, 'AscendLogitsProcessor._get_logits', '词表 logit。', 0, 2),
          node('am', 'op', 'ArgMaxV2', '[T]', SAMP, 'AscendSampler.greedy_sample', '后处理。greedy 采样是 logits.argmax。profiling 里设备核是 ArgMaxV2，主模型在它这里结束。这份 GLM 样本是 PP 前 20 层，ArgMax 在最后一张卡。', 0, 3),
          node('tok', 'tensor', 'next_token', '[T]', SAMP, 'AscendSampler.greedy_sample', '采样得到的 token id。', 0, 4)
        ],
        edges: [
          ['lh', 'lg'], ['lw', 'lg'], ['lg', 'lo'], ['lo', 'am'], ['am', 'tok']
        ]
      }
    }
  };

  graph.layout = function (sec, api) {
    var mods = this.modules;
    var attnKey = sec.attn;
    var attn = mods[attnKey];
    var mlp = mods[sec.mlp];
    var li = sec.li ? mods.li : null;
    var resid = mods.resid;
    var W = 150;
    var H = 62;
    var CX = 280;

    function rec(mod, id) {
      if (!mod) return null;
      for (var i = 0; i < mod.nodes.length; i++) {
        if (mod.nodes[i].id === id) return mod.nodes[i];
      }
      return null;
    }
    function cx(center, w) {
      return center - w / 2;
    }
    var add = api.add;
    var link = api.link;

    var y = 8;
    add('h-prev', 'tensor', rec(resid, 'hprev'), 'resid', cx(CX - 120, W), y, W, H);
    add('r-prev', 'tensor', rec(resid, 'rprev'), 'resid', cx(CX + 120, W), y, W, H);
    link('h-prev', 'n-in');
    link('r-prev', 'n-in');
    y += 108;
    add('n-in', 'op', rec(resid, 'nin'), 'resid', cx(CX, 250), y, 250, H);
    add('n-in-w', 'weight', rec(resid, 'ninw'), 'resid', cx(CX + 250, W), y, W, H);
    link('n-in-w', 'n-in');
    link('n-in', 'n-in-add');
    y += 108;
    add('n-in-add', 'op', rec(resid, 'ninadd'), 'resid', cx(CX, 180), y, 180, H);
    add('n-in-b', 'weight', rec(resid, 'ninb'), 'resid', cx(CX + 250, W), y, W, H);
    link('n-in-b', 'n-in-add', 'left');
    link('n-in-add', 'a-h');
    y += 132;
    add('a-h', 'tensor', rec(attn, 'h'), attnKey, cx(CX - 120, W), y, W, H);
    add('a-w', 'weight', rec(attn, 'w_mla'), attnKey, cx(CX + 120, W), y, W, H);
    link('a-h', 'a-prolog');
    link('a-w', 'a-prolog');
    y += 108;
    add('a-prolog', 'fusion', rec(attn, 'prolog'), attnKey, cx(CX, 210), y, 210, H);
    if (li) {
      add('a-qc', 'tensor', rec(li, 'qc'), 'li', 700, y, W, H);
      add('a-wk', 'weight', rec(li, 'wk'), 'li', 860, y, W, H);
      link('a-prolog', 'a-qc', 'right');
      link('a-qc', 'a-qli');
      link('a-wk', 'a-kli');
    }
    y += 108;
    add('a-ql', 'tensor', rec(attn, 'ql'), attnKey, 36, y, W, H);
    add('a-qpe', 'tensor', rec(attn, 'qpe'), attnKey, 198, y, W, H);
    add('a-kv', 'cache', rec(attn, 'kv'), attnKey, 360, y, W, H);
    link('a-prolog', 'a-ql', 'down', '', -80);
    link('a-prolog', 'a-qpe', 'down', '', -7);
    link('a-prolog', 'a-kv', 'down', '', 80);
    link('a-ql', 'a-sfa', 'down', 'src');
    link('a-qpe', 'a-sfa', 'down', 'src');
    link('a-kv', 'a-sfa', 'down', 'src');
    if (li) {
      add('a-qli', 'tensor', rec(li, 'qli'), 'li', 700, y, W, H);
      add('a-kli', 'tensor', rec(li, 'kli'), 'li', 860, y, W, H);
      link('a-qli', 'a-li', 'down', 'src');
      link('a-kli', 'a-kcache', 'down', 'src');
      y += 108;
      add('a-kcache', 'cache', rec(li, 'kcache'), 'li', 860, y, W, H);
      link('a-kcache', 'a-li', 'down', 'src');
      y += 108;
      add('a-li', rec(li, 'li').kind, rec(li, 'li'), 'li', cx(840, 220), y, 220, H);
      link('a-li', 'a-topk');
    }
    y += 108;
    add('a-sfa', 'op', rec(attn, 'sfa'), attnKey, 36, y, 474, H);
    add('a-topk', 'tensor', li ? rec(li, 'topk') : rec(attn, 'topk'), li ? 'li' : attnKey, li ? cx(840, W) : 700, y, W, H);
    link('a-topk', 'a-sfa', 'left');
    link('a-sfa', 'a-ao');
    y += 108;
    add('a-ao', 'tensor', rec(attn, 'ao'), attnKey, cx(CX - 120, W), y, W, H);
    add('a-wo', 'weight', rec(attn, 'wo'), attnKey, cx(CX + 120, W), y, W, H);
    link('a-ao', 'a-vup');
    link('a-wo', 'a-vup');
    y += 108;
    add('a-vup', 'op', rec(attn, 'vup'), attnKey, cx(CX, 230), y, 230, H);
    link('a-vup', 'a-vu');
    y += 108;
    add('a-vu', 'tensor', rec(attn, 'vu'), attnKey, cx(CX - 120, W), y, W, H);
    add('a-ow', 'weight', rec(attn, 'ow'), attnKey, cx(CX + 120, W), y, W, H);
    link('a-vu', 'a-o');
    link('a-ow', 'a-o');
    y += 108;
    add('a-o', 'op', rec(attn, 'o'), attnKey, cx(CX, 220), y, 220, H);
    link('a-o', 'n-post');
    y += 108;
    add('n-post', 'op', rec(resid, 'npost'), 'resid', cx(CX, 250), y, 250, H);
    add('n-post-w', 'weight', rec(resid, 'npostw'), 'resid', cx(CX + 250, W), y, W, H);
    link('n-post-w', 'n-post');
    link('n-post', 'n-post-add');
    y += 108;
    add('n-post-add', 'op', rec(resid, 'npostadd'), 'resid', cx(CX, 180), y, 180, H);
    add('n-post-b', 'weight', rec(resid, 'npostb'), 'resid', cx(CX + 250, W), y, W, H);
    link('n-post-b', 'n-post-add', 'left');
    link('n-post-add', 'm-h', 'down', 'low');
    y += 132;

    if (sec.mlp === 'moe') {
      add('m-h', 'tensor', rec(mlp, 'h'), sec.mlp, cx(CX - 120, W), y, W, H);
      add('m-wg', 'weight', rec(mlp, 'wg'), sec.mlp, cx(CX + 120, W), y, W, H);
      link('m-h', 'm-gate');
      link('m-wg', 'm-gate');
      y += 108;
      add('m-gate', 'op', rec(mlp, 'topk'), sec.mlp, cx(CX, 210), y, 210, H);
      link('m-gate', 'm-ids');
      link('m-gate', 'm-wts');
      y += 108;
      add('m-ids', 'tensor', rec(mlp, 'ids'), sec.mlp, cx(CX - 120, W), y, W, H);
      add('m-wts', 'tensor', rec(mlp, 'wts'), sec.mlp, cx(CX + 120, W), y, W, H);
      link('m-ids', 'm-gmm1', 'skirt', 'card');
      link('m-ids', 'm-fuse', 'skirt', 'out');
      link('m-wts', 'm-fuse', 'skirt', 'right');
      y += 108;
      add('m-h2', 'tensor', rec(mlp, 'h'), sec.mlp, cx(CX - 120, W), y, W, H);
      add('m-w1', 'weight', rec(mlp, 'w1'), sec.mlp, cx(CX + 120, W), y, W, H);
      link('m-h2', 'm-gmm1');
      link('m-w1', 'm-gmm1');
      y += 108;
      add('m-gmm1', 'op', rec(mlp, 'gmm1'), sec.mlp, cx(CX, 210), y, 210, H);
      link('m-gmm1', 'm-up');
      y += 108;
      add('m-up', 'tensor', rec(mlp, 'up'), sec.mlp, cx(CX, W), y, W, H);
      link('m-up', 'm-swiglu');
      y += 108;
      add('m-swiglu', 'op', rec(mlp, 'swiglu'), sec.mlp, cx(CX, 180), y, 180, H);
      link('m-swiglu', 'm-act');
      y += 108;
      add('m-act', 'tensor', rec(mlp, 'act'), sec.mlp, cx(CX - 120, W), y, W, H);
      add('m-w2', 'weight', rec(mlp, 'w2'), sec.mlp, cx(CX + 120, W), y, W, H);
      link('m-act', 'm-gmm2');
      link('m-w2', 'm-gmm2');
      y += 108;
      add('m-gmm2', 'op', rec(mlp, 'gmm2'), sec.mlp, cx(CX, 210), y, 210, H);
      link('m-gmm2', 'm-fuse');
      y += 108;
      add('m-fuse', 'fusion', rec(mlp, 'fuse'), sec.mlp, 70, y, 420, H);
      link('m-fuse', 'm-out');
    } else {
      add('m-h', 'tensor', rec(mlp, 'h'), sec.mlp, cx(CX - 120, W), y, W, H);
      add('m-wgu', 'weight', rec(mlp, 'wgu'), sec.mlp, cx(CX + 120, W), y, W, H);
      link('m-h', 'm-gu');
      link('m-wgu', 'm-gu');
      y += 108;
      add('m-gu', 'op', rec(mlp, 'gu'), sec.mlp, cx(CX, 220), y, 220, H);
      link('m-gu', 'm-swiglu');
      y += 108;
      add('m-swiglu', 'op', rec(mlp, 'swiglu'), sec.mlp, cx(CX - 120, W), y, W, H);
      add('m-wd', 'weight', rec(mlp, 'wd'), sec.mlp, cx(CX + 120, W), y, W, H);
      link('m-swiglu', 'm-down');
      link('m-wd', 'm-down');
      y += 108;
      add('m-down', 'op', rec(mlp, 'down'), sec.mlp, cx(CX, 220), y, 220, H);
      link('m-down', 'm-out');
    }
    y += 108;
    add('m-out', 'tensor', rec(mlp, 'out'), sec.mlp, cx(CX, W), y, W, H);
    add('m-res', 'tensor', rec(mlp, 'res'), sec.mlp, 36, y, W, H);
    y += H + 28;

    var liMember = { 'a-qc': 1, 'a-wk': 1, 'a-qli': 1, 'a-kli': 1, 'a-kcache': 1, 'a-li': 1, 'a-topk': 1 };
    var attnIds = [];
    var liIds = [];
    var mlpIds = [];
    api.scene.nodes.forEach(function (n) {
      if (liMember[n.id]) liIds.push(n.id);
      else if (n.id.indexOf('a-') === 0) attnIds.push(n.id);
      if (n.id.indexOf('m-') === 0 && n.id !== 'm-out' && n.id !== 'm-res') mlpIds.push(n.id);
    });
    api.frame(attnIds, 'Attention');
    if (li) api.frame(liIds, sec.li === 'some' ? 'Lightning Indexer · 仅 LI 层' : 'Lightning Indexer');
    api.frame(mlpIds, mlp && mlp.label === 'MoE' ? 'MoE' : 'FFN');
    api.residual('n-post', 'm-res', 'top');
    api.scene.height = y;
    return api.scene;
  };

  var models = root.PAE_VLLM_MODELS || (root.PAE_VLLM_MODELS = []);
  models.push({
    id: 'glm5',
    label: 'GLM5.2 / GLM5.3',
    versions: [{ id: '0.30', graph: 'dsa' }],
    graphs: { dsa: graph }
  });
})(typeof window !== 'undefined' ? window : globalThis);

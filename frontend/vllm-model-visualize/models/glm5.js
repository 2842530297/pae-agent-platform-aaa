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
  var ROUTER = 'vllm_ascend/ops/fused_moe/router/fused_topk_router.py';
  var COMM = 'vllm_ascend/ops/fused_moe/moe_comm_method.py';
  var EXP = 'vllm_ascend/ops/fused_moe/routed_experts.py';
  var MMLP = 'vllm_ascend/ops/fused_moe/moe_mlp.py';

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
    node('h', 'tensor', 'hidden_states', '[T, hidden]', SFA, 'AscendSparseFlashAttention.forward', 'T 是这一步的 token 数。', 0, 0),
    node('w_mla', 'weight', 'MLA weights', 'weight_dq, weight_uq_qr, weight_uk, weight_dkv_kr', SFA, 'AscendSparseFlashAttention._sfa_preprocess_prolog_v3', '外加 q/kv RMSNorm gamma。', 1, 0),
    node('prolog', 'fusion', 'npu_mla_prolog_v3', 'ql_nope, q_pe, kv cache', SFA, 'AscendSparseFlashAttention._sfa_preprocess_prolog_v3', '同时把 k_nope、k_pe 写入 paged cache。W8A8 时先 npu_dynamic_quant。本层没有 Indexer。', 0, 1),
    node('ql', 'tensor', 'ql_nope', '[T, local_heads, kv_lora_rank]', SFA, 'AscendSparseFlashAttention._sfa_preprocess_prolog_v3', '', 0, 2),
    node('qpe', 'tensor', 'q_pe', '[T, local_heads, qk_rope_head_dim]', SFA, 'AscendSparseFlashAttention._sfa_preprocess_prolog_v3', '', 1, 2),
    node('kv', 'tensor', 'k_nope, k_pe', 'paged cache', SFA, 'AscendSparseFlashAttention._sfa_preprocess_prolog_v3', 'prolog 写入的 KV，sparse flash 再按 topk 读回来。', 2, 2),
    node('topk', 'tensor', 'topk_indices', '[T, 2048]', PATCH, '_should_skip_indexer_init', '本层 indexer_types 为 shared，不建 Indexer，复用前面跑过 LI 的层写入的 top-k。', 3, 2),
    node('sfa', 'op', 'npu_sparse_flash_attention', '[T, local_heads, kv_lora_rank]', DEV, 'DeviceOperator.execute_sparse_flash_attention_process', '吃 ql_nope、q_pe、kv cache 和 topk。sparse_block_size = 1，sparse_mode = 3。', 0, 3),
    node('ao', 'tensor', 'attn_out', '[T, local_heads, kv_lora_rank]', SFA, 'AscendSparseFlashAttention._execute_sparse_flash_attention_process', '', 0, 4),
    node('wo', 'weight', 'W_UV / o_proj', '[kv_lora_rank → v_head_dim]', SFA, 'AscendSparseFlashAttention._v_up_proj', '', 1, 4),
    node('vup', 'op', 'npu_transpose_batchmatmul', '[T, local_heads × v_head_dim]', SFA, 'AscendSparseFlashAttention._v_up_proj', '用 W_UV 把 V 从 kv_lora_rank 升到 v_head_dim。', 0, 5),
    node('o', 'op', 'o_proj', '[T, hidden]', SFA, 'AscendSparseFlashAttention._finalize_o_proj', '', 0, 6),
    node('out', 'tensor', 'hidden_states', '[T, hidden]', SFA, 'AscendSparseFlashAttention.forward', '', 0, 7)
  ];
  var sfaEdges = [
    ['h', 'prolog'], ['w_mla', 'prolog'],
    ['prolog', 'ql'], ['prolog', 'qpe'], ['prolog', 'kv'],
    ['ql', 'sfa'], ['qpe', 'sfa'], ['kv', 'sfa'], ['topk', 'sfa'],
    ['sfa', 'ao'], ['ao', 'vup'], ['wo', 'vup'], ['vup', 'o'], ['o', 'out']
  ];

  var dsaNodes = [
    node('h', 'tensor', 'hidden_states', '[T, hidden]', SFA, 'AscendSparseFlashAttention.forward', '', 0, 0),
    node('w_mla', 'weight', 'MLA weights', 'weight_dq, weight_uq_qr, weight_uk, weight_dkv_kr', SFA, 'AscendSparseFlashAttention._sfa_preprocess_prolog_v3', '', 1, 0),
    node('prolog', 'fusion', 'npu_mla_prolog_v3', 'ql_nope, q_pe, q_c, kv cache', SFA, 'AscendSparseFlashAttention._sfa_preprocess_prolog_v3', 'query_norm 打开，q_c 分给旁边的 Lightning Indexer。KV 同时写入 cache。', 0, 1),
    node('ql', 'tensor', 'ql_nope', '[T, local_heads, kv_lora_rank]', SFA, 'AscendSparseFlashAttention._sfa_preprocess_prolog_v3', '', 0, 2),
    node('qpe', 'tensor', 'q_pe', '[T, local_heads, qk_rope_head_dim]', SFA, 'AscendSparseFlashAttention._sfa_preprocess_prolog_v3', '', 1, 2),
    node('kv', 'tensor', 'k_nope, k_pe', 'paged cache', SFA, 'AscendSparseFlashAttention._sfa_preprocess_prolog_v3', '', 2, 2),
    node('qc', 'tensor', 'q_c', '[T, q_lora_rank]', SFA, 'AscendSparseFlashAttention._sfa_preprocess_prolog_v3', '只供给外挂的 Indexer，不进 sparse flash。', 3, 1),
    node('wk', 'weight', 'wk / wq_b', 'head_dim 128', IDX, 'AscendSFAIndexer.forward_k', 'wk_weights_proj 产出 k_li 和 indexer weights；wq_b 把 q_c 投成 q_li。', 4, 1),
    node('qli', 'tensor', 'q_li', '[T, 64, 128]', IDX, 'AscendSFAIndexer.forward', 'wq_b，量化时走 npu_quant_matmul，再 RoPE。index_n_heads = 64。', 3, 2),
    node('kli', 'tensor', 'k_li', '[T, 1, 128]', IDX, 'AscendSFAIndexer.forward_k', 'k_norm 之后写入 Indexer cache，topk 核读的是这份 cache。', 4, 2),
    node('li', 'fusion', 'npu_lightning_indexer', '[T, 2048]', DEV, 'DeviceOperator.indexer_select_post_process', 'torch_npu.npu_lightning_indexer，sparse_count = 2048，sparse_mode = 3。glm_moe_dsa 才走这条。', 3, 3),
    node('topk', 'tensor', 'topk_indices', '[T, 2048]', DEV, 'DeviceOperator.indexer_select_post_process', '写进 topk_indices_buffer，后面 shared SFA 层直接复用。', 3, 4),
    node('sfa', 'op', 'npu_sparse_flash_attention', '[T, local_heads, kv_lora_rank]', DEV, 'DeviceOperator.execute_sparse_flash_attention_process', '与 SFA 层同一个 sparse flash，topk 从旁边的 Indexer 汇入。', 0, 4),
    node('ao', 'tensor', 'attn_out', '[T, local_heads, kv_lora_rank]', SFA, 'AscendSparseFlashAttention._execute_sparse_flash_attention_process', '', 0, 5),
    node('wo', 'weight', 'W_UV / o_proj', '[kv_lora_rank → v_head_dim]', SFA, 'AscendSparseFlashAttention._v_up_proj', '', 1, 5),
    node('vup', 'op', 'npu_transpose_batchmatmul', '[T, local_heads × v_head_dim]', SFA, 'AscendSparseFlashAttention._v_up_proj', '', 0, 6),
    node('o', 'op', 'o_proj', '[T, hidden]', SFA, 'AscendSparseFlashAttention._finalize_o_proj', '', 0, 7),
    node('out', 'tensor', 'hidden_states', '[T, hidden]', SFA, 'AscendSparseFlashAttention.forward', '', 0, 8)
  ];
  var dsaEdges = [
    ['h', 'prolog'], ['w_mla', 'prolog'],
    ['prolog', 'ql'], ['prolog', 'qpe'], ['prolog', 'kv'], ['prolog', 'qc'],
    ['qc', 'qli'], ['wk', 'qli'], ['wk', 'kli'],
    ['qli', 'li'], ['kli', 'li'], ['li', 'topk'],
    ['ql', 'sfa'], ['qpe', 'sfa'], ['kv', 'sfa'], ['topk', 'sfa'],
    ['sfa', 'ao'], ['ao', 'vup'], ['wo', 'vup'], ['vup', 'o'], ['o', 'out']
  ];

  var ffnNodes = [
    node('h', 'tensor', 'hidden_states', '[T, hidden]', W8, 'AscendW8A8DynamicLinearMethod.apply', '前 3 层后半，W8A8 dynamic。', 0, 0),
    node('wgu', 'weight', 'gate_up_proj', '[hidden → 2 × intermediate]', W8, 'AscendW8A8DynamicLinearMethod.apply', 'int8 权重，加载后转置。', 1, 1),
    node('gu', 'op', 'npu_quant_matmul', '[T, 2 × intermediate]', W8, 'AscendW8A8DynamicLinearMethod.apply', '先 npu_dynamic_quant，再量化矩阵乘。', 0, 1),
    node('swiglu', 'op', 'npu_swiglu', '[T, intermediate]', ACT, 'AscendSiluAndMul.forward', 'torch_npu.npu_swiglu。', 0, 2),
    node('wd', 'weight', 'down_proj', '[intermediate → hidden]', W8, 'AscendW8A8DynamicLinearMethod.apply', '', 1, 3),
    node('down', 'op', 'npu_quant_matmul', '[T, hidden]', W8, 'AscendW8A8DynamicLinearMethod.apply', '', 0, 3),
    node('out', 'tensor', 'hidden_states', '[T, hidden]', W8, 'AscendW8A8DynamicLinearMethod.apply', '', 0, 4)
  ];
  var ffnEdges = [
    ['h', 'gu'], ['wgu', 'gu'], ['gu', 'swiglu'], ['swiglu', 'down'], ['wd', 'down'], ['down', 'out']
  ];

  var moeNodes = [
    node('h', 'tensor', 'hidden_states', '[T, hidden]', ROUTER, 'AscendFusedMoERouter._compute_routing', '第 4 层起的后半段。', 0, 0),
    node('wg', 'weight', 'gate.weight', '[hidden → num_experts]', ROUTER, 'AscendFusedMoERouter._compute_routing', '', 1, 0),
    node('topk', 'op', 'moe_gating_top_k', 'topk_ids, topk_weights', ROUTER, 'AscendFusedMoERouter._compute_routing', 'DeviceOperator.moe_gating_top_k。', 0, 1),
    node('ids', 'tensor', 'topk_ids', '[T, top_k]', ROUTER, 'AscendFusedMoERouter._compute_routing', '', 0, 2),
    node('wts', 'tensor', 'topk_weights', '[T, top_k]', ROUTER, 'AscendFusedMoERouter._compute_routing', '', 1, 2),
    node('w1', 'weight', 'expert w1', '[hidden → 2 × moe_intermediate]', EXP, 'AscendUnquantizedFusedMoEMethod.apply_gmm1', 'w13_weight，含 scale。', 1, 3),
    node('gmm1', 'op', 'npu_grouped_matmul', '[n, 2 × moe_intermediate]', EXP, 'AscendUnquantizedFusedMoEMethod.apply_gmm1', '按 topk 派到专家后的第一段 GEMM。', 0, 3),
    node('up', 'tensor', 'gate_up', '[n, 2 × moe_intermediate]', EXP, 'AscendUnquantizedFusedMoEMethod.apply_gmm1', '', 0, 4),
    node('swiglu', 'op', 'npu_swiglu', '[n, moe_intermediate]', MMLP, 'apply_moe_mlp', 'torch_npu.npu_swiglu。', 0, 5),
    node('act', 'tensor', 'expert_act', '[n, moe_intermediate]', MMLP, 'apply_moe_mlp', '', 0, 6),
    node('w2', 'weight', 'expert w2', '[moe_intermediate → hidden]', EXP, 'AscendUnquantizedFusedMoEMethod.apply_gmm2', '', 1, 7),
    node('gmm2', 'op', 'npu_grouped_matmul', '[n, hidden]', EXP, 'AscendUnquantizedFusedMoEMethod.apply_gmm2', '', 0, 7),
    node('fuse', 'fusion', 'dispatch_ffn_combine', '[T, hidden]', COMM, 'MoECommMethod.fused_experts', 'MC2 融合把上面的 gmm1 → npu_swiglu → gmm2 收成这一个算子，并带上 dispatch / combine。use_mega_moe 时改走 mega_moe。', 0, 8),
    node('out', 'tensor', 'hidden_states', '[T, hidden]', COMM, 'MoECommMethod.fused_experts', '', 0, 9)
  ];
  var moeEdges = [
    ['h', 'topk'], ['wg', 'topk'], ['topk', 'ids'], ['topk', 'wts'],
    ['ids', 'gmm1'], ['h', 'gmm1'], ['w1', 'gmm1'],
    ['gmm1', 'up'], ['up', 'swiglu'], ['swiglu', 'act'],
    ['act', 'gmm2'], ['w2', 'gmm2'], ['gmm2', 'fuse'], ['fuse', 'out']
  ];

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
    bookends: {
      head: [{ id: 'embed', label: 'Embedding' }],
      tail: [
        { id: 'norm', label: 'Final Norm' },
        { id: 'lm', label: 'LM Head' }
      ]
    },
    sections: [
      {
        title: 'SFA + FFN',
        from: 0,
        to: 2,
        note: '3 层同构，都会跑 LI',
        attn: 'sfa',
        mlp: 'ffn'
      },
      {
        title: 'SFA + MoE',
        from: 3,
        to: 77,
        note: '75 层同构，每四层只有一层跑 LI',
        attn: 'sfa',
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
      }
    }
  };

  var models = root.PAE_VLLM_MODELS || (root.PAE_VLLM_MODELS = []);
  models.push({
    id: 'glm5',
    label: 'GLM5.2 / GLM5.3',
    versions: [{ id: '0.30', graph: 'dsa' }],
    graphs: { dsa: graph }
  });
})(typeof window !== 'undefined' ? window : globalThis);

'use strict';

var assert = require('assert');
var fs = require('fs');
var path = require('path');
var vm = require('vm');

var root = path.join(__dirname, '../../frontend/vllm-model-visualize');
function loadModel(rel) {
  var code = fs.readFileSync(path.join(root, rel), 'utf8');
  var sandbox = { window: {}, console: console };
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  return sandbox.window.PAE_VLLM_MODELS;
}

var models = loadModel('models/glm52.js');
assert.strictEqual(models.length, 1, 'GLM5.2 / 5.3 单独一个文件');
var glm = models[0];
assert.strictEqual(glm.id, 'glm5');
assert.strictEqual(glm.label, 'GLM5.2 / GLM5.3');
assert.strictEqual(glm.versions.length, 1);
assert.strictEqual(glm.versions[0].id, '0.30');
assert.strictEqual(glm.versions[0].graph, 'dsa');
var graph = glm.graphs.dsa;
assert.ok(graph, '版本指向 dsa 图');
assert.strictEqual(graph.layers.length, 78);

function expect(i, attn, mlp) {
  assert.strictEqual(graph.layers[i].attn, attn, 'L' + i + ' attn');
  assert.strictEqual(graph.layers[i].mlp, mlp, 'L' + i + ' mlp');
}
expect(0, 'dsa', 'ffn');
expect(2, 'dsa', 'ffn');
expect(3, 'sfa', 'moe');
expect(5, 'sfa', 'moe');
expect(6, 'dsa', 'moe');
expect(74, 'dsa', 'moe');
expect(75, 'sfa', 'moe');
expect(77, 'sfa', 'moe');

var seen = {};
graph.sections.forEach(function (sec) {
  for (var i = sec.from; i <= sec.to; i++) {
    assert.ok(!seen[i], '层重复 ' + i);
    seen[i] = true;
  }
});
assert.strictEqual(Object.keys(seen).length, 78);
assert.strictEqual(graph.sections.length, 2);
assert.strictEqual(graph.sections[0].from, 0);
assert.strictEqual(graph.sections[0].to, 2);
assert.strictEqual(graph.sections[0].li, 'all');
assert.strictEqual(graph.sections[1].from, 3);
assert.strictEqual(graph.sections[1].to, 77);
assert.strictEqual(graph.sections[1].li, 'some');
assert.ok(!graph.sections[1].cycle, '后 75 层不逐层展开');

['sfa', 'dsa', 'li', 'ffn', 'moe', 'embed', 'fnorm', 'lmhead', 'resid'].forEach(function (id) {
  var mod = graph.modules[id];
  assert.ok(mod && mod.nodes.length > 0, id);
  var ids = {};
  mod.nodes.forEach(function (n) {
    assert.ok(n.file && n.symbol && n.shape, id + ' ' + n.id + ' 缺 file/symbol/shape');
    assert.ok(n.kind === 'tensor' || n.kind === 'weight' || n.kind === 'op' || n.kind === 'fusion' || n.kind === 'cache', n.kind);
    ids[n.id] = true;
  });
  mod.edges.forEach(function (e) {
    assert.ok(ids[e[0]] && ids[e[1]], id + ' 边 ' + e.join('->'));
  });
});

function has(mod, field, text) {
  return graph.modules[mod].nodes.some(function (n) {
    return String(n[field] || '').indexOf(text) >= 0 || String(n.name || '').indexOf(text) >= 0;
  });
}
assert.ok(has('sfa', 'symbol', '_should_skip_indexer_init'), 'SFA 标出共享 Indexer');
assert.ok(has('li', 'name', 'npu_quant_lightning_indexer'), 'LI 含 quant lightning indexer');
assert.strictEqual(nodeBy('li', 'qrope').name, 'rope_forward_triton_siso');
sameNames(nodeBy('li', 'qrope').profile, ['_triton_rope_siso']);
sameNames(nodeBy('li', 'krope').profile, ['_triton_rope_siso']);
assert.strictEqual(nodeBy('li', 'wkk').name, 'F.linear');
assert.ok(hasProf(nodeBy('li', 'wkk').profile, 'aclnnMatmul_MatMulCommon_MatMulV2'));
assert.ok(hasProf(nodeBy('li', 'wkk').profile, 'aclnnMatmul_MatMulV3Common_MatMulV3'));
assert.ok(hasProf(nodeBy('li', 'wkw').profile, 'aclnnMm_MatMulV3Common_MatMulV3'));
assert.strictEqual(nodeBy('li', 'knorm').name, 'F.layer_norm');
assert.ok(hasProf(nodeBy('li', 'knorm').profile, 'LayerNormV3'));
assert.ok(hasProf(nodeBy('li', 'knorm').profile, 'LayerNormV4'));
assert.strictEqual(nodeBy('li', 'qquant').name, 'npu_dynamic_quant');
assert.ok(Array.isArray(nodeBy('li', 'qquant').profile));
assert.ok(hasProf(nodeBy('li', 'qquant').profile, 'AscendQuantV2'));
assert.ok(hasProf(nodeBy('li', 'qquant').profile, 'DynamicQuantV2_DynamicQuantV2'));
assert.ok(hasProf(nodeBy('li', 'qquant').profile, 'DynamicMxQuant'));
assert.strictEqual(nodeBy('li', 'kquant').profile, nodeBy('li', 'qquant').profile);
assert.strictEqual(nodeBy('li', 'qmm').name, 'npu_quant_matmul');
assert.ok(hasProf(nodeBy('li', 'qmm').profile, 'aclnnQuantMatmulWeightNz_QuantBatchMatmulV3_QuantBatchMatmulV3'));
assert.ok(hasProf(nodeBy('li', 'qmm').profile, 'aclnnQuantMatmulV5_QuantBatchMatmulV3_QuantBatchMatmulV3'));
assert.strictEqual(nodeBy('moe', 'glinear').name, 'F.linear');
assert.strictEqual(nodeBy('moe', 'glinear').profile[0], 'aclnnMatmul_MatMulCommon_MatMulV2');
assert.ok(hasProf(nodeBy('moe', 'glinear').profile, 'aclnnMm_MatMulV3Common_MatMulV3'));
assert.strictEqual(nodeBy('embed', 'lnot').name, 'LogicalNot');
sameNames(nodeBy('embed', 'lnot').profile, ['aclnnBitwiseNot_LogicalNotAiCore_LogicalNot']);
assert.strictEqual(nodeBy('embed', 'mfill').name, 'MaskedFill');
sameNames(nodeBy('embed', 'mfill').profile, ['aclnnInplaceMaskedFillScalar_MaskedFillAiCore_MaskedFill']);
assert.strictEqual(nodeBy('dsa', 'cat').name, 'torch.cat');
assert.strictEqual(nodeBy('dsa', 'cat').shape, '[T, 656]');
sameNames(nodeBy('dsa', 'cat').profile, ['aclnnCat_ConcatD_ConcatD']);
assert.strictEqual(nodeBy('dsa', 'rcache').name, 'scatter_cache');
assert.ok(hasProf(nodeBy('dsa', 'rcache').profile, 'ReshapeAndCacheNdKernel'));
assert.ok(hasProf(nodeBy('dsa', 'rcache').profile, 'ScatterPaCache'));
assert.strictEqual(nodeBy('dsa', 'qtr').name, 'transpose');
sameNames(nodeBy('dsa', 'qtr').profile, ['aclnnContiguous_TransposeAiCore_Transpose']);
sameNames(nodeBy('sfa', 'qtr').profile, ['aclnnContiguous_TransposeAiCore_Transpose']);
assert.ok(has('li', 'name', 'q_li'), 'LI 含 q_li');
assert.ok(has('li', 'name', 'k_li'), 'LI 含 k_li');
assert.ok(has('dsa', 'name', 'npu_quant_lightning_indexer'), 'DSA 含 quant lightning indexer');
assert.ok(has('dsa', 'name', 'npu_kv_quant_sparse_flash_attention'), 'DSA 含 kv quant sparse flash');
assert.ok(has('moe', 'name', 'fused_experts'), 'MoE 含 fused_experts');
assert.ok(has('ffn', 'name', 'npu_quant_matmul'), 'FFN 含 quant matmul');
assert.ok(has('ffn', 'name', 'npu_swiglu'), 'FFN 含 swiglu');
assert.ok(has('embed', 'name', 'GatherV2'), 'Embedding 含 GatherV2');
sameNames(nodeBy('embed', 'emb').profile, ['aclnnEmbedding_EmbeddingAiCore_Embedding', 'aclnnEmbedding_GatherV2AiCore_GatherV2']);
assert.ok(has('embed', 'name', 'GreaterEqual'), '前处理含词表掩码');
assert.ok(!has('embed', 'name', 'reduceScatter'), 'Embedding 先不画通信算子');
assert.ok(has('fnorm', 'name', 'npu_add_rms_norm_bias'), 'Final Norm 含 add rmsnorm');
assert.ok(has('lmhead', 'name', 'F.linear'), 'LM Head 含 linear');
assert.ok(has('lmhead', 'name', 'ArgMaxV2'), '后处理含 ArgMax');
assert.ok(has('embed', 'name', 'Index'), '前处理含 Index');

function hasProf(profile, part) {
  var names = Array.isArray(profile) ? profile : [profile];
  return names.some(function (name) { return String(name).indexOf(part) >= 0; });
}
function sameNames(actual, expected) {
  assert.ok(Array.isArray(actual));
  assert.strictEqual(actual.length, expected.length);
  for (var i = 0; i < expected.length; i++) assert.strictEqual(actual[i], expected[i]);
}
function nodeBy(mod, id) {
  var found = null;
  function walk(nodes) {
    nodes.forEach(function (n) {
      if (n.id === id) found = n;
      if (n.inner) walk(n.inner.nodes);
    });
  }
  walk(graph.modules[mod].nodes);
  return found;
}
var sfaOp = nodeBy('dsa', 'sfa');
assert.strictEqual(sfaOp.name, 'npu_kv_quant_sparse_flash_attention');
sameNames(sfaOp.profile, ['SparseFlashAttention', 'KvQuantSparseFlashAttention']);
assert.strictEqual(sfaOp.shape, '[T, local_heads, kv_lora_rank]');
var vup = nodeBy('dsa', 'vup');
assert.strictEqual(vup.name, 'npu_transpose_batchmatmul');
assert.ok(hasProf(vup.profile, 'batch_matmul_transpose'));
assert.ok(hasProf(vup.profile, 'aclnnTransposeBatchMatMul_TransposeBatchMatMul_TransposeBatchMatMul'));
assert.strictEqual(vup.shape, '[T, local_heads, v_head_dim]');
var uk = nodeBy('dsa', 'uk');
assert.strictEqual(uk.name, 'npu_transpose_batchmatmul');
assert.ok(hasProf(uk.profile, 'aclnnBatchMatMul_BatchMatMulNd_BatchMatMulV2'));
assert.ok(hasProf(uk.profile, 'aclnnTransposeBatchMatMul_TransposeBatchMatMul_TransposeBatchMatMul'));
assert.strictEqual(nodeBy('dsa', 'prolog').name, 'npu_mla_prolog_v3');
sameNames(nodeBy('dsa', 'prolog').profile, ['MlaPrologV3']);
sameNames(nodeBy('sfa', 'prolog').profile, ['MlaPrologV3']);
assert.strictEqual(nodeBy('dsa', 'oq').name, 'npu_dynamic_mx_quant');
assert.ok(hasProf(nodeBy('sfa', 'oq').profile, 'AscendQuantV2'));
assert.ok(hasProf(nodeBy('sfa', 'oq').profile, 'DynamicMxQuant'));
assert.ok(hasProf(nodeBy('sfa', 'o').profile, 'aclnnQuantMatmulWeightNz_QuantBatchMatmulV3_QuantBatchMatmulV3'));
assert.ok(hasProf(nodeBy('sfa', 'o').profile, 'aclnnQuantMatmulV5_QuantBatchMatmulV3_QuantBatchMatmulV3'));
assert.strictEqual(nodeBy('ffn', 'gudq').name, 'npu_dynamic_mx_quant');
assert.ok(hasProf(nodeBy('ffn', 'downdq').profile, 'aclnnDynamicQuantV2_DynamicQuant_DynamicQuant'));
assert.ok(hasProf(nodeBy('ffn', 'downdq').profile, 'DynamicMxQuant'));
assert.strictEqual(nodeBy('ffn', 'swiglu').shape, '[T, 1536]');
assert.strictEqual(nodeBy('moe', 'sadd').name, 'torch._foreach_add');
assert.ok(hasProf(nodeBy('moe', 'sadd').profile, 'aclnnAdd_AddAiCore_Add'));
assert.ok(hasProf(nodeBy('moe', 'sadd').profile, 'ForeachAddList'));
assert.ok(hasProf(nodeBy('moe', 'shq').profile, 'DynamicMxQuant'));
assert.ok(hasProf(nodeBy('moe', 'shsw').profile, 'SwiGlu'));
assert.ok(hasProf(nodeBy('moe', 'shsw').profile, 'SwigluGroupQuant'));
assert.strictEqual(nodeBy('moe', 'shsw').shape, '[T, 256]');
assert.strictEqual(nodeBy('moe', 'gmm1').shape, '[n, moe_intermediate]');
assert.strictEqual(nodeBy('li', 'li').shape, '[T, 1, 2048]');
assert.strictEqual(nodeBy('dsa', 'qkv').name, 'npu_quant_matmul');
assert.strictEqual(nodeBy('dsa', 'qdown'), null);
assert.ok(graph.remark.indexOf('Slice') >= 0 && graph.remark.indexOf('AsStrided') >= 0, '形状变换写在备注里');
['Slice', 'Cast', 'Fill', 'AsStrided'].forEach(function (name) {
  Object.keys(graph.modules).forEach(function (id) {
    eachNode(graph.modules[id], function (n) {
      assert.notStrictEqual(n.name, name, '不单列形状变换 ' + name);
    });
  });
});
assert.strictEqual(nodeBy('moe', 'fuse').name, 'fused_experts');
var moeLayers = nodeBy('moe', 'fuse').inner.nodes.filter(function (n) {
  return n.kind === 'op' || n.kind === 'fusion';
});
assert.strictEqual(moeLayers.length, 4, 'fused_experts 里的算子');
assert.strictEqual(moeLayers[0].name, 'npu_moe_distribute_dispatch_v2');
assert.strictEqual(moeLayers[1].name, 'npu_grouped_matmul_swiglu_quant');
assert.strictEqual(moeLayers[2].name, 'npu_grouped_matmul');
assert.strictEqual(moeLayers[3].name, 'npu_moe_distribute_combine_v2');
var permOps = moeLayers[0].inner.nodes.filter(function (n) { return n.kind === 'op'; });
assert.strictEqual(permOps.length, 2, 'A5 permute 是 V2 再 V3');
assert.strictEqual(permOps[0].name, 'npu_moe_token_permute');
assert.strictEqual(permOps[1].name, 'npu_moe_init_routing_v3');
sameNames(permOps[0].profile, ['aclnnMoeTokenPermute_MoeInitRoutingV2_MoeInitRoutingV2']);
sameNames(permOps[1].profile, ['aclnnMoeInitRoutingV3_MoeInitRoutingV3_MoeInitRoutingV3']);
assert.strictEqual(moeLayers[3].inner.nodes.filter(function (n) { return n.kind === 'op'; })[0].name, 'npu_moe_token_unpermute');
assert.ok(!graph.modules.moe.nodes.some(function (n) { return n.id === 'gmm1'; }), '专家 GEMM 在 apply_moe_mlp 里面');
sameNames(nodeBy('moe', 'fuse').profile, ['DispatchFFNCombine']);
sameNames(moeLayers[0].profile, ['MoeDistributeDispatchV3', 'MoeDistributeDispatchV2', 'MoeDistributeDispatchV2Mc2AicpuKernel']);
sameNames(moeLayers[3].profile, ['MoeDistributeCombineV3', 'MoeDistributeCombineV2', 'MoeDistributeCombineV2Mc2AicpuKernel']);
sameNames(nodeBy('moe', 'gmm1').profile, [
  'aclnnGroupedMatmulSwigluQuantWeightNzV2_GroupedMatmulSwigluQuantV2_GroupedMatmulSwigluQuantV2',
  'aclnnGroupedMatmulSwigluQuantWeightNZ_GroupedMatmulSwigluQuant_GroupedMatmulSwigluQuant'
]);
sameNames(nodeBy('moe', 'gmm2').profile, ['aclnnGroupedMatmulWeightNz_GroupedMatmul_GroupedMatmul']);
sameNames(moeLayers[3].inner.nodes.filter(function (n) { return n.kind === 'op'; })[0].profile, [
  'aclnnMoeTokenUnpermute_MoeFinalizeRoutingV2_MoeFinalizeRoutingV2',
  'MoeTokenUnpermute'
]);
assert.strictEqual(nodeBy('lmhead', 'am').name, 'ArgMaxV2');
sameNames(nodeBy('lmhead', 'am').profile, ['aclnnArgMax_ArgMaxV2AiCore_ArgMaxV2']);
assert.strictEqual(nodeBy('resid', 'nin').name, 'npu_add_rms_norm_bias');
sameNames(nodeBy('resid', 'nin').profile, ['RmsNorm', 'AddRmsNormBias']);
assert.ok(fs.readFileSync(path.join(root, 'visualize.js'), 'utf8').indexOf('Profiling算子名称') >= 0);
assert.ok(fs.readFileSync(path.join(root, 'visualize.js'), 'utf8').indexOf('class="profiles"') >= 0);
assert.ok(fs.readFileSync(path.join(root, 'visualize.css'), 'utf8').indexOf('.side .profiles li') >= 0);

function eachNode(mod, visit) {
  function walk(nodes) {
    nodes.forEach(function (n) {
      visit(n);
      if (n.inner) walk(n.inner.nodes);
    });
  }
  walk(mod.nodes);
}
function shapeLines(text, w) {
  var max = Math.max(8, Math.floor((w - 20) / 5.8));
  var rest = text || '';
  var lines = [];
  while (rest.length > max) {
    var cut = rest.lastIndexOf(',', max);
    if (cut < 4) cut = rest.lastIndexOf(' ', max);
    if (cut < 4) cut = max;
    var take = rest.charAt(cut) === ',' ? cut + 1 : cut;
    lines.push(rest.slice(0, take).trim());
    rest = rest.slice(take).trim();
  }
  if (rest) lines.push(rest);
  return lines;
}
var layerWeight = {
  ninw: 1, ninb: 1, npostw: 1, npostb: 1, w_mla: 1, wo: 1, ow: 1, wk: 1,
  wg: 1, w1: 1, w2: 1, wgu: 1, wd: 1
};
Object.keys(graph.modules).forEach(function (id) {
  eachNode(graph.modules[id], function (n) {
    if (n.kind !== 'weight') return;
    assert.ok(n.shape.indexOf('→') >= 0, id + ' ' + n.name + ' 权重形状要用 →');
    var width = layerWeight[n.id] ? 150 : 230;
    assert.ok(shapeLines(n.shape, width).length <= 2, id + ' ' + n.name + ' 形状要在卡片上两行内写完');
  });
});
assert.ok(has('resid', 'name', 'npu_add_rms_norm_bias'), '层内含残差 norm');
assert.strictEqual(graph.modules.resid.nodes.filter(function (n) { return n.name === 'Add'; }).length, 0, 'bias 在 AddRmsNormBias 内部，不另画 Add');
assert.ok(!has('fnorm', 'name', 'Add'), 'Final Norm 的 bias 不另画 Add');
assert.ok(has('resid', 'name', 'input_layernorm.bias'), '入口 norm 仍保留 bias 权重');
assert.ok(has('fnorm', 'name', 'norm.bias'), 'Final Norm 仍保留 bias 权重');
assert.strictEqual(graph.bookends.head[0].id, 'embed');
assert.strictEqual(graph.bookends.tail[0].id, 'fnorm');
assert.strictEqual(graph.bookends.tail[1].id, 'lmhead');

function innerOps(mod, id) {
  var node = graph.modules[mod].nodes.filter(function (n) { return n.id === id; })[0];
  assert.ok(node && node.kind === 'fusion' && node.inner, mod + ' ' + id + ' 可点开');
  function checkPack(pack, label, minOps) {
    var ids = {};
    var ops = 0;
    pack.nodes.forEach(function (n) {
      assert.ok(n.file && n.symbol && n.shape, label + ' 内部 ' + n.id);
      ids[n.id] = true;
      if (n.kind === 'op' || n.kind === 'fusion') ops += 1;
    });
    pack.edges.forEach(function (e) {
      assert.ok(ids[e[0]] && ids[e[1]], label + ' 内部边 ' + e.join('->'));
    });
    assert.ok(ops >= minOps, label + ' 内部至少有算子');
    pack.nodes.forEach(function (n) {
      if (n.inner) checkPack(n.inner, n.id, 1);
    });
  }
  checkPack(node.inner, id, 2);
}
innerOps('sfa', 'prolog');
innerOps('dsa', 'prolog');
innerOps('moe', 'fuse');
var liNode = graph.modules.li.nodes.filter(function (n) { return n.id === 'li'; })[0];
assert.strictEqual(liNode.kind, 'op', 'lightning indexer 是单次调用');
assert.ok(!liNode.inner, '单次调用没有内部图');

assert.ok(graph.shapeTerms && graph.shapeTerms.length > 5, 'shape 符号有介绍');
function term(key) {
  return graph.shapeTerms.filter(function (t) { return t.key === key; })[0];
}
assert.ok(term('T').text.indexOf('token') >= 0, 'T 是 token 数');
assert.ok(term('128').text.indexOf('index_head_dim') >= 0, '128 是 indexer 头宽');
assert.ok(term('32').text.indexOf('index_n_heads') >= 0, '32 是 indexer 头数');
assert.ok(term('qk_rope_head_dim').text.indexOf('64') >= 0, 'RoPE 头维配置是 64');
assert.ok(!graph.modules.li.nodes.some(function (n) { return n.shape.indexOf('64') >= 0; }), 'Indexer 头数按配置是 32');
assert.strictEqual(typeof graph.layout, 'function', '层视图由模型自己排');
var modelSrc = fs.readFileSync(path.join(root, 'models/glm52.js'), 'utf8');
assert.ok(modelSrc.indexOf('mods.li') >= 0, 'GLM 层视图画出 LI 模块');
assert.ok(modelSrc.indexOf('Lightning Indexer') >= 0);
var view = fs.readFileSync(path.join(root, 'visualize.js'), 'utf8');
assert.ok(view.indexOf('.layout(') >= 0, '引擎调用模型的 layout');
assert.ok(view.indexOf('scene.frames') >= 0, '虚线框来自模型');
assert.ok(view.indexOf('Lightning Indexer') < 0, '引擎不写某个模型的模块名');
assert.ok(view.indexOf('data-back') >= 0, '融合内部可以返回');
assert.ok(view.indexOf('fusionScene') >= 0);
assert.ok(view.indexOf('data-end') >= 0, '首尾可以点开');
var html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
assert.ok(html.indexOf('models/glm52.js') >= 0);
assert.ok(html.indexOf('models/glm51.js') < 0);
assert.ok(html.indexOf('models/deepseek_v4.js') >= 0);
assert.ok(html.indexOf('models/qwen3_5_397B.js') >= 0);
assert.ok(html.indexOf('models/qwen3_8_2.4T.js') >= 0);
assert.ok(html.indexOf('models/qwen3_5_397B.js') < html.indexOf('visualize.js'));
assert.ok(html.indexOf('visualize.js') >= 0);
var app = fs.readFileSync(path.join(__dirname, '../../frontend/app.py'), 'utf8');
assert.ok(app.indexOf('"/vllm-model-visualize"') >= 0);
var shell = fs.readFileSync(path.join(__dirname, '../../frontend/shell/shell.js'), 'utf8');
assert.ok(shell.indexOf("'vllm-model-visualize'") >= 0);

console.log('通过 GLM ' + graph.layers.length + ' 层，模块 ' + Object.keys(graph.modules).join(','));

/* —— DeepSeek-V4-Flash —— */
var dsv4Models = loadModel('models/deepseek_v4.js');
assert.strictEqual(dsv4Models.length, 2);
var dsv4 = dsv4Models[0];
assert.strictEqual(dsv4.id, 'deepseek_v4_flash');
assert.strictEqual(dsv4.label, 'DeepSeek-V4-Flash');
assert.strictEqual(dsv4.versions[0].id, '0.30');
var dg = dsv4.graphs.dsa;
assert.strictEqual(dg.layers.length, 43);
assert.strictEqual(dg.layers[0].attn, 'swa');
assert.strictEqual(dg.layers[0].mlp, 'moe_hash');
assert.strictEqual(dg.layers[2].attn, 'c4');
assert.strictEqual(dg.layers[2].mlp, 'moe_hash');
assert.strictEqual(dg.layers[3].attn, 'c128');
assert.strictEqual(dg.layers[3].mlp, 'moe');
assert.strictEqual(dg.layers[40].attn, 'c4');
assert.strictEqual(dg.layers[41].attn, 'c128');
assert.strictEqual(dg.layers[42].attn, 'c4');
assert.strictEqual(dg.layers[42].mlp, 'moe');
assert.strictEqual(dg.sections.length, 4);
assert.strictEqual(dg.sections[0].from, 0);
assert.strictEqual(dg.sections[0].to, 1);
assert.strictEqual(dg.sections[0].attn, 'swa');
assert.strictEqual(dg.sections[1].from, 2);
assert.strictEqual(dg.sections[1].to, 2);
assert.strictEqual(dg.sections[1].attn, 'c4');
assert.strictEqual(dg.sections[1].mlp, 'moe_hash');
assert.strictEqual(dg.sections[1].li, 'all');
assert.strictEqual(dg.sections[2].attn, 'c128');
assert.ok(!dg.sections[2].li);
assert.ok(dg.sections[2].title.indexOf('L4+2i（i:0-19）') === 0);
assert.strictEqual(dg.sections[3].attn, 'c4');
assert.strictEqual(dg.sections[3].mlp, 'moe');
assert.strictEqual(dg.sections[3].li, 'all');
assert.ok(dg.sections[3].title.indexOf('L5+2i（i:0-19）') === 0);
['hc_pre', 'hc_post', 'swa', 'c4', 'c128', 'li', 'moe_hash', 'moe', 'resid', 'embed', 'fnorm', 'lmhead'].forEach(function (id) {
  var mod = dg.modules[id];
  assert.ok(mod && mod.nodes.length > 0, 'DSV4 ' + id);
  var ids = {};
  mod.nodes.forEach(function (n) {
    assert.ok(n.file && n.symbol && n.shape != null, 'DSV4 ' + id + ' ' + n.id);
    ids[n.id] = true;
  });
  mod.edges.forEach(function (e) {
    assert.ok(ids[e[0]] && ids[e[1]], 'DSV4 ' + id + ' 边 ' + e.join('->'));
  });
});
function dHas(mod, field, text) {
  return dg.modules[mod].nodes.some(function (n) {
    return String(n[field] || '').indexOf(text) >= 0 || String(n.name || '').indexOf(text) >= 0;
  });
}
assert.ok(dHas('hc_pre', 'name', 'npu_hc_pre_v2'), 'DSV4 mHC pre');
assert.ok(dHas('hc_post', 'name', 'npu_hc_post'), 'DSV4 mHC post');
assert.ok(dHas('li', 'name', 'npu_quant_lightning_indexer_v2'), 'DSV4 lightning indexer');
assert.ok(dHas('li', 'name', 'rotate_activation'), 'DSV4 Indexer Hadamard');
assert.ok(dHas('c4', 'name', 'npu_sparse_attn_sharedkv'), 'DSV4 SparseAttn');
assert.ok(dHas('c4', 'name', 'compressor'), 'DSV4 attn compressor');
assert.ok(dHas('c4', 'name', 'npu_transpose_batchmatmul'), 'DSV4 o_proj grouped BMM');
assert.ok(dHas('moe', 'name', 'dispatch_ffn_combine'), 'DSV4 MoE fuse');
assert.ok(dHas('moe_hash', 'name', 'moe_gating_top_k_hash'), 'DSV4 hash MoE');
assert.ok(dHas('embed', 'name', 'GatherV2'), 'DSV4 Embedding');
assert.ok(dHas('embed', 'name', 'repeat'), 'DSV4 hc expand');
assert.ok(dHas('fnorm', 'name', 'hc_head'), 'DSV4 hc_head');
assert.ok(!dHas('hc_pre', 'name', 'HcPreInvRms'), 'DSV4 不用旧 profiling 名 HcPreInvRms');
var oaNode = dg.modules.c4.nodes.filter(function (n) { return n.id === 'oa'; })[0];
assert.ok(oaNode && oaNode.shape.indexOf('[T, n_g,') >= 0, 'DSV4 oa 用分组 [T,n_g,…]');
assert.ok(!dg.dims.B_bmm, 'DSV4 不再用错误的 B_bmm=1');
assert.ok(dg.dims.state_dim && dg.dims.state_dim.indexOf('2×coff') >= 0, 'DSV4 dims 含 state_dim');
assert.ok(dg.dims.g_h && dg.dims.g_h.indexOf('4096') >= 0, 'DSV4 dims 含 g_h');
innerOps = function (mod, id) {
  var node = dg.modules[mod].nodes.filter(function (n) { return n.id === id; })[0];
  assert.ok(node && node.kind === 'fusion' && node.inner, 'DSV4 ' + mod + ' ' + id);
  var ids = {};
  var ops = 0;
  node.inner.nodes.forEach(function (n) {
    assert.ok(n.file && n.symbol && n.shape != null, id + ' 内部 ' + n.id);
    ids[n.id] = true;
    if (n.kind === 'op') ops += 1;
  });
  node.inner.edges.forEach(function (e) {
    assert.ok(ids[e[0]] && ids[e[1]], id + ' 内部边 ' + e.join('->'));
  });
  assert.ok(ops >= 2, id + ' 内部至少两个算子');
};
innerOps('hc_pre', 'pre');
innerOps('moe', 'fuse');
innerOps('li', 'cmp');
var hcInner = dg.modules.hc_pre.nodes.filter(function (n) { return n.id === 'pre'; })[0].inner;
assert.ok(hcInner.nodes.some(function (n) { return n.name === 'inv_rms'; }), 'hc_pre 内含 inv_rms');
assert.ok(hcInner.nodes.some(function (n) { return n.name === 'hc_split_sinkhorn'; }), 'hc_pre 内含 Sinkhorn');
Object.keys(dg.modules).forEach(function (id) {
  eachNode(dg.modules[id], function (n) {
    if (n.kind !== 'weight') return;
    // Linear 用 [in → out]；RMSNorm γ 等是长度维 [D]
    assert.ok(n.shape.indexOf('→') >= 0 || /^\[[^\]]+\]$/.test(n.shape), 'DSV4 ' + id + ' ' + n.name);
  });
});
assert.ok(dHas('moe', 'name', 'dispatch_ffn_combine'), 'DSV4 MoE fuse name');
var fuseNode = dg.modules.moe.nodes.filter(function (n) { return n.id === 'fuse'; })[0];
assert.ok(fuseNode && fuseNode.shape.indexOf('weight') < 0 && fuseNode.shape.indexOf('scale') < 0 && fuseNode.shape.indexOf('[E_loc, D, 2×I]') >= 0, 'DSV4 fuse schema 去掉 weight/scale 名称');
assert.ok(dg.shapeTerms && dg.shapeTerms.length > 5, 'DSV4 侧栏用 shapeTerms');
assert.ok(dg.shapeTerms.some(function (t) { return t.key === 'D' && t.text.indexOf('4096') >= 0; }), 'DSV4 shapeTerms 含 D');
assert.ok(dg.modules.resid.nodes.some(function (n) { return n.id === 'ninw' && n.shape === '[D]'; }), 'DSV4 RMSNorm γ 为 [D]');
assert.strictEqual(typeof dg.layout, 'function');
function dsvNode(g, mod, id) {
  var found = null;
  g.modules[mod].nodes.forEach(function (n) {
    if (n.id === id) found = n;
    if (n.inner) n.inner.nodes.forEach(function (inner) {
      if (inner.id === id) found = inner;
    });
  });
  return found;
}
assert.strictEqual(dsvNode(dg, 'moe', 'fuse').profile[0], 'DispatchFFNCombine');
assert.ok(hasProf(dsvNode(dg, 'moe', 'fuse').profile, 'MoeDistributeDispatchV3'));
assert.strictEqual(dsvNode(dg, 'moe', 'gmm1').profile, undefined);
assert.strictEqual(dsvNode(dg, 'moe', 'swiglu').profile, undefined);
assert.strictEqual(dsvNode(dg, 'moe', 'disp').profile, undefined);
assert.strictEqual(dsvNode(dg, 'moe', 'comb').profile, undefined);
assert.strictEqual(dsvNode(dg, 'moe', 'glinear').name, 'F.linear');
assert.strictEqual(dsvNode(dg, 'moe', 'glinear').profile[0], 'aclnnMatmul_MatMulCommon_MatMulV2');
assert.ok(hasProf(dsvNode(dg, 'moe', 'glinear').profile, 'aclnnMatmul_MatMulV3Common_MatMulV3'));
assert.ok(dsvNode(dg, 'moe', 'topk').shape.indexOf('[T, E]') === 0, 'DSV4 gating 吃 scores 不是 hidden');
assert.ok(!dg.modules.moe.nodes.some(function (n) { return n.id === 'gmm1'; }), 'DSV4 层视图不把 grouped_matmul 画在融合核外面');
sameNames(dsvNode(dg, 'moe', 'topk').profile, ['MoeGatingTopK']);
sameNames(dsvNode(dg, 'moe_hash', 'topk').profile, ['MoeGatingTopKHash']);
sameNames(dsvNode(dg, 'hc_pre', 'pre').profile, ['HcPre']);
assert.strictEqual(dsvNode(dg, 'hc_pre', 'lin').profile[0], 'aclnnMatmul_MatMulV3Common_MatMulV3');
assert.ok(hasProf(dsvNode(dg, 'hc_pre', 'lin').profile, 'aclnnMatmul_MatMulCommon_MatMulV2'));
sameNames(dsvNode(dg, 'hc_pre', 'rms').profile, ['HcPreInvRms']);
sameNames(dsvNode(dg, 'hc_pre', 'sk').profile, ['HcPreSinkhorn']);
assert.strictEqual(dsvNode(dg, 'c4', 'proj').profile[0], 'aclnnMatmul_MatMulCommon_MatMulV2');
sameNames(dsvNode(dg, 'hc_post', 'op').profile, ['HcPost']);
assert.strictEqual(dsvNode(dg, 'c4', 'sfa').profile[0], 'SparseAttnSharedkv');
assert.ok(hasProf(dsvNode(dg, 'c4', 'sfa').profile, 'MixedQuantSparseFlashMla'));
assert.ok(dsvNode(dg, 'c4', 'sfa').profile.indexOf('SparseFlashMla') < 0);
assert.strictEqual(dsvNode(dg, 'c4', 'qa').profile[0], 'aclnnQuantMatmulWeightNz_QuantBatchMatmulV3_QuantBatchMatmulV3');
assert.ok(hasProf(dsvNode(dg, 'c4', 'qa').profile, 'aclnnQuantMatmulV5_QuantBatchMatmulV3_QuantBatchMatmulV3'));
assert.strictEqual(dsvNode(dg, 'c4', 'oa').profile[0], 'aclnnTransposeBatchMatMul_TransposeBatchMatMul_TransposeBatchMatMul');
assert.ok(hasProf(dsvNode(dg, 'c4', 'oa').profile, 'aclnnTransposeQuantBatchMatMul_TransposeQuantBatchMatMul_TransposeQuantBatchMatMul'));
assert.strictEqual(dsvNode(dg, 'c4', 'qn').profile[0], 'RmsNormDynamicQuant');
assert.ok(hasProf(dsvNode(dg, 'c4', 'qn').profile, 'DynamicMxQuant'));
sameNames(dsvNode(dg, 'c4', 'qrms').profile, ['triton_rms_kernel']);
assert.strictEqual(dsvNode(dg, 'li', 'li').profile[0], 'VllmQuantLightningIndexer');
assert.ok(hasProf(dsvNode(dg, 'li', 'li').profile, 'VllmAscendQuantLightningIndexerV2'));
assert.ok(dsvNode(dg, 'li', 'li').profile.indexOf('LightningIndexer') < 0);
assert.strictEqual(dsvNode(dg, 'li', 'wts').profile[0], 'aclnnMatmul_MatMulCommon_MatMulV2');
sameNames(dsvNode(dg, 'embed', 'emb').profile, ['aclnnEmbedding_GatherV2AiCore_GatherV2']);
sameNames(dsvNode(dg, 'resid', 'nin').profile, ['RmsNorm']);
assert.ok(!hasProf(dsvNode(dg, 'resid', 'npost').profile, 'AddRmsNormBias'));
assert.strictEqual(dsvNode(dg, 'lmhead', 'lg').profile[0], 'aclnnMatmul_MatMulCommon_MatMulV2');
assert.strictEqual(dsvNode(dg, 'lmhead', 'am').profile, undefined);
assert.strictEqual(dsvNode(dg, 'embed', 'rep').profile, undefined);
assert.ok(dg.dims && dg.dims.D && dg.dims.D.indexOf('4096') >= 0, 'DSV4 dims 含 D=4096');
assert.ok(dg.dims.hc && dg.dims.hc.indexOf('4') >= 0, 'DSV4 dims 含 hc=4');
assert.ok(dg.dims.q_lora && dg.dims.q_lora.indexOf('1024') >= 0, 'DSV4 dims 含 q_lora');
assert.ok(dg.dims.topk && dg.dims.topk.indexOf('512') >= 0, 'DSV4 dims 含 topk');
assert.ok(dg.dims.hc_parts && dg.dims.hc_parts.indexOf('3') >= 0, 'DSV4 dims 含 hc_parts=3');
assert.ok(dg.dims.kd && dg.dims.kd.indexOf('1') >= 0, 'DSV4 dims 含 kd=1');
assert.ok(dg.dims.B_npu && dg.dims.B_npu.indexOf('1') >= 0, 'DSV4 dims 含 B_npu=1');
assert.ok(dg.dims.B_kv && dg.dims.B_kv.indexOf('get_dsv4_block_sizes') >= 0, 'DSV4 B_kv 写明查找表');
assert.ok(dg.dims.H_kv && dg.dims.H_kv.indexOf('num_key_value_heads') >= 0, 'DSV4 H_kv 写明 config 字段');
assert.ok(dg.dims.N_blk && dg.dims.N_blk.indexOf('KV cache') >= 0, 'DSV4 N_blk 写明分配来源');
assert.ok(!graph.dims, 'GLM5 不维护 dims');
console.log('通过 DSV4 ' + dg.layers.length + ' 层，模块 ' + Object.keys(dg.modules).join(','));

/* —— DeepSeek-V4-Pro —— 与 Flash 共用同一 graph 构造器（AscendDeepseekV4ForCausalLM），
 * 仅 dims 与 compress_ratios 层配方不同：61 层，首两层 C128、末层 C4。 */
var dsv4Pro = dsv4Models[1];
assert.strictEqual(dsv4Pro.id, 'deepseek_v4_pro');
assert.strictEqual(dsv4Pro.label, 'DeepSeek-V4-Pro');
assert.strictEqual(dsv4Pro.versions[0].id, '0.30');
var pg = dsv4Pro.graphs.dsa;
assert.strictEqual(pg.layers.length, 61);
assert.strictEqual(pg.layers[0].attn, 'c128');
assert.strictEqual(pg.layers[0].mlp, 'moe_hash');
assert.strictEqual(pg.layers[1].attn, 'c128');
assert.strictEqual(pg.layers[2].attn, 'c4');
assert.strictEqual(pg.layers[2].mlp, 'moe_hash');
assert.strictEqual(pg.layers[3].attn, 'c128');
assert.strictEqual(pg.layers[3].mlp, 'moe');
assert.strictEqual(pg.layers[58].attn, 'c4');
assert.strictEqual(pg.layers[59].attn, 'c128');
assert.strictEqual(pg.layers[60].attn, 'c4');
assert.strictEqual(pg.layers[60].mlp, 'moe');
assert.strictEqual(pg.sections.length, 4);
assert.strictEqual(pg.sections[0].attn, 'c128');
assert.strictEqual(pg.sections[0].from, 0);
assert.strictEqual(pg.sections[0].to, 1);
assert.strictEqual(pg.sections[1].from, 2);
assert.strictEqual(pg.sections[1].attn, 'c4');
assert.strictEqual(pg.sections[1].mlp, 'moe_hash');
assert.strictEqual(pg.sections[2].attn, 'c128');
assert.ok(!pg.sections[2].li);
assert.ok(pg.sections[2].title.indexOf('L4+2i（i:0-28）') === 0);
assert.strictEqual(pg.sections[3].attn, 'c4');
assert.strictEqual(pg.sections[3].mlp, 'moe');
assert.ok(pg.sections[3].title.indexOf('L5+2i（i:0-28）') === 0);
assert.ok(pg.dims.D && pg.dims.D.indexOf('7168') >= 0, 'Pro D=7168');
assert.ok(pg.dims.E && pg.dims.E.indexOf('384') >= 0, 'Pro E=384');
assert.ok(pg.dims.I && pg.dims.I.indexOf('3072') >= 0, 'Pro I=3072');
assert.ok(pg.dims.q_lora && pg.dims.q_lora.indexOf('1536') >= 0, 'Pro q_lora=1536');
assert.ok(pg.dims.topk && pg.dims.topk.indexOf('1024') >= 0, 'Pro index_topk=1024');
assert.ok(pg.dims.n_g && pg.dims.n_g.indexOf('16') >= 0, 'Pro o_groups=16');
assert.strictEqual(typeof pg.layout, 'function', 'Pro 复用同一 layout');
['hc_pre', 'hc_post', 'swa', 'c4', 'c128', 'li', 'moe_hash', 'moe', 'resid', 'embed', 'fnorm', 'lmhead'].forEach(function (id) {
  assert.ok(pg.modules[id] && pg.modules[id].nodes.length > 0, 'DSV4-Pro ' + id);
});
console.log('通过 DSV4-Pro ' + pg.layers.length + ' 层，模块 ' + Object.keys(pg.modules).join(','));

function exercise(graph) {
  graph.sections.forEach(function (sec) {
    var scene = { nodes: [], edges: [], frames: [], residuals: [], height: 0, width: 0 };
    var api = {
      scene: scene,
      add: function (id, kind, record, mod, x, y, w) {
        assert.ok(record, (sec.label || sec.title) + ' 缺节点 ' + id);
        scene.nodes.push({ id: id, x: x, w: w });
      },
      link: function (a, b) { scene.edges.push({ a: a, b: b }); },
      frame: function (ids, title) {
        assert.ok(title && ids.length, '空框');
        scene.frames.push({ ids: ids });
      },
      residual: function (a, b) { scene.residuals.push({ from: a, to: b }); }
    };
    var out = graph.layout(sec, api);
    assert.strictEqual(out, scene);
    var ids = {};
    scene.nodes.forEach(function (n) {
      assert.ok(!ids[n.id], '重复卡片 ' + n.id);
      ids[n.id] = true;
      assert.ok(n.x >= 0 && n.x + n.w <= scene.width, n.id + ' 超出画布 ' + (n.x + n.w) + '/' + scene.width);
    });
    scene.edges.forEach(function (e) {
      assert.ok(ids[e.a] && ids[e.b], e.a + '->' + e.b);
    });
    scene.frames.forEach(function (frame) {
      frame.ids.forEach(function (id) { assert.ok(ids[id], '框外 ' + id); });
    });
    scene.residuals.forEach(function (r) {
      assert.ok(ids[r.from] && ids[r.to], '残差');
    });
    assert.ok(scene.height > 400, '层视图高度');
  });
}

function checkQwen(model, nLayer, nGdn, nFull, banned) {
  assert.strictEqual(model.versions.length, 1);
  assert.strictEqual(model.versions[0].id, '0.30.0rc2');
  assert.strictEqual(model.versions[0].graph, 'main');
  var g = model.graphs.main;
  assert.strictEqual(g.layers.length, nLayer);
  var gdn = 0;
  var full = 0;
  g.layers.forEach(function (layer, i) {
    var expectFull = i % 4 === 3;
    assert.strictEqual(layer.attn, expectFull ? 'full' : 'gdn', 'L' + (i + 1));
    assert.strictEqual(layer.mlp, 'moe');
    if (expectFull) full += 1;
    else gdn += 1;
  });
  assert.strictEqual(gdn, nGdn);
  assert.strictEqual(full, nFull);
  assert.strictEqual(g.sections.length, 2);
  assert.strictEqual(g.sections[0].attn, 'gdn');
  assert.strictEqual(g.sections[1].attn, 'full');
  assert.ok(g.sections[0].label && g.sections[1].label);
  ['gdn', 'full', 'moe', 'embed', 'fnorm', 'lmhead', 'resid'].forEach(function (id) {
    var mod = g.modules[id];
    assert.ok(mod && mod.nodes.length > 0, model.id + ' ' + id);
    var ids = {};
    mod.nodes.forEach(function (n) {
      assert.ok(n.file && n.symbol && n.shape, model.id + ' ' + id + ' ' + n.id);
      assert.ok(n.kind === 'tensor' || n.kind === 'weight' || n.kind === 'op' || n.kind === 'fusion' || n.kind === 'cache', n.kind);
      if (n.kind === 'weight') {
        assert.ok(n.shape.indexOf('→') >= 0, n.name);
        assert.ok(shapeLines(n.shape, 150).length <= 2, model.id + ' ' + n.name + ' ' + n.shape);
      }
      ids[n.id] = true;
      banned.forEach(function (word) {
        assert.ok(String(n.name).indexOf(word) < 0, model.id + ' 不该出现 ' + word);
      });
      if (n.inner) {
        n.inner.nodes.forEach(function (inner) {
          assert.ok(inner.file && inner.symbol && inner.shape, inner.id);
          if (inner.kind === 'weight') assert.ok(inner.shape.indexOf('→') >= 0, inner.name);
        });
      }
    });
    mod.edges.forEach(function (e) {
      assert.ok(ids[e[0]] && ids[e[1]], model.id + ' ' + id + ' ' + e.join('->'));
    });
  });
  assert.strictEqual(g.bookends.head[0].id, 'embed');
  assert.strictEqual(g.bookends.tail[0].id, 'fnorm');
  assert.strictEqual(g.bookends.tail[1].id, 'lmhead');
  assert.strictEqual(typeof g.layout, 'function');
  exercise(g);
  return g;
}

var banned = ['npu_sparse_flash_attention', 'npu_lightning_indexer', 'dispatch_ffn_combine', 'npu_mla_prolog'];
var q35 = checkQwen(loadModel('models/qwen3_5_397B.js')[0], 60, 45, 15, banned);
var q38 = checkQwen(loadModel('models/qwen3_8_2.4T.js')[0], 92, 69, 23, banned);
assert.ok(q35.modules.full.nodes.some(function (n) { return n.name === 'triton_split_qkv_rmsnorm_mrope' && n.kind === 'fusion' && n.inner; }));
assert.ok(!q38.modules.full.nodes.some(function (n) { return n.name === 'triton_split_qkv_rmsnorm_mrope'; }));
assert.ok(q38.modules.full.nodes.some(function (n) { return n.name === 'npu_rotary_embedding'; }));
assert.ok(q38.modules.full.nodes.some(function (n) { return n.name === 'npu_gemma_rms_norm'; }));
function flat(mods) {
  var out = [];
  mods.forEach(function (mod) {
    mod.nodes.forEach(function (n) {
      out.push(n);
      if (n.inner) n.inner.nodes.forEach(function (inner) { out.push(inner); });
    });
  });
  return out;
}
[q35, q38].forEach(function (g) {
  var core = g.modules.gdn.nodes.filter(function (n) { return n.name === 'qwen_gdn_attention_core'; })[0];
  assert.ok(core && core.kind === 'fusion' && core.inner, g.source);
  var ids = {};
  core.inner.nodes.forEach(function (n) { ids[n.id] = true; });
  core.inner.edges.forEach(function (e) {
    assert.ok(ids[e[0]] && ids[e[1]], e.join('->'));
  });
  var caches = g.modules.gdn.nodes.filter(function (n) { return n.kind === 'cache'; });
  assert.strictEqual(caches.length, 2);
  caches.forEach(function (n) { assert.strictEqual(n.name, 'kv cache'); });
  var kv = g.modules.full.nodes.filter(function (n) { return n.kind === 'cache'; });
  assert.strictEqual(kv.length, 1);
  assert.strictEqual(kv[0].name, 'kv cache');
});
['causal_conv1d_update', 'recurrent_gated_delta_rule', 'fused_gdn_gating', 'moe_gating_top_k', 'npu_grouped_matmul', 'npu_swiglu', 'npu_fused_infer_attention_score', 'npu_scatter_pa_kv_cache'].forEach(function (name) {
  assert.ok(flat([q35.modules.gdn, q35.modules.full, q35.modules.moe]).some(function (n) { return n.name === name; }), 'qwen3_5 ' + name);
  assert.ok(flat([q38.modules.gdn, q38.modules.full, q38.modules.moe]).some(function (n) { return n.name === name; }), 'qwen3_8 ' + name);
});

function prof(g, mod, id) {
  var n = g.modules[mod].nodes.filter(function (x) { return x.id === id; })[0];
  assert.ok(n, mod + ' ' + id);
  return n.profile;
}
sameNames(prof(q35, 'full', 'fuse'), ['split_qkv_rmsnorm_mrope_kernel']);
sameNames(prof(q35, 'moe', 'gmm1'), [
  'aclnnGroupedMatmulSwigluQuantV2_GroupedMatmulSwigluQuantV2_GroupedMatmulSwigluQuantV2'
]);
sameNames(prof(q35, 'moe', 'gmm2'), ['aclnnGroupedMatmulV4_GroupedMatmul_GroupedMatmul']);
sameNames(prof(q35, 'moe', 'topk'), ['aclnnMoeGatingTopK_MoeGatingTopK_MoeGatingTopK']);
assert.strictEqual(prof(q35, 'moe', 'swiglu'), undefined);
sameNames(prof(q35, 'moe', 'sswiglu'), ['SwiGlu']);
sameNames(prof(q35, 'resid', 'nin'), [
  'aclnnAddRmsNorm_AddRmsNorm_AddRmsNorm',
  'RmsNorm'
]);
sameNames(prof(q35, 'full', 'qkv'), [
  'aclnnQuantMatmulWeightNz_QuantBatchMatmulV3_QuantBatchMatmulV3',
  'aclnnQuantMatmulV5_QuantBatchMatmulV3_QuantBatchMatmulV3'
]);
sameNames(prof(q35, 'moe', 'gate'), ['aclnnMatmul_MatMulV3Common_MatMulV3']);
assert.ok(q35.shapeTerms.some(function (t) { return t.key === 'hidden' && t.text.indexOf('4096') >= 0; }));
var core35 = q35.modules.gdn.nodes.filter(function (n) { return n.id === 'core'; })[0];
sameNames(core35.inner.nodes.filter(function (n) { return n.id === 'gating'; })[0].profile, ['fused_gdn_gating_kernel']);
assert.ok(hasProf(core35.profile, 'aclnnChunkGatedDeltaRuleFwd_ChunkGatedDeltaRuleFwdPrepare_ChunkGatedDeltaRuleFwdPrepare'));
assert.ok(hasProf(core35.profile, 'aclnnRecurrentGatedDeltaRule_RecurrentGatedDeltaRule_RecurrentGatedDeltaRule'));
sameNames(prof(q38, 'full', 'qn'), ['GemmaRmsNorm']);
sameNames(prof(q38, 'full', 'rope'), ['_triton_rope']);
sameNames(prof(q38, 'moe', 'topk'), ['MoeGatingTopK']);
assert.ok(!q38.modules.full.nodes.some(function (n) { return hasProf(n.profile, 'split_qkv_rmsnorm_mrope_kernel'); }));
assert.ok(q38.shapeTerms.some(function (t) { return t.key === 'hidden' && t.text.indexOf('8192') >= 0; }));
console.log('通过 Qwen3.5 ' + q35.layers.length + ' 层，Qwen3.8 ' + q38.layers.length + ' 层');

// Qwen3.5/3.6-35B-A3B：两代同构的 MoE 35B，隐藏维 2048，256 专家选 8。
(function () {
  assert.ok(html.indexOf('models/qwen3_x_35b.js') >= 0, 'index.html 挂载 qwen3_x_35b.js');
  assert.ok(html.indexOf('models/qwen3_x_35b.js') < html.indexOf('visualize.js'));
  var model = loadModel('models/qwen3_x_35b.js')[0];
  assert.strictEqual(model.id, 'qwen3_x_35b');
  assert.strictEqual(model.label, 'Qwen3.5/3.6-35B-A3B');
  assert.strictEqual(model.versions.length, 1);
  assert.strictEqual(model.versions[0].id, '0.30.0rc2');
  assert.strictEqual(model.versions[0].graph, 'main');
  var g = checkQwen(model, 40, 30, 10, banned);
  assert.ok(g.modules.full.nodes.some(function (n) { return n.name === 'triton_split_qkv_rmsnorm_mrope' && n.kind === 'fusion' && n.inner; }));
  console.log('通过 Qwen3.5/3.6-35B-A3B ' + g.layers.length + ' 层');
})();

// Qwen3.5/3.6/3.8-27B：三代同构的 dense 27B，和 397B 同家族但 FFN 不稀疏。
(function () {
  assert.ok(html.indexOf('models/qwen3_x_27B.js') >= 0, 'index.html 挂载 qwen3_x_27B.js');
  assert.ok(html.indexOf('models/qwen3_x_27B.js') < html.indexOf('visualize.js'));
  var model = loadModel('models/qwen3_x_27B.js')[0];
  assert.strictEqual(model.id, 'qwen3_x_27B');
  assert.strictEqual(model.label, 'Qwen3.5/3.6/3.8-27B');
  assert.strictEqual(model.versions.length, 1);
  assert.strictEqual(model.versions[0].id, '0.30.0rc2');
  assert.strictEqual(model.versions[0].graph, 'main');
  var g = model.graphs.main;
  assert.strictEqual(g.layers.length, 64);
  var gdn = 0;
  var full = 0;
  g.layers.forEach(function (layer, i) {
    var expectFull = i % 4 === 3;
    assert.strictEqual(layer.attn, expectFull ? 'full' : 'gdn', 'L' + (i + 1));
    assert.strictEqual(layer.mlp, 'mlp', 'L' + (i + 1) + ' dense FFN');
    if (expectFull) full += 1;
    else gdn += 1;
  });
  assert.strictEqual(gdn, 48);
  assert.strictEqual(full, 16);
  assert.strictEqual(g.sections.length, 2);
  assert.strictEqual(g.sections[0].attn, 'gdn');
  assert.strictEqual(g.sections[1].attn, 'full');
  assert.strictEqual(g.sections[0].label, 'GDN · 48 层');
  assert.strictEqual(g.sections[1].label, 'Full · 16 层');
  ['gdn', 'full', 'mlp', 'embed', 'fnorm', 'lmhead', 'resid'].forEach(function (id) {
    var mod = g.modules[id];
    assert.ok(mod && mod.nodes.length > 0, model.id + ' ' + id);
    var ids = {};
    mod.nodes.forEach(function (n) {
      assert.ok(n.file && n.symbol && n.shape, model.id + ' ' + id + ' ' + n.id);
      assert.ok(n.kind === 'tensor' || n.kind === 'weight' || n.kind === 'op' || n.kind === 'fusion' || n.kind === 'cache', n.kind);
      if (n.kind === 'weight') {
        assert.ok(n.shape.indexOf('→') >= 0, n.name);
        assert.ok(shapeLines(n.shape, 150).length <= 2, model.id + ' ' + n.name + ' ' + n.shape);
      }
      ids[n.id] = true;
      banned.forEach(function (word) {
        assert.ok(String(n.name).indexOf(word) < 0, model.id + ' 不该出现 ' + word);
      });
      if (n.inner) {
        n.inner.nodes.forEach(function (inner) {
          assert.ok(inner.file && inner.symbol && inner.shape, inner.id);
          if (inner.kind === 'weight') assert.ok(inner.shape.indexOf('→') >= 0, inner.name);
        });
      }
    });
    mod.edges.forEach(function (e) {
      assert.ok(ids[e[0]] && ids[e[1]], model.id + ' ' + id + ' ' + e.join('->'));
    });
  });
  assert.strictEqual(g.bookends.head[0].id, 'embed');
  assert.strictEqual(g.bookends.tail[0].id, 'fnorm');
  assert.strictEqual(g.bookends.tail[1].id, 'lmhead');
  assert.strictEqual(typeof g.layout, 'function');
  exercise(g);
  assert.ok(g.modules.full.nodes.some(function (n) { return n.name === 'triton_split_qkv_rmsnorm_mrope' && n.kind === 'fusion' && n.inner; }));
  var core = g.modules.gdn.nodes.filter(function (n) { return n.name === 'qwen_gdn_attention_core'; })[0];
  assert.ok(core && core.kind === 'fusion' && core.inner, g.source);
  var coreIds = {};
  core.inner.nodes.forEach(function (n) { coreIds[n.id] = true; });
  core.inner.edges.forEach(function (e) {
    assert.ok(coreIds[e[0]] && coreIds[e[1]], e.join('->'));
  });
  var caches = g.modules.gdn.nodes.filter(function (n) { return n.kind === 'cache'; });
  assert.strictEqual(caches.length, 2);
  var kv = g.modules.full.nodes.filter(function (n) { return n.kind === 'cache'; });
  assert.strictEqual(kv.length, 1);
  // 3K-512 W8A8 profiling 落点
  sameNames(prof(g, 'full', 'qkv'), ['aclnnQuantMatmulWeightNz_QuantBatchMatmulV3_QuantBatchMatmulV3']);
  sameNames(prof(g, 'mlp', 'gu'), ['aclnnQuantMatmulWeightNz_QuantBatchMatmulV3_QuantBatchMatmulV3']);
  sameNames(prof(g, 'mlp', 'swiglu'), ['SwiGlu']);
  sameNames(prof(g, 'full', 'fia'), ['FusedInferAttentionScore']);
  sameNames(prof(g, 'resid', 'nin'), [
    'aclnnAddRmsNormDynamicQuantV2_AddRmsNormDynamicQuantAiCore_AddRmsNormDynamicQuant',
    'aclnnAddRmsNorm_AddRmsNorm_AddRmsNorm',
    'RmsNorm'
  ]);
  sameNames(prof(g, 'lmhead', 'lg'), ['aclnnMatmul_MatMulV3Common_MatMulV3']);
  assert.ok(hasProf(core.profile, 'aclnnRecurrentGatedDeltaRule_RecurrentGatedDeltaRule_RecurrentGatedDeltaRule'));
  assert.ok(hasProf(core.profile, 'aclnnChunkGatedDeltaRuleFwd_ChunkGatedDeltaRuleFwdPrepare_ChunkGatedDeltaRuleFwdPrepare'));
  console.log('通过 Qwen3.5/3.6/3.8-27B 检查（64 层，48 GDN + 16 Full，dense FFN）');
})();

/* —— DeepSeek-V4.1-Flash —— compress_ratio 0/2/1，源层写 cache / 跑 QLI，消费层复用。 */
var dsv41Models = loadModel('models/deepseek_v41.js');
assert.strictEqual(dsv41Models.length, 1);
var dsv41 = dsv41Models[0];
assert.strictEqual(dsv41.id, 'deepseek_v41_flash');
assert.strictEqual(dsv41.label, 'DeepSeek-V4.1-Flash');
var g41 = dsv41.graphs.dsa;
assert.strictEqual(g41.layers.length, 40);
assert.strictEqual(g41.layers[0].attn, 'swa');
assert.strictEqual(g41.layers[1].attn, 'swa');
assert.ok(g41.layers[1].engram, 'L2 Engram');
assert.strictEqual(g41.layers[2].attn, 'c2');
assert.strictEqual(g41.layers[3].attn, 'c2c');
assert.strictEqual(g41.layers[8].attn, 'c2');
assert.strictEqual(g41.layers[14].attn, 'c2');
assert.ok(g41.layers[14].engram, 'L15 Engram');
assert.strictEqual(g41.layers[20].attn, 'c1');
assert.strictEqual(g41.layers[21].attn, 'c1c');
assert.strictEqual(g41.layers[24].attn, 'c1i');
assert.strictEqual(g41.layers[36].attn, 'c1i');
assert.strictEqual(g41.layers[39].attn, 'c1c');
assert.strictEqual(g41.layers[20].mlp, 'moe');
assert.strictEqual(g41.sections.length, 6);
assert.strictEqual(g41.sections[0].attn, 'swa');
assert.strictEqual(g41.sections[1].attn, 'c2');
assert.ok(g41.sections[1].title.indexOf('L3+6i') === 0);
assert.strictEqual(g41.sections[2].attn, 'c2c');
assert.strictEqual(g41.sections[3].attn, 'c1');
assert.strictEqual(g41.sections[3].from, 20);
assert.strictEqual(g41.sections[4].attn, 'c1i');
assert.ok(g41.sections[4].title.indexOf('L25+4i') === 0);
assert.strictEqual(g41.sections[5].attn, 'c1c');
['hc_pre', 'hc_post', 'swa', 'c2', 'c2c', 'c1', 'c1i', 'c1c', 'li', 'moe', 'resid', 'embed', 'fnorm', 'lmhead'].forEach(function (id) {
  var mod = g41.modules[id];
  assert.ok(mod && mod.nodes.length > 0, 'DSV41 ' + id);
  var ids = {};
  mod.nodes.forEach(function (n) {
    assert.ok(n.file && n.symbol && n.shape != null, 'DSV41 ' + id + ' ' + n.id);
    ids[n.id] = true;
  });
  mod.edges.forEach(function (e) {
    assert.ok(ids[e[0]] && ids[e[1]], 'DSV41 ' + id + ' 边 ' + e.join('->'));
  });
});
function v41Has(mod, text) {
  return g41.modules[mod].nodes.some(function (n) {
    return String(n.name || '').indexOf(text) >= 0;
  });
}
assert.ok(v41Has('hc_pre', 'npu_hc_pre_v3'), 'DSV41 mHC pre v3');
assert.ok(v41Has('c2', 'npu_sparse_flash_mla'), 'DSV41 sparse flash mla');
(function () {
  var c2c = g41.modules.c2.nodes.find(function (n) { return n.name === 'compressor'; });
  var c1c = g41.modules.c1.nodes.find(function (n) { return n.name === 'compressor'; });
  assert.ok(c2c && c2c.inner && c2c.inner.nodes.some(function (n) { return n.id === 'wgate'; }), 'DSV41 C2 compressor 可点开 ring 内部');
  assert.ok(c1c && c1c.inner && c1c.inner.nodes.some(function (n) { return n.name === 'npu_rms_norm'; }), 'DSV41 C1 compressor 可点开 wkv+RMSNorm 内部');
  assert.ok(!c1c.inner.nodes.some(function (n) { return n.id === 'wgate'; }), 'DSV41 C1 无 wgate / ring');
})();
assert.ok(v41Has('li', 'npu_quant_lightning_indexer_v3'), 'DSV41 QLI v3');
assert.ok(!v41Has('li', 'rotate_activation'), 'DSV41 无 Indexer Hadamard');
assert.ok(v41Has('fnorm', 'hc_collapse'), 'DSV41 hc_collapse');
assert.ok(g41.dims.D && g41.dims.D.indexOf('5120') >= 0, 'DSV41 D=5120');
assert.ok(g41.dims.q_lora && g41.dims.q_lora.indexOf('1280') >= 0, 'DSV41 q_lora=1280');
assert.ok(g41.dims.E && g41.dims.E.indexOf('384') >= 0, 'DSV41 E=384');
assert.ok(g41.dims.I && g41.dims.I.indexOf('2304') >= 0, 'DSV41 I=2304');
assert.ok(g41.dims.H_idx && g41.dims.H_idx.indexOf('32') >= 0, 'DSV41 H_idx=32');
assert.ok(g41.modules.hc_pre.nodes.some(function (n) {
  return n.name === 'npu_hc_pre_v3' && String(n.shape).indexOf('[T, hc]') >= 0;
}), 'DSV41 HcPre 含 pre_mix [T, hc]');
(function () {
  var fusion = g41.modules.hc_pre.nodes.find(function (n) { return n.name === 'npu_hc_pre_v3'; });
  assert.ok(fusion && fusion.inner, 'DSV41 HcPre 有内部图');
  var maxCol = 0;
  fusion.inner.nodes.forEach(function (n) { maxCol = Math.max(maxCol, n.col || 0); });
  assert.ok(maxCol <= 2, 'DSV41 HcPre 内部不超过 3 列，左侧 residual 绕线才画得下');
  assert.ok(fusion.inner.nodes.some(function (n) { return n.id === 'pin' && n.col === 2; }), 'DSV41 pre_mix_in 放在第 3 列');
})();
function slotsOf(mod, name) {
  var n = g41.modules[mod].nodes.find(function (x) { return x.name === name; });
  return String(n && n.shape || '').split(';').map(function (s) { return s.trim(); });
}
var swaSfa = slotsOf('swa', 'npu_sparse_flash_mla');
assert.strictEqual(swaSfa.length, 18, 'DSV41 SFA SWA 18 槽');
assert.strictEqual(swaSfa[2], '[]', 'DSV41 SFA SWA 第 3 槽空 cmp_kv');
assert.ok(swaSfa[5].indexOf('[B, m_bl]') >= 0, 'DSV41 SFA SWA block_table 在第 6 槽');
var c2Sfa = slotsOf('c2', 'npu_sparse_flash_mla');
assert.strictEqual(c2Sfa.length, 18, 'DSV41 SFA 压缩 18 槽');
assert.ok(c2Sfa[2].indexOf('B_cmp') >= 0, 'DSV41 SFA 压缩第 3 槽 cmp_kv');
assert.ok(c2Sfa[4].indexOf('topk') >= 0, 'DSV41 SFA 压缩第 5 槽 topk');
var qliSlots = slotsOf('li', 'npu_quant_lightning_indexer_v3');
assert.strictEqual(qliSlots.length, 14, 'DSV41 QLI 14 槽');
assert.ok(qliSlots[5].indexOf('B1') >= 0, 'DSV41 QLI 第 6 槽是 B1 不是 block_table');
assert.ok(qliSlots[10].indexOf('[B, m_bl]') >= 0, 'DSV41 QLI block_table 在第 11 槽');
var hashSlots = slotsOf('moe_hash', 'moe_gating_top_k_hash');
assert.strictEqual(hashSlots.length, 5, 'DSV41 hash 门控 5 槽');
assert.strictEqual(hashSlots[3], '[]', 'DSV41 hash 第 4 槽空');
assert.ok(g41.modules.moe.nodes.some(function (n) {
  return n.name === 'dispatch_ffn_combine' && String(n.shape).indexOf('[E_loc×2I]') >= 0;
}), 'DSV41 DispatchFFNCombine 含扁平 scale');
assert.ok(g41.dims.B_swa && g41.dims.B_cmp, 'DSV41 区分 B_swa / B_cmp');
assert.ok(swaSfa[1].indexOf('H_kv') >= 0, 'DSV41 SFA KV 第三维用 H_kv 不是数字 1');
assert.ok(g41.dims.H_kv && g41.dims.slot && g41.dims.nz_r && g41.dims.nz_c, 'DSV41 固定维有变量解释');
assert.strictEqual(typeof g41.layout, 'function');
sameNames(dsvNode(g41, 'moe', 'fuse').profile, ['DispatchFFNCombine']);
assert.strictEqual(dsvNode(g41, 'moe', 'gmm1').profile, undefined);
assert.strictEqual(dsvNode(g41, 'moe', 'swiglu').profile, undefined);
assert.strictEqual(dsvNode(g41, 'moe', 'disp').profile, undefined);
assert.strictEqual(dsvNode(g41, 'moe', 'comb').profile, undefined);
assert.strictEqual(dsvNode(g41, 'moe', 'glinear').name, 'F.linear');
assert.strictEqual(dsvNode(g41, 'moe', 'glinear').profile[0], 'aclnnMatmul_MatMulCommon_MatMulV2');
assert.ok(hasProf(dsvNode(g41, 'moe', 'glinear').profile, 'aclnnMatmul_MatMulV3Common_MatMulV3'));
sameNames(dsvNode(g41, 'moe', 'topk').profile, ['MoeGatingTopKHash']);
sameNames(dsvNode(g41, 'hc_pre', 'pre').profile, ['HcPre']);
assert.strictEqual(dsvNode(g41, 'hc_pre', 'lin').profile[0], 'aclnnMatmul_MatMulV3Common_MatMulV3');
assert.strictEqual(dsvNode(g41, 'c2', 'sfa').profile[0], 'SparseFlashMla');
assert.ok(hasProf(dsvNode(g41, 'c2', 'sfa').profile, 'mixed_quant_sparse_flash_mla'));
assert.strictEqual(dsvNode(g41, 'li', 'li').profile[0], 'QuantLightningIndexerV2');
assert.ok(hasProf(dsvNode(g41, 'li', 'li').profile, 'QuantLightningIndexer'));
assert.strictEqual(dsvNode(g41, 'c2', 'qa').profile[0], 'aclnnQuantMatmulWeightNz_QuantBatchMatmulV3_QuantBatchMatmulV3');
assert.ok(hasProf(dsvNode(g41, 'c2', 'qa').profile, 'aclnnQuantMatmulV5_QuantBatchMatmulV3_QuantBatchMatmulV3'));
assert.strictEqual(dsvNode(g41, 'c2', 'oa').profile[0], 'aclnnTransposeBatchMatMul_TransposeBatchMatMul_TransposeBatchMatMul');
assert.ok(hasProf(dsvNode(g41, 'c2', 'oa').profile, 'aclnnTransposeQuantBatchMatMul_TransposeQuantBatchMatMul_TransposeQuantBatchMatMul'));
sameNames(dsvNode(g41, 'resid', 'npost').profile, ['RmsNormCast']);
assert.strictEqual(dsvNode(g41, 'c2', 'qn').profile[0], 'RmsNorm');
assert.ok(hasProf(dsvNode(g41, 'c2', 'qn').profile, 'aclnnDynamicQuantV2_DynamicQuant_DynamicQuant'));
sameNames(dsvNode(g41, 'c2', 'pool').profile, ['_pool_kernel', '_cache_update_kernel']);
sameNames(dsvNode(g41, 'embed', 'ge').profile, ['aclnnGeScalar_GreaterEqual_GreaterEqual']);
assert.strictEqual(dsvNode(g41, 'c1', 'proj').profile[0], 'aclnnMatmul_MatMulCommon_MatMulV2');
console.log('通过 DSV41 ' + g41.layers.length + ' 层，模块 ' + Object.keys(g41.modules).join(','));

/* —— Qwen3.8-Flash-Next —— 48 层，3 GDN + 1 QSA，四路 HyperConnection，L2 PLE。 */
(function () {
  assert.ok(html.indexOf('models/qwen3_8_flash_next.js') >= 0, 'index.html 挂载 qwen3_8_flash_next.js');
  assert.ok(html.indexOf('models/qwen3_8_flash_next.js') < html.indexOf('visualize.js'));
  var model = loadModel('models/qwen3_8_flash_next.js')[0];
  assert.strictEqual(model.id, 'qwen3_8_flash_next');
  assert.strictEqual(model.label, 'Qwen3.8-Flash-Next');
  assert.strictEqual(model.versions[0].id, 'A2-20261124');
  assert.strictEqual(model.versions[0].graph, 'main');
  var g = model.graphs.main;
  assert.strictEqual(g.layers.length, 48);
  var gdn = 0;
  var qsa = 0;
  g.layers.forEach(function (layer, i) {
    var expectQsa = i % 4 === 3;
    assert.strictEqual(layer.attn, expectQsa ? 'qsa' : 'gdn', 'L' + (i + 1));
    assert.strictEqual(layer.mlp, 'moe', 'L' + (i + 1));
    assert.strictEqual(!!layer.ple, i === 1, 'L' + (i + 1) + ' PLE');
    if (expectQsa) qsa += 1;
    else gdn += 1;
  });
  assert.strictEqual(gdn, 36);
  assert.strictEqual(qsa, 12);
  assert.strictEqual(g.sections.length, 3);
  assert.strictEqual(g.sections[0].attn, 'gdn');
  assert.strictEqual(g.sections[0].ple, undefined);
  assert.strictEqual(g.sections[1].ple, true);
  assert.strictEqual(g.sections[1].from, 1);
  assert.strictEqual(g.sections[2].attn, 'qsa');
  ['gdn', 'qsa', 'hc', 'ple', 'moe', 'embed', 'fnorm', 'lmhead'].forEach(function (id) {
    var mod = g.modules[id];
    assert.ok(mod && mod.nodes.length > 0, model.id + ' ' + id);
    var ids = {};
    function take(n) {
      assert.ok(n.file && n.symbol && n.shape, model.id + ' ' + id + ' ' + n.id);
      if (n.kind === 'weight') {
        assert.ok(n.shape.indexOf('→') >= 0, n.name + ' ' + n.shape);
        assert.ok(shapeLines(n.shape, 150).length <= 2, n.name + ' ' + n.shape);
      }
      ids[n.id] = true;
    }
    mod.nodes.forEach(function (n) {
      take(n);
      if (n.inner) {
        var innerIds = {};
        n.inner.nodes.forEach(function (inner) {
          take(inner);
          innerIds[inner.id] = true;
        });
        n.inner.edges.forEach(function (e) {
          assert.ok(innerIds[e[0]] && innerIds[e[1]], id + ' 内部边 ' + e.join('->'));
        });
      }
    });
    mod.edges.forEach(function (e) {
      assert.ok(ids[e[0]] && ids[e[1]], model.id + ' ' + id + ' ' + e.join('->'));
    });
  });
  assert.strictEqual(g.bookends.tail[0].id, 'fnorm');
  assert.strictEqual(g.bookends.tail[0].label, 'Final Mixer');
  assert.strictEqual(typeof g.layout, 'function');
  exercise(g);
  assert.ok(g.modules.qsa.nodes.some(function (n) {
    return n.name === 'triton_split_qkv_rmsnorm_mrope' && n.kind === 'fusion';
  }));
  assert.ok(!g.modules.gdn.nodes.some(function (n) { return n.name === 'triton_split_qkv_rmsnorm_mrope'; }));
  assert.ok(g.modules.qsa.nodes.some(function (n) { return n.name === 'lightning_indexer' || (n.inner && n.inner.nodes.some(function (i) { return i.name === 'lightning_indexer'; })); }));
  assert.ok(g.modules.qsa.nodes.some(function (n) { return n.name === 'generic_block_sparse_attention'; }));
  var caches = g.modules.gdn.nodes.filter(function (n) { return n.kind === 'cache'; });
  assert.strictEqual(caches.length, 2);
  sameNames(prof(g, 'gdn', 'qkv'), ['aclnnMatmul_MatMulCommon_MatMulV2']);
  sameNames(prof(g, 'qsa', 'qkv'), ['aclnnQuantMatmulWeightNz_QuantBatchMatmulV3_QuantBatchMatmulV3']);
  sameNames(prof(g, 'qsa', 'fuse'), ['split_qkv_rmsnorm_mrope_kernel']);
  sameNames(prof(g, 'qsa', 'gbsa'), [
    '_prepare_qsa_gbsa_rows_kernel',
    'GenericBlockSparseAttentionMetadata',
    'GenericBlockSparseAttention'
  ]);
  sameNames(prof(g, 'moe', 'gate'), ['aclnnMm_MatMulV3Common_MatMulV3']);
  sameNames(prof(g, 'moe', 'topk'), ['MoeGatingTopK']);
  sameNames(prof(g, 'moe', 'gmm1'), [
    'aclnnGroupedMatmulSwigluQuantWeightNZ_GroupedMatmulSwigluQuant_GroupedMatmulSwigluQuant'
  ]);
  sameNames(prof(g, 'hc', 'cmix'), ['_hc_combine_norm_kernel']);
  sameNames(prof(g, 'hc', 'comb'), ['_hc_combine_kernel']);
  var core = g.modules.gdn.nodes.filter(function (n) { return n.id === 'core'; })[0];
  assert.ok(hasProf(core.profile, 'aclnnRecurrentGatedDeltaRule_RecurrentGatedDeltaRule_RecurrentGatedDeltaRule'));
  assert.ok(hasProf(core.profile, 'ChunkGatedDeltaRuleFwd'));
  var idx = g.modules.qsa.nodes.filter(function (n) { return n.id === 'idx'; })[0];
  assert.ok(hasProf(idx.inner.nodes.filter(function (n) { return n.id === 'li'; })[0].profile, 'LightningIndexerV2'));
  assert.ok(g.shapeTerms.some(function (t) { return t.key === 'hidden' && t.text.indexOf('2560') >= 0; }));
  assert.ok(g.remark.indexOf('reduceScatter') >= 0);
  console.log('通过 Qwen3.8-Flash-Next ' + g.layers.length + ' 层，36 GDN + 12 QSA');
})();

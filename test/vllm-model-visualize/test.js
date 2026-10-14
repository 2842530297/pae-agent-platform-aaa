'use strict';

var assert = require('assert');
var fs = require('fs');
var path = require('path');
var vm = require('vm');

var root = path.join(__dirname, '../../frontend/vllm-model-visualize');
var code = fs.readFileSync(path.join(root, 'models/glm5.js'), 'utf8');
var sandbox = { window: {}, console: console };
vm.createContext(sandbox);
vm.runInContext(code, sandbox);

var models = sandbox.window.PAE_VLLM_MODELS;
assert.strictEqual(models.length, 1, '一个模型族');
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
assert.ok(has('li', 'name', 'npu_lightning_indexer'), 'LI 含 lightning indexer');
assert.ok(has('li', 'name', 'q_li'), 'LI 含 q_li');
assert.ok(has('li', 'name', 'k_li'), 'LI 含 k_li');
assert.ok(has('dsa', 'name', 'npu_lightning_indexer'), 'DSA 含 lightning indexer');
assert.ok(has('dsa', 'name', 'npu_sparse_flash_attention'), 'DSA 含 sparse flash');
assert.ok(has('moe', 'name', 'dispatch_ffn_combine'), 'MoE 含 dispatch_ffn_combine');
assert.ok(has('ffn', 'name', 'npu_quant_matmul'), 'FFN 含 quant matmul');
assert.ok(has('ffn', 'name', 'npu_swiglu'), 'FFN 含 swiglu');
assert.ok(has('embed', 'name', 'GatherV2'), 'Embedding 含 GatherV2');
assert.ok(has('embed', 'name', 'GreaterEqual'), '前处理含词表掩码');
assert.ok(!has('embed', 'name', 'reduceScatter'), 'Embedding 先不画通信算子');
assert.ok(has('fnorm', 'name', 'npu_add_rms_norm_bias'), 'Final Norm 含 add rmsnorm');
assert.ok(has('lmhead', 'name', 'F.linear'), 'LM Head 含 linear');
assert.ok(has('lmhead', 'name', 'ArgMaxV2'), '后处理含 ArgMax');
assert.ok(has('embed', 'name', 'Index'), '前处理含 Index');

function eachNode(mod, visit) {
  mod.nodes.forEach(function (n) {
    visit(n);
    if (n.inner) n.inner.nodes.forEach(visit);
  });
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
assert.strictEqual(graph.modules.resid.nodes.filter(function (n) { return n.name === 'Add'; }).length, 2, '入口和注意力后各一次 bias Add');
assert.ok(has('fnorm', 'name', 'Add'), 'Final Norm 后有 bias Add');
assert.strictEqual(graph.bookends.head[0].id, 'embed');
assert.strictEqual(graph.bookends.tail[0].id, 'fnorm');
assert.strictEqual(graph.bookends.tail[1].id, 'lmhead');

function innerOps(mod, id) {
  var node = graph.modules[mod].nodes.filter(function (n) { return n.id === id; })[0];
  assert.ok(node && node.kind === 'fusion' && node.inner, mod + ' ' + id + ' 可点开');
  var ids = {};
  var ops = 0;
  node.inner.nodes.forEach(function (n) {
    assert.ok(n.file && n.symbol && n.shape, id + ' 内部 ' + n.id);
    ids[n.id] = true;
    if (n.kind === 'op') ops += 1;
  });
  node.inner.edges.forEach(function (e) {
    assert.ok(ids[e[0]] && ids[e[1]], id + ' 内部边 ' + e.join('->'));
  });
  assert.ok(ops >= 2, id + ' 内部至少两个算子');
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
var modelSrc = fs.readFileSync(path.join(root, 'models/glm5.js'), 'utf8');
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
assert.ok(html.indexOf('models/glm5.js') >= 0);
assert.ok(html.indexOf('visualize.js') >= 0);
var app = fs.readFileSync(path.join(__dirname, '../../frontend/app.py'), 'utf8');
assert.ok(app.indexOf('"/vllm-model-visualize"') >= 0);
var shell = fs.readFileSync(path.join(__dirname, '../../frontend/shell/shell.js'), 'utf8');
assert.ok(shell.indexOf("'vllm-model-visualize'") >= 0);

console.log('通过 ' + graph.layers.length + ' 层，模块 ' + Object.keys(graph.modules).join(','));

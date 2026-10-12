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
assert.strictEqual(graph.sections[1].from, 3);
assert.strictEqual(graph.sections[1].to, 77);
assert.ok(!graph.sections[1].cycle, '后 75 层不逐层展开');

['sfa', 'dsa', 'ffn', 'moe'].forEach(function (id) {
  var mod = graph.modules[id];
  assert.ok(mod && mod.nodes.length > 0, id);
  var ids = {};
  mod.nodes.forEach(function (n) {
    assert.ok(n.file && n.symbol && n.shape, id + ' ' + n.id + ' 缺 file/symbol/shape');
    assert.ok(n.kind === 'tensor' || n.kind === 'weight' || n.kind === 'op' || n.kind === 'fusion', n.kind);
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
assert.ok(has('dsa', 'name', 'npu_lightning_indexer'), 'DSA 含 lightning indexer');
assert.ok(has('dsa', 'name', 'npu_sparse_flash_attention'), 'DSA 含 sparse flash');
assert.ok(has('moe', 'name', 'dispatch_ffn_combine'), 'MoE 含 dispatch_ffn_combine');
assert.ok(has('ffn', 'name', 'npu_quant_matmul'), 'FFN 含 quant matmul');
assert.ok(has('ffn', 'name', 'npu_swiglu'), 'FFN 含 swiglu');

var html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
assert.ok(html.indexOf('models/glm5.js') >= 0);
assert.ok(html.indexOf('visualize.js') >= 0);
var app = fs.readFileSync(path.join(__dirname, '../../frontend/app.py'), 'utf8');
assert.ok(app.indexOf('"/vllm-model-visualize"') >= 0);
var shell = fs.readFileSync(path.join(__dirname, '../../frontend/shell/shell.js'), 'utf8');
assert.ok(shell.indexOf("'vllm-model-visualize'") >= 0);

console.log('通过 ' + graph.layers.length + ' 层，模块 ' + Object.keys(graph.modules).join(','));

'use strict';

var assert = require('assert');
var lr = require('../../frontend/workload-analysis/js/layer-repeat.js');

// 融合算子：外层 profile 命中就完成这一步。拆开时按 inner 顺序对，不必再出现外层核。
var fused = [{
  p: ['mlaprolog'],
  i: [{ p: ['dynamicquant'] }, { p: ['quantbatchmatmul'] }, { p: ['rmsnorm'] }]
}];
assert.strictEqual(lr.matchBlock(['mlaprologv3'], fused, {}), 1);
assert.strictEqual(lr.matchBlock(['dynamicquantv2', 'quantbatchmatmulv3', 'rmsnormkernel'], fused, {}), 1);
assert.strictEqual(lr.matchBlock(['dynamicquantv2', 'quantbatchmatmulv3'], fused, {}), 1);
assert.strictEqual(lr.matchBlock(['dynamicquantv2'], fused, {}), 0);

// 重复的层：注意三段里用拆开的核，第四段用另一个注意核。两遍 4 层要认成同一模型。
var paths = [{
  id: 'toy',
  modelId: 'Toy-4',
  chain: 'qwen',
  layers: 4,
  segments: [
    {
      from: 1, to: 3, attn: 'gdn',
      steps: [
        { p: ['addrmsnorm'] },
        { p: ['chunkgateddeltarule'], i: [{ p: ['causalconv1d'] }] },
        { p: ['moegatingtopk'] }
      ]
    },
    {
      from: 4, to: 4, attn: 'full',
      steps: [
        { p: ['addrmsnorm'] },
        { p: ['fusedinferattention'] },
        { p: ['moegatingtopk'] }
      ]
    }
  ]
}];
var timed = [];
var t = 0;
function push(name) { timed.push({ name: name, s: t }); t += 10; }
for (var copy = 0; copy < 12; copy++) {
  for (var layer = 0; layer < 4; layer++) {
    push('AddRmsNormBias');
    push(layer === 3 ? 'FusedInferAttentionScore' : 'CausalConv1d');
    push('Slice');
    push('Cast');
    push('Fill');
    push('Mul');
    push('Add');
    push('MoeGatingTopK');
  }
}
var rec = lr.analyze(timed, paths);
assert.ok(rec, 'repeated layers should match');
assert.strictEqual(rec.modelId, 'Toy-4');
assert.strictEqual(rec.layers, 4);
assert.strictEqual(rec.repeats, 12);
assert.ok(rec.score >= lr.MIN_SCORE);
assert.strictEqual(rec.cuts.length, 4);
assert.strictEqual(rec.cuts[0].s, 0);
assert.strictEqual(rec.cuts[0].e, 80);
assert.strictEqual(rec.cuts[3].s, 240);
assert.strictEqual(rec.cuts[3].e, 320);
for (var ci = 1; ci < rec.cuts.length; ci++) {
  assert.strictEqual(rec.cuts[ci].s, rec.cuts[ci - 1].e);
}

console.log('layer-repeat ok');

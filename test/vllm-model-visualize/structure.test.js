'use strict';

var assert = require('assert');
var fs = require('fs');
var path = require('path');
var ex = require('../../frontend/vllm-model-visualize/export-structure');

var EXPECTED = [
  'glm5',
  'qwen3_x_27B',
  'qwen3_x_35b',
  'qwen3_5',
  'qwen3_8',
  'deepseek_v4_flash',
  'deepseek_v4_pro',
  'deepseek_v41_flash'
];

var models = ex.loadAll();
var byId = {};
models.forEach(function (model) { byId[model.id] = model; });
assert.deepStrictEqual(Object.keys(byId).sort(), EXPECTED.slice().sort());

var docs = {};
models.forEach(function (model) { docs[model.id] = ex.buildModel(model); });

var dir = path.join(__dirname, '../../frontend/vllm-model-visualize/structure');
EXPECTED.forEach(function (id) {
  var file = path.join(dir, id + '.json');
  var onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepStrictEqual(onDisk, docs[id], id + ' 文件与导出结果不一致');
  assert.strictEqual(onDisk.id, id);
});

function walk(steps, fn) {
  (steps || []).forEach(function (step) {
    if (step.parallel) {
      assert.ok(step.parallel.length >= 2);
      assert.strictEqual(Object.keys(step).join(','), 'parallel');
      step.parallel.forEach(function (branch) { walk(branch, fn); });
      return;
    }
    fn(step);
    if (step.inner) walk(step.inner, fn);
  });
}

function names(steps) {
  var out = [];
  walk(steps, function (step) { out.push(step.name); });
  return out;
}

function ids(steps) {
  var out = [];
  walk(steps, function (step) { out.push(step.id); });
  return out;
}

function seg(doc, from) {
  var hit = doc.order.filter(function (item) { return item.from === from; })[0];
  assert.ok(hit, '缺少 L' + from);
  return hit;
}

function topIds(steps) {
  return (steps || []).map(function (step) {
    if (step.parallel) return 'parallel';
    return step.id;
  });
}

models.forEach(function (model) {
  var doc = docs[model.id];
  var graph = model.graphs[model.versions[0].graph];
  var text = JSON.stringify(doc);
  assert.ok(text.indexOf('"shape"') < 0, model.id + ' 写入了 shape');
  var banned = ['HistogramV2', 'RepeatInterleave', 'fused_engram_gate', 'apply_moe_mlp', 'shared_experts'];
  banned.forEach(function (name) {
    assert.ok(names(doc.order.reduce(function (all, item) {
      return all.concat(item.steps || []);
    }, [])).indexOf(name) < 0, model.id + ' 出现了未画的 ' + name);
  });

  var nonOp = {};
  var opName = {};
  function absorb(nodes) {
    (nodes || []).forEach(function (node) {
      if (node.kind === 'op' || node.kind === 'fusion') {
        opName[node.name] = true;
        if (node.inner) absorb(node.inner.nodes);
      } else if (node.name) nonOp[node.name] = true;
    });
  }
  Object.keys(graph.modules).forEach(function (key) { absorb(graph.modules[key].nodes); });
  doc.order.forEach(function (item) {
    walk(item.steps, function (step) {
      assert.ok(step.id && step.name, '算子缺 id 或 name');
      if (step.profile) {
        assert.ok(Array.isArray(step.profile) && step.profile.length > 0);
        step.profile.forEach(function (itemName) { assert.strictEqual(typeof itemName, 'string'); });
      }
      assert.ok(opName[step.name], model.id + ' 的步骤不是算子: ' + step.name);
      assert.ok(!nonOp[step.name] || opName[step.name]);
    });
  });

  var layers = doc.order.filter(function (item) { return item.from; });
  var covered = 0;
  layers.forEach(function (item, i) {
    assert.ok(item.from <= item.to);
    assert.strictEqual(item.to - item.from + 1 >= 1, true);
    if (i === 0) assert.strictEqual(item.from, 1);
    else assert.strictEqual(item.from, layers[i - 1].to + 1, model.id + ' 层段不连续');
    covered += item.to - item.from + 1;
    assert.ok(item.steps && item.steps.length > 0, model.id + ' 空层段');
  });
  assert.strictEqual(covered, graph.layers.length, model.id + ' 层数');
  assert.strictEqual(layers[layers.length - 1].to, graph.layers.length);
  assert.strictEqual(doc.order[0].id, 'embed');
  assert.strictEqual(doc.order[doc.order.length - 1].id, 'lmhead');
});

/* GLM */
var glm = docs.glm5;
assert.deepStrictEqual(
  glm.order.filter(function (item) { return item.from && item.from <= 7; }).map(function (item) {
    return [item.from, item.to, item.attn, item.mlp];
  }),
  [[1, 3, 'dsa', 'ffn'], [4, 6, 'sfa', 'moe'], [7, 7, 'dsa', 'moe']]
);
var glmL1 = seg(glm, 1);
var glmL4 = seg(glm, 4);
var glmL7 = seg(glm, 7);
assert.strictEqual(glmL1.steps[0].id, 'nin');
assert.ok(topIds(glmL1.steps).indexOf('npost') > topIds(glmL1.steps).indexOf('nin'));
assert.ok(topIds(glmL1.steps).indexOf('npost') < topIds(glmL1.steps).length - 1);
assert.ok(ids(glmL4.steps).indexOf('li') < 0, 'L4 没有本层 Indexer');
assert.ok(ids(glmL7.steps).indexOf('li') >= 0, 'L7 有 Indexer');
assert.notStrictEqual(JSON.stringify(glmL4.steps), JSON.stringify(glmL7.steps));

var glmMoe = glmL7.steps;
var parallel = glmMoe.filter(function (step) { return step.parallel; }).pop();
assert.ok(parallel, 'MoE 分叉');
var branchIds = parallel.parallel.map(function (branch) { return ids(branch); });
assert.ok(branchIds.some(function (list) { return list.indexOf('fuse') >= 0; }));
assert.ok(branchIds.some(function (list) { return list.indexOf('shq') >= 0; }));
assert.strictEqual(glmMoe[glmMoe.indexOf(parallel) + 1].id, 'sadd');

var fuse = null;
walk(glmMoe, function (step) { if (step.id === 'fuse') fuse = step; });
assert.deepStrictEqual(fuse.profile, ['DispatchFFNCombine']);
assert.deepStrictEqual(fuse.inner.map(function (step) { return step.id; }), ['disp', 'gmm1', 'gmm2', 'comb']);
assert.strictEqual(fuse.inner[0].profile[0], 'MoeDistributeDispatchV3');
assert.deepStrictEqual(fuse.inner[0].inner.map(function (step) { return step.id; }), ['perm', 'perm3']);
assert.ok(fuse.inner[0].inner[0].profile[0].indexOf('MoeInitRoutingV2') >= 0);
assert.ok(fuse.inner[0].inner[1].profile[0].indexOf('MoeInitRoutingV3') >= 0);
assert.deepStrictEqual(fuse.inner[3].inner.map(function (step) { return step.id; }), ['unperm']);
assert.ok(fuse.inner.map(function (step) { return step.id; }).indexOf('perm') < 0);

var prolog = null;
walk(glmL4.steps, function (step) { if (step.id === 'prolog') prolog = step; });
assert.deepStrictEqual(prolog.profile, ['MlaPrologV3']);
var prologNames = names(prolog.inner);
assert.ok(prologNames.indexOf('npu_rms_norm') >= 0);
var quant = [];
walk(prolog.inner, function (step) {
  if ((step.profile || []).join(' ').indexOf('DynamicBlockQuant') >= 0) quant.push(step.id);
});
assert.ok(quant.length > 0, 'DynamicBlockQuant 在 prolog 内部');
assert.ok(glmL4.steps.every(function (step) { return step.id !== 'qrms' && step.id !== 'kblk'; }));
assert.ok(ids(prolog.inner).indexOf('qrms') >= 0);
assert.ok(ids(prolog.inner).indexOf('kblk') >= 0);

/* Qwen */
var q27 = docs.qwen3_x_27B;
assert.deepStrictEqual([seg(q27, 1).from, seg(q27, 1).to], [1, 3]);
assert.deepStrictEqual([seg(q27, 4).from, seg(q27, 4).to], [4, 4]);
assert.deepStrictEqual([seg(q27, 5).from, seg(q27, 5).to], [5, 7]);
assert.strictEqual(JSON.stringify(seg(q27, 1).steps), JSON.stringify(seg(q27, 5).steps));
assert.notStrictEqual(seg(q27, 5).from, 1);
q27.order.forEach(function (item) {
  if (!item.from) return;
  assert.strictEqual(item.mlp, 'mlp');
});
var gdn = seg(q27, 1);
assert.ok(gdn.steps.some(function (step) { return step.parallel; }));
assert.strictEqual(gdn.steps[2].id, 'core');
assert.strictEqual(gdn.steps[2].name, 'qwen_gdn_attention_core');
assert.ok(ids(gdn.steps).indexOf('conv') >= 0);
assert.ok(ids(gdn.steps.filter(function (step) { return step.id !== 'core'; })).indexOf('conv') < 0);
assert.ok(names(gdn.steps).indexOf('triton_split_qkv_rmsnorm_mrope') < 0);
var full = seg(q27, 4);
assert.ok(names(full.steps).indexOf('qwen_gdn_attention_core') < 0);
assert.ok(names(full.steps).indexOf('triton_split_qkv_rmsnorm_mrope') >= 0);
var split = null;
walk(full.steps, function (step) { if (step.name === 'triton_split_qkv_rmsnorm_mrope') split = step; });
assert.ok(split.inner);
assert.ok(!split.inner[0].parallel[0][0].profile, '27B 的 qn/kn 没有 profile');
assert.strictEqual(full.steps[full.steps.length - 1].id, 'down');

['qwen3_x_35b', 'qwen3_5', 'qwen3_8'].forEach(function (id) {
  docs[id].order.forEach(function (item) {
    if (item.from) assert.strictEqual(item.mlp, 'moe', id);
  });
});
assert.strictEqual(seg(docs.qwen3_x_35b, 1).to, 3);
assert.strictEqual(seg(docs.qwen3_x_35b, 4).from, 4);
assert.strictEqual(seg(docs.qwen3_5, 60).to, 60);
assert.strictEqual(seg(docs.qwen3_8, 92).to, 92);

var q8 = seg(docs.qwen3_8, 4);
assert.ok(names(q8.steps).indexOf('triton_split_qkv_rmsnorm_mrope') < 0);
['qn', 'kn', 'rope'].forEach(function (id) {
  var hit = null;
  walk(q8.steps, function (step) { if (step.id === id) hit = step; });
  assert.ok(hit && hit.profile && !hit.inner, '2.4T ' + id + ' 在外层');
});
var qn = null;
var rope = null;
walk(q8.steps, function (step) {
  if (step.id === 'qn') qn = step;
  if (step.id === 'rope') rope = step;
});
assert.deepStrictEqual(qn.profile, ['GemmaRmsNorm']);
assert.deepStrictEqual(rope.profile, ['_triton_rope']);

/* DeepSeek-V4 */
var flash = docs.deepseek_v4_flash;
var flashL1 = seg(flash, 1);
assert.deepStrictEqual([flashL1.from, flashL1.to, flashL1.attn, flashL1.mlp], [1, 2, 'swa', 'moe_hash']);
assert.deepStrictEqual([seg(flash, 3).from, seg(flash, 3).to, seg(flash, 3).attn, seg(flash, 3).mlp], [3, 3, 'c4', 'moe_hash']);
assert.deepStrictEqual([seg(flash, 4).from, seg(flash, 4).to, seg(flash, 4).attn, seg(flash, 4).mlp], [4, 4, 'c128', 'moe']);
var flashTop = flashL1.steps.map(function (step) { return step.name || ''; });
function pos(list, name, from) {
  return list.indexOf(name, from || 0);
}
assert.strictEqual(flashTop[0], 'npu_hc_pre_v2');
assert.strictEqual(flashTop[1], 'npu_rms_norm');
var sfaAt = pos(flashTop, 'npu_sparse_attn_sharedkv');
var post1 = pos(flashTop, 'npu_hc_post');
var pre2 = pos(flashTop, 'npu_hc_pre_v2', 1);
var castAt = pos(flashTop, 'npu_rms_norm_cast');
var post2 = pos(flashTop, 'npu_hc_post', post1 + 1);
assert.ok(sfaAt > 1 && sfaAt < post1);
assert.ok(pre2 > post1 && pre2 < castAt && castAt < post2);
assert.strictEqual(flashL1.steps[post2 - 1].id, 'fuse');
assert.strictEqual(flashTop[post2], 'npu_hc_post');
assert.ok(flashL1.steps[0].inner && flashL1.steps[0].inner.length);
assert.ok(names(flashL1.steps[0].inner).indexOf('inv_rms') >= 0);
assert.ok(flashL1.steps.every(function (step) { return step.name !== 'inv_rms'; }));

assert.ok(ids(seg(flash, 3).steps).indexOf('li') >= 0);
assert.ok(names(seg(flash, 3).steps).indexOf('compressor') >= 0);
assert.ok(seg(flash, 3).steps.some(function (step) { return step.parallel; }));
assert.ok(ids(seg(flash, 4).steps).indexOf('li') < 0, 'C128 没有 Indexer');
assert.ok(names(seg(flash, 4).steps).indexOf('compressor') >= 0);
assert.ok(ids(flashL1.steps).indexOf('li') < 0);
assert.ok(names(flashL1.steps).indexOf('compressor') < 0);
var flashLast = flash.order.filter(function (item) { return item.to === 43; })[0];
assert.strictEqual(flashLast.attn, 'c4');
assert.strictEqual(flashLast.mlp, 'moe');

var pro = docs.deepseek_v4_pro;
assert.deepStrictEqual([seg(pro, 1).from, seg(pro, 1).to, seg(pro, 1).attn, seg(pro, 1).mlp], [1, 2, 'c128', 'moe_hash']);
assert.deepStrictEqual([seg(pro, 3).attn, seg(pro, 3).mlp], ['c4', 'moe_hash']);
assert.strictEqual(pro.order.filter(function (item) { return item.to === 61; })[0].attn, 'c4');

/* DeepSeek-V4.1 */
var v41 = docs.deepseek_v41_flash;
var v41Top = seg(v41, 1).steps.map(function (step) { return step.name || ''; });
assert.strictEqual(v41Top[0], 'npu_hc_pre_v3');
assert.ok(v41Top.indexOf('npu_hc_pre_v3', 1) > v41Top.indexOf('npu_hc_post'));
function has(steps, name) { return names(steps).indexOf(name) >= 0; }
assert.ok(has(seg(v41, 3).steps, 'compressor'));
assert.ok(ids(seg(v41, 3).steps).indexOf('qli') >= 0);
assert.ok(!has(seg(v41, 4).steps, 'compressor'));
assert.ok(ids(seg(v41, 4).steps).indexOf('qli') < 0);
assert.notStrictEqual(JSON.stringify(seg(v41, 21).steps), JSON.stringify(seg(v41, 25).steps));
assert.notStrictEqual(JSON.stringify(seg(v41, 25).steps), JSON.stringify(seg(v41, 22).steps));
assert.notStrictEqual(JSON.stringify(seg(v41, 21).steps), JSON.stringify(seg(v41, 22).steps));
assert.ok(has(seg(v41, 21).steps, 'compressor'));
assert.ok(!has(seg(v41, 25).steps, 'compressor'));
assert.ok(ids(seg(v41, 25).steps).indexOf('qli') >= 0);
assert.strictEqual(seg(v41, 2).engram, true);
assert.strictEqual(seg(v41, 2).from, 2);
assert.strictEqual(seg(v41, 15).engram, true);
assert.ok(!seg(v41, 1).engram);
assert.ok(!seg(v41, 3).engram);
assert.ok(names(seg(v41, 2).steps).indexOf('fused_engram_gate') < 0);
var fnorm = v41.order.filter(function (item) { return item.id === 'fnorm'; })[0];
assert.strictEqual(fnorm.name, 'HC Collapse + Norm');
assert.strictEqual(fnorm.steps[0].name, 'hc_collapse');
assert.strictEqual(fnorm.steps[1].name, 'npu_rms_norm');
var moeTail = seg(v41, 1).steps;
assert.strictEqual(moeTail[moeTail.length - 2].id, 'fuse');
assert.strictEqual(moeTail[moeTail.length - 1].name, 'npu_hc_post');
assert.ok(!moeTail[moeTail.length - 2].parallel);

var sigs = ex.buildSignatures(EXPECTED.map(function (id) { return docs[id]; }));
assert.strictEqual(sigs.length, 8);
var onDiskSig = require('../../frontend/workload-analysis/js/structure-sig.js');
assert.deepStrictEqual(onDiskSig, sigs, 'structure-sig.js 与导出签名不一致');
var glm = sigs.filter(function (s) { return s.id === 'glm5'; })[0];
assert.strictEqual(glm.segments.filter(function (s) { return s.from === 4; })[0].attn, 'sfa');
assert.strictEqual(glm.segments.filter(function (s) { return s.from === 7; })[0].attn, 'dsa');
var pro = sigs.filter(function (s) { return s.id === 'deepseek_v4_pro'; })[0];
var flash = sigs.filter(function (s) { return s.id === 'deepseek_v4_flash'; })[0];
assert.ok(pro.segments[0].markers.indexOf('Compressor') >= 0);
assert.ok(flash.segments[0].markers.indexOf('Compressor') < 0);

console.log('structure ' + EXPECTED.length + ' models ok');

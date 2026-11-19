'use strict';

// 把 structure/*.json 收成浏览器可注入的路径。只留 profile。
// 融合节点同时留下外层 profile 和 inner：匹配时两条路都算同一步。

var fs = require('fs');
var path = require('path');

var STRUCT = path.join(__dirname, '..', '..', 'vllm-model-visualize', 'structure');
var OUT = path.join(__dirname, 'structure-path.js');

var CATALOG = {
  glm5: { modelId: 'GLM5.2', chain: 'glm' },
  qwen3_x_27B: { modelId: 'Qwen3.6-27B', chain: 'qwen' },
  qwen3_x_35b: { modelId: 'Qwen3.5-35B', chain: 'qwen' },
  qwen3_5: { modelId: 'Qwen3.5-397B', chain: 'qwen' },
  qwen3_8: { modelId: 'Qwen3.8-2.4T', chain: 'qwen' },
  deepseek_v4_flash: { modelId: 'DeepSeek-V4-Flash', chain: 'hc' },
  deepseek_v4_pro: { modelId: 'DeepSeek-V4-Pro', chain: 'hc' },
  deepseek_v41_flash: { modelId: 'DeepSeek-V4.1-Flash', chain: 'hc' }
};

function needlesOf(profile) {
  var list = [];
  (profile || []).forEach(function (p) {
    var s = String(p || '').toLowerCase();
    if (s.length < 4 || list.indexOf(s) >= 0) return;
    list.push(s);
  });
  return list;
}

function compileStep(step) {
  if (!step) return null;
  if (step.parallel) {
    var branches = [];
    step.parallel.forEach(function (branch) {
      var steps = [];
      (branch || []).forEach(function (node) {
        var compiled = compileStep(node);
        if (compiled) steps.push(compiled);
      });
      if (steps.length) branches.push(steps);
    });
    return branches.length ? { a: branches } : null;
  }
  var node = {};
  var needles = needlesOf(step.profile);
  if (needles.length) node.p = needles;
  if (step.inner && step.inner.length) {
    var inner = [];
    step.inner.forEach(function (child) {
      var compiled = compileStep(child);
      if (compiled) inner.push(compiled);
    });
    if (inner.length) node.i = inner;
  }
  if (!node.p && !node.i && !node.a) return null;
  return node;
}

function compileDoc(doc) {
  var meta = CATALOG[doc.id];
  if (!meta) return null;
  var segments = [];
  var layers = 0;
  (doc.order || []).forEach(function (item) {
    if (!item.from) return;
    var steps = [];
    (item.steps || []).forEach(function (step) {
      var compiled = compileStep(step);
      if (compiled) steps.push(compiled);
    });
    if (!steps.length) return;
    segments.push({
      from: item.from,
      to: item.to,
      attn: item.attn,
      mlp: item.mlp,
      engram: !!item.engram,
      steps: steps
    });
    if (item.to > layers) layers = item.to;
  });
  return {
    id: doc.id,
    modelId: meta.modelId,
    chain: meta.chain,
    layers: layers,
    segments: segments
  };
}

var paths = fs.readdirSync(STRUCT).filter(function (name) { return name.endsWith('.json'); }).sort().map(function (name) {
  return compileDoc(JSON.parse(fs.readFileSync(path.join(STRUCT, name), 'utf8')));
}).filter(Boolean);

var body = JSON.stringify(paths);
var js = '/* structure-path.js — 由 build-structure-path.js 从 structure/*.json 生成。\n' +
  ' * 每个层段的 steps 保留顺序。p 是这一步的 profiling 名称，整段保留。\n' +
  ' * i 是融合拆开后的同一步。a 是 parallel 分支，分支之间不分先后。 */\n' +
  '(function (root) {\n' +
  "  'use strict';\n" +
  '  var PATHS = ' + body + ';\n' +
  '  root.PA = root.PA || {};\n' +
  '  root.PA.structurePath = PATHS;\n' +
  "  if (typeof module !== 'undefined' && module.exports) module.exports = PATHS;\n" +
  "})(typeof globalThis !== 'undefined' ? globalThis : typeof window !== 'undefined' ? window : typeof self !== 'undefined' ? self : this);\n";
fs.writeFileSync(OUT, js);
console.log('models', paths.length, 'bytes', js.length);
paths.forEach(function (p) {
  console.log(p.id, p.modelId, 'layers', p.layers, 'segments', p.segments.length);
});

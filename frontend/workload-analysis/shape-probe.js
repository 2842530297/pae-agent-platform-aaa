/* shape-probe.js — 用 Input Shapes 的序列长度维度判别各 chunk Prefill/Decode（只读）
 * 用法：node shape-probe.js <rank 目录> [算子名子串]
 * 对每个 chunk：取注意力类算子（默认 SparseAttnSharedkv / PromptFlashAttention /
 * FlashAttentionScore / PagedAttention 命中者）首个出现的行，打印其 Input Shapes，
 * 并尝试提取最大的数值维度作为 seq 证据。 */
'use strict';
const fs = require('fs');
const path = require('path');
const csv = require('./js/csv.js');
const m = require('./js/models.js');
const pw = require('./js/parse.worker.js');

const SEM = m.SEMANTICS;

const root = process.argv[2];
const opSub = process.argv[3] || null;
const po = path.join(root, 'ASCEND_PROFILER_OUTPUT');
const kd = fs.readdirSync(po).filter(function (f) {
  return f.toLowerCase().indexOf('kernel_detail') >= 0;
})[0];
const text = fs.readFileSync(path.join(po, kd || 'kernel_details.csv'), 'utf8');
const rows = csv.parseCsvText(text);
const map = csv.buildHeaderMap(rows[0], SEM.headers.kernel);
const hasShapes = map.has('shapes');
console.log('shapes 列: ' + (hasShapes ? '有' : '无') + ' · 行数 ' + (rows.length - 1));

let minStart = Infinity;
const rawS = new Array(rows.length);
for (let ri = 1; ri < rows.length; ri++) {
  const s = csv.num(map.get(rows[ri], 'start'));
  rawS[ri] = (s === null) ? NaN : s;
  if (s !== null && s < minStart) minStart = s;
}
if (!isFinite(minStart)) minStart = 0;

const r = pw.parseText(text, path.basename(root));
const seg = r.seg;
const TARGETS = opSub ? [opSub] :
  ['SparseAttnSharedkv', 'PromptFlashAttention', 'FlashAttentionScore', 'PagedAttention',
   'SparseFlashAttention', 'LightningIndexer', 'IncreAttention'];

seg.passes.forEach(function (p, pi) {
  const found = {};
  for (let ri = 1; ri < rows.length; ri++) {
    if (isNaN(rawS[ri])) continue;
    const s = rawS[ri] - minStart;
    if (s < p.s || s > p.e) continue;
    const nm = map.getTrim(rows[ri], 'name');
    if (!nm) continue;
    for (let t = 0; t < TARGETS.length; t++) {
      if (nm.indexOf(TARGETS[t]) >= 0 && !found[TARGETS[t]]) {
        const sh = map.getTrim(rows[ri], 'shapes') || '';
        found[TARGETS[t]] = { nm: nm, sh: sh.slice(0, 180), dur: csv.num(map.get(rows[ri], 'dur')) };
      }
    }
  }
  console.log('\nchunk ' + (pi + 1) + (p.sampling ? '(采样)' : '') + ' ' + Math.round((p.e - p.s) / 1000) + 'ms：');
  Object.keys(found).forEach(function (k) {
    console.log('  [' + k + '] ' + found[k].nm.slice(0, 60) + ' dur=' + found[k].dur + 'µs');
    console.log('    ' + found[k].sh);
  });
  if (!Object.keys(found).length) console.log('  （无目标算子）');
});

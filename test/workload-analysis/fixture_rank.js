#!/usr/bin/env node
/* 真实 Profiling 样本：单卡 dp0_pp0 rank0（GLM5.1 PP 前 20/78 层，27 个 Prefill）。
 * 源包 test/workload-analysis/fixtures/…_ascend_pt.zip，只读其中 kernel_details.csv。 */
'use strict';

var fs = require('fs');
var path = require('path');
var execFileSync = require('child_process').execFileSync;

var APP = path.join(__dirname, '..', '..', 'frontend', 'workload-analysis');
var csv = require(path.join(APP, 'js/csv.js'));
var models = require(path.join(APP, 'js/models.js'));
var stats = require(path.join(APP, 'js/stats.js'));
var pw = require(path.join(APP, 'js/parse.worker.js'));
var dataset = require(path.join(APP, 'js/dataset.js'));

var ZIP = path.join(__dirname, 'fixtures',
  'dp0_pp0_tp0_dcp0_ep0_rank0_2975203_20260610033559857_ascend_pt.zip');
var INNER = 'dp0_pp0_tp0_dcp0_ep0_rank0_2975203_20260610033559857_ascend_pt/ASCEND_PROFILER_OUTPUT/kernel_details.csv';
var DIR = 'dp0_pp0_tp0_dcp0_ep0_rank0_2975203_20260610033559857_ascend_pt';

var fail = 0;
function ok(cond, msg) {
  if (cond) return;
  fail++;
  console.error('  ✗ ' + msg);
}

function readZipText(zip, inner) {
  try {
    return execFileSync('unzip', ['-p', zip, inner], { maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' });
  } catch (e) {
    // Windows 无 unzip 时回退到 venv/system python 的 zipfile（保持同一读取语义）
    var py = [path.join(__dirname, '..', '..', '.venv', 'Scripts', 'python.exe'), 'python3', 'python']
      .find(function (p) { return p === 'python3' || p === 'python' || fs.existsSync(p); });
    var script = 'import sys,zipfile; sys.stdout.buffer.write(zipfile.ZipFile(sys.argv[1]).read(sys.argv[2]))';
    return execFileSync(py, ['-c', script, zip, inner], { maxBuffer: 16 * 1024 * 1024, encoding: 'utf8' });
  }
}

var text = readZipText(ZIP, INNER);
ok(text.startsWith('Device_id,Model ID,'), '表头以 Device_id,Model ID 开头');

var rows = csv.parseCsvText(text);
var map = csv.buildHeaderMap(rows[0], models.SEMANTICS.headers.kernel);
var ag = stats.aggregate({ rows: rows, map: map, minStart: 0, scope: stats.scopeAll(), sem: models.SEMANTICS });
ok(ag.nRows === 29916, '算子行数 = ' + ag.nRows);
var groups = (ag.groups || []).slice().sort(function (a, b) { return b.durTotal - a.durTotal; });
ok(groups[0] && groups[0].name === 'AivKernel' && groups[0].count === 729, '总耗时最高算子 AivKernel ×729');
ok(groups[0] && Math.abs(groups[0].durTotal - 412702.33) < 0.02, 'AivKernel 总耗时 us = ' + (groups[0] && groups[0].durTotal));
ok(groups.some(function (g) { return g.name === 'DispatchFFNCombine'; }), '含 DispatchFFNCombine');

var parsed = pw.parseText(text, DIR);
ok(parsed.seg && !parsed.err, 'parseText 无错误');
ok(parsed.seg.mode === 'layered' && parsed.seg.scheme === 'glm', '分层 scheme=glm');
ok(parsed.seg.windows.length === 999 && parsed.seg.passes.length === 27, '999 窗 / 27 个 pass');
ok(parsed.seg.passes.every(function (p) { return p.phase === 'prefill' && !p.sampling; }), '27 个 pass 都是 Prefill');

var rec = dataset.assemble({
  form: 'whole',
  ranks: [{ key: 'k', dir: DIR, seg: parsed.seg, dp: 0, pp: 0, tp: 0, dcp: 0, ep: 0, rn: 0 }],
  models: models.MODELS,
  sem: models.SEMANTICS,
  name: DIR
});
ok(rec.form === 'whole' && rec.mode === 'layered' && rec.confidence === 'exact', 'whole / layered / exact');
ok(rec.model && rec.model.id === 'GLM5.1' && rec.layers === 78, '模型 GLM5.1，整模型 78 层');
ok(rec.ppPrefix && rec.ppPrefix.stage === 4 && rec.ppPrefix.layers === 20 && rec.ppPrefix.total === 78 && rec.ppPrefix.tail === false,
  '单卡覆盖前 20/78 层');
ok(rec.summary.nModelPass === 27 && rec.summary.nSamplingPass === 0, '27 个主模型 pass，无采样 pass');
ok(rec.passes.every(function (p) { return p.phase === 'prefill'; }) && !rec.passes.some(function (p) { return p.phase === 'decode'; }),
  '组装结果没有 Decode');
ok(rec.warnings.some(function (w) { return w.indexOf('单卡为 PP 分片') === 0; }), '提示单卡为 PP 分片');

console.log(fail === 0 ? 'fixture_rank ok' : 'fixture_rank FAILED ' + fail);
process.exit(fail === 0 ? 0 : 1);

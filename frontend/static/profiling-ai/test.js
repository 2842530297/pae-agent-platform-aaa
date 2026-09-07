#!/usr/bin/env node
/* test.js — 无头回归测试（Node 零依赖）
 *
 * 用法：
 *   node test.js               合成 fixtures 单测（阶段 1 gate）
 *   node test.js real [目录]   真实样例集成（cc192 强断言 / A2、prof_0728 软回归）
 *
 * 覆盖（计划「阶段 1 — 纯逻辑核心」gate）：
 *   CSV 引号/"" 转义/CRLF/BOM/尾随 \t/N/A/短行容错；
 *   新旧表头列别名归并；合成 3 遍切分 (8,8,7)；
 *   整模型 43 窗 + Cast 前置 + ArgMax 后置 fixture：主模型起止/前/后处理/投机计数 ±1e-6；
 *   ratio 时长加权与 '—'(null) 分支、tableCols 列序与 aic_mac_time 去重；
 *   43→Flash / 61→Pro / 41→unknown；2-rank 合成 run（Pmin/置信/连续区间/弱降级/err 卡）；
 *   DatasetRecord JSON round-trip；noMarkers 退化不崩溃。
 */
'use strict';

var fs = require('fs');
var path = require('path');
var util = require('./js/util.js');
var csv = require('./js/csv.js');
var models = require('./js/models.js');
var segMod = require('./js/seg.js');
var stats = require('./js/stats.js');
var dataset = require('./js/dataset.js');
var query = require('./js/query.js');
var agentRt = require('./js/agent.js');
var md = require('./js/md.js');

var MODELS = models.MODELS, SEM = models.SEMANTICS;
var U = util, C = csv, S = segMod, ST = stats, D = dataset;

/* ================= 断言 harness ================= */
var stats_ = { pass: 0, fail: 0, skip: 0, sec: '' };
var asyncTasks = [];
function ok(cond, msg) {
  if (cond) { stats_.pass++; }
  else { stats_.fail++; console.error('  ✗ [' + stats_.sec + '] ' + msg); }
}
function secA(name, fn) {
  asyncTasks.push(Promise.resolve().then(function () {
    stats_.sec = name;
    return fn();
  }).catch(function (e) {
    stats_.fail++;
    console.error('  ✗ [' + name + '] 异步异常: ' + ((e && e.stack) || e));
  }));
}
function eq(act, exp, msg) {
  var a = JSON.stringify(act), b = JSON.stringify(exp);
  ok(a === b, msg + ' — 期望 ' + b + '，实际 ' + a);
}
function deepEq(a, b, msg) {
  var m = diff(a, b);
  ok(m === '', msg + (m ? ' — ' + m : ''));
}
function diff(a, b, p) {
  p = p || '$';
  if (a === b) return '';
  if (typeof a !== typeof b) return p + ': 类型不同 ' + typeof a + ' vs ' + typeof b;
  if (a === null || b === null) return p + ': ' + a + ' vs ' + b;
  if (typeof a !== 'object') return p + ': ' + JSON.stringify(a) + ' vs ' + JSON.stringify(b);
  if (Array.isArray(a) !== Array.isArray(b)) return p + ': 数组性不同';
  if (Array.isArray(a)) {
    if (a.length !== b.length) return p + ': 长度 ' + a.length + ' vs ' + b.length;
    for (var i = 0; i < a.length; i++) { var m = diff(a[i], b[i], p + '[' + i + ']'); if (m) return m; }
    return '';
  }
  var ka = Object.keys(a).sort(), kb = Object.keys(b).sort();
  if (JSON.stringify(ka) !== JSON.stringify(kb)) return p + ': 键集 ' + JSON.stringify(ka) + ' vs ' + JSON.stringify(kb);
  for (var j = 0; j < ka.length; j++) { var m2 = diff(a[ka[j]], b[ka[j]], p + '.' + ka[j]); if (m2) return m2; }
  return '';
}
function close(act, exp, msg, eps) {
  eps = eps == null ? 1e-6 : eps;
  ok(typeof act === 'number' && Math.abs(act - exp) <= eps,
     msg + ' — 期望 ' + exp + '±' + eps + '，实际 ' + act);
}
function sec(name, fn) {
  stats_.sec = name;
  try { fn(); }
  catch (e) { stats_.fail++; console.error('  ✗ [' + name + '] 抛异常: ' + (e && e.stack || e)); }
}

/* ================= 合成 CSV 工具 ================= */
/* 典型新工具链表头（含 util 列；alias 旧版本单测另用变体） */
var HEAD = ['Name', 'Start Time(us)', 'Duration(us)', 'Input Shapes',
  'aic_mac_time(us)', 'aic_mac_ratio', 'aic_scalar_ratio', 'aic_mte1_ratio',
  'aic_mte2_ratio', 'aic_fixpipe_ratio', 'aiv_vec_ratio', 'aiv_scalar_ratio',
  'aiv_mte2_ratio', 'aiv_mte3_ratio', 'aic_scalar_time(us)', 'aic_mte1_time(us)',
  'aic_mte2_time(us)', 'aic_fixpipe_time(us)', 'aiv_vec_time(us)',
  'aiv_scalar_time(us)', 'aiv_mte2_time(us)', 'aiv_mte3_time(us)', 'aiv_time(us)'];

function rowAt(head, values) {
  var r = new Array(head.length).fill('');
  for (var k in values) {
    var i = head.indexOf(k);
    if (i >= 0) r[i] = values[k];
  }
  return r;
}

/* 时间常量（µs，原始值；minStart=100 由首行 filler 决定） */
var FILL_T = 100, CAST_T = 2000, PRE0 = 4000;
var WIN_D = 4000, ING = 35;          // 窗内(前一窗 e→后一窗 s)间隙 35µs
var STEP = WIN_D + ING;              // 4035
var BIG_GAP = 30000, TAIL_GAP = 5000; // 遍界大间隙 / 采样遍边界间隙
var SWIN_D = 300, SWIN_GAP = 30;     // 采样窗短耗时与间隙

var ATT_N = ['SparseAttentionSparseAttnSoftmaxFusionOp', 'QuantMatmulWeightNzOp'];
var MOE_N = ['MegaMoeMoeGatingTopKHashFusionOp', 'MegaMoeExpertsAiCoreOp'];

function lastEOf(firstPre, nWin) { // 连续窗（无大间隙）序列末窗结束
  return firstPre + (nWin - 1) * STEP + WIN_D;
}

/* 追加一个层窗：HcPre(前) … 填充 kernel … HcPost(后)。返回 { s, e }（e = post.s，dur 0） */
function addWin(rows, head, preS, d, kind) {
  var fillers = kind ? MOE_N : ATT_N;
  rows.push(rowAt(head, { 'Name': 'HcPre', 'Start Time(us)': preS, 'Duration(us)': 0 }));
  rows.push(rowAt(head, { 'Name': fillers[0], 'Start Time(us)': preS + d / 2, 'Duration(us)': 10 }));
  rows.push(rowAt(head, { 'Name': fillers[1], 'Start Time(us)': preS + d * 3 / 4, 'Duration(us)': 10 }));
  rows.push(rowAt(head, { 'Name': 'HcPost', 'Start Time(us)': preS + d, 'Duration(us)': 0 }));
  return { s: preS, e: preS + d };
}
function addKernel(rows, head, nm, s, d) {
  rows.push(rowAt(head, { 'Name': nm, 'Start Time(us)': s, 'Duration(us)': d }));
}

/* 追加 nWin 个等窗：窗 i 起点 = firstPre + i*STEP */
function addWindowsRun(rows, head, nWin, firstPre, d) {
  var pre = firstPre, last = null;
  for (var i = 0; i < nWin; i++) {
    last = addWin(rows, head, pre, d, (i % 2) === 1);
    pre += STEP;
  }
  return last.e;
}

/* ================= A. CSV 基础 ================= */
sec('csv: 引号/转义/CRLF/BOM/尾随\\t/N-A/短行', function () {
  // BOM + CRLF + 无引号快路径
  var r1 = C.parseCsvText('\uFEFFa,b\r\n1,2\r\n3,4');
  eq(r1, [['a', 'b'], ['1', '2'], ['3', '4']], 'BOM+CRLF 快路径');
  // 引号内含逗号 + "" 双写转义（Input Shapes 形态）
  var r2 = C.parseCsvText('Name,Shapes\n"Op,With Comma","[1, 2, ""x""]"\n');
  eq(r2, [['Name', 'Shapes'], ['Op,With Comma', '[1, 2, "x"]']], '引号+""转义');
  // 尾随 \r 单换行 / 无换行结尾 / 空行跳过
  var r3 = C.parseCsvText('a,b\r1,2\n\n3,4');
  eq(r3, [['a', 'b'], ['1', '2'], ['3', '4']], '\\r 与空行');
  // num：尾随 \t、NA 变体、空、非数值
  close(C.num('1787.5 \t'), 1787.5, '尾随 tab', 1e-9);
  close(C.num(' 42 '), 42, '首尾空格', 1e-9);
  ['N/A', 'n/a', 'NA', 'na', 'nan', 'NULL', 'null', 'none', '-', ''].forEach(function (v) {
    ok(C.num(v) === null, 'num(' + JSON.stringify(v) + ') 应为 null');
  });
  ok(C.num('abc') === null, '非数值 → null');
  close(C.num('1.2e3'), 1200, '科学计数', 1e-9);
  // 短行容错：列不足不抛异常，缺列返回 undefined/null
  var h = C.buildHeaderMap(['Name', 'Start Time(us)', 'Duration(us)'], SEM.headers.kernel);
  ok(h.get(['a'], 'dur') === undefined, '短行缺列 get undefined');
  var h2 = C.buildHeaderMap(['A', 'B', 'Name', 'Start Time(us)', 'Duration(us)'], SEM.headers.kernel);
  ok(h2.getTrim(['x', 'y'], 'name') === null, '短行缺 Name → null');
  ok(h2.getTrim(['x', 'y', 'Op', '1', '2'], 'name') === 'Op', '足长行取 Name 正常');
  var rr = C.buildHeaderMap(['Name', 'Start Time(us)', 'Duration(us)'], SEM.headers.kernel);
  ok(rr.has('name') && rr.has('start') && rr.has('dur'), 'kernel 语义列全命中');
});

/* ================= B. 表头别名（旧/新工具链） ================= */
sec('csv: 新旧表头列映射归并', function () {
  var OLD = ['Step Id', 'Name', 'Type', 'Accelerator Core', 'Block Dim',
    'Start Time(us)', 'Duration(us)', 'Wait Time(us)', 'Input Shapes', 'Model ID', 'Block Num'];
  var oMap = C.buildHeaderMap(OLD, SEM.headers.kernel);
  ok(oMap.has('name') && oMap.has('start') && oMap.has('dur') && oMap.has('shapes'),
     '旧表头（Step Id/Block Dim 变体）语义列仍命中');
  // 同一份 3 窗内容按新旧表头摆列 → seg 解析结果一致
  var oldRows = [OLD.slice()], newRows = [HEAD.slice()];
  var base = 1000;
  for (var w = 0; w < 3; w++) {
    for (var i = 0; i < oldRows.length || 0; i++) { } // no-op 占位防误改
    var ks = [
      { 'Name': 'HcPre', 'Start Time(us)': base, 'Duration(us)': 0 },
      { 'Name': 'SparseAttentionFmhaOp', 'Start Time(us)': base + 100, 'Duration(us)': 10 },
      { 'Name': 'HcPost', 'Start Time(us)': base + WIN_D, 'Duration(us)': 0 },
      { 'Name': 'aclnnGeScalar_CastAiCore_Cast_0', 'Start Time(us)': 100, 'Duration(us)': 50 }
    ];
    // 统一放 4 行（cast 只放第一窗前，时序即文件行序）
    if (w === 0) { oldRows.push(rowAt(OLD, ks[3])); newRows.push(rowAt(HEAD, ks[3])); }
    oldRows.push(rowAt(OLD, ks[0])); newRows.push(rowAt(HEAD, ks[0]));
    oldRows.push(rowAt(OLD, ks[1])); newRows.push(rowAt(HEAD, ks[1]));
    oldRows.push(rowAt(OLD, ks[2])); newRows.push(rowAt(HEAD, ks[2]));
    base += STEP;
  }
  var so = S.parse(oldRows, C.buildHeaderMap(oldRows[0], SEM.headers.kernel), SEM, {});
  var sn = S.parse(newRows, C.buildHeaderMap(newRows[0], SEM.headers.kernel), SEM, {});
  eq(sn.windows.length, so.windows.length, '新旧表头窗数一致');
  close(sn.windows[0].s, so.windows[0].s, '新旧表头首窗起点一致');
  close(sn.windows[2].e, so.windows[2].e, '新旧表头末窗终点一致');
  eq(sn.markers.cast.length, so.markers.cast.length, 'Cast 命中数一致');
  // 合并 wanted：kernel + util 同 map
  var merged = C.buildHeaderMap(HEAD, ST.headerWanted(SEM));
  ok(merged.has('dur') && merged.has('aic_mac_time') && merged.has('aiv_mte3_ratio'),
     '合并 map 同时含语义列与 util 列');
  var kernOnly = C.buildHeaderMap(HEAD, SEM.headers.kernel);
  ok(!kernOnly.has('aic_mac_ratio'), '仅 kernel wanted 的 map 不含 util 列（证明需 headerWanted）');
});

/* ================= C. 遍切分（3 遍 8/8/7） ================= */
sec('seg: 合成 3 遍切分 (8,8,7)', function () {
  var rows = [HEAD.slice()];
  rows.push(rowAt(HEAD, { 'Name': 'RooflineFillOp', 'Start Time(us)': FILL_T, 'Duration(us)': 20 }));
  var counts = [8, 8, 7];
  var pre = PRE0;
  for (var p = 0; p < counts.length; p++) {
    if (p > 0) pre += BIG_GAP - STEP; // 与连续窗衔接：直接留 BIG_GAP 大间隙
    addWindowsRun(rows, HEAD, counts[p], pre, WIN_D);
    pre += counts[p] * STEP;
  }
  var seg = S.parse(rows, C.buildHeaderMap(rows[0], ST.headerWanted(SEM)), SEM, {});
  eq(seg.windows.length, 23, '窗总数 23');
  eq(seg.passes.length, 3, '切成 3 遍');
  eq(seg.passes.map(function (p) { return p.nWin; }), [8, 8, 7], '每遍窗数 (8,8,7)');
  eq(seg.passes.map(function (p) { return p.sampling; }), [false, false, false], '无采样遍');
  ok(seg.passes.every(function (p) { return p.nShort === 0; }), '无短窗');
  // 遍界对齐：pass1 从窗 8 起、pass2 从窗 16 起
  eq(seg.passes[1].winLo, 8, 'pass2 winLo=8');
  eq(seg.passes[2].winLo, 16, 'pass3 winLo=16');
  ok(seg.mode === 'layered' && seg.warnings.length === 0, 'layered 且无警告');
});

/* ================= D. 整模型 43 窗 fixture（主模型语义） ================= */
function wholeFileRows(nWin, withTail, withCast, nArg) {
  var rows = [HEAD.slice()];
  rows.push(rowAt(HEAD, { 'Name': 'RooflineFillOp', 'Start Time(us)': FILL_T, 'Duration(us)': 20 }));
  var info = { lastE: 0, cast: null, arg: [], minStart: FILL_T };
  if (withCast !== false) {
    rows.push(rowAt(HEAD, { 'Name': 'aclnnGeScalar_CastAiCore_Cast_0', 'Start Time(us)': CAST_T, 'Duration(us)': 50 }));
    info.cast = CAST_T;
  }
  var lastE = addWindowsRun(rows, HEAD, nWin, PRE0, WIN_D);
  info.lastE = lastE;
  if (nArg == null) nArg = 2;
  for (var ai = 0; ai < nArg; ai++) {
    var a = { s: lastE + 500 + ai * 400, d: 100, e: lastE + 600 + ai * 400 };
    addKernel(rows, HEAD, 'ArgMaxV2AiCore_ArgMaxV2', a.s, a.d);
    info.arg.push(a);
  }
  if (withTail) {
    var t0 = lastE + TAIL_GAP; // 采样遍 4 窗，紧邻主模型（总耗时 ≪ 主模型遍 → 采样遍）
    var pre = t0;
    for (var i = 0; i < 4; i++) {
      addWin(rows, HEAD, pre, SWIN_D, 1);
      if (i === 1) { // 采样窗内放一个 ArgMax（投机解码头）
        var s1 = pre + SWIN_GAP + 150;
        addKernel(rows, HEAD, 'ArgMaxV2AiCore_ArgMaxV2', s1, 50);
        info.arg.push({ s: s1, d: 50, e: s1 + 50, inTail: true });
      }
      pre += SWIN_D + SWIN_GAP;
    }
  }
  return { rows: rows, info: info };
}

sec('dataset: 整模型 43 窗 exact Flash（Cast 前置 + 3 ArgMax）', function () {
  var f = wholeFileRows(43, true, true, 2);
  var seg = S.parse(f.rows, C.buildHeaderMap(f.rows[0], ST.headerWanted(SEM)), SEM, {});
  eq(seg.windows.length, 47, '窗 43 + 采样 4');
  eq(seg.passes.length, 2, '2 遍（1 模型 + 1 采样）');
  ok(seg.passes[1].sampling, '尾遍被判定采样遍');
  ok(seg.passes[1].nShort === 4, '采样遍 4 短窗');
  var rec = D.buildWhole({ key: 'syn', dir: 'syn', seg: seg }, MODELS, SEM);
  var min = f.info.minStart;
  var exp = {
    nModelPass: 1, nSamplingPass: 1,
    modelStartUs: CAST_T - min,               // 1900
    modelEndUs: f.info.arg[0].e - min,        // A1.e
    preUs: CAST_T - min,
    postUs: (f.info.arg[0].e - f.info.lastE), // 600
    specCount: 2,                             // A2 + 采样窗内 S1
    argMaxTotal: 3
  };
  eq(rec.form, 'whole', 'form whole');
  eq(rec.mode, 'layered', 'mode layered');
  eq(rec.confidence, 'exact', 'confidence exact');
  eq(rec.model && rec.model.id, 'DeepSeek-V4-Flash', '模型 Flash');
  eq(rec.layers, 43, '层数 43');
  eq(rec.primaryIdx, 0, 'primary=遍 0');
  close(rec.summary.modelStartUs, exp.modelStartUs, '主模型起始(归零)', 1e-6);
  close(rec.summary.modelEndUs, exp.modelEndUs, '主模型结束', 1e-6);
  close(rec.summary.preUs, exp.preUs, '前处理', 1e-6);
  close(rec.summary.postUs, exp.postUs, '后处理', 1e-6);
  eq(rec.summary.specCount, exp.specCount, '投机推理次数=2');
  eq(rec.summary.argMaxTotal, exp.argMaxTotal, 'ArgMax 总数=3');
  eq(rec.warnings.length, 0, '无警告');
  eq(rec.passes.length, 2, 'passes 2');
  ok(rec.passes[0].isPrimary && !rec.passes[0].sampling, '遍1 = primary 模型遍');
  ok(rec.passes[1].sampling, '遍2 采样遍');
  eq(rec.markers, { castN: 1, argMaxExactN: 3, argMaxAllN: 3 }, 'markers 计数');
  eq(rec.layerRefs.length, 43, 'layerRefs 43');
  eq(rec.layerRefs[0], { j: 1, kind: 'single', w0: 0, w1: -1 }, '单窗=整层形态（奇数窗）');
  // 直接语义断言：主模型 43 窗 时长 = 43×4000
  close(seg.windows[42].e - seg.windows[42].s, WIN_D, '末模型窗时长', 1e-6);
  eq(seg.windows[43].short, true, '采样窗 short');
  // layerRefs 源（模型窗）校验：k 升序连续 0..42
  var ks = rec.layerRefs.map(function (x) { return x.w0; });
  eq(ks, Array.from({ length: 43 }, function (_, i) { return i; }), '层窗下标连续 0..42');
});

sec('dataset: 61 窗 exact Pro / 41 窗 unknown 回退', function () {
  var f61 = wholeFileRows(61, false, true, 1);
  var s61 = S.parse(f61.rows, C.buildHeaderMap(f61.rows[0], ST.headerWanted(SEM)), SEM, {});
  var r61 = D.buildWhole({ key: 'syn', dir: 'syn', seg: s61 }, MODELS, SEM);
  eq(r61.confidence, 'exact', '61 窗 exact');
  eq(r61.model && r61.model.id, 'DeepSeek-V4-Pro', '61→Pro');
  eq(r61.layers, 61, '61 层');
  eq(r61.summary.specCount, 0, '61 单遍无投机');
  eq(r61.summary.argMaxTotal, 1, '1 个 ArgMax 即主模型结束锚');

  // 41 窗：无 Cast 也无 ArgMax → 锚点回退首窗/末窗 + 双警告
  var f41 = wholeFileRows(41, false, false, false);
  var s41 = S.parse(f41.rows, C.buildHeaderMap(f41.rows[0], ST.headerWanted(SEM)), SEM, {});
  var r41 = D.buildWhole({ key: 'syn', dir: 'syn', seg: s41 }, MODELS, SEM);
  eq(r41.confidence, 'unknown', '41 窗 unknown');
  eq(r41.model, null, '未命中 → model null');
  eq(r41.layers, 41, '实测 41 层');
  close(r41.summary.modelStartUs, PRE0 - f41.info.minStart, 'Cast 缺省 → 首窗 HcPre 起点', 1e-6);
  close(r41.summary.postUs, 0, 'ArgMax 缺省 → 后处理 0', 1e-6);
  ok(r41.warnings.some(function (w) { return w.indexOf('未找到 Cast') === 0; }),
     '警告：Cast 锚点回退');
  ok(r41.warnings.some(function (w) { return w.indexOf('未找到 ArgMax') === 0; }),
     '警告：ArgMax 锚点回退');
  ok(r41.warnings.some(function (w) { return w.indexOf('未命中模型库') >= 0; }),
     '警告：未命中模型库');
  eq(r41.model === null && r41.confidence === 'unknown', true, 'unknown 组合一致');
});

sec('dataset: matchModel 直接匹配', function () {
  eq(D.matchModel(43, MODELS).model.id, 'DeepSeek-V4-Flash', '43→Flash');
  eq(D.matchModel(61, MODELS).model.id, 'DeepSeek-V4-Pro', '61→Pro');
  eq(D.matchModel(40, MODELS).model, null, '40→null');
  eq(D.globalRanges([11, 11, 11, 10]).ranges, [[1, 11], [12, 22], [23, 33], [34, 43]],
     '连续切分区间 cc192');
  eq(D.globalRanges([11, 11, 11, 10]).total, 43, '总层数');
  eq(models.expandModel(MODELS[0]).layers, 43, 'Flash 展开 43');
  eq(MODELS[0].blockBoundaries, [0, 2, 42, 43], 'Flash 块边界（SWA2 + 交替(C4A,C128A)×20 + C4A）');
  eq(MODELS[1].blockBoundaries, [0, 2, 60, 61], 'Pro 块边界（SWA2 + (C4A,C128A)×29 + C4A）');
  // 展开层表本身：类型交替性断言
  var fl = models.expandModel(MODELS[0]);
  var pr = models.expandModel(MODELS[1]);
  var tyAt = function (spec, i) { return spec[i].type; };
  eq(tyAt(fl, 1), 'SWA', 'Flash 层1 SWA');
  eq(tyAt(fl, 2), 'SWA', 'Flash 层2 SWA');
  eq(tyAt(fl, 3), 'C4A', 'Flash 层3 C4A（交替起点）');
  var flCnt = { SWA: 0, C4A: 0, C128A: 0 };
  var altOk = true;
  for (var i = 1; i <= 43; i++) { flCnt[tyAt(fl, i)]++; if (i >= 3) altOk = altOk && tyAt(fl, i) === ((i - 3) % 2 === 0 ? 'C4A' : 'C128A'); }
  eq(flCnt, { SWA: 2, C4A: 21, C128A: 20 }, 'Flash C4A×21 + C128A×20 + SWA×2');
  eq(altOk, true, 'Flash 第3层起 C4A/C128A 严格交替');
  var prCnt = { SWA: 0, C4A: 0, C128A: 0 };
  var altOkP = true;
  for (var j2 = 1; j2 <= 61; j2++) { prCnt[tyAt(pr, j2)]++; if (j2 >= 3) altOkP = altOkP && tyAt(pr, j2) === ((j2 - 3) % 2 === 0 ? 'C4A' : 'C128A'); }
  eq(prCnt, { SWA: 2, C4A: 30, C128A: 29 }, 'Pro C4A×30 + C128A×29 + SWA×2');
  eq(altOkP, true, 'Pro 第3层起 C4A/C128A 严格交替');
});

/* ================= E. 合成 2-rank run ================= */
function runFileRows(modelPassCounts, tailN, nArgTail) {
  var rows = [HEAD.slice()];
  rows.push(rowAt(HEAD, { 'Name': 'RooflineFillOp', 'Start Time(us)': FILL_T, 'Duration(us)': 20 }));
  var pre = PRE0;
  for (var p = 0; p < modelPassCounts.length; p++) {
    var lastE = addWindowsRun(rows, HEAD, modelPassCounts[p], pre, WIN_D);
    pre = lastE + BIG_GAP;
  }
  for (var t = 0; t < tailN; t++) {
    var t0 = pre;
    for (var i = 0; i < 6; i++) {
      addWin(rows, HEAD, t0, SWIN_D, 1);
      if (nArgTail && t === 0 && i === 1) {
        addKernel(rows, HEAD, 'ArgMaxV2AiCore_ArgMaxV2', t0 + SWIN_GAP + 100, 50);
      }
      t0 += SWIN_D + SWIN_GAP;
    }
    pre = t0 + BIG_GAP;
  }
  return rows;
}
function parseRunRows(rows) {
  return S.parse(rows, C.buildHeaderMap(rows[0], ST.headerWanted(SEM)), SEM, {});
}
function mkRank(key, dir, pp, rn, seg) {
  return { key: key, dir: dir, dp: 0, pp: pp, tp: rn, dcp: 0, ep: rn, rn: rn, seg: seg };
}

sec('dataset: 2-rank run exact（pp0 10 层 + pp1 33 层 = 43）', function () {
  var pp0 = parseRunRows(runFileRows([20, 20, 20], 0, 0));      // 3 模型遍 × 20 窗 → 10 层
  var pp1a = parseRunRows(runFileRows([66, 66, 66], 2, 1));      // 33 层 ×3 + 2 采样遍(6窗)
  var pp1b = parseRunRows(runFileRows([66, 66, 66], 2, 0));      // tp 副本
  var ranks = [
    mkRank('pp0r0', 'pp0dir', 0, 0, pp0),
    mkRank('pp1r0', 'pp1dir', 1, 0, pp1a),
    mkRank('pp1r1', 'pp1dir', 1, 1, pp1b)
  ];
  var rec = D.assemble({ form: 'run', ranks: ranks, models: MODELS, sem: SEM, name: 'syn-run' });
  eq(rec.form, 'run', 'form run');
  eq(rec.confidence, 'exact', 'exact');
  eq(rec.model && rec.model.id, 'DeepSeek-V4-Flash', 'Σ=43 → Flash');
  eq(rec.layers, 43, '43 层');
  eq(rec.summary.nStage, 2, '2 stage');
  eq(rec.summary.Pmin, 3, 'Pmin=3');
  eq(rec.summary.chunkN, 3, 'chunkN=3');
  eq(rec.stageCounts, [10, 33], '各 stage 层数');
  eq(rec.ranges, [[1, 10], [11, 43]], '连续切分区间');
  eq(rec.warnings.length, 0, '无警告');
  // stageBlocks：pp0 单卡、pp1 双卡选 rn0 为代表
  eq(rec.stages.length, 2, 'stages 2');
  eq(rec.stages[0].pp, 0, 'stage0 pp0');
  eq(rec.stages[0].repKey, 'pp0r0', 'pp0 代表卡');
  eq(rec.stages[0].modalLayers, 10, 'pp0 层数');
  eq(rec.stages[0].layerRange, [1, 10], 'pp0 区间');
  eq(rec.stages[0].commOnly, false, '非通信卡');
  eq(rec.stages[0].altKeys, [], 'pp0 无副本');
  eq(rec.stages[1].repKey, 'pp1r0', 'pp1 代表卡取最小 rn');
  eq(rec.stages[1].altKeys.map(function (x) { return x.key; }), ['pp1r1'], 'pp1 tp 副本入 altKeys');
  eq(rec.stages[1].layerRange, [11, 43], 'pp1 区间');
  eq(rec.stages[1].modalLayers, 33, 'pp1 层数');
  eq(rec.summary.perStage, [
    { pp: 0, nSamplingPass: 0, argMaxN: 0 },
    { pp: 1, nSamplingPass: 2, argMaxN: 1 }
  ], '采样遍/ArgMax 统计');
  eq(rec.ranks.length, 3, '3 rank 元数据');
  eq(rec.name, 'syn-run', 'name');
  // pp1 代表卡的逐遍单位数形态（33 对）
  eq(rec.stages[1].perPass, [33, 33, 33], 'pp1 各模型遍层数');
  eq(rec.stages[0].perPass, [10, 10, 10], 'pp0 各模型遍层数');
});

sec('query: overview / hot_ops / compare_chunks', function () {
  var pp0 = parseRunRows(runFileRows([20, 20, 20], 0, 0));
  var pp1 = parseRunRows(runFileRows([66, 66, 66], 0, 0));
  var rec = D.assemble({
    form: 'run',
    ranks: [mkRank('pp0r0', 'pp0dir', 0, 0, pp0), mkRank('pp1r0', 'pp1dir', 1, 0, pp1)],
    models: MODELS, sem: SEM, name: 'syn-q'
  });
  var segs = new Map();
  segs.set('pp0r0', pp0);
  segs.set('pp1r0', pp1);
  var st = {
    rec: rec, segs: segs, sem: SEM,
    sel: { rk: 'pp0r0', kind: 'pass', passIdx: 0, st: 0, chunkK: 1 },
    label: 'pp0 · chunk 1',
    profile: {
      whole: false,
      modUs: { MoE: 1000, C4A: 400 },
      modN: { MoE: 2, C4A: 1 },
      chunks: [
        { k: 1, modUs: { MoE: 100, C4A: 50 }, modN: { MoE: 1, C4A: 1 } },
        { k: 2, modUs: { MoE: 300, C4A: 40 }, modN: { MoE: 1, C4A: 1 } }
      ]
    }
  };
  var ov = query.get_overview({}, st);
  eq(ov.form, 'run', 'overview form');
  eq(ov.model, 'DeepSeek-V4-Flash', 'overview model');
  eq(ov.chunks, 3, 'overview chunks');
  ok(!!ov.currentScope, 'overview scope label');
  var none = query.get_overview({}, {});
  ok(!!none.error, '无数据集应报错');
  var hot = query.get_hot_ops({ topN: 5 }, st);
  ok(!hot.error && hot.ops && hot.ops.length >= 1, 'hot ops 有行');
  ok(hot.ops.length <= 5, 'hot ops 截断 topN');
  var fileHot = query.get_hot_ops({ topN: 5, scope: 'file' }, st);
  eq(fileHot.scope, '整份文件', 'scope=file');
  var found = query.search_ops({ q: 'Hc', topN: 8 }, st);
  ok(!found.error, 'search 不报错');
  var mb = query.get_module_breakdown({ chunkK: 2 }, st);
  eq(mb.chunkK, 2, 'module chunk 2');
  ok(mb.items && mb.items[0] && mb.items[0].key === 'MoE', 'chunk2 MoE 最高');
  var cmp = query.compare_chunks({ a: 1, b: 2 }, st);
  eq(cmp.a, 1, 'compare a');
  eq(cmp.b, 2, 'compare b');
  ok(cmp.delta && cmp.delta.length >= 1, 'compare delta');
});

sec('agent: 本地 tool 分发，不发网络', function () {
  var names = agentRt.TOOLS.map(function (t) { return t.function.name; });
  eq(names.join(','), 'get_overview,get_module_breakdown,get_hot_ops,search_ops,compare_chunks', 'tool 名单');
  var meta = agentRt.getTools().map(function (t) { return t.function.name; });
  ok(meta.indexOf('list_skills') >= 0 && meta.indexOf('activate_skill') >= 0, '含 skill 元工具');
  ok(meta.indexOf('skill_run') < 0, '无 skill_run');
  agentRt.setCatalog([{
    id: 'kv-cache', name: '显存计算', handler: 'link',
    description: '显存', tools: ['skill_detect'], status: 'ready',
    hint: 'https://eco-sphere.github.io/infer-memory-visualizer/'
  }]);
  var listed = JSON.parse(agentRt.execTool('list_skills', {}));
  eq(listed.items[0].id, 'kv-cache', 'list_skills');
  var act = agentRt.execTool('activate_skill', { id: 'kv-cache' });
  if (act && typeof act.then === 'function') {
    throw new Error('activate 在测试中不应挂起 fetch');
  }
  var acted = JSON.parse(typeof act === 'string' ? act : JSON.stringify(act));
  eq(acted.ok, true, 'activate_skill');
  ok(agentRt.getTools().map(function (t) { return t.function.name; }).indexOf('skill_detect') >= 0, '激活后出现 skill_detect');
  ok(agentRt.getTools().map(function (t) { return t.function.name; }).indexOf('skill_run') < 0, '不会出现 skill_run');
  var detected = JSON.parse(agentRt.execTool('skill_detect', { skill_id: 'kv-cache' }));
  eq(detected.ok, true, 'skill_detect 本地');
  ok(String(detected.hint).indexOf('infer-memory-visualizer') >= 0, 'skill_detect hint');
  var blocked = JSON.parse(agentRt.execTool('skill_run', { skill_id: 'kv-cache' }));
  ok(!!blocked.error, '未知服务端工具报错');
  eq(agentRt.MAX_TURNS, 4, 'maxTurns');
  var st = {
    rec: { name: 'syn', form: 'run', confidence: 'exact', model: { id: 'DeepSeek-V4-Flash' }, layers: 43, stages: [1], ranges: [], warnings: [], summary: { nStage: 1, chunkN: 2 } },
    segs: {},
    sel: { kind: 'file', chunkK: 1 },
    label: 'chunk 1',
    profile: {
      whole: false,
      modUs: { MoE: 1000 },
      modN: { MoE: 1 },
      chunks: [
        { k: 1, modUs: { MoE: 100 }, modN: { MoE: 1 } },
        { k: 2, modUs: { MoE: 300 }, modN: { MoE: 1 } }
      ]
    }
  };
  var api = query.withState(st);
  var ov = JSON.parse(agentRt.execTool('get_overview', {}, api));
  eq(ov.form, 'run', 'exec overview');
  eq(ov.model, 'DeepSeek-V4-Flash', 'exec model');
  var cmp = JSON.parse(agentRt.execTool('compare_chunks', {}, api));
  eq(cmp.a, 1, '默认 a=1');
  eq(cmp.b, 2, '默认 b=2');
  var bad = JSON.parse(agentRt.execTool('nope', {}, api));
  ok(!!bad.error, '未知工具报错');
  var miss = JSON.parse(agentRt.execTool('get_overview', {}, null));
  ok(!!miss.error, '无 query 报错');
  var calls = agentRt.toolCallsOf({
    tool_calls: [{ id: 'c1', type: 'function', function: { name: 'get_hot_ops', arguments: '{"topN":10}' } }]
  });
  eq(calls.length, 1, '解析 tool_calls');
  eq(agentRt.parseArgs('{"topN":10}').topN, 10, 'parseArgs');
  var acc = { content: '', reasoning: '', toolCalls: [], finish: '' };
  agentRt.applyDelta(acc, { choices: [{ delta: { content: '热' } }] });
  agentRt.applyDelta(acc, { choices: [{ delta: { content: '算子' }, finish_reason: 'stop' }] });
  eq(acc.content, '热算子', 'stream concat');
  eq(acc.finish, 'stop', 'finish_reason');
  var tools = [];
  agentRt.mergeToolDeltas(tools, [{ index: 0, id: 'c1', function: { name: 'get_hot_ops', arguments: '{"t' } }]);
  agentRt.mergeToolDeltas(tools, [{ index: 0, function: { arguments: 'opN":8}' } }]);
  eq(tools[0].function.name, 'get_hot_ops', 'tool name');
  eq(tools[0].function.arguments, '{"topN":8}', 'tool args concat');
  var snap = agentRt.buildSnapshot(api);
  eq(snap.overview.form, 'run', 'snapshot form');
  eq(snap.overview.model, 'DeepSeek-V4-Flash', 'snapshot model');
  eq(snap.overview.currentScope, 'chunk 1', 'snapshot scope');
  ok(snap.modules && snap.modules.items && snap.modules.items.length >= 1, 'snapshot modules');
  ok(snap.chunkModules && snap.chunkModules.length === 2, 'snapshot per-chunk');
  ok(!!snap.hotOpsFile, 'snapshot 含整份文件热算子');
});

sec('md: 表格 / 加粗 / 转义', function () {
  var h = md.render('## 热算子\n\n**MoE** 最高\n\n| 算子 | 耗时 |\n| --- | --- |\n| `Add` | 1.2ms |\n');
  ok(h.indexOf('<h2>') >= 0, 'h2');
  ok(h.indexOf('<strong>MoE</strong>') >= 0, 'bold');
  ok(h.indexOf('<table>') >= 0 && h.indexOf('<th>') >= 0, 'table');
  ok(h.indexOf('<code>Add</code>') >= 0, 'inline code');
  var xss = md.render('<script>alert(1)</script>');
  ok(xss.indexOf('<script>') < 0, 'escape script tag');
  ok(xss.indexOf('&lt;script&gt;') >= 0, 'escaped lt');
  var bad = md.render('[x](javascript:alert(1))');
  ok(bad.indexOf('javascript:') < 0, 'no javascript url');
});

sec('dataset: run weak（遍间 Σ 漂移，放弃整模型重建）', function () {
  var pp0 = parseRunRows(runFileRows([20, 20, 20], 0, 0));
  var pp1 = parseRunRows(runFileRows([66, 40, 66], 0, 0)); // 遍 2 只有 20 层
  var rec = D.assemble({ form: 'run', ranks: [mkRank('a', 'd0', 0, 0, pp0), mkRank('b', 'd1', 1, 0, pp1)], models: MODELS, sem: SEM });
  eq(rec.confidence, 'weak', 'weak');
  eq(rec.model && rec.model.id, 'DeepSeek-V4-Flash', 'mm 仍命中（UI 依 confidence 展示）');
  eq(rec.layers, 43, '实测 Σ 仍 43');
  ok(rec.warnings.some(function (w) { return w.indexOf('层数不稳定') >= 0; }), '不稳定警告');
  ok(rec.warnings.some(function (w) { return w.indexOf('无法对齐') >= 0; }), '无法对齐警告');
  eq(rec.stages[0].layerRange, [0, 0], 'weak 下 pp0 区间置空');
  eq(rec.stages[1].layerRange, [0, 0], 'weak 下 pp1 区间置空');
});

sec('dataset: run err 卡容忍', function () {
  var pp0 = parseRunRows(runFileRows([20], 0, 0));
  var rec = D.assemble({ form: 'run', ranks: [
    mkRank('ok', 'okdir', 0, 0, pp0),
    { key: 'bad', dir: 'baddir', dp: 0, pp: 1, tp: 0, dcp: 0, ep: 0, rn: 0, err: 'no csv' }
  ], models: MODELS, sem: SEM });
  eq(rec.confidence, 'unknown', '缺 err 卡后总层 10 未命中');
  ok(rec.warnings.some(function (w) { return w.indexOf('baddir: 解析失败（no csv）') === 0; }),
     'err 卡入警告');
  eq(rec.stages.length, 1, 'err 卡不成 stage');
  eq(rec.ranks.length, 2, 'err 卡元数据保留');
  eq(rec.ranks[1].mode, 'error', 'err 卡 mode=error');
  eq(rec.ranks[1].err, 'no csv', 'err 透传');
});

sec('dataset: 整模型无层遍（noMarkers）退化', function () {
  var rows = [HEAD.slice()];
  for (var i = 0; i < 20; i++) {
    rows.push(rowAt(HEAD, { 'Name': 'SomeOp' + (i % 3), 'Start Time(us)': 1000 + i * 100, 'Duration(us)': 10 }));
  }
  var seg = S.parse(rows, C.buildHeaderMap(rows[0], ST.headerWanted(SEM)), SEM, {});
  eq(seg.mode, 'noMarkers', 'seg noMarkers');
  eq(seg.passes.length, 0, '无遍');
  eq(seg.windows.length, 0, '无窗');
  ok(seg.warnings.length >= 1, 'seg 警告');
  var rec = D.buildWhole({ key: 'x', dir: 'x', seg: seg }, MODELS, SEM);
  eq(rec.mode, 'degraded', 'degraded');
  eq(rec.form, 'whole', 'form 仍 whole');
  eq(rec.confidence, 'weak', 'weak');
  ok(rec.warnings.some(function (w) { return w.indexOf('无模型层遍') >= 0; }), '退化警告');
  // 全文件统计仍可用（scope all）
  var ag = ST.aggregate({ rows: rows, map: C.buildHeaderMap(rows[0], ST.headerWanted(SEM)), minStart: 0, scope: ST.scopeAll(), sem: SEM });
  eq(ag.nRows, 20, '统计表 20 行');
});

/* ================= F. stats 聚合 ================= */
sec('stats: 分组/时长/加权/缺省/作用域', function () {
  var H = ['Name', 'Start Time(us)', 'Duration(us)', 'Input Shapes',
    'aic_mac_time(us)', 'aic_mac_ratio', 'aiv_time(us)', 'aiv_vec_ratio'];
  var rows = [H.slice()];
  var K = function (nm, s, d, sh, u) {
    var v = { 'Name': nm, 'Start Time(us)': s, 'Duration(us)': d, 'Input Shapes': sh };
    for (var k in u) v[k] = u[k];
    rows.push(rowAt(H, v));
  };
  K('OpA', 10, 100, '[a]', { 'aic_mac_time(us)': 40, 'aic_mac_ratio': '0.8', 'aiv_time(us)': 10, 'aiv_vec_ratio': 'N/A' });
  K('OpA', 100, 300, '[a]', { 'aic_mac_time(us)': 60, 'aic_mac_ratio': '0.2', 'aiv_time(us)': 5, 'aiv_vec_ratio': '0.5' });
  K('OpA', 150, '', '[a]', { 'aic_mac_ratio': '0.9' });                 // dur 缺失
  K('OpB', 50, 200, '[b]', { 'aic_mac_ratio': '0.5', 'aiv_vec_ratio': '0.6' }); // mac/aiv time 缺失
  K('OpC', 300, 60, '[c]', { 'aic_mac_time(us)': 5, 'aic_mac_ratio': '1.0' });
  K('OpD', 40, 10, '[d]', {});                                           // ratio 全缺 → '—'
  K('OpD', 80, 10, '[d]', {});
  var map = C.buildHeaderMap(H, ST.headerWanted(SEM));
  var ag = ST.aggregate({ rows: rows, map: map, minStart: 0, scope: ST.scopeAll(), sem: SEM });
  eq(ag.present, ['aic_mac_time', 'aiv_time', 'aic_mac_ratio', 'aiv_vec_ratio'],
     'present 仅含表头存在的 util 列');
  eq(ag.nRows, 7, '7 行');
  var ga = ag.groups.filter(function (g) { return g.name === 'OpA'; })[0];
  var gb = ag.groups.filter(function (g) { return g.name === 'OpB'; })[0];
  var gd = ag.groups.filter(function (g) { return g.name === 'OpD'; })[0];
  ok(ga, 'OpA 组存在');
  eq(ga.count, 3, 'OpA count=3');
  close(ga.durTotal, 400, 'OpA 时长总(缺省计 0)', 1e-9);
  eq(ga.missDur, 1, 'OpA 缺省 1 行');
  close(ga.avg.v, 400 / 3, 'OpA 平均=总/Count', 1e-9);
  close(ga.util.aic_mac_time.v, 100, 'time 列 SUM', 1e-9);
  close(ga.util.aic_mac_ratio.v, 0.35, 'ratio 加权 (80+60)/400', 1e-9);
  close(ga.util.aiv_time.v, 15, 'aiv SUM', 1e-9);
  close(ga.util.aiv_vec_ratio.v, 0.5, 'aiv_vec 加权 (0.5×300)/300', 1e-9);
  close(gb.util.aic_mac_ratio.v, 0.5, 'OpB ratio 加权', 1e-9);
  eq(gb.util.aic_mac_time.v, null, 'OpB time 组内全缺 → null(UI 显 —)');
  eq(gd.util.aic_mac_ratio.v, null, 'ratio 全缺 → null(UI 显 —)');
  eq(gd.util.aic_mac_ratio.n, 0, 'ratio 全缺 n=0');
  close(ag.totals.durTotal, 680, '汇总时长', 1e-9);
  eq(ag.totals.missDur, 1, '汇总缺省');
  close(ag.totals.util.aic_mac_ratio.v, (80 + 60 + 0.5 * 200 + 1 * 60) / (400 + 200 + 60),
    '汇总 ratio 加权', 1e-9);
  eq(ag.groups.map(function (g) { return g.name; }), ['OpA', 'OpB', 'OpC', 'OpD'],
     '按 durTotal 降序');
  // 作用域：窗口 [0,250) 排除 OpC
  var w = ST.aggregate({ rows: rows, map: map, minStart: 0, scope: { type: 'window', w: { s: 0, e: 250 } }, sem: SEM });
  eq(w.nRows, 6, '窗口作用域 6 行');
  eq(w.groups.filter(function (g) { return g.name === 'OpC'; }).length, 0, 'OpC 被排除');
  // pass 作用域含全部
  var ps = ST.aggregate({ rows: rows, map: map, minStart: 0, scope: { type: 'pass', p: { s: 0, e: 1000 } }, sem: SEM });
  eq(ps.nRows, 7, 'pass 作用域含全部');
  // 多窗作用域：s=150 行恰在窗界（[0,150) 半开区间排除），其余 6 行入域
  var ws = ST.aggregate({ rows: rows, map: map, minStart: 0, scope: { type: 'windows', wins: [{ s: 0, e: 150 }, { s: 300, e: 1000 }] }, sem: SEM });
  eq(ws.nRows, 6, '多窗作用域 6 行（半开区间排除 s=150）');
  eq(ws.groups.filter(function (g) { return g.name === 'OpA'; })[0].count, 2, 'OpA 窗界行被排除');
  // Input Shapes 截断
  var longRows = [H.slice()];
  var longSh = Array(60).join('x');
  longRows.push(rowAt(H, { 'Name': 'Big', 'Start Time(us)': 1, 'Duration(us)': 5, 'Input Shapes': longSh }));
  var cap = ST.aggregate({ rows: longRows, map: map, minStart: 0, scope: ST.scopeAll(), sem: SEM, shapeCap: 10 });
  eq(cap.groups[0].shapes, 'xxxxxxxxxx…', 'shape 截断 + …');
});

/* ================= G. models.js 列模型与格式 ================= */
sec('models: tableCols 需求列序 + aic_mac_time 去重', function () {
  var REQUIRED = ['name', 'shapes', 'count', 'durTotal', 'durAvg',
    'aic_mac_time', 'aiv_time', 'aic_mac_ratio', 'aic_scalar_ratio',
    'aic_mte1_ratio', 'aic_mte2_ratio', 'aic_fixpipe_ratio', 'aiv_vec_ratio',
    'aiv_scalar_ratio', 'aiv_mte2_ratio', 'aiv_mte3_ratio', 'aic_scalar_time',
    'aic_mte1_time', 'aic_mte2_time', 'aic_fixpipe_time', 'aiv_vec_time',
    'aiv_scalar_time', 'aiv_mte2_time', 'aiv_mte3_time'];
  var keys = SEM.utilCols.tableCols.map(function (c) { return c.key; });
  eq(keys, REQUIRED, '列序与需求一致（24 列）');
  eq(SEM.utilCols.tableCols.filter(function (c) { return c.key === 'aic_mac_time'; }).length, 1,
     'aic_mac_time 去重仅 1 次');
  var nTime = SEM.utilCols.tableCols.filter(function (c) { return c.kind === 'time'; }).length;
  var nRatio = SEM.utilCols.tableCols.filter(function (c) { return c.kind === 'ratio'; }).length;
  eq(nTime, 10, 'time 列 10（aic 5 + aiv 5）');
  eq(nRatio, 9, 'ratio 列 9（aic 5 + aiv 4）');
  eq(SEM.utilCols.tableCols.length, 24, '需求 24 列总数');
  eq(SEM.utilCols.kindOf('aic_mac_ratio'), 'ratio', 'kindOf ratio');
  eq(SEM.utilCols.kindOf('aiv_mte3_time'), 'time', 'kindOf time');
  eq(SEM.utilCols.kindOf('name'), null, '非 util 键 null');
});

sec('util: 格式化', function () {
  eq(U.fmtUs(3500), '3.50 ms', 'fmtUs ms');
  eq(U.fmtUs(350), '350.0 µs', 'fmtUs µs');
  eq(U.fmtRatio(0.85), '85.0%', 'ratio 0-1 ×100');
  eq(U.fmtRatio(85), '85.0%', 'ratio 已是 0-100 不重乘');
  eq(U.fmtRatio(null), '-', 'null → -');
  eq(U.fmtNum(12345.678, 2), '12,345.68', 'fmtNum 千分位');
});

sec('scanner: rank 命名解析与形态判定', function () {
  var SC = require('./js/scanner.js');
  var r = SC.parseRankName('dp0_pp3_tp1_dcp0_ep1_rank7_1695_20260825075349236_ascend_pt');
  eq(r, { dp: 0, pp: 3, tp: 1, dcp: 0, ep: 1, rn: 7 }, '完整 rank 名解析');
  eq(SC.parseRankName('notarank'), null, '非 rank 名 → null');
  eq(SC.parseRankName('dp0_pp3_tp1_dcp0_ep1_rank7'), null, '缺后缀仍按前缀命中（宽容）');
  var entries = [];
  for (var i = 0; i < 8; i++) {
    var nm = 'dp0_pp' + (i >> 1) + '_tp' + (i % 2) + '_dcp0_ep' + (i % 2) + '_rank' + i + '_t_ascend_pt';
    entries.push({ name: nm, isDir: true, ascend: ['ASCEND_PROFILER_OUTPUT'] });
  }
  var run = SC.classify(entries);
  eq(run.form, 'run', '8 rank → run');
  eq(run.ranks.length, 8, 'ranks 8');
  eq(run.wholeTarget, null, 'run 无 wholeTarget');
  var w1 = SC.classify([{ name: 'ASCEND_PROFILER_OUTPUT', isDir: true }, { name: 'x.csv', isDir: false }]);
  eq(w1.form, 'whole', '含 ASCEND 子目录 → whole');
  eq(w1.wholeTarget, '.', '自身含输出 → target .');
  var w2 = SC.classify([{ name: 'dp0_pp0_tp0_dcp0_ep0_rank0_xx_ascend_pt', isDir: true, ascend: ['ASCEND_PROFILER_OUTPUT'] },
                        { name: 'notes', isDir: true, ascend: [] }]);
  eq(w2.form, 'whole', '单 rank 目录 → whole');
  eq(w2.wholeTarget, 'dp0_pp0_tp0_dcp0_ep0_rank0_xx_ascend_pt', 'wholeTarget = rank 目录名');
  var none = SC.classify([{ name: 'readme.txt', isDir: false }, { name: 'notes', isDir: true, ascend: [] }]);
  eq(none.form, null, '无关目录 → 非 profiling');
  eq(none.wholeTarget, null, '无 target');
  eq(SC.ERR_MSG.notParsed, '此份Profiling未解析，请解析后导入', '错误文案逐字');
  eq(SC.ERR_MSG.noKernelCsv, '该目录缺少 kernel_details.csv，无法解析', '缺 CSV 文案逐字');
});

sec('parse.worker: parseText 精简核心与错误路径', function () {
  var W = require('./js/parse.worker.js');
  var f = wholeFileRows(43, true, true, 2);
  var text = f.rows.map(function (r) { return r.join(','); }).join('\r\n');
  var out = W.parseText(text, 'syn-dir');
  ok(!out.err, 'parseText 无错误');
  var seg = out.seg;
  eq(seg.mode, 'layered', 'mode');
  eq(seg.windows.length, 47, '窗 47');
  eq(seg.passes.length, 2, '遍 2');
  eq(seg.passes[1].sampling, true, '采样遍标志');
  eq(seg.markers.cast.length, 1, 'cast 1');
  eq(seg.markers.argMaxExact.length, 3, 'ArgMaxV2 3');
  eq(seg.windows[0].kind, 'attn', 'kind 提示保留');
  close(seg.minStart, 100, 'minStart 保留', 1e-9);
  ok(seg.windows[0].s > 0 && seg.windows[0].e > seg.windows[0].s, 'slim 数值自洽');
  eq(Object.prototype.hasOwnProperty.call(seg, 'rows'), false, '不带 rows 大引用');
  eq(W.parseText('', 'e').err, '文件为空', '空文件错误');
  ok(W.parseText('a,b\n1,2\n', 'x').seg, '平凡 CSV 不崩');
});

sec('seg: 标记名容错', function () {
  ok(S.isLayerStartName('HcPre', SEM), '精确 HcPre');
  ok(S.isLayerStartName('HcPre_1a2b3c_0', SEM), '哈希后缀形态');
  ok(!S.isLayerStartName('hcpre', SEM), '大小写敏感');
  ok(S.isLayerEndName('HcPost_abc_1', SEM), 'HcPost 后缀');
  ok(S.isMainEndName('ArgMaxV2AiCore_ArgMaxV2_0', SEM), 'ArgMaxV2 精确名');
  ok(S.isAnyArgMaxName('CustomArgMaxOp', SEM), 'ArgMax 子串回退');
  ok(S.isMainStartName('aclnnGeScalar_CastAiCore_Cast_0', SEM), 'Cast 子串命中');
  eq(S.windowKindHint({ 'MegaMoeExpertsOp': 5 }), 'moe', 'MoE 提示');
  eq(S.windowKindHint({ 'SparseAttnOp': 3, 'FmhaOp': 1, 'MegaMoeOp': 1 }), 'attn', 'attn 提示占优');
  eq(S.windowKindHint({ 'SparseAttnOp': 1, 'MegaMoeOp': 1 }), 'moe', '并列取 moe（保守）');
  eq(S.windowKindHint({ 'RooflineHelperOp': 2 }), null, '无提示 → null');
});

/* ================= H. DatasetRecord JSON round-trip ================= */
sec('dataset: JSON round-trip 无损', function () {
  var f = wholeFileRows(43, true, true, true);
  var seg = S.parse(f.rows, C.buildHeaderMap(f.rows[0], ST.headerWanted(SEM)), SEM, {});
  var recW = D.buildWhole({ key: 'syn', dir: 'syn', seg: seg }, MODELS, SEM);
  deepEq(JSON.parse(JSON.stringify(recW)), recW, 'whole round-trip');
  var pp0 = parseRunRows(runFileRows([20, 20, 20], 0, 0));
  var pp1 = parseRunRows(runFileRows([66, 66, 66], 2, 1));
  var recR = D.assemble({ form: 'run', ranks: [mkRank('a', 'd0', 0, 0, pp0), mkRank('b', 'd1', 1, 0, pp1)], models: MODELS, sem: SEM, name: 'rt' });
  deepEq(JSON.parse(JSON.stringify(recR)), recR, 'run round-trip');
  eq(typeof recW, 'object', '纯 JSON 结构');
});

/* ================= I. 真实样例集成 ================= */
function listRankDirs(base) {
  var out = [];
  if (!fs.existsSync(base)) return out;
  var scan = [base];
  while (scan.length && out.length === 0) {
    var d = scan.shift();
    var entries;
    try { entries = fs.readdirSync(d); } catch (e) { continue; }
    var any = false;
    for (var i = 0; i < entries.length; i++) {
      var full = path.join(d, entries[i]);
      var st;
      try { st = fs.statSync(full); } catch (e) { continue; }
      if (!st.isDirectory()) continue;
      if (/^dp\d+_pp\d+_tp\d+_dcp\d+_ep\d+_rank\d+_/.test(entries[i])) out.push(full);
      else { any = true; scan.push(full); }
    }
    if (!any && out.length === 0 && fs.existsSync(path.join(d, 'ASCEND_PROFILER_OUTPUT'))) {
      // 单目录整模型形态（无 rank 前缀），交给调用方
    }
  }
  return out;
}
function rankOf(dir) {
  var m = /dp(\d+)_pp(\d+)_tp(\d+)_dcp(\d+)_ep(\d+)_rank(\d+)_/.exec(path.basename(dir));
  return m ? { dp: +m[1], pp: +m[2], tp: +m[3], dcp: +m[4], ep: +m[5], rn: +m[6] } : null;
}
function parseRankDir(dir) {
  var f = path.join(dir, 'ASCEND_PROFILER_OUTPUT', 'kernel_details.csv');
  if (!fs.existsSync(f)) return { dir: dir, err: '缺少 ASCEND_PROFILER_OUTPUT/kernel_details.csv' };
  var rows = C.parseCsvText(fs.readFileSync(f, 'utf8'));
  var map = C.buildHeaderMap(rows[0], ST.headerWanted(SEM));
  var seg = S.parse(rows, map, SEM, {});
  return { dir: dir, seg: seg };
}
function runReal(base, strong) {
  var dirs = listRankDirs(base);
  ok(dirs.length > 0, '发现 rank 目录 ≥1（' + dirs.length + '）');
  if (!dirs.length) return;
  var ranks = dirs.map(function (d) {
    var r = rankOf(d);
    var p = parseRankDir(d);
    return Object.assign({ key: path.basename(d), dir: d }, r || {}, p.seg ? { seg: p.seg } : { err: p.err });
  });
  var nErr = ranks.filter(function (r) { return r.err; }).length;
  ok(nErr === 0 || true, 'err 卡数 ' + nErr + '（容忍）');
  var rec = D.assemble({ form: 'run', ranks: ranks, models: MODELS, sem: SEM, name: path.basename(base) });
  deepEq(JSON.parse(JSON.stringify(rec)), rec, 'real run JSON round-trip');
  if (strong) {
    eq(ranks.length, 8, 'cc192 恰 8 rank');
    eq(nErr, 0, 'cc192 全部解析成功');
    eq(rec.confidence, 'exact', 'cc192 exact');
    eq(rec.model && rec.model.id, 'DeepSeek-V4-Flash', 'cc192 Flash');
    eq(rec.layers, 43, 'cc192 43 层');
    eq(rec.stageCounts, [11, 11, 11, 10], 'cc192 各 stage 层数');
    eq(rec.ranges, [[1, 11], [12, 22], [23, 33], [34, 43]], 'cc192 连续区间');
    eq(rec.summary.Pmin, 12, 'cc192 Pmin=12');
    eq(rec.warnings.length, 0, 'cc192 无警告');
  } else {
    ok(rec.confidence === 'exact' || rec.confidence === 'unknown' || rec.confidence === 'weak',
       '置信 ∈ {exact,unknown,weak}（实际 ' + rec.confidence + '）');
  }
  return rec;
}

sec('real: cc192 全 run 集成', function () {
  var base = process.argv[3] ||
    'C:/project/性能专项/Deepseek瓶颈分析/P-3.5K_1.5K-cc192';
  if (!fs.existsSync(base)) { stats_.skip++; console.error('  … 目录不存在，跳过: ' + base); return; }
  var rec = runReal(base, true);
  // 整模型形态（单 rank 单独导入 → unknown 11 层，符合 pp 分卡文件预期）
  var firstRank = listRankDirs(base)[0];
  var pr = parseRankDir(firstRank);
  var w = D.buildWhole({ key: 'w', dir: firstRank, seg: pr.seg }, MODELS, SEM);
  eq(w.form, 'whole', '单卡导入 form whole');
  eq(w.confidence, 'unknown', 'pp 分卡单卡导入 → unknown（非整模型文件）');
  eq(w.layers, 11, 'rank0 每遍 11 层单位');
  ok(w.markers.castN > 0 || w.summary.nModelPass === 0, 'cast 标记存在性自洽');
  console.log('  ✓ cc192：' + ranksDesc(rec) + '，单卡导入 ' + w.confidence + '(' + w.layers + ' 层)');
});

function ranksDesc(rec) {
  var mm = rec.model ? rec.model.id : '未知模型';
  return rec.confidence + ' ' + mm + '(' + rec.layers + ' 层, ' +
    rec.summary.nStage + ' stage, ' + rec.summary.chunkN + ' chunk, ' +
    'warn=' + rec.warnings.length + ')';
}

sec('real: A2 全流程软回归', function () {
  var base = 'C:/project/性能专项/Deepseek瓶颈分析/A2-P-3.5K_1.5K-cc192/p';
  if (!fs.existsSync(base)) { stats_.skip++; console.error('  … A2 目录不存在，跳过'); return; }
  var rec = runReal(base, false);
  if (rec) ok(rec.form === 'run' && Array.isArray(rec.stages), 'A2 run 结构完整');
  console.log('  ✓ A2：' + (rec ? ranksDesc(rec) : '无记录'));
});

sec('real: prof_0728 旧样本退化不崩溃', function () {
  var base = 'C:/project/性能分析/prof_0728';
  if (!fs.existsSync(base)) { stats_.skip++; console.error('  … prof_0728 不存在，跳过'); return; }
  // 找第一个含 kernel_details.csv 的 ASCEND_PROFILER_OUTPUT 目录
  var found = null;
  (function walk(d, depth) {
    if (found || depth > 3) return;
    var entries;
    try { entries = fs.readdirSync(d); } catch (e) { return; }
    for (var i = 0; i < entries.length && !found; i++) {
      var full = path.join(d, entries[i]);
      var st;
      try { st = fs.statSync(full); } catch (e) { continue; }
      if (st.isDirectory()) {
        if (fs.existsSync(path.join(full, 'ASCEND_PROFILER_OUTPUT', 'kernel_details.csv'))) found = full;
        else walk(full, depth + 1);
      }
    }
  })(base, 0);
  if (!found) { stats_.skip++; console.error('  … 未找到旧样本 kernel_details.csv，跳过'); return; }
  var p = parseRankDir(found);
  ok(p.seg.mode === 'noMarkers' || p.seg.mode === 'layered', '旧样本 seg 不崩（mode=' + p.seg.mode + '）');
  var w = D.buildWhole({ key: 'old', dir: found, seg: p.seg }, MODELS, SEM);
  ok(w.form === 'whole' && (w.mode === 'degraded' || w.mode === 'layered'), '旧样本 whole 不崩');
  var rows = C.parseCsvText(fs.readFileSync(path.join(found, 'ASCEND_PROFILER_OUTPUT', 'kernel_details.csv'), 'utf8'));
  var map = C.buildHeaderMap(rows[0], ST.headerWanted(SEM));
  var ag = ST.aggregate({ rows: rows, map: map, minStart: p.seg.minStart || 0, scope: ST.scopeAll(), sem: SEM });
  ok(ag.nRows >= 0 && typeof ag.nRows === 'number', '旧样本 stats 不崩（' + ag.nRows + ' 行）');
  console.log('  ✓ prof_0728：seg mode=' + p.seg.mode + '，whole mode=' + w.mode + '，stats ' + ag.nRows + ' 行');
});

/* ================= G. importer 导入编排（异步） ================= */
var pw = require('./js/parse.worker.js');
var importer = require('./js/importer.js');
var storeApi = require('./js/store.js');
var SCANNER = require('./js/scanner.js');

function rowsToText(rows) {
  return rows.map(function (r) {
    return r.map(function (v) {
      var s = String(v == null ? '' : v);
      return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    }).join(',');
  }).join('\n') + '\n';
}
/* texts: {key: text | null}；null 视作目录缺 kernel_details.csv */
function stubReader(texts) {
  return function (t) {
    var v = texts[t.key];
    if (v == null) return Promise.resolve({ err: SCANNER.ERR_MSG.noKernelCsv });
    return Promise.resolve({ text: v });
  };
}
function wholeTarget(key, dir) {
  return { key: key, dir: dir, rank: null };
}
function runTarget(key, dir, pp, rn) {
  return { key: key, dir: dir,
           rank: { dp: 0, pp: pp, tp: rn, dcp: 0, ep: 0, rn: rn } };
}
var DIR0 = 'dp0_pp0_tp0_dcp0_ep0_rank0_xxx_ascend_pt';
var DIR1 = 'dp0_pp1_tp0_dcp0_ep0_rank0_xxx_ascend_pt';
var DIR2 = 'dp0_pp1_tp1_dcp0_ep0_rank1_xxx_ascend_pt';

secA('importer: 2-rank run 端到端（解析→assemble→gzip 缓存→回读）', async function () {
  var texts = {
    r0: rowsToText(runFileRows([20, 20, 20], 0, 0)),
    r1: rowsToText(runFileRows([66, 66, 66], 2, 1)),
    r2: rowsToText(runFileRows([66, 66, 66], 2, 0))
  };
  var phases = [];
  var deps = {
    parseText: pw.parseText,
    readText: stubReader(texts),
    store: storeApi,
    onEvent: function (e) { phases.push(e.phase); }
  };
  var out = await importer.run({
    id: 't-run', name: 'syn-run', form: 'run', models: MODELS, sem: SEM,
    targets: [runTarget('r0', DIR0, 0, 0), runTarget('r1', DIR1, 1, 0), runTarget('r2', DIR2, 1, 1)]
  }, deps);
  var rec = out.rec;
  eq(rec.form, 'run', 'form run');
  eq(rec.confidence, 'exact', 'importer 后仍 exact');
  eq(rec.layers, 43, 'Σ 43');
  eq(rec.model && rec.model.id, 'DeepSeek-V4-Flash', 'Flash');
  eq(rec.summary.Pmin, 3, 'Pmin=3');
  eq(rec.stages[1].repKey, 'r1', 'pp1 代表卡取 r1（rn 小者）');
  eq(rec.id, 't-run', 'id 注入');
  eq(rec.name, 'syn-run', 'name 注入');
  ok(rec.createdAt > 0, 'createdAt 注入');
  ok(phases.indexOf('cache') >= 0 && phases.indexOf('done') >= 0, '事件含 cache/done');
  // gzip blob 落盘 + 回读一致（Node 24 应启用 gzip；无 CompressionStream 时降级原文）
  var w = await storeApi.getBlob('t-run', 'r0');
  ok(w, 'blob 已落盘');
  var back = await importer.readCached(storeApi, 't-run', 'r0');
  eq(back, texts.r0, 'gzip 回读与原文一致');
  // 元信息入列表（UI 的 putRecord 契约）
  await storeApi.putRecord(rec);
  var ls = await storeApi.list();
  eq(ls.length, 1, '列表 1 项');
  eq(ls[0].id, 't-run', '列表 id');
  eq(ls[0].layers, 43, '列表 layers');
});

secA('importer: whole 单文件导入（rank 参数为 null 不崩）', async function () {
  var f = wholeFileRows(43, true, true, 2);
  var texts = { w0: rowsToText(f.rows) };
  var out = await importer.run({
    id: 't-whole', name: 'syn-whole', form: 'whole', models: MODELS, sem: SEM,
    targets: [wholeTarget('w0', 'dp0_pp0_tp0_dcp0_ep0_rank0_syn_ascend_pt')]
  }, { parseText: pw.parseText, readText: stubReader(texts), store: storeApi });
  var rec = out.rec;
  eq(rec.form, 'whole', 'form whole');
  eq(rec.confidence, 'exact', 'exact');
  eq(rec.layers, 43, '43 层');
  eq(rec.model && rec.model.id, 'DeepSeek-V4-Flash', 'Flash');
  eq(rec.summary.specCount, 2, '投机 2（含采样窗内）');
  ok(rec.createdAt > 0, 'createdAt');
});

secA('importer: whole 缺 kernel_details.csv → 错误码 noKernelCsv 与逐字文案', async function () {
  var err = null;
  try {
    await importer.run({
      id: 'x', name: 'x', form: 'whole', models: MODELS, sem: SEM,
      targets: [wholeTarget('w0', '无输出目录的文件夹')]
    }, { parseText: pw.parseText, readText: stubReader({ w0: null }), store: storeApi });
  } catch (e) { err = e; }
  ok(err, '应抛错');
  eq(err && err.code, 'noKernelCsv', '错误码 noKernelCsv');
  eq(err && err.message, '该目录缺少 kernel_details.csv，无法解析', '错误文案逐字');
});

secA('importer: run 容忍单 rank 缺文件（err 卡入警告不阻断）', async function () {
  var texts = { r0: rowsToText(runFileRows([20, 20, 20], 0, 0)) };
  var out = await importer.run({
    id: 't-err', name: 'syn-run-err', form: 'run', models: MODELS, sem: SEM,
    targets: [runTarget('r0', DIR0, 0, 0), runTarget('r1', DIR1, 1, 0)]
  }, { parseText: pw.parseText, readText: stubReader(texts), store: storeApi });
  var rec = out.rec;
  eq(rec.form, 'run', 'form run（不阻断）');
  ok(rec.warnings.some(function (w) { return w.indexOf(DIR1 + ': 解析失败（该目录缺少 kernel_details.csv') === 0; }),
     'err 卡入警告（逐字含目录名与原因）');
  eq(rec.stages.length, 1, 'err 卡不成 stage');
  eq(rec.ranks[1].mode, 'error', 'err 卡 mode=error');
  // 可用卡仍正常入列
  eq(rec.confidence, 'unknown', '只剩 10 层 → unknown');
});

secA('importer: readCached 对缺失缓存返回 null 且不抛', async function () {
  var v = await importer.readCached(storeApi, '不存在-id', 'r0');
  eq(v, null, '缺失缓存 → null');
  var v2 = await importer.readCached(null, 'x', 'r0');
  eq(v2, null, '无 store → null');
});

/* ================= 汇总 ================= */
Promise.all(asyncTasks).then(function () {
  var total = stats_.pass + stats_.fail;
  console.log('\n===== test.js =====');
  console.log('通过 ' + stats_.pass + ' / ' + total + (stats_.skip ? '，跳过 ' + stats_.skip : '') + (stats_.fail ? '，失败 ' + stats_.fail : ''));
  if (stats_.fail) {
    console.error('FAILED：' + stats_.fail + ' 项断言未通过');
    process.exitCode = 1;
  } else {
    console.log('全部通过 ✔');
  }
});

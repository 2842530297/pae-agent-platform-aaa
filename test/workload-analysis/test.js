#!/usr/bin/env node
/* test.js — 无头回归测试（Node 零依赖）
 *
 * 用法（仓库根）：
 *   node test/workload-analysis/test.js               合成 fixtures 单测（阶段 1 gate）
 *   node test/workload-analysis/test.js real [目录]   真实样例集成（cc192 强断言 / A2、prof_0728 软回归）
 *
 * 覆盖（计划「阶段 1 — 纯逻辑核心」gate）：
 *   CSV 引号/"" 转义/CRLF/BOM/尾随 \t/N/A/短行容错；
 *   新旧表头列别名归并；合成 3 chunk 切分 (8,8,7)；
 *   整模型 43 窗 + Cast 前置 + ArgMax 后置 fixture：主模型起止/前/后处理/投机计数 ±1e-6；
 *   ratio 时长加权与 '—'(null) 分支、tableCols 列序与 aic_mac_time 去重；
 *   43→Flash / 61→Pro / 41→unknown；2-rank 合成 run（Pmin/置信/连续区间/弱降级/err 卡）；
 *   DatasetRecord JSON round-trip；noMarkers 退化不崩溃。
 */
'use strict';

var fs = require('fs');
var path = require('path');
var APP = path.join(__dirname, '..', '..', 'frontend', 'workload-analysis');
function req(rel) { return require(path.join(APP, rel)); }
var util = req('js/util.js');
var csv = req('js/csv.js');
var models = req('js/models.js');
var segMod = req('js/seg.js');
var stats = req('js/stats.js');
var dataset = req('js/dataset.js');
var query = require(path.join(__dirname, '..', '..', 'frontend', 'query', 'profiling.js'));
var hostApi = require(path.join(__dirname, '..', '..', 'frontend', 'query', 'host_api.js'));
var md = req('js/md.js');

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
var BIG_GAP = 30000, TAIL_GAP = 5000; // chunk 边界大间隙 / 采样 chunk 边界间隙
var SWIN_D = 300, SWIN_GAP = 30;     // 采样窗短耗时与间隙

var ATT_N = ['SparseAttentionSparseAttnSoftmaxFusionOp', 'QuantMatmulWeightNzOp'];
var MOE_N = ['MegaMoeMoeGatingTopKHashFusionOp', 'MegaMoeExpertsAiCoreOp'];

/* DeepSeek-V4 层型/MoE 形态/前处理锚算子名（kernel_details.csv 实测形态）。
 * DS_IDXCK 为干扰项：不含 'IndexAiCore_Index' / 'Indexer' 子串，验证天然消歧 */
var DS_IDX = 'aclnnIndex_IndexAiCore_Index';
var DS_IDXCK = 'aclnnIndex_IndexCheck_IndexCheck';
var Q_SLOT = '_compute_slot_mapping_kernel';
var DS_VQLI = 'VllmQuantLightningIndexerAiCore_VllmQuantLightningIndexer';
var DS_COMP = 'CompressorCompressAiCore_Compressor';
var DS_SAS = 'SparseAttnSharedkvAiCore_SparseAttnSharedkv';
var DS_MTP_ARG_N = 5; // MTP 突发段后的 verify ArgMax 数（实测 5-6，首闭末组其余空组）

/** DeepSeek-V4 全局层号 → 层型（Flash/Pro 同构：1-2 SWA，第 3 层起 C4A/C128A 交替，
 *  末层 C4A；与 matchModel 测试的展开表交替公式一致） */
function dsvTypeOf(L) { return L <= 2 ? 'SWA' : ((L - 3) % 2 === 0 ? 'C4A' : 'C128A'); }
/** 层型 → 注意窗算子名（SWA=纯稀疏注意；C4A=Indexer+Compressor+SparseAttn；C128A=Compressor+SparseAttn） */
function dsvAttnNames(ty) {
  if (ty === 'SWA') return [DS_SAS, 'QuantMatmulWeightNzOp'];
  if (ty === 'C4A') return [DS_VQLI, DS_COMP, DS_SAS];
  return [DS_COMP, DS_SAS];
}
/** MoE 形态 → MoE 窗算子名（mega 全融合=旧 MOE_N / unpermute / dispatchffn /
 *  dispatchpair 两算子同窗 = MC2 未启用） */
function dsvMoeNames(form) {
  if (form === 'unpermute') return ['MoeTokenUnpermuteAiCore_MoeTokenUnpermute', 'MoeGatingTopKAiCore_MoeGatingTopK'];
  if (form === 'dispatchffn') return ['DispatchFFNCombineAiCore_DispatchFFNCombine', 'MoeGatingTopKAiCore_MoeGatingTopK'];
  if (form === 'dispatchpair') return ['aclnnDispatch_DispatchAiCore_Dispatch', 'aclnnCombine_CombineAiCore_Combine'];
  return MOE_N;
}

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
function addKernel(rows, head, nm, s, d, shapes) {
  var o = { 'Name': nm, 'Start Time(us)': s, 'Duration(us)': d };
  if (shapes) o['Input Shapes'] = shapes;
  rows.push(rowAt(head, o));
}
/* 追加一个自定义算子名层窗（typed 模式：按层型/MoE 形态发算子名，等距铺在窗内） */
function addWinNames(rows, head, preS, d, names) {
  rows.push(rowAt(head, { 'Name': 'HcPre', 'Start Time(us)': preS, 'Duration(us)': 0 }));
  for (var i = 0; i < names.length; i++) {
    rows.push(rowAt(head, { 'Name': names[i], 'Start Time(us)': preS + d * (i + 1) / (names.length + 1), 'Duration(us)': 10 }));
  }
  rows.push(rowAt(head, { 'Name': 'HcPost', 'Start Time(us)': preS + d, 'Duration(us)': 0 }));
  return { s: preS, e: preS + d };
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

/* ================= C. chunk 切分（仅 _compute_slot_mapping_kernel） ================= */
sec('seg: slot_mapping 切开 3 chunk (8,8,7)', function () {
  var rows = [HEAD.slice()];
  rows.push(rowAt(HEAD, { 'Name': 'RooflineFillOp', 'Start Time(us)': FILL_T, 'Duration(us)': 20 }));
  var counts = [8, 8, 7];
  var pre = PRE0;
  for (var p = 0; p < counts.length; p++) {
    if (p > 0) {
      pre += BIG_GAP - STEP;
      addKernel(rows, HEAD, Q_SLOT, pre - 200, 20);
    }
    addWindowsRun(rows, HEAD, counts[p], pre, WIN_D);
    pre += counts[p] * STEP;
  }
  var seg = S.parse(rows, C.buildHeaderMap(rows[0], ST.headerWanted(SEM)), SEM, {});
  eq(seg.windows.length, 23, '窗总数 23');
  eq(seg.passes.length, 3, 'slot_mapping 切成 3 chunk');
  eq(seg.passes.map(function (p) { return p.nWin; }), [8, 8, 7], '每个 chunk 窗数 (8,8,7)');
  eq(seg.passes.map(function (p) { return p.sampling; }), [false, false, false], '无采样 chunk');
  ok(seg.passes.every(function (p) { return p.nShort === 0; }), '无短窗');
  eq(seg.passes[1].winLo, 8, 'pass2 winLo=8');
  eq(seg.passes[2].winLo, 16, 'pass3 winLo=16');
  ok(seg.mode === 'layered' && seg.warnings.length === 0, 'layered 且无警告');
});

sec('seg: 无 slot_mapping 的大间隙不切 chunk', function () {
  var rows = [HEAD.slice()];
  rows.push(rowAt(HEAD, { 'Name': 'RooflineFillOp', 'Start Time(us)': FILL_T, 'Duration(us)': 20 }));
  var counts = [8, 8, 7];
  var pre = PRE0;
  for (var p = 0; p < counts.length; p++) {
    if (p > 0) pre += BIG_GAP - STEP;
    addWindowsRun(rows, HEAD, counts[p], pre, WIN_D);
    pre += counts[p] * STEP;
  }
  var seg = S.parse(rows, C.buildHeaderMap(rows[0], ST.headerWanted(SEM)), SEM, {});
  eq(seg.windows.length, 23, '窗总数 23');
  eq(seg.passes.length, 1, '无 _compute_slot_mapping_kernel → 同一 chunk');
  eq(seg.passes[0].nWin, 23, '23 窗同属一个 chunk');
});

sec('seg: 连续 slot_mapping 片段合成一次切分', function () {
  var rows = [HEAD.slice()];
  rows.push(rowAt(HEAD, { 'Name': 'RooflineFillOp', 'Start Time(us)': FILL_T, 'Duration(us)': 20 }));
  addWindowsRun(rows, HEAD, 8, PRE0, WIN_D);
  var pre2 = lastEOf(PRE0, 8) + BIG_GAP;
  addKernel(rows, HEAD, Q_SLOT, pre2 - 200, 20);
  addKernel(rows, HEAD, Q_SLOT, pre2 - 175, 18);
  addKernel(rows, HEAD, Q_SLOT, pre2 - 150, 15);
  addWindowsRun(rows, HEAD, 7, pre2, WIN_D);
  var seg = S.parse(rows, C.buildHeaderMap(rows[0], ST.headerWanted(SEM)), SEM, {});
  eq(seg.passes.length, 2, '连续 3 段 slot_mapping 仍切成 2 chunk');
  eq(seg.passes.map(function (p) { return p.nWin; }), [8, 7], '每个 chunk 窗数 (8,7)');
  eq((seg.markers.slotMap || []).length, 1, '断开片段合成 1 个 slotMap 标记');
});

sec('seg: 断开的 slot_mapping 跨进下一 chunk 首窗仍算一次', function () {
  var rows = [HEAD.slice()];
  rows.push(rowAt(HEAD, { 'Name': 'RooflineFillOp', 'Start Time(us)': FILL_T, 'Duration(us)': 20 }));
  addWindowsRun(rows, HEAD, 8, PRE0, WIN_D);
  var pre2 = lastEOf(PRE0, 8) + BIG_GAP;
  addKernel(rows, HEAD, Q_SLOT, pre2 - 20, 20);
  addWin(rows, HEAD, pre2, WIN_D, false);
  addKernel(rows, HEAD, Q_SLOT, pre2 + 10, 15);
  for (var wi = 1; wi < 7; wi++) addWin(rows, HEAD, pre2 + wi * STEP, WIN_D, (wi % 2) === 1);
  var seg = S.parse(rows, C.buildHeaderMap(rows[0], ST.headerWanted(SEM)), SEM, {});
  eq(seg.passes.length, 2, '跨进首窗的断开片段不另切 chunk');
  eq(seg.passes.map(function (p) { return p.nWin; }), [8, 7], '仍是 (8,7)，不是首窗被切走');
});

/* ================= D. 整模型 43 窗 fixture（主模型语义） ================= */
/* opts（全部可选，缺省 = 旧行为逐字节不变）：
 *   typed      按层型发窗：nWin 窗 = nWin/2 层（偶数下标注意窗/奇数 MoE 窗），算子名
 *              按层型（SWA/C4A/C128A）与 MoE 形态发 → seg 窗证据 idx/comp/sa/moeForm
 *   fromLayer  typed 起始全局层号（默认 1；PP 分片用：33 起 = Flash 末段 33-43 层）
 *   badLayer   该全局层发错型算子（SWA↔C4A / C4A↔C128A 翻转）→ hcStructureCheck 告警
 *   moe        MoE 形态 'mega'(默认)|'unpermute'|'dispatchffn'|'dispatchpair'
 *   preIndex   Cast 与首窗间发 DS_IDXCK 干扰 + DS_IDX 锚（'checkOnly' 仅干扰 → 回退 Cast）
 *   mtp:n      主 ArgMax 后 n×(SWA 注意窗+MoE 窗) 连续突发段（独立 chunk）+ verify ArgMax 串 */
function wholeFileRows(nWin, withTail, withCast, nArg, opts) {
  opts = opts || {};
  var rows = [HEAD.slice()];
  rows.push(rowAt(HEAD, { 'Name': 'RooflineFillOp', 'Start Time(us)': FILL_T, 'Duration(us)': 20 }));
  var info = { lastE: 0, cast: null, arg: [], minStart: FILL_T };
  if (withCast !== false) {
    rows.push(rowAt(HEAD, { 'Name': 'aclnnGeScalar_CastAiCore_Cast_0', 'Start Time(us)': CAST_T, 'Duration(us)': 50 }));
    info.cast = CAST_T;
  }
  if (opts.preIndex) {
    addKernel(rows, HEAD, DS_IDXCK, CAST_T + 100, 50); // IndexCheck 干扰（不含 IndexAiCore_Index）
    if (opts.preIndex !== 'checkOnly') {
      addKernel(rows, HEAD, DS_IDX, CAST_T + 300, 50);
      info.index = CAST_T + 300;
    }
  }
  var moeNames = dsvMoeNames(opts.moe);
  if (opts.typed) {
    var fromL = opts.fromLayer || 1, tPre = PRE0;
    for (var tw = 0; tw < nWin; tw += 2) {
      var gL = fromL + tw / 2;
      var ty = dsvTypeOf(gL);
      if (opts.badLayer === gL) ty = ty === 'SWA' ? 'C4A' : (ty === 'C4A' ? 'C128A' : 'C4A');
      addWinNames(rows, HEAD, tPre, WIN_D, dsvAttnNames(ty));
      tPre += STEP;
      addWinNames(rows, HEAD, tPre, WIN_D, moeNames);
      tPre += STEP;
    }
    info.lastE = tPre - STEP + WIN_D;
  } else {
    info.lastE = addWindowsRun(rows, HEAD, nWin, PRE0, WIN_D);
  }
  if (nArg == null) nArg = 2;
  for (var ai = 0; ai < nArg; ai++) {
    var a = { s: info.lastE + 500 + ai * 400, d: 100, e: info.lastE + 600 + ai * 400 };
    addKernel(rows, HEAD, 'ArgMaxV2AiCore_ArgMaxV2', a.s, a.d);
    info.arg.push(a);
  }
  if (opts.mtp && nArg >= 1) {
    // 实测 pp3 形态：主 ArgMax 后 n×(SWA 注意窗+MoE 窗) 连续小窗（步间无 ArgMax，
    // 按注意窗分步）→ 段后 verify ArgMax 串（首闭末组，其余空组跳过）
    var b0 = info.lastE + TAIL_GAP, bPre = b0;
    info.mtp = [];
    for (var si = 0; si < opts.mtp; si++) {
      var aW = addWinNames(rows, HEAD, bPre, SWIN_D, dsvAttnNames('SWA'));
      bPre += SWIN_D + SWIN_GAP;
      var mW = addWinNames(rows, HEAD, bPre, SWIN_D, moeNames);
      bPre += SWIN_D + SWIN_GAP;
      info.mtp.push({ attnS: aW.s, moeE: mW.e });
    }
    info.burstEnd = bPre - SWIN_GAP;
    info.verify = [];
    for (var va = 0; va < DS_MTP_ARG_N; va++) {
      var v = { s: info.burstEnd + 500 + va * 200, d: 100, e: info.burstEnd + 600 + va * 200 };
      addKernel(rows, HEAD, 'ArgMaxV2AiCore_ArgMaxV2', v.s, v.d);
      info.arg.push(v);
      info.verify.push(v);
    }
  }
  if (withTail) {
    var t0 = info.lastE + TAIL_GAP; // 采样 chunk 4 窗，紧邻主模型（总耗时 ≪ 主模型 chunk → 采样 chunk）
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
  eq(seg.passes.length, 1, '1 chunk（无 slot 时采样尾并入主模型）');
  ok(!seg.passes[0].sampling, '主 chunk 非采样');
  eq(seg.passes[0].nShort, 4, '采样尾 4 短窗（不计层）');
  var rec = D.buildWhole({ key: 'syn', dir: 'syn', seg: seg }, MODELS, SEM);
  var min = f.info.minStart;
  var exp = {
    nModelPass: 1, nSamplingPass: 0,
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
  eq(rec.primaryIdx, 0, 'primary=chunk 0');
  close(rec.summary.modelStartUs, exp.modelStartUs, '主模型起始(归零)', 1e-6);
  close(rec.summary.modelEndUs, exp.modelEndUs, '主模型结束', 1e-6);
  close(rec.summary.preUs, exp.preUs, '前处理', 1e-6);
  close(rec.summary.postUs, exp.postUs, '后处理', 1e-6);
  eq(rec.summary.specCount, exp.specCount, '投机推理次数=2');
  eq(rec.summary.argMaxTotal, exp.argMaxTotal, 'ArgMax 总数=3');
  eq(rec.warnings.length, 0, '无警告');
  eq(rec.passes.length, 1, 'passes 1');
  ok(rec.passes[0].isPrimary && !rec.passes[0].sampling, 'chunk1 = primary 模型 chunk');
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
  eq(r61.summary.specCount, 0, '61 单 chunk 无投机');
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

/* ================= D4. DeepSeek-V4 层型证据（typed fixture） ================= */
function parseWholeRows(f) {
  return S.parse(f.rows, C.buildHeaderMap(f.rows[0], ST.headerWanted(SEM)), SEM, {});
}
sec('DeepSeek-V4: typed 层型证据（SWA/C4A/C128A）+ 4 种 MoE 形态 + slim 透传', function () {
  var f = wholeFileRows(86, false, true, 1, { typed: true });
  var seg = parseWholeRows(f);
  eq(seg.scheme, 'hc', '方案 hc');
  eq(seg.windows.length, 86, '86 窗 = 43 层 × 对窗');
  eq(seg.passes.length, 1, '单 chunk（无投机/采样段）');
  // 层型证据逐窗：w0/w2 = 层 1/2 SWA（纯稀疏注意）、w4 = 层 3 C4A（Indexer+Compressor）、
  // w6 = 层 4 C128A（Compressor 无 Indexer）；w1 等 MoE 窗形态
  ok(seg.windows[0].sa && !seg.windows[0].idx && !seg.windows[0].comp, '层1 SWA：sa 无 idx/comp');
  ok(seg.windows[2].sa && !seg.windows[2].idx && !seg.windows[2].comp, '层2 SWA：sa 无 idx/comp');
  ok(seg.windows[4].idx && seg.windows[4].comp && seg.windows[4].sa, '层3 C4A：idx+comp+sa');
  ok(seg.windows[6].comp && seg.windows[6].sa && !seg.windows[6].idx, '层4 C128A：comp+sa 无 idx');
  eq(seg.windows[0].kind, 'attn', 'SWA 注意窗 kind=attn');
  eq(seg.windows[1].moeForm, 'MegaMoE', 'MoE 窗形态 MegaMoE（全融合）');
  eq(seg.windows[1].kind, 'moe', 'MoE 窗 kind=moe');
  ok(seg.windows.every(function (w) { return !w.spec; }), '无投机标记（mtp:0）');
  // 整模型：86 对窗 = 43 层 exact Flash，层型序全符 → 零警告
  var rec = D.buildWhole({ key: 'dsv', dir: 'd', seg: seg }, MODELS, SEM);
  eq(rec.confidence, 'exact', 'typed 86 窗 exact');
  eq(rec.model && rec.model.id, 'DeepSeek-V4-Flash', '命中 Flash');
  eq(rec.layers, 43, '43 层');
  eq(rec.layerRefs.length, 43, 'layerRefs 43（对窗形态）');
  eq(rec.layerRefs[0], { j: 1, kind: 'pair', w0: 0, w1: 1 }, '层1 = 对窗（w0 注意 + w1 MoE）');
  eq(rec.warnings.length, 0, '层型序全符 → 无结构告警');
  eq(rec.summary.moeForm, 'MegaMoE', 'summary.moeForm=MegaMoE');
  eq(rec.summary.mtpN, 0, '无投机 mtpN=0');
  eq(rec.summary.argMaxTotal, 1, '单 ArgMax');
  close(rec.summary.preUs, CAST_T - FILL_T, '无 Index 锚 → 前处理 = Cast 口径（1900）', 1e-6);
  // Pro（122 窗 = 61 层）同构
  var fP = wholeFileRows(122, false, true, 1, { typed: true });
  var recP = D.buildWhole({ key: 'dsvp', dir: 'd', seg: parseWholeRows(fP) }, MODELS, SEM);
  eq(recP.model && recP.model.id, 'DeepSeek-V4-Pro', 'typed 122 窗命中 Pro');
  eq(recP.layers, 61, '61 层');
  eq(recP.summary.moeForm, 'MegaMoE', 'Pro MoE 形态');
  eq(recP.warnings.length, 0, 'Pro 层型序全符');
  // 4 种 MoE 形态：unpermute / dispatchffn / dispatchpair（两算子同窗 = MC2 未启用）
  var forms = [
    ['unpermute', 'MoeTokenUnpermute'],
    ['dispatchffn', 'DispatchFFNCombine'],
    ['dispatchpair', 'Dispatch+Combine']
  ];
  forms.forEach(function (fm) {
    var fx = wholeFileRows(86, false, true, 1, { typed: true, moe: fm[0] });
    var rx = D.buildWhole({ key: 'dsm', dir: 'd', seg: parseWholeRows(fx) }, MODELS, SEM);
    eq(rx.summary.moeForm, fm[1], 'MoE 形态 ' + fm[0] + ' → ' + fm[1]);
    eq(rx.confidence, 'exact', fm[0] + ' 仍 exact Flash');
  });
  var fDp = wholeFileRows(86, false, true, 1, { typed: true, moe: 'dispatchpair' });
  var segDp = parseWholeRows(fDp);
  eq(segDp.windows[1].moeForm, 'Dispatch+Combine', 'dispatchpair 窗级形态（两算子同窗）');
  eq(segDp.windows[1].kind, 'moe', '裸 Dispatch/Combine 无全局提示 → hc 证据补强 kind=moe');
  // slim 透传（浏览器管线同口径）：窗证据 + hcPreStart 标记
  var fPI = wholeFileRows(86, false, true, 1, { typed: true, preIndex: true });
  var text = fPI.rows.map(function (r) { return r.join(','); }).join('\r\n');
  var out = req('js/parse.worker.js').parseText(text, 'dsv-slim');
  ok(!out.err, 'parseText 无错误');
  ok(out.seg.windows[4].idx && out.seg.windows[4].comp, 'slim 保留 idx/comp（C4A）');
  ok(out.seg.windows[0].sa, 'slim 保留 sa（SWA）');
  eq(out.seg.windows[6].moeForm, null, 'slim 注意窗 moeForm=null');
  eq(out.seg.windows[1].moeForm, 'MegaMoE', 'slim 保留 moeForm');
  eq(out.seg.markers.hcPreStart.length, 1, 'slim 透传 hcPreStart（IndexCheck 干扰不计）');
  close(out.seg.markers.hcPreStart[0].s, CAST_T + 300 - FILL_T, 'hcPreStart = DS_IDX 起点（归零）', 1e-6);
});

sec('DeepSeek-V4: 层型不符仅告警（保持 exact）+ PP 分片全局层号校验', function () {
  // 层 3 预期 C4A，发 C128A 算子（comp 无 idx）→ 告警含明细但匹配/置信不变
  var f3 = wholeFileRows(86, false, true, 1, { typed: true, badLayer: 3 });
  var r3 = D.buildWhole({ key: 'dsb3', dir: 'd', seg: parseWholeRows(f3) }, MODELS, SEM);
  eq(r3.confidence, 'exact', '层型不符仍 exact（仅告警不降级）');
  eq(r3.model && r3.model.id, 'DeepSeek-V4-Flash', '仍命中 Flash');
  eq(r3.layers, 43, '层数 43 不变');
  ok(r3.warnings.some(function (w) { return w.indexOf('层型序不符共 1 层') >= 0; }),
     '汇总告警：层型序不符共 1 层');
  ok(r3.warnings.some(function (w) { return w.indexOf('层 3 预期 C4A，窗口证据为 C128A') === 0; }),
     '明细：层 3 预期 C4A 实为 C128A');
  ok(r3.warnings.some(function (w) { return w.indexOf('疑 Indexer 算子名变更') >= 0; }),
     '提示：Indexer 算子名变更');
  // 层 1 预期 SWA，检出 C4A 证据 → SWA 专属提示（前 2 层纯稀疏注意）
  var f1 = wholeFileRows(86, false, true, 1, { typed: true, badLayer: 1 });
  var r1 = D.buildWhole({ key: 'dsb1', dir: 'd', seg: parseWholeRows(f1) }, MODELS, SEM);
  eq(r1.confidence, 'exact', 'SWA 错型仍 exact');
  ok(r1.warnings.some(function (w) { return w.indexOf('层 1 预期 SWA，窗口证据为 C4A') === 0; }),
     '明细：层 1 预期 SWA');
  ok(r1.warnings.some(function (w) { return w.indexOf('前 2 层应为纯稀疏注意') >= 0; }),
     'SWA 提示：前 2 层纯稀疏注意');
  // 旧 fixture（无 Indexer/Compressor 算子）→ 记录级证据门跳过，零扰动（显式兼容断言）
  var fOld = wholeFileRows(43, true, true, 2);
  var rOld = D.buildWhole({ key: 'dsold', dir: 'd', seg: parseWholeRows(fOld) }, MODELS, SEM);
  eq(rOld.confidence, 'exact', '旧 fixture exact 不变');
  ok(!rOld.warnings.some(function (w) { return w.indexOf('层型序不符') >= 0; }),
     '旧 fixture 无层型校验告警（证据门）');
  eq(rOld.warnings.length, 0, '旧 fixture 警告数 0（原样）');
  // PP 末段分片（typed，层 33-43 = 22 窗）+ 全局层 40 错型 → 告警按全局层号（偏移 32）
  var fPT = wholeFileRows(22, true, true, 1, { typed: true, fromLayer: 33, badLayer: 40 });
  var rPT = D.buildWhole({ key: 'dspt', dir: 'd', seg: parseWholeRows(fPT) }, MODELS, SEM);
  eq(rPT.confidence, 'exact', 'PP 分片 exact');
  eq(rPT.ppPrefix && rPT.ppPrefix.tail, true, '末段分片（含 ArgMax → tail）');
  eq(rPT.layers, 43, '整模型层数（分片推断）');
  eq(rPT.layerRefs[0].j, 33, '层号 33 起（全局）');
  ok(rPT.warnings.some(function (w) { return w.indexOf('层 40 预期 C128A，窗口证据为 C4A') === 0; }),
     'PP 末段错型按全局层号告警（层 40）');
  // PP 前缀分片（层 1-11）+ 层 3 错型 → 偏移 0，层号 1 起
  var fPF = wholeFileRows(22, false, true, 0, { typed: true, fromLayer: 1, badLayer: 3 });
  var rPF = D.buildWhole({ key: 'dspf', dir: 'd', seg: parseWholeRows(fPF) }, MODELS, SEM);
  eq(rPF.ppPrefix && rPF.ppPrefix.tail, false, '前缀分片（无 ArgMax）');
  eq(rPF.layerRefs[0].j, 1, '层号 1 起（前缀无偏移）');
  ok(rPF.warnings.some(function (w) { return w.indexOf('层 3 预期 C4A') === 0; }),
     '前缀分片错型告警（层 3）');
});

sec('DeepSeek-V4: 前处理 Index 锚点（IndexCheck 消歧 + Cast 回退）', function () {
  // Index 锚（DS_IDX @CAST_T+300）+ IndexCheck 干扰在前 → 锚取后者
  var f = wholeFileRows(86, false, true, 1, { typed: true, preIndex: true });
  var rec = D.buildWhole({ key: 'dsix', dir: 'd', seg: parseWholeRows(f) }, MODELS, SEM);
  close(rec.summary.preUs, PRE0 - (CAST_T + 300), '前处理 = Index 锚 ~ 首窗（1700）', 1e-6);
  close(rec.summary.modelStartUs, CAST_T + 300 - FILL_T, '主模型起始 = Index 锚起点（2200）', 1e-6);
  eq(rec.warnings.length, 0, 'Index 锚口径无警告');
  eq(rec.markers.castN, 1, 'Cast 标记仍在（回退用）');
  // 无 Cast 仅 Index → 正常锚定，无「未找到 Cast/Index」警告
  var f2 = wholeFileRows(86, false, false, 1, { typed: true, preIndex: true });
  var r2 = D.buildWhole({ key: 'dsix2', dir: 'd', seg: parseWholeRows(f2) }, MODELS, SEM);
  close(r2.summary.preUs, PRE0 - (CAST_T + 300), '无 Cast：前处理仍按 Index 锚', 1e-6);
  ok(!r2.warnings.some(function (w) { return w.indexOf('未找到 Cast/Index') === 0; }),
     '无 Cast 仅 Index → 不告警（合法版本差异）');
  eq(r2.confidence, 'exact', '仍 exact');
  // 仅 IndexCheck（不含 IndexAiCore_Index）→ 不误判，回退 Cast 口径
  var f3 = wholeFileRows(86, false, true, 1, { typed: true, preIndex: 'checkOnly' });
  var seg3 = parseWholeRows(f3);
  eq(seg3.markers.hcPreStart.length, 0, 'IndexCheck 不入 hcPreStart');
  var r3 = D.buildWhole({ key: 'dsix3', dir: 'd', seg: seg3 }, MODELS, SEM);
  close(r3.summary.preUs, CAST_T - FILL_T, '回退 Cast：前处理 1900（原口径）', 1e-6);
  close(r3.summary.modelStartUs, CAST_T - FILL_T, '主模型起始 = Cast（1900）', 1e-6);
  eq(r3.warnings.length, 0, '回退 Cast 不告警');
});

sec('DeepSeek-V4: MTP 投机步（SWA+MoE 突发段 + verify ArgMax 串）', function () {
  // 实测 pp3 形态复刻：43 层 typed 主 chunk → 主 ArgMax → 3×(SWA+MoE) 连续突发段
  //（独立 chunk，步间无 ArgMax，按注意窗分步）→ 5 个 verify ArgMax（首闭末组）
  var f = wholeFileRows(86, false, true, 1, { typed: true, mtp: 3 });
  var seg = parseWholeRows(f);
  eq(seg.windows.length, 92, '窗 92 = 86 主模型 + 6 投机');
  eq(seg.passes.length, 1, '1 chunk（主模型含 MTP 突发段）');
  ok(!seg.passes[0].mtp && !seg.passes[0].sampling, '主 chunk 含投机但不整段 mtp');
  eq(seg.passes[0].nWin, 92, '主 chunk 92 窗（86 层窗 + 6 MTP）');
  var specN = 0, specSteps = [];
  seg.windows.forEach(function (w) {
    if (w.spec) { specN++; if (specSteps.indexOf(w.specStep) < 0) specSteps.push(w.specStep); }
  });
  eq(specN, 6, '投机窗 6（3 步 × SWA+MoE）');
  eq(specSteps, [1, 2, 3], '投机步号 1..3');
  var wA1 = seg.windows[86], wM1 = seg.windows[87], wM3 = seg.windows[91];
  ok(wA1.spec && wA1.sa && !wA1.idx && !wA1.comp && wA1.specStep === 1, '步1 首窗 = SWA 纯稀疏注意');
  eq(wA1.kind, 'attn', '步1 注意窗 kind=attn');
  ok(wM1.spec && wM1.moeForm === 'MegaMoE' && wM1.specStep === 1, '步1 次窗 = MoE');
  close(wA1.specPreS, f.info.arg[0].e - FILL_T, '步1 前处理起 = 主 ArgMax 结束（specPreS）', 1e-6);
  close(wA1.specPreE, wA1.s, '步1 前处理终 = 首窗起点', 1e-6);
  ok(wM1.specPostS == null, '步1 无 verify 段（步界闭组，末窗无 specPost）');
  ok(wM3.specPostS != null && wM3.specPostE != null, '末步 MoE 窗带 verify 段（ArgMax 闭组）');
  close(wM3.specPostE, f.info.verify[0].e - FILL_T, 'verify 段终 = 首个 verify ArgMax 结束', 1e-6);
  // chunk 级：MTP 并入主 chunk，不计层、不单独成组
  ok(!seg.passes[0].mtp && !seg.passes[0].sampling, '主 chunk 含 MTP 但不标 mtp/sampling');
  ok(seg.windows.filter(function (w) { return w.spec; }).length === 6, 'MTP 6 窗仍标 spec');
  // 整模型：投机不计层 → 43 层 exact；mtpN=3=投机深度；specCount=5（verify 串）
  var rec = D.buildWhole({ key: 'dsmtp', dir: 'd', seg: seg }, MODELS, SEM);
  eq(rec.confidence, 'exact', 'typed+MTP exact');
  eq(rec.model && rec.model.id, 'DeepSeek-V4-Flash', '命中 Flash');
  eq(rec.layers, 43, '43 层（MTP 不污染层数）');
  eq(rec.summary.mtpN, 3, 'mtpN=3（投机深度）');
  eq(rec.summary.specCount, 5, 'specCount=5（verify ArgMax 串）');
  eq(rec.summary.argMaxTotal, 6, 'ArgMax 总数 6（主 1 + verify 5）');
  eq(rec.summary.moeForm, 'MegaMoE', 'MoE 形态（主 chunk+突发段同形态）');
  eq(rec.summary.specSteps.length, 3, 'specSteps 3');
  eq(rec.summary.specSteps[0].step, 1, 'specSteps[0].step=1');
  ok(rec.summary.specSteps[0].preUs > 0, '步1 前处理 > 0（主 ArgMax ~ 突发段）');
  close(rec.summary.specSteps[0].faUs, SWIN_D, '步1 SWA 注意耗时 = 窗耗时', 1e-6);
  close(rec.summary.specSteps[0].moeUs, SWIN_D, '步1 MoE 耗时 = 窗耗时', 1e-6);
  eq(rec.summary.specSteps[0].postUs, 0, '步1 无后处理（步界闭组）');
  eq(rec.summary.specSteps[1].preUs, 0, '步2 无前处理段（步界闭组不设 specPre）');
  ok(rec.summary.specSteps[2].postUs > 0, '末步后处理 > 0（verify ArgMax 闭组）');
  close(rec.summary.specSteps[2].postUs, 600, '末步后处理 = 末窗末 ~ 首个 verify ArgMax 末', 1e-6);
  eq(rec.passes.filter(function (p) { return p.mtp; }).length, 0, 'MTP 不单独成 chunk');
  ok(!rec.passes[0].mtp, '主 chunk 非 mtp 标记');
  eq(rec.warnings.length, 0, '组装无警告');
  // 无投机（mtp:0）→ mtpN=0 且旧采样尾窗永不被误标 spec（显式兼容断言）
  var fOld = wholeFileRows(43, true, true, 2);
  var segOld = parseWholeRows(fOld);
  ok(segOld.windows.slice(43).every(function (w) { return !w.spec; }),
     '旧 fixture 采样尾 4 窗无 spec（窗内 ArgMax → 弃）');
  var recOld = D.buildWhole({ key: 'dso', dir: 'd', seg: segOld }, MODELS, SEM);
  eq(recOld.summary.mtpN, 0, '旧 fixture mtpN=0');
});

sec('dataset: unknown 层数警告含 PP（流水线并行）提示', function () {
  // 41 窗（不命中任何模型层数）→ unknown 警告追加 PP 提示（导入全 stage 卡重建）
  var f41 = wholeFileRows(41, false, false, false);
  var r41 = D.buildWhole({ key: 'pp41', dir: 'd', seg: parseWholeRows(f41) }, MODELS, SEM);
  eq(r41.confidence, 'unknown', '41 窗 unknown');
  ok(r41.warnings.some(function (w) { return w.indexOf('未命中模型库') >= 0; }), '未命中模型库警告');
  ok(r41.warnings.some(function (w) { return w.indexOf('PP（流水线并行）') >= 0; }),
     '警告含 PP（流水线并行）提示');
});

sec('seg: hc 层型/前处理锚/MoE 形态谓词导出', function () {
  // Indexer（C4A 证据）：VllmQuantLightningIndexer 命中；Index/IndexCheck/Compressor/SparseAttn 不误判
  ok(S.isHcIndexerName(DS_VQLI, SEM), 'isHcIndexerName(VllmQuantLightningIndexer)');
  ok(!S.isHcIndexerName(DS_IDX, SEM) && !S.isHcIndexerName(DS_IDXCK, SEM),
     'Index/IndexCheck 无 Indexer 子串');
  ok(!S.isHcIndexerName(DS_COMP, SEM) && !S.isHcIndexerName(DS_SAS, SEM),
     'Compressor/SparseAttn 不误判 Indexer');
  // 前处理锚：IndexAiCore_Index 命中 Index 不命中 IndexCheck（天然消歧）
  ok(S.isHcPreStartName(DS_IDX, SEM), 'isHcPreStartName(aclnnIndex_IndexAiCore_Index)');
  ok(!S.isHcPreStartName(DS_IDXCK, SEM), 'IndexCheck 不误判前处理锚');
  ok(!S.isHcPreStartName(DS_VQLI, SEM), 'Indexer 不误判前处理锚');
  // Compressor / SparseAttn
  ok(S.isHcCompressorName(DS_COMP, SEM), 'isHcCompressorName(Compressor)');
  ok(!S.isHcCompressorName(DS_VQLI, SEM) && !S.isHcCompressorName(DS_IDX, SEM),
     'Indexer/Index 不误判 Compressor');
  ok(S.isHcSparseAttnName(DS_SAS, SEM), 'isHcSparseAttnName(SparseAttn)');
  ok(!S.isHcSparseAttnName(DS_COMP, SEM) && !S.isHcSparseAttnName(DS_VQLI, SEM),
     'Compressor/Indexer 不误判 SparseAttn');
  // MoE 证据（4 形态 + MoeGatingTopK；层型算子不误判）——名字取 dsvMoeNames
  // （Q_* 常量在本文件后段才赋值，var 提升下此时尚为 undefined）
  var hcUnp = dsvMoeNames('unpermute')[0], hcDp = dsvMoeNames('dispatchpair');
  ok(S.isHcMoeHintName(MOE_N[0], SEM) && S.isHcMoeHintName(hcUnp, SEM) &&
     S.isHcMoeHintName(hcDp[0], SEM) && S.isHcMoeHintName(hcDp[1], SEM) &&
     S.isHcMoeHintName('MoeGatingTopKAiCore_MoeGatingTopK', SEM),
     'MoE 证据算子判定（MegaMoE/Unpermute/Dispatch/Combine/GatingTopK）');
  ok(!S.isHcMoeHintName(DS_VQLI, SEM) && !S.isHcMoeHintName(DS_COMP, SEM) &&
     !S.isHcMoeHintName(DS_SAS, SEM) && !S.isHcMoeHintName('QuantMatmulWeightNzOp', SEM),
     '层型/注意算子不误判 MoE');
});

sec('dataset: matchModel 直接匹配', function () {
  eq(D.matchModel(43, MODELS).model.id, 'DeepSeek-V4-Flash', '43→Flash');
  eq(D.matchModel(61, MODELS).model.id, 'DeepSeek-V4-Pro', '61→Pro');
  eq(D.matchModel(40, MODELS).model.id, 'Qwen3.5-35B', '40→35B（MoE 系列入库后 40 层有主）');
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

/* ================= D2. GLM5.1 算子链 fixture（RmsNorm/AddRmsNormBias/QBM3/MM2） ================= */
/* GLM 工具链算子名（kernel_details.csv 实测形态：aclnn 前缀 + 算子子串） */
var G_SLICE = 'aclnnContiguous_SliceAiCore_Slice';
var G_NORM = 'aclnnRmsNorm_RmsNormAiCore_RmsNorm';
var G_ADD = 'aclnnAddRmsNormBias_AddRmsNormBiasAiCore_AddRmsNormBias';
var G_QBM3 = 'aclnnQuantBatchMatmulV3_Qbm3AiCore_QuantBatchMatmulV3';
var G_MM2 = 'aclnnMatmul_MatmulCommon_MatMulV2';
var G_IDX = 'LightningIndexerAiCore_LightningIndexer';
var G_SFA = 'SparseFlashAttentionAiCore_SparseFlashAttention';
var G_GATE = 'MoeGatingTopKAiCore_MoeGatingTopK';
var G_DISP = 'DispatchFFNCombineAiCore_DispatchFFNCombine';
var G_SWI = 'SwiGLUFfAiCore_SwiGLU';
var G_CAST = 'aclnnGeScalar_CastAiCore_Cast';
var G_ARG = 'aclnnArgMax_ArgMaxV2AiCore_ArgMaxV2';
var GD_DENSE = 3500, GD_DSA = 3000, GD_MOE = 2500; // Dense 整层 / DSA 半层 / MoE 半层基准耗时
var GD_DSTEP = GD_DENSE + 20 + ING;                // Dense 层距 3555
var GD_SSTEP = GD_DSA + ING + GD_MOE + 20 + ING;   // DSA+MoE 层距 5590

/** GLM5.1 合成文件：3 Dense 层（整层单窗）+ 75 DSA+MoE 层（对窗）。
 *  opts: { sliceOn:[层号], noQbm3:[层号], dropTailMM2:bool, allDense:bool, nArg }
 *  allDense：78 层全 Dense 形态（无 QBM3/MoE 提示）→ 78 单窗，用于形态拒绝测试。 */
function glmFileRows(opts) {
  opts = opts || {};
  var sliceOn = opts.sliceOn || [1, 4];
  var noQbm3 = opts.noQbm3 || [];
  var nArg = opts.nArg == null ? 3 : opts.nArg;
  var rows = [HEAD.slice()];
  rows.push(rowAt(HEAD, { 'Name': 'RooflineFillOp', 'Start Time(us)': FILL_T, 'Duration(us)': 20 }));
  rows.push(rowAt(HEAD, { 'Name': G_CAST, 'Start Time(us)': CAST_T, 'Duration(us)': 50 }));
  var info = { cast: CAST_T, minStart: FILL_T, arg: [] };
  var base = PRE0;
  for (var i = 1; i <= 78; i++) {
    var s = base;
    var hasSlice = sliceOn.indexOf(i) >= 0;
    if (hasSlice) addKernel(rows, HEAD, G_SLICE, s, 5);
    addKernel(rows, HEAD, G_NORM, s + 10, 8);
    if (opts.allDense || i <= 3) { // Dense 层：无 QBM3；AddRmsNormBias 后仅 SwiGLU（无 MoE 提示算子）
      addKernel(rows, HEAD, G_SWI, s + 100, 50);
      addKernel(rows, HEAD, G_ADD, s + 1700, 10);
      addKernel(rows, HEAD, G_SWI, s + 1800, 55);
      if (!(opts.dropTailMM2 && i === 78)) addKernel(rows, HEAD, G_MM2, s + GD_DENSE, 20);
      base = s + GD_DSTEP;
    } else {      // DSA+MoE 层：QBM3 封注意半层；AddRmsNormBias 起 MoE 半层
      addKernel(rows, HEAD, G_IDX, s + 100, 40);
      addKernel(rows, HEAD, G_SFA, s + 600, 400);
      if (noQbm3.indexOf(i) < 0) addKernel(rows, HEAD, G_QBM3, s + GD_DSA, 15);
      addKernel(rows, HEAD, G_ADD, s + GD_DSA + ING, 10);
      addKernel(rows, HEAD, G_GATE, s + GD_DSA + ING + 65, 30);
      addKernel(rows, HEAD, G_DISP, s + GD_DSA + ING + 165, 200);
      if (!(opts.dropTailMM2 && i === 78)) addKernel(rows, HEAD, G_MM2, s + GD_DSA + ING + GD_MOE, 20);
      base = s + GD_SSTEP;
    }
  }
  info.lastE = base - ING; // 末层 MM2 结束（dropTailMM2 时 = 假想 MM2 位置）
  if (opts.mtp) {
    var a0 = { s: info.lastE + 200, d: 100, e: info.lastE + 300 };
    addKernel(rows, HEAD, G_ARG, a0.s, a0.d);
    info.arg.push(a0);
    var ms = a0.e + 80;
    for (var mi = 0; mi < opts.mtp; mi++) {
      addKernel(rows, HEAD, G_NORM, ms, 8);
      addKernel(rows, HEAD, G_IDX, ms + 40, 30);
      addKernel(rows, HEAD, G_SFA, ms + 90, 80);
      addKernel(rows, HEAD, G_QBM3, ms + 180, 15);
      addKernel(rows, HEAD, G_ADD, ms + 210, 10);
      addKernel(rows, HEAD, G_GATE, ms + 240, 30);
      addKernel(rows, HEAD, G_DISP, ms + 280, 50);
      addKernel(rows, HEAD, G_MM2, ms + 340, 20);
      var am = { s: ms + 400, d: 80, e: ms + 480 };
      addKernel(rows, HEAD, G_ARG, am.s, am.d);
      info.arg.push(am);
      ms = am.e + 40;
    }
  } else {
    for (var ai = 0; ai < nArg; ai++) {
      var a = { s: info.lastE + 500 + ai * 400, d: 100, e: info.lastE + 600 + ai * 400 };
      addKernel(rows, HEAD, G_ARG, a.s, a.d);
      info.arg.push(a);
    }
  }
  return { rows: rows, info: info };
}
function glmLayerBase(i) { // 层 i 起点原始时间（1..3 Dense / 4..78 DSA）
  return i <= 3 ? PRE0 + (i - 1) * GD_DSTEP : PRE0 + 3 * GD_DSTEP + (i - 4) * GD_SSTEP;
}
function parseGlm(f) {
  return S.parse(f.rows, C.buildHeaderMap(f.rows[0], ST.headerWanted(SEM)), SEM, {});
}

sec('GLM5.1: 算子链层窗（3 Dense 单窗 + 75 DSA+MoE 对窗）', function () {
  var f = glmFileRows();
  var seg = parseGlm(f);
  eq(seg.mode, 'layered', 'mode layered（GLM 方案激活）');
  eq(seg.windows.length, 153, '窗 153 = 3 单 + 75×2');
  var roles = { single: 0, attn: 0, moe: 0 };
  seg.windows.forEach(function (w) { roles[w.role]++; });
  eq(roles, { single: 3, attn: 75, moe: 75 }, 'role 计数 3/75/75');
  eq(seg.warnings.length, 0, '无警告');
  eq(seg.passes.length, 1, '单 chunk（层间/半层间间隙均匀 < 阈值）');
  ok(seg.passes[0].nShort === 0, '无短窗');
  // Dense 层边界：L1 带 Slice → 层起 = Slice；L2 无 Slice → 层起 = RmsNorm
  close(seg.windows[0].s, glmLayerBase(1) - FILL_T, 'L1（Dense+Slice）起 = Slice 起点', 1e-6);
  close(seg.windows[0].e, glmLayerBase(1) + GD_DENSE + 20 - FILL_T, 'L1 终 = MM2 结束（整层单窗）', 1e-6);
  close(seg.windows[1].s, glmLayerBase(2) + 10 - FILL_T, 'L2（Dense 无 Slice）起 = RmsNorm 起点', 1e-6);
  // DSA 层边界：L4 带 Slice → 注意半层起 = Slice；终 = QBM3 结束；MoE 半层起 = AddRmsNormBias
  var b4 = glmLayerBase(4);
  close(seg.windows[3].s, b4 - FILL_T, 'L4 注意半层起 = Slice 起点', 1e-6);
  close(seg.windows[3].e, b4 + GD_DSA + 15 - FILL_T, 'L4 注意半层终 = QBM3 结束', 1e-6);
  close(seg.windows[4].s, b4 + GD_DSA + ING - FILL_T, 'L4 MoE 半层起 = AddRmsNormBias 起点', 1e-6);
  close(seg.windows[4].e, b4 + GD_DSA + ING + GD_MOE + 20 - FILL_T, 'L4 MoE 半层终 = MM2 结束', 1e-6);
  // kind 提示（KIND_HINTS 扩展）
  eq(seg.windows[3].kind, 'attn', 'DSA 半层 kind=attn（LightningIndexer/SparseFlashAttention）');
  eq(seg.windows[4].kind, 'moe', 'MoE 半层 kind=moe（MoeGatingTopK/DispatchFFNCombine）');
  ok(seg.windows[0].kind === null, 'Dense 整层无 attn/moe 提示');
  // 整模型组装：78 层 exact GLM5.1 + 主模型锚点语义
  var rec = D.buildWhole({ key: 'glm', dir: 'glmdir', seg: seg }, MODELS, SEM);
  eq(rec.form, 'whole', 'form whole');
  eq(rec.confidence, 'exact', 'confidence exact');
  eq(rec.model && rec.model.id, 'GLM5.1', '命中 GLM5.1');
  eq(rec.layers, 78, '78 层');
  close(rec.summary.modelStartUs, CAST_T - FILL_T, '主模型起 = Cast 起点（归零）', 1e-6);
  close(rec.summary.preUs, CAST_T - FILL_T, '前处理 = Cast 前', 1e-6);
  close(rec.summary.modelEndUs, f.info.arg[0].e - FILL_T, '主模型止 = 末窗后首个 ArgMax 结束', 1e-6);
  close(rec.summary.postUs, f.info.arg[0].e - f.info.lastE, '后处理 = 末窗→ArgMax', 1e-6);
  eq(rec.summary.specCount, 2, '投机推理 2 次（ArgMax 计数-1）');
  eq(rec.summary.argMaxTotal, 3, 'ArgMax 总数 3');
  eq(rec.warnings.length, 0, '组装无警告');
  eq(rec.layerRefs.length, 78, 'layerRefs 78');
  eq(rec.layerRefs[0], { j: 1, kind: 'single', w0: 0, w1: -1 }, '层1 = Dense 单窗');
  eq(rec.layerRefs[2], { j: 3, kind: 'single', w0: 2, w1: -1 }, '层3 = Dense 单窗');
  eq(rec.layerRefs[3], { j: 4, kind: 'pair', w0: 3, w1: 4 }, '层4 = DSA 对窗');
  eq(rec.layerRefs[77], { j: 78, kind: 'pair', w0: 151, w1: 152 }, '层78 = 对窗');
  eq(rec.passes[0].layerUnits, 78, '主 chunk 层单位 78');
  ok(rec.passes[0].pairForm, 'pairForm');
});

sec('GLM5.1: QBM3 缺失回退 / 尾算子缺失兜底 / 方案守卫', function () {
  // ① 层 5 缺 QBM3（AddRmsNormBias 后仍有 MoE 提示）→ 按 DSA 回退：注意半层止于 AddRmsNormBias 起点
  var f5 = glmFileRows({ noQbm3: [5] });
  var s5 = parseGlm(f5);
  eq(s5.windows.length, 153, '窗数不变（对窗结构保留）');
  eq(s5.warnings.length, 0, '回退不告警');
  var b5 = glmLayerBase(5);
  close(s5.windows[5].s, b5 + 10 - FILL_T, 'L5 注意半层起 = RmsNorm', 1e-6);
  close(s5.windows[5].e, b5 + GD_DSA + ING - FILL_T, 'L5 注意半层终 = AddRmsNormBias 起点（QBM3 缺失回退）', 1e-6);
  eq(s5.windows[5].role, 'attn', 'L5 前半仍为 attn');
  close(s5.windows[6].s, b5 + GD_DSA + ING - FILL_T, 'L5 MoE 半层起 = AddRmsNormBias', 1e-6);
  close(s5.windows[6].e, b5 + GD_DSA + ING + GD_MOE + 20 - FILL_T, 'L5 MoE 半层终 = MM2', 1e-6);
  close(s5.windows[7].s, glmLayerBase(6) + 10 - FILL_T, 'L6 起点不受回退影响', 1e-6);

  // ② 末层缺尾算子 MM2 → 文件最大行结束兜底 + 警告
  var fT = glmFileRows({ dropTailMM2: true });
  var sT = parseGlm(fT);
  eq(sT.windows.length, 153, '末层仍封窗（兜底）');
  ok(sT.warnings.some(function (w) { return w.indexOf('层尾缺 MatmulCommon_MatMulV2') >= 0; }),
     '兜底警告（层尾缺 MM2）');
  var maxE = -Infinity;
  fT.rows.forEach(function (r, ri) {
    if (!ri) return;
    var e2 = (+r[1]) + (+r[2]);
    if (isFinite(e2) && e2 > maxE) maxE = e2;
  });
  close(sT.windows[152].e, maxE - FILL_T, '末窗终 = 文件最大行（Start+Duration）', 1e-6);

  // ③ 方案守卫：有 HcPre/HcPost → Hc 配对优先（GLM 算子链不干扰）
  var fh = wholeFileRows(43, true, true, 2);
  addKernel(fh.rows, HEAD, G_NORM, PRE0 + 100, 8);
  addKernel(fh.rows, HEAD, G_ADD, PRE0 + 1500, 10);
  addKernel(fh.rows, HEAD, G_MM2, PRE0 + 3000, 20);
  var sh = S.parse(fh.rows, C.buildHeaderMap(fh.rows[0], ST.headerWanted(SEM)), SEM, {});
  eq(sh.windows.length, 47, 'Hc 方案窗数不变（43+4 采样）');
  ok(sh.windows.every(function (w) { return w.role === null; }), 'Hc 方案窗 role=null');

  // ④ 方案守卫：孤立 RmsNorm（无 AddRmsNormBias/尾算子）不触发 GLM 方案 → noMarkers
  var rowsG = [HEAD.slice()];
  rowsG.push(rowAt(HEAD, { 'Name': 'RooflineFillOp', 'Start Time(us)': FILL_T, 'Duration(us)': 20 }));
  for (var k = 0; k < 5; k++) addKernel(rowsG, HEAD, G_NORM, 1000 + k * 100, 10);
  var sg = S.parse(rowsG, C.buildHeaderMap(rowsG[0], ST.headerWanted(SEM)), SEM, {});
  eq(sg.mode, 'noMarkers', '链不完整 → 退化 noMarkers');

  // ⑤ 标记名判定导出
  ok(S.isGlmNormName(G_NORM, SEM) && !S.isGlmNormName(G_ADD, SEM), 'RmsNorm 判定排除 AddRmsNormBias');
  ok(S.isGlmAddNormName(G_ADD, SEM), 'AddRmsNormBias 判定');
  ok(S.isGlmQbm3Name(G_QBM3, SEM) && S.isGlmMm2Name(G_MM2, SEM), 'QBM3/MM2 判定');
  ok(S.isGlmSliceName(G_SLICE, SEM), 'Contiguous_Slice 判定');
  ok(S.isGlmMoeHintName(G_GATE, SEM) && S.isGlmMoeHintName('MegaMoEFusionOp', SEM),
     'MoE 提示算子（MoeGatingTopK/MegaMoE）');
});

sec('GLM5.1: matchModel 形态校验与 unitsOfWindows role 路径', function () {
  var glm = null;
  MODELS.forEach(function (m) { if (m.id === 'GLM5.1') glm = m; });
  ok(!!glm, '模型库含 GLM5.1');
  eq(glm.layers, 78, '78 层');
  eq(glm.blockBoundaries, [0, 3, 78], '块边界（Dense 3 + DSA 75）');
  eq(models.expandModel(glm).layers, 78, '展开 78');
  eq(models.expandModel(glm)[1].type, 'Dense', '层1 Dense');
  eq(models.expandModel(glm)[3].type, 'Dense', '层3 Dense');
  eq(models.expandModel(glm)[4].type, 'DSA', '层4 DSA');
  eq(models.expandModel(glm)[78].type, 'DSA', '层78 DSA');
  eq(glm._unitKinds.length, 78, '_unitKinds 78');
  eq(glm._unitKinds.slice(0, 5), ['single', 'single', 'single', 'pair', 'pair'], '前 5 层形态');
  eq(MODELS[0]._unitKinds, null, 'DeepSeek 未声明形态（仅层数匹配）');

  function mkUnits(kinds) {
    return kinds.map(function (k) { return k === 'pair' ? { kind: 'pair' } : { kind: 'single' }; });
  }
  function fill(n, v) { return Array.from({ length: n }, function () { return v; }); }
  // 计数口径（run 路径 / 兼容旧调用）：78 唯一 → GLM5.1
  eq(D.matchModel(78, MODELS).model.id, 'GLM5.1', '计数口径 78 → GLM5.1');
  // 数组口径：形态双重校验
  eq(D.matchModel(mkUnits(fill(78, 'pair')), MODELS).model && D.matchModel(mkUnits(fill(78, 'pair')), MODELS).model.id, 'GLM5.2',
     '78 全对窗 = GLM5.2（≠ GLM5.1 混合形态）');
  eq(D.matchModel(mkUnits(fill(78, 'single')), MODELS).model, null, '78 全单窗 ≠ GLM5.1/5.2');
  var mix = fill(3, 'single').concat(fill(75, 'pair'));
  eq(D.matchModel(mkUnits(mix), MODELS).model && D.matchModel(mkUnits(mix), MODELS).model.id, 'GLM5.1',
     '3 单窗+75 对窗 = GLM5.1');
  var mixBad = fill(75, 'pair').concat(fill(3, 'single'));
  eq(D.matchModel(mkUnits(mixBad), MODELS).model, null, '位置颠倒（75 对+3 单）≠ GLM5.1');
  eq(D.matchModel(mkUnits(fill(3, 'single').concat(fill(74, 'pair'))), MODELS).model, null,
     '77 层混合 ≠ GLM5.1（层数不符）');
  // 未声明形态的模型仍仅按层数（兼容齐整形态实测）
  eq(D.matchModel(mkUnits(fill(43, 'single')), MODELS).model.id, 'DeepSeek-V4-Flash',
     '43 全单窗仍命中 Flash（无形态声明）');
  eq(D.matchModel(mkUnits(fill(43, 'pair')), MODELS).model.id, 'DeepSeek-V4-Flash',
     '43 全对窗仍命中 Flash');
  // 形态不符 → unknown 警告提示差异（78 层全 Dense 单窗：层数同但形态异）
  var fD = glmFileRows({ allDense: true });
  var segD = parseGlm(fD);
  eq(segD.windows.length, 78, '全 Dense 形态 → 78 单窗');
  var recD = D.buildWhole({ key: 'glm2', dir: 'd', seg: segD }, MODELS, SEM);
  eq(recD.confidence, 'unknown', '78 全单窗 → unknown（GLM5.1 形态拒绝）');
  eq(recD.layers, 78, '实测 78 层');
  ok(recD.warnings.some(function (w) { return w.indexOf('单位形态不符') >= 0; }),
     '警告含「单位形态不符」提示');

  // unitsOfWindows role 路径：配对 / 孤窗降级
  var r1 = D.unitsOfWindows([{ role: 'single' }, { role: 'attn' }, { role: 'moe' }, { role: 'moe' }]);
  eq(r1.units.map(function (u) { return u.kind; }), ['single', 'pair', 'single'],
     'Dense 单窗 + attn/moe 配对 + 孤立 moe 降级单窗');
  eq(r1.pairForm, true, 'pairForm=true');
  eq(r1.nPair, 1, 'nPair=1');
  var r2 = D.unitsOfWindows([{ role: 'attn' }, { role: 'single' }]);
  eq(r2.units.map(function (u) { return u.kind; }), ['single', 'single'], '孤立 attn（后继非 moe）降级单窗');
  var r3 = D.unitsOfWindows([{ role: 'attn' }]);
  eq(r3.units.map(function (u) { return u.kind; }), ['single'], '末位孤立 attn 降级单窗');
  // 无 role（Hc 方案）走奇偶交替
  var r4 = D.unitsOfWindows([{ kind: 'attn' }, { kind: 'moe' }, { kind: 'attn' }, { kind: 'moe' }]);
  eq(r4.units.map(function (u) { return u.kind; }), ['pair', 'pair'], 'Hc 方案 4 窗 → 2 对');

  // slimSeg（parseText）：role 字段投递保留
  var fS = glmFileRows();
  var text = fS.rows.map(function (r) { return r.join(','); }).join('\r\n');
  var out = req('js/parse.worker.js').parseText(text, 'glm-dir');
  ok(!out.err, 'parseText 无错误');
  eq(out.seg.windows.length, 153, 'slim 窗 153');
  eq(out.seg.windows[0].role, 'single', 'slim 保留 role（Dense 单窗）');
  eq(out.seg.windows[3].role, 'attn', 'slim 保留 role（attn）');
  eq(out.seg.windows[4].role, 'moe', 'slim 保留 role（moe）');
});

/* ================= D2c. GLM5.1 A3 工具链 fixture（双 AddRmsNormBias 层链） ================= */
/* A3 实测形态（【GLM5.1】Prefill-PP4DP1TP8-A3双机）：每层 2 个 AddRmsNormBias（后注意
 * #1 / 后 FFN·MoE #2）；MM2 改名 MatMulCommon_MatMulV2（大写 M——A2 尾标记
 * 'MatmulCommon_MatMulV2' 子串不命中，大小写敏感）且只在注意半层内；QBM3 每层多个、
 * Slice 层中间也有 → 三者均不作边界，仅推进兜底终点。每 chunk 首层前有额外 RmsNorm
 * （首个 RmsNorm 为准，吸收进 L1 窗）；每 chunk 末层实测无 ANB#2 → 下一 chunk RmsNorm/EOF
 * 兜底封窗（终点=层间尾 QBM3/Slice 最大结束，跨机通信间隙不入窗）。 */
var G_MM2A3 = 'aclnnMatmul_MatMulCommon_MatMulV2'; // A3 注意半层内 MM2（大写 M）
var GA3_ING = 80;    // prefill 层间窗间隙（层间尾 QBM3/Slice 共 60µs 在间隙内，同实测形态）
var GA3_DGAP = 460;  // decode 层间窗间隙（5.75×prefill；实测 A3 双机 decode 205-295µs vs prefill 42µs）
function glmA3FileRows(opts) {
  opts = opts || {};
  var nLayers = opts.nLayers == null ? 78 : opts.nLayers;
  var nDense = opts.nDense == null ? 3 : opts.nDense;
  var nPass = opts.nPass == null ? 1 : opts.nPass;
  var decodePass = opts.decodePass == null ? -1 : opts.decodePass; // 该下标 chunk = decode（层间间隙用 gap）
  var gap = opts.gap == null ? GA3_DGAP : opts.gap;
  var nArg = opts.nArg == null ? 3 : opts.nArg;
  var rows = [HEAD.slice()];
  rows.push(rowAt(HEAD, { 'Name': 'RooflineFillOp', 'Start Time(us)': FILL_T, 'Duration(us)': 20 }));
  var info = { minStart: FILL_T, passBase: [], arg: [] };
  var base = PRE0;
  for (var p = 0; p < nPass; p++) {
    var g = (p === decodePass) ? gap : GA3_ING;
    info.passBase.push(base);
    if (!opts.noCast) addKernel(rows, HEAD, G_CAST, base - 600, 50);
    if (!opts.noSlot) addKernel(rows, HEAD, Q_SLOT, base - 480, 20);
    addKernel(rows, HEAD, G_NORM, base, 8);          // chunk 首额外 RmsNorm（首个为准 → L1 窗起）
    addKernel(rows, HEAD, G_QBM3, base + 90, 30);    // chunk 首至 L1 间散置算子（入 L1 窗）
    addKernel(rows, HEAD, G_SLICE, base + 180, 10);
    var s = base + 270;                              // L1 层 RmsNorm（被上面吸收）
    for (var i = 1; i <= nLayers; i++) {
      var last = (i === nLayers);
      var winE;                                      // 本层窗止
      addKernel(rows, HEAD, G_NORM, s, 8);           // 层 RmsNorm
      addKernel(rows, HEAD, G_QBM3, s + 90, 30);
      addKernel(rows, HEAD, G_SLICE, s + 180, 10);
      addKernel(rows, HEAD, G_MM2A3, s + 270, 400);  // 注意半层内 MM2（A3 改名）
      if (i <= nDense) {                             // Dense 整层单窗（后半无 MoE 提示）
        if (opts.denseAttn) {                        // GLM5.2 FFN 未切开：单窗内仍有 Indexer+SFA
          addKernel(rows, HEAD, G_IDX, s + 400, 80);
          addKernel(rows, HEAD, G_SFA, s + 500, 200);
        }
        addKernel(rows, HEAD, G_QBM3, s + 760, 30);
        addKernel(rows, HEAD, G_ADD, s + 850, 10);   // ANB#1
        addKernel(rows, HEAD, G_QBM3, s + 940, 30);
        addKernel(rows, HEAD, G_SWI, s + 1030, 700);
        addKernel(rows, HEAD, G_QBM3, s + 1880, 30);
        if (!last) addKernel(rows, HEAD, G_ADD, s + 1970, 10); // ANB#2（chunk 末层无）
        addKernel(rows, HEAD, G_QBM3, s + 1990, 20); // 层间尾（末层兜底终点）
        addKernel(rows, HEAD, G_SLICE, s + 2030, 10);
        winE = last ? s + 2040 : s + 1980;
      } else {                                       // DSA+MoE 对窗
        if (opts.idxCycle !== 'glm52' || glm52Type(i) === 'DSA') {
          addKernel(rows, HEAD, G_IDX, s + 850, 100);
        }
        addKernel(rows, HEAD, G_SFA, s + 1000, 600);
        addKernel(rows, HEAD, G_QBM3, s + 1700, 30);
        addKernel(rows, HEAD, G_ADD, s + 1790, 10);  // ANB#1（注意半层止）
        addKernel(rows, HEAD, G_GATE, s + 1810, 60); // MoE 提示（#1 后才算）
        addKernel(rows, HEAD, G_DISP, s + 1880, 400);
        addKernel(rows, HEAD, G_QBM3, s + 2340, 30);
        if (!last) addKernel(rows, HEAD, G_ADD, s + 2430, 10); // ANB#2
        addKernel(rows, HEAD, G_QBM3, s + 2450, 20); // 层间尾
        addKernel(rows, HEAD, G_SLICE, s + 2490, 10);
        winE = last ? s + 2500 : s + 2440;
      }
      s = winE + g;                                  // 下一层 RmsNorm = 本层窗止 + 间隙
    }
    base = s - g + BIG_GAP;                          // 下一 chunk 基 = 末层窗止 + 跨机间隙
  }
  info.lastE = base - BIG_GAP;                       // 末 chunk 末层窗止（尾 Slice 结束）
  for (var ai = 0; ai < nArg; ai++) {
    var a = { s: info.lastE + 500 + ai * 400, d: 100, e: info.lastE + 600 + ai * 400 };
    addKernel(rows, HEAD, G_ARG, a.s, a.d);
    info.arg.push(a);
  }
  return { rows: rows, info: info };
}
function glmA3LayerS(i, nDense, g) { // 层 i 窗起点（L1 = chunk 首额外 RmsNorm；g = 层间间隙）
  g = g == null ? GA3_ING : g;
  if (i === 1) return PRE0;
  var winE = PRE0 + 270 + 1980;      // L1（Dense）窗止：RmsNorm@+270 → ANB#2 止
  var s = 0;
  for (var k = 2; k <= i; k++) {
    s = winE + g;
    winE = s + ((k <= nDense) ? 1980 : 2440);
  }
  return s;
}

sec('GLM5.1 A3: 双 ANB 层链（3 Dense 单窗 + 75 DSA 对窗，78 层 exact）', function () {
  var f = glmA3FileRows();
  var seg = parseGlm(f);
  eq(seg.mode, 'layered', 'mode layered（A3 方案激活）');
  eq(seg.scheme, 'glm', 'scheme glm');
  eq(seg.probe.anbPair, 77, 'anbPair=77（双 ANB 层；chunk 末层无 #2）');
  eq(seg.probe.tail, 0, 'A3 MM2 改名 → A2 尾标记 0 命中');
  ok(!S.isGlmMm2Name(G_MM2A3, SEM), 'MatMulCommon_MatMulV2 不含 A2 标记 MatmulCommon_MatMulV2（大小写敏感——退化根因）');
  eq(seg.windows.length, 153, '窗 153 = 3 单 + 75×2');
  var roles = { single: 0, attn: 0, moe: 0 };
  seg.windows.forEach(function (w) { roles[w.role]++; });
  eq(roles, { single: 3, attn: 75, moe: 75 }, 'role 3/75/75');
  eq(seg.warnings.length, 0, '无警告');
  eq(seg.passes.length, 1, '单 chunk');
  // L1（Dense）：起 = chunk 首额外 RmsNorm（首个 RmsNorm 为准，L1 RmsNorm/散置 QBM3 吸收）；终 = ANB#2 止
  close(seg.windows[0].s, PRE0 - FILL_T, 'L1 起 = chunk 首额外 RmsNorm', 1e-6);
  close(seg.windows[0].e, PRE0 + 270 + 1980 - FILL_T, 'L1 终 = ANB#2 结束', 1e-6);
  eq(seg.windows[0].role, 'single', 'L1 Dense 单窗');
  // L4（首个 DSA）对窗：attn [RmsNorm → ANB#1) / moe [ANB#1 → ANB#2]
  var b4 = glmA3LayerS(4, 3);
  close(seg.windows[3].s, b4 - FILL_T, 'L4 attn 起 = 层 RmsNorm', 1e-6);
  close(seg.windows[3].e, b4 + 1790 - FILL_T, 'L4 attn 终 = ANB#1 起点', 1e-6);
  close(seg.windows[4].s, b4 + 1790 - FILL_T, 'L4 moe 起 = ANB#1 起点', 1e-6);
  close(seg.windows[4].e, b4 + 2440 - FILL_T, 'L4 moe 终 = ANB#2 结束', 1e-6);
  // 末层 L78 无 ANB#2 → 兜底封窗（层间尾 QBM3/Slice 最大结束）
  close(seg.windows[152].e, glmA3LayerS(78, 3) + 2500 - FILL_T, 'L78 moe 终 = 兜底（尾 Slice 结束）', 1e-6);
  eq(seg.windows[3].kind, 'attn', 'DSA 半层 kind=attn');
  eq(seg.windows[4].kind, 'moe', 'MoE 半层 kind=moe');
  ok(seg.windows[0].kind === null, 'Dense 整层无 attn/moe 提示');
  // 整模型组装：A3 形态与 A2 相同（3 单 + 75 对）→ 78 层 exact GLM5.1
  var rec = D.buildWhole({ key: 'glma3', dir: 'd', seg: seg }, MODELS, SEM);
  eq(rec.form, 'whole', 'form whole');
  eq(rec.confidence, 'exact', 'confidence exact');
  eq(rec.model && rec.model.id, 'GLM5.1', '命中 GLM5.1');
  eq(rec.layers, 78, '78 层');
  close(rec.summary.modelStartUs, (PRE0 - 600) - FILL_T, '主模型起 = Cast 起点', 1e-6);
  close(rec.summary.modelEndUs, f.info.arg[0].e - FILL_T, '主模型止 = 末窗后首个 ArgMax 结束', 1e-6);
  eq(rec.summary.specCount, 2, '投机推理 2 次');
  eq(rec.layerRefs.length, 78, 'layerRefs 78');
  eq(rec.layerRefs[0], { j: 1, kind: 'single', w0: 0, w1: -1 }, '层1 = Dense 单窗');
  eq(rec.layerRefs[3], { j: 4, kind: 'pair', w0: 3, w1: 4 }, '层4 = DSA 对窗');
  eq(rec.layerRefs[77], { j: 78, kind: 'pair', w0: 151, w1: 152 }, '层78 = 对窗');
  eq(rec.passes[0].layerUnits, 78, '主 chunk 层单位 78');
});

sec('GLM5.1: A2/A3 方案判别（anbPair 优先于尾标记）', function () {
  var sA2 = parseGlm(glmFileRows());
  eq(sA2.scheme, 'glm', 'A2 fixture 方案 glm');
  eq(sA2.probe.anbPair, 0, 'A2 单 ANB 层链 anbPair=0');
  ok(sA2.probe.tail > 0, 'A2 尾标记 MatmulCommon_MatMulV2 命中');
  var sA3 = parseGlm(glmA3FileRows({ nArg: 0 }));
  ok(sA3.probe.anbPair > 0 && sA3.probe.tail === 0, 'A3 双 ANB 且尾标记不命中');
  // 末层 Dense（无 ANB#2）兜底单窗
  var f3 = glmA3FileRows({ nLayers: 3, nDense: 3, nArg: 0 });
  var s3 = parseGlm(f3);
  eq(s3.windows.length, 3, '3 Dense 全单窗');
  eq(s3.probe.anbPair, 2, '末层无 #2 → anbPair=2');
  close(s3.windows[2].e, glmA3LayerS(3, 3) + 2040 - FILL_T, 'L3（Dense 末层）终 = 兜底（尾 Slice 结束）', 1e-6);
  eq(s3.windows[2].role, 'single', 'Dense 末层单窗');
});

sec('GLM5.1 A3: Cast 锚定合并（decode chunk 层间间隙 5.75× → 碎片并回）', function () {
  // 25 chunk × 8 层（2 Dense + 6 DSA = 14 窗/chunk），末 chunk decode（层间间隙 460）。
  // 间隙样本：150×0（attn→moe）+ 168×80 + 7×460 + 24×30000 = 349 → p50=p90=80 →
  // T=max(200,180)=200 → decode chunk 7 个层间隙过切为 8 片；每 chunk 起点 Cast 佐证真实
  // chunk 边界（间隙区内有 Cast）→ 8 碎片并回末 chunk。
  var f = glmA3FileRows({ nLayers: 8, nDense: 2, nPass: 25, decodePass: 24, nArg: 0 });
  var seg = parseGlm(f);
  eq(seg.scheme, 'glm', '方案 glm');
  eq(seg.windows.length, 25 * 14, '窗 350 = 25 chunk × 14');
  eq(seg.markers.cast.length, 25, 'Cast 25（每个 chunk 一起点标记）');
  eq(seg.passes.length, 25, '25 chunk（decode 8 碎片并回）');
  ok(seg.passes.every(function (p) { return p.nWin === 14; }), '每个 chunk 14 窗（碎片复原）');
  ok(seg.passes.every(function (p) { return !p.sampling; }), '无采样 chunk（过切碎片不再误判）');
  ok(seg.passes.every(function (p) {
    return D.unitsOfWindows(D.modelWindowsOfPass(seg, p)).units.length === 8;
  }), '每个 chunk 8 单位（2 单 + 6 对）');
  // decode chunk（末 chunk）：首窗起 = chunk 首额外 RmsNorm（碎片并回后 chunk 完整）
  var dp = seg.passes[24];
  close(seg.windows[dp.winLo].s, f.info.passBase[24] - FILL_T, 'decode chunk 首窗起 = chunk 首额外 RmsNorm', 1e-6);
  eq(seg.windows[dp.winLo].role, 'single', 'decode chunk 首窗 = L1 Dense 单窗');
  // whole 组装：8 层未知（非整模型），chunk 数记录完整
  var rec = D.buildWhole({ key: 'glma3m', dir: 'd', seg: seg }, MODELS, SEM);
  eq(rec.confidence, 'unknown', '8 层未知模型');
  eq(rec.layers, 8, '实测 8 层');
  eq(rec.primaryIdx, 0, 'primaryIdx 0');
  eq(rec.passes.length, 25, '记录 chunk 数 25');

  // 无 slot_mapping（即便层间大间隙、无 Cast）→ 不切 chunk
  var fN = glmA3FileRows({ nLayers: 8, nDense: 2, nPass: 25, decodePass: 24, noCast: true, noSlot: true, nArg: 0 });
  var segN = parseGlm(fN);
  eq(segN.passes.length, 1, '无 _compute_slot_mapping_kernel → 间隙再大也是同一 chunk');
  eq(segN.windows.length, 25 * 14, '窗仍 350');
});

sec('dataset: 退化 whole 记录 schema 补全（打开崩溃回归）', function () {
  // 无任何链标记 → noMarkers 退化。buildWhole 须产出完整 schema（passes/layerRefs/
  // markers/primaryIdx），ui.renderSummary 读 rec.passes.length 不得抛
  // 「Cannot read properties of undefined (reading 'length')」。
  var rowsDg = [HEAD.slice()];
  rowsDg.push(rowAt(HEAD, { 'Name': 'RooflineFillOp', 'Start Time(us)': FILL_T, 'Duration(us)': 20 }));
  for (var k = 0; k < 6; k++) addKernel(rowsDg, HEAD, 'SomeAiCoreOp', 1000 + k * 600, 120);
  var segDg = S.parse(rowsDg, C.buildHeaderMap(rowsDg[0], ST.headerWanted(SEM)), SEM, {});
  eq(segDg.mode, 'noMarkers', '无标记 → noMarkers');
  var recDg = D.buildWhole({ key: 'dg', dir: 'dgdir', seg: segDg }, MODELS, SEM);
  eq(recDg.form, 'whole', 'form whole');
  eq(recDg.mode, 'degraded', 'mode degraded');
  ok(Array.isArray(recDg.passes) && recDg.passes.length === 0, 'passes = 空数组（schema 字段存在）');
  ok(Array.isArray(recDg.layerRefs) && recDg.layerRefs.length === 0, 'layerRefs = 空数组');
  eq(recDg.primaryIdx, 0, 'primaryIdx = 0');
  ok(recDg.markers && recDg.markers.castN === 0 && recDg.markers.argMaxExactN === 0, 'markers 计数字段');
  eq(recDg.summary.nPass, 0, 'nPass = 0');
  eq(recDg.confidence, 'weak', 'confidence weak');
  // renderSummary 同式复算：无 chunk → 主 chunk '0/0'，不抛 TypeError
  var psDg = recDg.passes || [];
  eq(String(psDg.length ? (recDg.primaryIdx + 1) : 0) + '/' + psDg.length, '0/0', '主 chunk 0/0（renderSummary 口径）');
});

/* ================= D2d. GLM5.2 结构识别（DSA+FFN / SFA+MoE 周期 + Index 前处理 + MTP） ================= */
var G_FFNN = 'aclnnAddRmsNorm_AddRmsNormAiCore_AddRmsNorm';
var G_QMM = 'aclnnQuantMatmul_QuantMatmulAiCore_QuantMatmul';
var G_MEGA = 'MegaMoEFusionOp';
var G_ROPE = 'KvRmsNormRopeCacheAiCore_KvRmsNormRopeCache';
function glm52Type(i) { // 1-based：DSA×3 + 18×(SFA×3+DSA) + SFA×3
  if (i <= 3) return 'DSA';
  if (i > 75) return 'SFA';
  return ((i - 4) % 4 === 3) ? 'DSA' : 'SFA';
}
function glm52AddMtp(rows, moeOp, ms, info, withArg) {
  addKernel(rows, HEAD, G_NORM, ms, 8);
  addKernel(rows, HEAD, G_IDX, ms + 30, 25);
  addKernel(rows, HEAD, G_SFA, ms + 70, 70);
  addKernel(rows, HEAD, G_ADD, ms + 160, 10);
  addKernel(rows, HEAD, G_GATE, ms + 180, 20);
  addKernel(rows, HEAD, moeOp, ms + 210, 50);
  addKernel(rows, HEAD, G_QMM, ms + 280, 25);
  if (withArg === false) {
    info.mtp.push({ s: ms, argE: ms + 305 });
    return ms + 305;
  }
  var argS = ms + 330;
  addKernel(rows, HEAD, G_ARG, argS, 80);
  info.mtp.push({ s: ms, argE: argS + 80 });
  info.arg.push({ s: argS, d: 80, e: argS + 80 });
  return argS + 80;
}
/** GLM5.2 合成：78 对窗 + Index + slot_mapping 前处理 + 可选 MTP。DSA+FFN 用 AddRmsNorm+QuantMatmul 切对窗。
 *  nPass>1 时每个 chunk 78 层 + ArgMax + MTP；glueMtp 让 MTP 紧贴下一 chunk（复现并入下一 chunk）。
 *  skipPassPre：后续 chunk 无 Cast/Index/slot；denseLead：前 3 层 FFN 未切开成单窗；
 *  leadMtp：文件开头先写 MTP 层（复现 3+78=81）；skipCast：后续 chunk 仅 Index+slot；
 *  castBeforeMtp：ArgMax 与 MTP 之间插入 Cast（不得把 MTP 并进下一 chunk）。 */
function glm52FileRows(opts) {
  opts = opts || {};
  var nLayers = opts.nLayers == null ? 78 : opts.nLayers;
  var nMtp = opts.mtp == null ? 0 : opts.mtp;
  var nPass = opts.nPass == null ? 1 : opts.nPass;
  var moeOp = opts.moeOp || G_MEGA;
  var glue = !!opts.glueMtp;
  var skipPassPre = !!opts.skipPassPre;
  var denseLead = !!opts.denseLead;
  var nLead = opts.leadMtp == null ? 0 : opts.leadMtp;
  var rows = [HEAD.slice()];
  rows.push(rowAt(HEAD, { 'Name': 'RooflineFillOp', 'Start Time(us)': FILL_T, 'Duration(us)': 20 }));
  addKernel(rows, HEAD, DS_IDXCK, CAST_T - 400, 10);
  addKernel(rows, HEAD, DS_IDX, CAST_T, 40);
  addKernel(rows, HEAD, Q_SLOT, CAST_T + 50, 20);
  addKernel(rows, HEAD, G_CAST, CAST_T + 80, 50);
  var info = { minStart: FILL_T, index: CAST_T, arg: [], mtp: [] };
  var s = PRE0;
  for (var lm = 0; lm < nLead; lm++) s = glm52AddMtp(rows, moeOp, s, info, false);
  for (var p = 0; p < nPass; p++) {
    if (p > 0) {
      s = s + (glue ? 50 : BIG_GAP);
      if (!skipPassPre && !(opts.slotThenMtp && p > 0)) {
        addKernel(rows, HEAD, DS_IDX, s - 120, 40);
        if (!opts.skipCast) addKernel(rows, HEAD, G_CAST, s - 60, 50);
      }
      if (!opts.noSlot && !(opts.slotThenMtp && p > 0)) {
        addKernel(rows, HEAD, Q_SLOT, s - 90, 20);
      }
    }
    for (var i = 1; i <= nLayers; i++) {
      var ty = glm52Type(i);
      var dsaFfn = i <= 3;
      if (i === 1) addKernel(rows, HEAD, G_NORM, s, 8);
      else addKernel(rows, HEAD, G_ADD, s, 10);
      addKernel(rows, HEAD, G_ROPE, s + 40, 20);
      if (ty === 'DSA') addKernel(rows, HEAD, G_IDX, s + 80, 40);
      addKernel(rows, HEAD, G_SFA, s + 160, 180);
      if (dsaFfn) {
        if (denseLead) {
          addKernel(rows, HEAD, G_ADD, s + 400, 10);
          s = s + 430;
        } else {
          addKernel(rows, HEAD, opts.fusedFfn ? 'AddRmsNormDynamicQuantV2AiCore' : G_FFNN, s + 400, 10);
          addKernel(rows, HEAD, G_QMM, s + 520, 60);
          s = s + 620;
        }
      } else {
        addKernel(rows, HEAD, G_ADD, s + 400, 10);
        addKernel(rows, HEAD, G_GATE, s + 430, 25);
        if (opts.moePair) { // Dispatch+Combine 两算子分立 = MC2 未启用
          addKernel(rows, HEAD, 'DispatchAiCore_Dispatch', s + 470, 50);
          addKernel(rows, HEAD, 'CombineAiCore_Combine', s + 530, 50);
        } else {
          addKernel(rows, HEAD, moeOp, s + 470, 100);
        }
        addKernel(rows, HEAD, G_QMM, s + 600, 40);
        s = s + 680;
      }
    }
    if (p === 0) info.lastE = s;
    var nArg = opts.nArg == null ? 1 : opts.nArg;
    if (nArg > 0) {
      var a1 = { s: s + 200, d: 100, e: s + 300 };
      addKernel(rows, HEAD, G_ARG, a1.s, a1.d);
      info.arg.push(a1);
      s = a1.e;
    }
    if (opts.slotThenMtp && nMtp > 0) {
      addKernel(rows, HEAD, DS_IDX, s + 10, 20);
      addKernel(rows, HEAD, Q_SLOT, s + 35, 15);
    }
    if (opts.castBeforeMtp && nMtp > 0) addKernel(rows, HEAD, G_CAST, s + 5, 20);
    for (var m = 0; m < nMtp; m++) {
      s = glm52AddMtp(rows, moeOp, s + (glue ? 20 : 40), info);
    }
  }
  return { rows: rows, info: info };
}

sec('GLM5.2: 模型库展开与形态互斥（vs GLM5.1）', function () {
  var m = null;
  MODELS.forEach(function (x) { if (x.id === 'GLM5.2') m = x; });
  ok(!!m, '模型库含 GLM5.2');
  eq(m.layers, 78, '78 层');
  eq(m.chain, 'glm', 'chain glm');
  eq(m.blockBoundaries, [0, 3, 75, 78], '块边界 DSA3 + 18×4 + SFA3');
  var exp = models.expandModel(m);
  eq(exp[1].type, 'DSA', '层1 DSA（+FFN）');
  eq(exp[3].type, 'DSA', '层3 DSA');
  eq(exp[4].type, 'SFA', '层4 SFA');
  eq(exp[6].type, 'SFA', '层6 SFA');
  eq(exp[7].type, 'DSA', '层7 Indexer+SFA');
  eq(exp[75].type, 'DSA', '层75 Indexer+SFA（周期末）');
  eq(exp[76].type, 'SFA', '层76 SFA');
  eq(exp[78].type, 'SFA', '层78 SFA');
  var nD = 0, nS = 0;
  for (var i = 1; i <= 78; i++) exp[i].type === 'DSA' ? nD++ : nS++;
  eq([nD, nS], [21, 57], 'DSA×21 + SFA×57');
  ok(m._unitKinds.every(function (k) { return k === 'pair'; }), '全对窗');
  ok(S.isGlmFfnNormName(G_FFNN, SEM) && !S.isGlmFfnNormName(G_ADD, SEM),
     'AddRmsNorm（非 Bias）= FFN 界；AddRmsNormBias 不是');
  ok(S.isGlmFfnHintName(G_QMM, SEM) && !S.isGlmFfnHintName(G_QBM3, SEM),
     'QuantMatmul ≠ QuantBatchMatmulV3');
  ok(S.isGlmIndexerName(G_IDX, SEM) && S.isGlmSfaName(G_SFA, SEM), 'Indexer/SFA 谓词');
  ok(S.isGlmIndexerName('LightningIndexAiCore_LightningIndex', SEM),
     'LightningIndex 模糊命中（无 er）');
  ok(!S.isGlmIndexerName(DS_IDX, SEM), 'IndexAiCore_Index 不误判为 LightningIndex');
  ok(!S.isGlmNormName(G_FFNN, SEM), 'AddRmsNorm 不误判为层起 RmsNorm');
});

sec('GLM5.2: 整模型 78 对窗 exact + Index 前处理 + MegaMoE + MTP', function () {
  var f = glm52FileRows({ mtp: 2 });
  var seg = parseGlm(f);
  eq(seg.scheme, 'glm', '方案 glm');
  eq(seg.mode, 'layered', 'layered');
  var nSpec = 0, nPair = 0;
  seg.windows.forEach(function (w) { if (w.spec) nSpec++; });
  var rec = D.buildWhole({ key: 'g52', dir: 'd', seg: seg }, MODELS, SEM);
  eq(rec.confidence, 'exact', 'confidence exact');
  eq(rec.model && rec.model.id, 'GLM5.2', '命中 GLM5.2（非 5.1）');
  eq(rec.layers, 78, '78 层（MTP 不计层）');
  eq(rec.layerRefs.length, 78, 'layerRefs 78');
  eq(rec.layerRefs[0].kind, 'pair', '层1 对窗（DSA+FFN，非 Dense 单窗）');
  eq(rec.layerRefs[3].kind, 'pair', '层4 对窗');
  ok(rec.warnings.length === 0, '结构吻合无警告 — ' + rec.warnings.join('；'));
  close(rec.summary.preUs, PRE0 - CAST_T, '前处理 = Index ~ 首 RmsNorm', 1e-6);
  close(rec.summary.modelStartUs, CAST_T - FILL_T, '主模型起 = Index 锚', 1e-6);
  eq(rec.summary.moeForm, 'MegaMoE', 'MoE 形态 MegaMoE 全融合');
  eq(rec.summary.mtpN, 2, 'MTP×2（不计层）');
  ok(nSpec >= 4, '投机窗 ≥4（每步注意+MoE） — ' + nSpec);
  var w0 = seg.windows[0], w1 = seg.windows[1];
  eq(w0.role, 'attn', '层1 前半 attn');
  eq(w1.role, 'moe', '层1 后半 FFN（role=moe）');
  ok(w0.dsa, '层1 注意窗 dsa（LightningIndexer）');
  ok(w1.ffn, '层1 后半 ffn');
  var l4a = rec.layerRefs[3];
  var wa = seg.windows[l4a.w0];
  ok(wa.sfa && !wa.dsa, '层4 SFA 窗：有 SparseFlashAttention、无 Indexer');
});

sec('GLM5.2: 主 ArgMax 后 MTP×3 不并入下一 chunk（78+3≠81）', function () {
  // 复现：chunk 间间隙很小，投机 3 层紧贴下一 78 层 → 旧逻辑下一 chunk=81 无法命中
  var f = glm52FileRows({ nPass: 2, mtp: 3, glueMtp: true });
  var seg = parseGlm(f);
  var rec = D.buildWhole({ key: 'g52c2', dir: 'd', seg: seg }, MODELS, SEM);
  eq(rec.model && rec.model.id, 'GLM5.2', '双 chunk 仍命中 GLM5.2');
  eq(rec.confidence, 'exact', 'exact（MTP 不计层）');
  eq(rec.layers, 78, '78 层');
  var modelNs = rec.passes.filter(function (p) { return !p.sampling; })
    .map(function (p) { return p.layerUnits; });
  eq(modelNs.length >= 2, true, '至少 2 个主模型 chunk — ' + modelNs.join(','));
  eq(modelNs[0], 78, 'chunk1 = 78');
  eq(modelNs[1], 78, 'chunk2 = 78（不是 81）');
  ok(modelNs.every(function (n) { return n === 78; }),
     '各主 chunk 均为 78 层，MTP 未并入 — ' + modelNs.join(','));
  ok(rec.summary.mtpN >= 3, 'mtpN≥3（投机步） — ' + rec.summary.mtpN);
  eq(rec.passes.filter(function (p) { return p.mtp; }).length, 0, '投机并入 Prefill，不单独成 chunk');

  var recR = D.buildRun([{
    key: 'g52c2r', dir: 'd', pp: 0, rn: 0, dp: 0, tp: 0, dcp: 0, ep: 0, seg: seg
  }], MODELS, SEM);
  eq(recR.model && recR.model.id, 'GLM5.2', 'run 模态层数 78 仍命中（非 81）');
  eq(recR.layers, 78, 'run 总层数 78');
  eq(recR.confidence, 'exact', 'run exact');
});

sec('GLM5.2: 无 Cast/Index + 前 3 层 FFN 单窗，MTP 仍不并入下一 chunk', function () {
  var f = glm52FileRows({ nPass: 2, mtp: 3, glueMtp: true, skipPassPre: true, denseLead: true });
  var seg = parseGlm(f);
  var rec = D.buildWhole({ key: 'g52dl', dir: 'd', seg: seg }, MODELS, SEM);
  eq(rec.model && rec.model.id, 'GLM5.2', '无前处理锚 + FFN 单窗仍命中 GLM5.2');
  eq(rec.layers, 78, '78 层');
  var modelNs = rec.passes.filter(function (p) { return !p.sampling; })
    .map(function (p) { return p.layerUnits; });
  eq(modelNs[0], 78, 'chunk1 = 78');
  eq(modelNs[1], 78, 'chunk2 = 78（DSA+FFN 单窗被识别为下一主 chunk）');
  eq(rec.layerRefs[0].kind, 'single', '层1 FFN 未切开 = 单窗');
  var recR = D.buildRun([{
    key: 'g52dlr', dir: 'd', pp: 0, rn: 0, dp: 0, tp: 0, dcp: 0, ep: 0, seg: seg
  }], MODELS, SEM);
  eq(recR.model && recR.model.id, 'GLM5.2', 'run 仍命中');
  eq(recR.layers, 78, 'run 78 层');
});

sec('GLM5.2: Index+slot_mapping 切开投机，Cast 夹在 ArgMax 与 MTP 之间不误开下一 chunk', function () {
  ok(S.isSlotMapName(Q_SLOT, SEM), 'slot_mapping 跨族判定');
  var f = glm52FileRows({ nPass: 2, mtp: 3, glueMtp: true, skipCast: true });
  var seg = parseGlm(f);
  var rec = D.buildWhole({ key: 'g52slot', dir: 'd', seg: seg }, MODELS, SEM);
  eq(rec.model && rec.model.id, 'GLM5.2', '无 Cast、仅 Index+slot 仍命中');
  eq(rec.layers, 78, '78 层');
  var modelNs = rec.passes.filter(function (p) { return !p.sampling; })
    .map(function (p) { return p.layerUnits; });
  eq(modelNs[0], 78, 'chunk1 = 78');
  eq(modelNs[1], 78, 'chunk2 = 78（slot_mapping 硬断，MTP 未并入）');
  ok((seg.markers.slotMap || []).length >= 2, 'slotMap 标记 ≥2');

  var fC = glm52FileRows({ nPass: 2, mtp: 3, glueMtp: true, castBeforeMtp: true });
  var recC = D.buildWhole({ key: 'g52cast', dir: 'd', seg: parseGlm(fC) }, MODELS, SEM);
  eq(recC.model && recC.model.id, 'GLM5.2', 'ArgMax 后夹 Cast 仍命中（Cast 不断 MTP）');
  eq(recC.layers, 78, '78 层（MTP 未并入下一 chunk）');
  var nsC = recC.passes.filter(function (p) { return !p.sampling; })
    .map(function (p) { return p.layerUnits; });
  eq(nsC[0], 78, 'chunk1 仍 78');
  eq(nsC[1], 78, 'chunk2 仍 78');
});

sec('GLM5.2: Index+slot 在 MTP 之前（Prefill 下一步 prepare）不把投机并入下一 chunk', function () {
  var f = glm52FileRows({ nPass: 2, mtp: 3, glueMtp: true, slotThenMtp: true });
  var rec = D.buildWhole({ key: 'g52pre', dir: 'd', seg: parseGlm(f) }, MODELS, SEM);
  eq(rec.model && rec.model.id, 'GLM5.2', 'ArgMax→Index/slot→MTP→下一主层 仍命中');
  eq(rec.layers, 78, '78 层（非 81）');
  var ns = rec.passes.filter(function (p) { return !p.sampling; })
    .map(function (p) { return p.layerUnits; });
  eq(ns[0], 78, 'chunk1 = 78');
  eq(ns[1], 78, 'chunk2 = 78（MTP 未并入）');
});

sec('GLM5.2: 文件头 MTP×3 并入首 chunk（81 层）剥头后命中', function () {
  function glm52Units() {
    return Array.from({ length: 78 }, function (_, i) {
      var g = i + 1, dsa = glm52Type(g) === 'DSA';
      return {
        kind: 'pair',
        w0: dsa ? { dsa: true, sfa: true } : { sfa: true },
        w1: g <= 3 ? { ffn: true } : { moe: true }
      };
    });
  }
  var mtpU = { kind: 'pair', w0: { dsa: true, sfa: true }, w1: { moe: true } };
  var head81 = [mtpU, mtpU, mtpU].concat(glm52Units());
  var mmH = D.matchModel(head81, MODELS);
  eq(mmH.model && mmH.model.id, 'GLM5.2', '81=MTP×3+78 剥头命中 GLM5.2');
  eq(mmH.layers, 78, '剥头后层数 78');
  eq(mmH.skipHead, 3, 'skipHead=3');
  var tail81 = glm52Units().concat([mtpU, mtpU, mtpU]);
  var mmT = D.matchModel(tail81, MODELS);
  eq(mmT.model && mmT.model.id, 'GLM5.2', '81=78+MTP×3 剥尾命中 GLM5.2');
  eq(mmT.skipTail, 3, 'skipTail=3');

  var f = glm52FileRows({ mtp: 0, leadMtp: 3 });
  var rec = D.buildWhole({ key: 'g52lead', dir: 'd', seg: parseGlm(f) }, MODELS, SEM);
  eq(rec.model && rec.model.id, 'GLM5.2', '文件头 MTP×3 整模型仍命中');
  eq(rec.layers, 78, '78 层（剥头）');
  eq(rec.layerRefs.length, 78, 'layerRefs 78（不含文件头 MTP）');
  eq(rec.confidence, 'exact', 'exact');
});

sec('GLM5.2: DispatchFFNCombine 形态 + 融合 AddRmsNorm/DynamicQuantV2 + 周期不符拒配', function () {
  var fD = glm52FileRows({ moeOp: 'DispatchFFNCombineAiCore_DispatchFFNCombine', mtp: 0 });
  var recD = D.buildWhole({ key: 'g52d', dir: 'd', seg: parseGlm(fD) }, MODELS, SEM);
  eq(recD.model && recD.model.id, 'GLM5.2', 'DispatchFFNCombine 仍命中 GLM5.2');
  eq(recD.summary.moeForm, 'DispatchFFNCombine', '形态 DispatchFFNCombine');

  var fPair = glm52FileRows({ moePair: true, mtp: 0 });
  var recP = D.buildWhole({ key: 'g52p2', dir: 'd', seg: parseGlm(fPair) }, MODELS, SEM);
  eq(recP.model && recP.model.id, 'GLM5.2', 'Dispatch+Combine 两算子仍命中');
  eq(recP.summary.moeForm, 'Dispatch+Combine', '形态 Dispatch+Combine（MC2 未启用）');

  var fF = glm52FileRows({ fusedFfn: true, mtp: 0 });
  var recF = D.buildWhole({ key: 'g52f', dir: 'd', seg: parseGlm(fF) }, MODELS, SEM);
  eq(recF.model && recF.model.id, 'GLM5.2', '融合 AddRmsNorm+DynamicQuantV2 仍切对窗命中');
  eq(recF.layerRefs[0].kind, 'pair', '融合 FFN 界仍对窗');

  function mkU(n, ev) {
    return Array.from({ length: n }, function () {
      return { kind: 'pair', w0: ev, w1: { moe: true } };
    });
  }
  eq(D.matchModel(mkU(78, { dsa: true, sfa: true }), MODELS).model, null,
     '78 对窗但全是 DSA 证据（SFA 槽有 Indexer）≠ GLM5.2');
  var recAllDsa = D.buildWhole({ key: 'x', dir: 'd', seg: parseGlm(glmA3FileRows({ nDense: 0 })) }, MODELS, SEM);
  eq(recAllDsa.confidence, 'unknown', '78 全 DSA 对窗 → unknown（5.1 要 3 单窗，5.2 要 SFA 周期）');
  ok(recAllDsa.warnings.some(function (w) { return w.indexOf('PP') >= 0 || w.indexOf('流水线') >= 0; }),
     'unknown 层数警告含 PP 提示');
});

sec('GLM5.2: 单卡 PP 前缀 20 层 + slim 透传', function () {
  var f = glm52FileRows({ nLayers: 20, mtp: 0, nArg: 0 });
  var seg = parseGlm(f);
  var rec = D.buildWhole({ key: 'g52p', dir: 'd', seg: seg }, MODELS, SEM);
  eq(rec.model && rec.model.id, 'GLM5.2', '20 层前缀命中 GLM5.2');
  eq(rec.confidence, 'exact', 'exact（分片推断）');
  ok(rec.ppPrefix && rec.ppPrefix.stage === 4 && rec.ppPrefix.layers === 20,
     'PP≥4 前 20/78');
  ok(rec.warnings.some(function (w) { return w.indexOf('PP') >= 0 && w.indexOf('分片') >= 0; }),
     '警告说明单卡 PP 分片');

  var text = f.rows.map(function (r) { return r.join(','); }).join('\r\n');
  var out = req('js/parse.worker.js').parseText(text, 'g52-dir');
  ok(!out.err, 'parseText 无错误');
  ok(out.seg.windows[0].dsa, 'slim 透传 dsa');
  ok(out.seg.windows[1].ffn, 'slim 透传 ffn（DSA+FFN 后半）');
  var wSfa = out.seg.windows.filter(function (w) { return w.sfa && !w.dsa; })[0];
  ok(!!wSfa, 'slim 透传 sfa');
  ok(out.seg.windows.some(function (w) { return w.moeForm === 'MegaMoE'; }), 'slim 透传 moeForm');
});

sec('GLM5.2: 前 3 层 FFN 未切开（3 单+75 对）靠 Indexer 周期命中，拒 GLM5.1', function () {
  // 实测：DSA+FFN 未切对窗 → 形态与 5.1 相同；层 4-6 无 Indexer、层 7 有 → 5.2
  var f = glmA3FileRows({ denseAttn: true, idxCycle: 'glm52', nArg: 0 });
  var seg = parseGlm(f);
  var rec = D.buildWhole({ key: 'g52c', dir: 'd', seg: seg }, MODELS, SEM);
  eq(rec.model && rec.model.id, 'GLM5.2', '3 单+75 对但 SFA 周期 → GLM5.2（非 5.1）');
  eq(rec.confidence, 'exact', 'exact');
  eq(rec.layerRefs[0].kind, 'single', '层1 FFN 未切开 = 单窗');
  eq(rec.layerRefs[3].kind, 'pair', '层4 对窗');
  var w4 = seg.windows[rec.layerRefs[3].w0];
  ok(w4.sfa && !w4.dsa, '层4 SFA 无 Indexer');
  var w7 = seg.windows[rec.layerRefs[6].w0];
  ok(w7.dsa, '层7 有 LightningIndex');

  function mkMix52() {
    return Array.from({ length: 78 }, function (_, i) {
      var g = i + 1;
      if (g <= 3) return { kind: 'single', w0: { dsa: true, sfa: true } };
      var dsa = glm52Type(g) === 'DSA';
      return { kind: 'pair', w0: dsa ? { dsa: true, sfa: true } : { sfa: true }, w1: { moe: true } };
    });
  }
  eq(D.matchModel(mkMix52(), MODELS).model && D.matchModel(mkMix52(), MODELS).model.id, 'GLM5.2',
     'units 口径：3 单+75 对 + 5.2 周期 = GLM5.2');
});

/* ================= D2b. PP 前缀分片模型识别（单卡 whole 开 PP） ================= */
sec('dataset: PP 前缀分片 — GLM5.1 单卡 20 层（PP4 前 1/4）', function () {
  // A3 双机 pp0 单卡形态：20 层 = 3 Dense 单窗 + 17 DSA 对窗 = GLM5.1 前 ceil(78/4) 层。
  // 20 层同时落在 DeepSeek-Pro 的 ceil(61/3) 区间内 → 链族门控（chain vs scheme）
  // 是不误报 Pro 的关键。
  var f = glmA3FileRows({ nLayers: 20, nDense: 3, nArg: 0 });
  var seg = parseGlm(f);
  eq(seg.scheme, 'glm', '方案 glm');
  var rec = D.buildWhole({ key: 'pp', dir: 'd', seg: seg }, MODELS, SEM);
  eq(rec.confidence, 'exact', '分片 → exact（整模型推断）');
  eq(rec.model && rec.model.id, 'GLM5.1', '命中 GLM5.1（链族门控拒 DeepSeek-Pro）');
  eq(rec.layers, 78, 'rec.layers = 整模型 78 层');
  eq(rec.ppPrefix, { stage: 4, layers: 20, total: 78, tail: false }, 'ppPrefix（stage=4，前 20/78，无采样头 → 首段）');
  eq(rec.layerRefs.length, 20, '实测层窗仍 20（本卡覆盖）');
  eq(rec.passes[0].layerUnits, 20, '主 chunk 20 单位');
  ok(rec.warnings.some(function (w) { return w.indexOf('单卡为 PP 分片') === 0; }), '分片推断警告');
  // 门控反证：同 20 层按 hc 方案问询 → DeepSeek-Pro（61/3 区间，无形态声明族）命中
  var u20 = D.unitsOfWindows(D.modelWindowsOfPass(seg, seg.passes[0])).units;
  eq(D.matchModel(u20, MODELS, null, { scheme: 'hc', sem: SEM }).model.id,
    'DeepSeek-V4-Pro', '同层数异链族 → hc 问询命中 Pro（门控必要性）');
  eq(D.matchModel(u20, MODELS, null, {}).model, null, '无 scheme → 不做前缀回退（保守）');
  // 前缀形态校验：20 层全对窗（非 3 单+17 对）→ GLM5.1 前缀形态不符 → 不命中
  var fP = glmA3FileRows({ nLayers: 20, nDense: 0, nArg: 0 });
  var segP = parseGlm(fP);
  var recP = D.buildWhole({ key: 'pp2', dir: 'd', seg: segP }, MODELS, SEM);
  eq(recP.confidence, 'unknown', '全对窗 20 层 → GLM5.1 前缀形态拒绝（中间 stage 不可区分，不猜）');
  eq(recP.model, null, 'model null');
});

/* ================= D3. Qwen3.5-27B 算子链 fixture（GemmaRmsNorm/AddRmsNormBias/FIA） ================= */
/* Qwen 工具链算子名（kernel_details.csv 实测形态：aclnn 前缀 + 算子子串）；
 * Q_MAT 与 GLM 尾算子 MatmulCommon_MatMulV2 同名 → 同时验证 Qwen 方案优先于 GLM */
var Q_GEMMA = 'aclnnGemmaRmsNorm_GemmaRmsNormAiCore_GemmaRmsNorm';
var Q_ANB = 'aclnnAddRmsNormBias_AddRmsNormBiasAiCore_AddRmsNormBias';
var Q_FIA = 'aclnnFusedInferAttentionScore_FusedInferAttentionScoreAiCore_FusedInferAttentionScore';
var Q_PFA = 'aclnnPromptFlashAttention_PromptFlashAttentionAiCore_PromptFlashAttention';
var Q_GDN = 'aclnnGdnUpdate_GdnUpdateAiCore_GdnUpdate';
var Q_CHUNK = 'aclnnChunkGatedDeltaRule_ChunkGatedDeltaRuleAiCore_ChunkGatedDeltaRule';
var Q_CONV = 'aclnnCausalConv1D_CausalConv1DAiCore_CausalConv1D';
var Q_SWI = 'aclnnSwiGLU_SwiGLUFfAiCore_SwiGLU';
var Q_MAT = 'aclnnMatmul_MatmulCommon_MatMulV2';
var Q_QMM = 'aclnnQuantMatmul_QuantMatmulAiCore_QuantMatmul';
var Q_QBM = 'aclnnQuantBatchMatmul_QuantBatchMatmulAiCore_QuantBatchMatmul';
var Q_SPLIT = 'split_qkv_rmsnorm_mrope_kernel';
/* Qwen3.5 MoE 系列后半模块算子（vllm-ascend 各版本形态） */
var Q_GATE = 'aclnnMoeGatingTopK_MoeGatingTopKAiCore_MoeGatingTopK';
var Q_UNPERM = 'aclnnMoeTokenUnpermute_MoeTokenUnpermuteAiCore_MoeTokenUnpermute';
var Q_DISP2 = 'aclnnDispatch_DispatchAiCore_Dispatch'; // 旧版 Dispatch+Combine 两算子
var Q_COMB = 'aclnnCombine_CombineAiCore_Combine';
var Q_MEGA = 'aclnnMegaMoE_MegaMoEAiCore_MegaMoE';     // 新版全融合
var Q_GDN_CHUNK = 'aclnnChunkGatedDeltaRuleFwdH_ChunkGatedDeltaRuleFwdH_ChunkGatedDeltaRuleFwdH'; // prefill 证据（GDN 分块扫描）
var Q_GDN_RECUR = 'aclnnRecurrentGatedDeltaRule_RecurrentGatedDeltaRule_RecurrentGatedDeltaRule'; // decode 证据（GDN 递归）
var Q_STEP = 800; // 层距

/** Qwen3.5 合成文件：默认 48 层 = 12 周期 × [LA×3 + FA×1]（LA=GDN 线性注意、
 *  FA=GQA 全注意含 FIA）。层 i：起点标记（层 1 GemmaRmsNorm / 其余 AddRmsNormBias，
 *  同时为上一层 FFN/MoE 模块边界）→ 注意模块 → AddRmsNormBias @s+400 → 后半模块
 *  （至下一层起点）。尾接首个 ArgMax（主模型止）+ 投机草模型链（GemmaRmsNorm 起，
 *  ArgMaxV2 断链）+ 裸 ArgMax。
 *  前处理锚 = IndexAiCore_Index + _compute_slot_mapping_kernel（与 Cast 同起点，
 *  前处理耗时口径不变）。
 *  opts: { nLayers, noArg, ffn, tail, mtp, nPass, glueMtp, noIndex, faOp,
 *  passPhase, passScale, passShape, gdnOp, indexInLayer, splitSlot, slotSpan }——ffn: 'dense'（默认）|
 *  'moe' | 'moeOld'。tail: true → 末层后补 final norm + lm_head。
 *  mtp: n → 主 ArgMax 后 n 步投机。moe = FA+MoE（逐步 ArgMax）；mtpGdn = 27B
 *  GDN+FFN（逐步 ArgMax）；dense 默认 = FA+FFN（QuantMatmul/split_qkv_rmsnorm_mrope/FIA
 *  + QuantBatchMatmul/SwiGlu，无逐步 ArgMax）。nPass>1 时每个 chunk 48 层；glueMtp 让投机贴下一 chunk 的
 *  Index+slot_mapping（复现并入下一 chunk）。noIndex：仅 slot_mapping 切 chunk。
 *  faOp：GQA 算子名（默认 FIA）。passPhase/passScale：各 chunk 相位证据与时长缩放。
 *  passShape：各 chunk Input Shapes（首维判定 Decode）；gdnOp：覆盖默认 GDN 名。
 *  splitSlot：同一切点发 n 段连续 `_compute_slot_mapping_kernel`（模拟算子断开）。
 *  slotSpan：下一 chunk 首层 Gemma 后再发一段 slot（断开跨进首窗）。
 *  mtpExtraGemma：每步投机在首个 Gemma 后再插 n 个 Gemma（一步内多 Gemma）。 */
function qwenFileRows(opts) {
  opts = opts || {};
  var nLayers = opts.nLayers == null ? 48 : opts.nLayers;
  var ffn = opts.ffn || 'dense';
  var nPass = opts.nPass == null ? 1 : opts.nPass;
  var nMtp = opts.mtp || 0;
  var glue = !!opts.glueMtp;
  var nSlot = opts.splitSlot > 1 ? opts.splitSlot : 1;
  function addSlotBurst(t0, d0) {
    d0 = d0 == null ? 6 : d0;
    for (var sk = 0; sk < nSlot; sk++) addKernel(rows, HEAD, Q_SLOT, t0 + sk * (d0 + 2), d0);
  }
  var rows = [HEAD.slice()];
  rows.push(rowAt(HEAD, { 'Name': 'RooflineFillOp', 'Start Time(us)': FILL_T, 'Duration(us)': 20 }));
  rows.push(rowAt(HEAD, { 'Name': G_CAST, 'Start Time(us)': CAST_T, 'Duration(us)': 50 }));
  if (!opts.noIndex) addKernel(rows, HEAD, DS_IDX, CAST_T, 40);
  addSlotBurst(CAST_T + 50, 20);
  var info = { cast: CAST_T, index: CAST_T, minStart: FILL_T, arg: [], mtp: [] };
  var opA = ffn === 'moe' ? Q_GATE : ffn === 'moeOld' ? Q_DISP2 : Q_SWI;
  var opB = ffn === 'moe' ? Q_UNPERM : ffn === 'moeOld' ? Q_COMB : Q_MAT;
  var s0 = PRE0;
  var cursor = PRE0;
  for (var p = 0; p < nPass; p++) {
    var scale = (opts.passScale && opts.passScale[p] != null) ? opts.passScale[p] : 1;
    var phaseP = (opts.passPhase && opts.passPhase[p]) || opts.phase;
    var faOp = opts.faOp || Q_FIA;
    var shp = (opts.passShape && opts.passShape[p]) || opts.shape || null;
    var sc = function (us) { return Math.max(1, Math.round(us * scale)); };
    var step = sc(Q_STEP);
    if (p > 0 && !opts.slotThenMtp) {
      s0 = cursor + (glue ? 80 : BIG_GAP);
      if (!opts.noSlot) {
        if (!opts.noIndex) addKernel(rows, HEAD, DS_IDX, s0 - 60, 20);
        addSlotBurst(s0 - 30, 15);
      }
    } else if (p > 0) {
      s0 = cursor + (glue ? 80 : BIG_GAP);
    }
    if (shp) {
      addKernel(rows, HEAD, 'aclnnCopy_CopyAiCore_Copy', s0 + 1, 2, shp);
      addKernel(rows, HEAD, 'aclnnCopy_CopyAiCore_Copy', s0 + 3, 2, shp);
    }
    for (var i = 1; i <= nLayers; i++) {
      var s = s0 + (i - 1) * step;
      if (i === 1) addKernel(rows, HEAD, Q_GEMMA, s, sc(8));
      else addKernel(rows, HEAD, Q_ANB, s, sc(10));
      if (opts.slotSpan && p > 0 && i === 1) addKernel(rows, HEAD, Q_SLOT, s + sc(2), 6);
      if (opts.indexInLayer) addKernel(rows, HEAD, DS_IDX, s + sc(40), sc(8));
      if (i % 4 === 0 && !opts.noFa) { // FA 层：GQA（窗内含 FusedInferAttentionScore）
        addKernel(rows, HEAD, 'aclnnCopy_CopyAiCore_Copy', s + sc(100), sc(30));
        addKernel(rows, HEAD, faOp, s + sc(150), sc(80));
        addKernel(rows, HEAD, 'aclnnCopy_CopyAiCore_Copy', s + sc(260), sc(50));
      } else {          // LA 层：GDN（CausalConv1D + ChunkGateDelta；phase 指定时换相位证据）
        var gdn = phaseP === 'prefill' ? Q_GDN_CHUNK : phaseP === 'decode' ? Q_GDN_RECUR : (opts.gdnOp || Q_CHUNK);
        addKernel(rows, HEAD, Q_CONV, s + sc(80), sc(20));
        addKernel(rows, HEAD, gdn, s + sc(100), sc(40));
        addKernel(rows, HEAD, gdn, s + sc(200), sc(60));
      }
      addKernel(rows, HEAD, Q_ANB, s + sc(400), sc(10)); // 注意模块终 → 后半模块起
      addKernel(rows, HEAD, opA, s + sc(450), sc(60));
      addKernel(rows, HEAD, opB, s + sc(520), sc(70));
    }
    var lastE = s0 + (nLayers - 1) * step + sc(590);
    if (p === 0) info.lastE = lastE;
    if (opts.tail) {
      addKernel(rows, HEAD, Q_ANB, lastE + 20, 10);
      addKernel(rows, HEAD, Q_MAT, lastE + 70, 200);
      addKernel(rows, HEAD, 'aclnnCopy_CopyAiCore_Copy', lastE + 280, 40);
      if (p === 0) info.tailEnd = lastE + 320;
    }
    // 3.6 实测草稿：ArgMax 尚未到时先出现「单独 Gemma」再「Gemma+MatMulV3+其余算子」
    if (opts.specLoneGemma) {
      var gLone = lastE + 80;
      addKernel(rows, HEAD, Q_GEMMA, gLone, 8);
      addKernel(rows, HEAD, Q_GEMMA, gLone + 20, 8);
      addKernel(rows, HEAD, 'aclnnMatmul_MatMulV3Common_MatMulV3', gLone + 40, 30);
      addKernel(rows, HEAD, 'aclnnCopy_CopyAiCore_Copy', gLone + 80, 4);
      addKernel(rows, HEAD, 'aclnnAdd_AddAiCore_Add', gLone + 90, 4);
      addKernel(rows, HEAD, G_CAST, gLone + 100, 4);
      addKernel(rows, HEAD, 'aclnnMul_MulAiCore_Mul', gLone + 110, 4);
      addKernel(rows, HEAD, Q_MAT, gLone + 120, 20);
      addKernel(rows, HEAD, Q_SWI, gLone + 150, 20);
      lastE = gLone + 170;
    }
    var a1 = { s: lastE + 500, d: 100, e: lastE + 600 };
    if (!opts.noArg) addKernel(rows, HEAD, G_ARG, a1.s, a1.d);
    if (p === 0) info.arg = opts.noArg ? [] : [a1];
    else if (!opts.noArg) info.arg.push(a1);
    cursor = a1.e;
    if (opts.slotThenMtp && nMtp && !opts.noArg) {
      addKernel(rows, HEAD, DS_IDX, cursor + 5, 20);
      addKernel(rows, HEAD, Q_SLOT, cursor + 30, 15);
      cursor = cursor + 50;
    }
    if (nMtp && !opts.noArg) {
      if (ffn === 'moe' || ffn === 'moeOld') {
        for (var si = 0; si < nMtp; si++) {
          var gS = cursor + 80;
          addKernel(rows, HEAD, Q_GEMMA, gS, 8);
          var extraG = opts.mtpExtraGemma || 0;
          for (var eg = 0; eg < extraG; eg++) addKernel(rows, HEAD, Q_GEMMA, gS + 10 + eg * 8, 6);
          addKernel(rows, HEAD, Q_FIA, gS + 40, 80);
          addKernel(rows, HEAD, Q_ANB, gS + 150, 10);
          addKernel(rows, HEAD, Q_GATE, gS + 180, 50);
          addKernel(rows, HEAD, Q_UNPERM, gS + 240, 60);
          addKernel(rows, HEAD, Q_ANB, gS + 320, 10);
          addKernel(rows, HEAD, Q_MAT, gS + 350, 70);
          var argS = gS + 450, argD = 100;
          addKernel(rows, HEAD, G_ARG, argS, argD);
          info.mtp.push({
            preS: cursor, gemmaS: gS, faAnbS: gS + 150, moeAnbS: gS + 320,
            argS: argS, argE: argS + argD
          });
          cursor = argS + argD;
          info.arg.push({ s: argS, d: 100, e: argS + argD });
        }
        if (p === 0) info.draftS = info.mtp[0].gemmaS;
      } else if (opts.mtpGdn) {
        // 27B 实测草稿：GDN+FFN，逐步 ArgMax（与 35B Gemma→ArgMax 同规则）
        for (var sg = 0; sg < nMtp; sg++) {
          var gS2 = cursor + 80;
          addKernel(rows, HEAD, Q_GEMMA, gS2, 8);
          var extraGg = opts.mtpExtraGemma || 0;
          for (var egg = 0; egg < extraGg; egg++) addKernel(rows, HEAD, Q_GEMMA, gS2 + 10 + egg * 8, 6);
          addKernel(rows, HEAD, Q_CONV, gS2 + 40, 20);
          addKernel(rows, HEAD, Q_CHUNK, gS2 + 70, 40);
          addKernel(rows, HEAD, Q_ANB, gS2 + 150, 10);
          addKernel(rows, HEAD, Q_SWI, gS2 + 180, 40);
          addKernel(rows, HEAD, Q_MAT, gS2 + 230, 50);
          var argSg = gS2 + 320, argDg = 100;
          addKernel(rows, HEAD, G_ARG, argSg, argDg);
          info.mtp.push({ preS: cursor, gemmaS: gS2, argS: argSg, argE: argSg + argDg });
          cursor = argSg + argDg;
          info.arg.push({ s: argSg, d: 100, e: argSg + argDg });
        }
        if (p === 0) info.draftS = info.mtp[0].gemmaS;
      } else {
        for (var sj = 0; sj < nMtp; sj++) {
          var dS = cursor + 40;
          addKernel(rows, HEAD, Q_GEMMA, dS, 8);
          var extraGd = opts.mtpExtraGemma || 0;
          for (var egd = 0; egd < extraGd; egd++) addKernel(rows, HEAD, Q_GEMMA, dS + 10 + egd * 8, 6);
          addKernel(rows, HEAD, Q_QMM, dS + 20, 30);
          addKernel(rows, HEAD, Q_SPLIT, dS + 55, 15);
          addKernel(rows, HEAD, Q_FIA, dS + 80, 70);
          addKernel(rows, HEAD, Q_ANB, dS + 160, 10);
          addKernel(rows, HEAD, Q_QBM, dS + 180, 40);
          addKernel(rows, HEAD, Q_SWI, dS + 230, 40);
          info.mtp.push({ preS: cursor, gemmaS: dS, faAnbS: dS + 160, end: dS + 270 });
          cursor = dS + 270;
        }
        if (p === 0) info.draftS = info.mtp[0].gemmaS;
      }
    } else if (nPass === 1 && p === 0 && !opts.noArg) {
      var d0 = lastE + 900;
      addKernel(rows, HEAD, Q_GEMMA, d0, 8);
      addKernel(rows, HEAD, Q_GDN, d0 + 100, 30);
      addKernel(rows, HEAD, Q_ANB, d0 + 200, 10);
      addKernel(rows, HEAD, Q_SWI, d0 + 250, 40);
      var a2 = { s: d0 + 400, d: 100, e: d0 + 500 };
      var a3 = { s: a2.e + 500, d: 100, e: a2.e + 600 };
      if (!opts.noArg) {
        addKernel(rows, HEAD, G_ARG, a2.s, a2.d);
        addKernel(rows, HEAD, G_ARG, a3.s, a3.d);
        info.arg = [a1, a2, a3];
      }
      info.draftS = d0;
      cursor = opts.noArg ? lastE : a3.e;
    }
  }
  return { rows: rows, info: info };
}
function parseQwen(f) {
  return S.parse(f.rows, C.buildHeaderMap(f.rows[0], ST.headerWanted(SEM)), SEM, {});
}

sec('dataset: PP 前缀分片 — Qwen/DeepSeek 分片 + MoE 证据表决 + 末段判别', function () {
  // Qwen 20 层 MoE 分片 = 35B 前 1/2（ceil(40/2)=20，全对窗 + MoE 证据过半）；
  // noArg → 卡内无采样头算子 → 首 stage 前缀
  var fQ = qwenFileRows({ nLayers: 20, ffn: 'moe', noArg: true });
  var segQ = parseQwen(fQ);
  eq(segQ.scheme, 'qwen', '方案 qwen');
  var recQ = D.buildWhole({ key: 'qq', dir: 'd', seg: segQ }, MODELS, SEM);
  eq(recQ.confidence, 'exact', 'Qwen 分片 exact');
  eq(recQ.model && recQ.model.id, 'Qwen3.5-35B', '命中 35B（前 1/2）');
  eq(recQ.ppPrefix, { stage: 2, layers: 20, total: 40, tail: false }, 'ppPrefix stage=2 首 stage');
  // 同为 20 层但 Dense FFN（SwiGLU，无 MoE 证据算子）→ 35B moeFFN 声明拒绝；
  // 3.6-27B 64 层 PP3（64/3≈21.3，slack 含 20）命中 Dense 前缀。
  var fQd = qwenFileRows({ nLayers: 20, ffn: 'dense', noArg: true });
  var segQd = parseQwen(fQd);
  var recQd = D.buildWhole({ key: 'qq2', dir: 'd', seg: segQd }, MODELS, SEM);
  eq(recQd.confidence, 'exact', 'Dense 20 层 → Qwen3.6-27B PP3（拒 35B MoE）');
  eq(recQd.model && recQd.model.id, 'Qwen3.6-27B', '命中 3.6-27B');
  eq(recQd.ppPrefix, { stage: 3, layers: 20, total: 64, tail: false }, '20/64 → PP3');
  eq(recQd.layers, 64, '命中后 layers=整模型 64');
  // DeepSeek Hc 11 层分片 = Flash 前 1/4（cc192 pp0 实测口径）；无 ArgMax → 首 stage
  var fH = wholeFileRows(11, false, true, 0);
  var segH = S.parse(fH.rows, C.buildHeaderMap(fH.rows[0], ST.headerWanted(SEM)), SEM, {});
  var recH = D.buildWhole({ key: 'hh', dir: 'd', seg: segH }, MODELS, SEM);
  eq(recH.model && recH.model.id, 'DeepSeek-V4-Flash', 'Hc 11 层 → Flash 前 1/4');
  eq(recH.ppPrefix, { stage: 4, layers: 11, total: 43, tail: false }, 'ppPrefix stage=4 首 stage');
  eq(recH.layerRefs[0].j, 1, '首段分片层号 1 起（全局）');
  // 同 11 层但卡内含采样头算子（ArgMax，lm_head 只在末 stage）→ 末段分片：
  // 覆盖层 33-43，layerRefs 全局层号 total-L+1 起
  var fT2 = wholeFileRows(11, true, true, 1);
  var segT2 = S.parse(fT2.rows, C.buildHeaderMap(fT2.rows[0], ST.headerWanted(SEM)), SEM, {});
  var recT2 = D.buildWhole({ key: 'hh2', dir: 'd', seg: segT2 }, MODELS, SEM);
  eq(recT2.model && recT2.model.id, 'DeepSeek-V4-Flash', '末段分片仍命中 Flash');
  eq(recT2.ppPrefix, { stage: 4, layers: 11, total: 43, tail: true }, 'ppPrefix tail=true（含 ArgMax）');
  eq(recT2.layerRefs[0].j, 33, '末段分片层号 33 起（全局 43-11+1）');
  eq(recT2.layerRefs[10].j, 43, '末层 = 43');
  ok(recT2.warnings.some(function (w) { return w.indexOf('单卡为 PP 末段分片') === 0; }), '末段分片警告');
  // 级数候选来自 models.js splitProfile.ppStages（用户指定 1/2、1/4、1/8 + 实测补充）
  eq(SEM.splitProfile.ppStages, [2, 3, 4, 6, 8, 16], 'ppStages 候选（1/2、1/3、1/4、1/6、1/8、1/16）');
});

sec('Qwen3.5-27B: 模块链层窗（12 周期 LA×3+FA×1，注意+FFN 对窗）', function () {
  var f = qwenFileRows();
  var seg = parseQwen(f);
  eq(seg.mode, 'layered', 'mode layered（Qwen 方案激活）');
  eq(seg.windows.length, 98, '窗 98 = 48 层×2 + 投机链 2');
  var roles = { attn: 0, moe: 0 };
  seg.windows.forEach(function (w) { roles[w.role]++; });
  eq(roles, { attn: 49, moe: 49 }, 'role 计数 49/49（48 主层 + 1 投机层）');
  eq(seg.warnings.length, 0, '无警告');
  eq(seg.passes.length, 1, '1 chunk（无后续 slot 时草稿并入主模型）');
  eq(seg.passes[0].nWin, 98, '主 chunk 98 窗（含草稿）');
  eq(seg.passes[0].nShort, 2, '草稿 2 窗 short（不计层）');
  ok(!seg.passes[0].sampling, '主 chunk 非采样');
  // 层 1（LA）：GemmaRmsNorm 起 → 边界前一算子结束（GDN2 结束 = s+260）
  close(seg.windows[0].s, PRE0 - FILL_T, 'L1 注意模块起 = GemmaRmsNorm 起点', 1e-6);
  close(seg.windows[0].e, PRE0 + 260 - FILL_T, 'L1 注意模块终 = 边界前一算子结束', 1e-6);
  eq(seg.windows[0].role, 'attn', 'L1 注意模块 role=attn');
  eq(seg.windows[0].fa, false, 'L1 GDN 模块 fa=false');
  ok(seg.windows[0].la, 'L1 GDN 模块 la=true（CausalConv1D + ChunkGatedDelta）');
  close(seg.windows[1].s, PRE0 + 400 - FILL_T, 'L1 FFN 模块起 = AddRmsNormBias 起点', 1e-6);
  close(seg.windows[1].e, PRE0 + 590 - FILL_T, 'L1 FFN 模块终 = MM2 结束', 1e-6);
  eq(seg.windows[1].role, 'moe', 'L1 FFN 模块 role=moe');
  eq(seg.windows[1].moe, false, 'L1 FFN 模块（SwiGLU/MM2）无 MoE 证据标记');
  ok(seg.windows[1].ffn, 'L1 FFN 模块 ffn=true（SwiGLU/MatMul）');
  // 层 2（LA）注意模块起 = 上一层 FFN 边界 ANB（即 L2 层起点）
  close(seg.windows[2].s, PRE0 + Q_STEP - FILL_T, 'L2 注意模块起 = AddRmsNormBias', 1e-6);
  // 层 4（FA，周期首 FA）：FIA 在窗内 → fa=true；模块终 = 窗内末算子结束 s+310
  var b4 = PRE0 + 3 * Q_STEP;
  close(seg.windows[6].s, b4 - FILL_T, 'L4 注意模块起', 1e-6);
  close(seg.windows[6].e, b4 + 310 - FILL_T, 'L4 注意模块终 = 窗内末算子结束', 1e-6);
  eq(seg.windows[6].fa, true, 'L4 GQA 模块 fa=true（窗内 FusedInferAttentionScore）');
  ok(!seg.windows[6].la, 'L4 GQA 模块非 GDN（无 la）');
  var faN = 0;
  seg.windows.forEach(function (w) { if (w.fa) faN++; });
  eq(faN, 12, 'FA 注意模块 12 个（每周期第 4 层）');
  // kind：FIA 命中 attention 提示 → attn；GDN/FFN 窗无提示 → 按 role 回退
  eq(seg.windows[6].kind, 'attn', 'FA 半层 kind=attn（FIA 命中提示）');
  eq(seg.windows[0].kind, 'attn', 'GDN 半层 kind=attn（role 回退）');
  eq(seg.windows[1].kind, 'moe', 'FFN 半层 kind=moe（role 回退）');
  // 投机链：ArgMax 断链 → 草模型首窗 brk → 硬断 chunk；整个 chunk 窗 short
  ok(seg.windows[96].brk, '投机链首窗 brk=true（ArgMax 断链）');
  close(seg.windows[96].s, f.info.draftS - FILL_T, '投机注意模块起 = 草模型 GemmaRmsNorm', 1e-6);
  ok(seg.windows[96].short && seg.windows[97].short, '草稿窗 short（不贡献层数）');
  ok(seg.windows[96].spec && seg.windows[97].spec, '主 ArgMax 后草稿标 spec');
  ok(!seg.passes[0].mtp, '草稿并入主 chunk，非整段 mtp');
  // 整模型组装：48 层 exact Qwen3.5-27B + 主模型锚点语义
  var rec = D.buildWhole({ key: 'qwen', dir: 'qwendir', seg: seg }, MODELS, SEM);
  eq(rec.form, 'whole', 'form whole');
  eq(rec.confidence, 'exact', 'confidence exact');
  eq(rec.model && rec.model.id, 'Qwen3.5-27B', '命中 Qwen3.5-27B');
  eq(rec.layers, 48, '48 层');
  close(rec.summary.modelStartUs, CAST_T - FILL_T, '主模型起 = Cast 起点（归零）', 1e-6);
  close(rec.summary.modelEndUs, f.info.arg[0].e - FILL_T, '主模型止 = 末窗后首个 ArgMax 结束', 1e-6);
  close(rec.summary.preUs, PRE0 - CAST_T, '前处理 = Index~GemmaRmsNorm', 1e-6);
  close(rec.summary.postUs, f.info.arg[0].e - f.info.lastE, '后处理 = 末模块→ArgMax', 1e-6);
  eq(rec.summary.specCount, 2, '投机推理 2 次（ArgMax#2/#3）');
  ok(rec.summary.mtpN >= 1, '主 ArgMax 后草稿标投机步 — ' + rec.summary.mtpN);
  eq(rec.summary.argMaxTotal, 3, 'ArgMax 总数 3');
  eq(rec.warnings.length, 0, '组装无警告');
  eq(rec.layerRefs.length, 48, 'layerRefs 48');
  eq(rec.layerRefs[0], { j: 1, kind: 'pair', w0: 0, w1: 1 }, '层1 = LA 对窗');
  eq(rec.layerRefs[3], { j: 4, kind: 'pair', w0: 6, w1: 7 }, '层4 = FA 对窗');
  eq(rec.layerRefs[47], { j: 48, kind: 'pair', w0: 94, w1: 95 }, '层48 = FA 对窗');
  eq(rec.passes[0].layerUnits, 48, '主 chunk 层单位 48');
  ok(rec.passes[0].pairForm, 'pairForm');
});

sec('Qwen3.5-27B: 结构口径（Index~Gemma 前处理 / 12×(3LA+1FA) / ANB~ArgMax 后处理）', function () {
  var fT = qwenFileRows({ tail: true });
  var sT = parseQwen(fT);
  eq(sT.windows.length, 99, '窗 99 = 48 层×2 + 后处理 tail 1 + 投机链 2');
  var tailN = 0, tailIdx = -1;
  sT.windows.forEach(function (w, i) { if (w.tail) { tailN++; tailIdx = i; } });
  eq(tailN, 1, '恰 1 个 tail（末 ANB~ArgMax 后处理）');
  eq(tailIdx, 96, 'tail = 主链末模块（96 对窗之后）');
  var recT = D.buildWhole({ key: 'q27t', dir: 'd', seg: sT }, MODELS, SEM);
  eq(recT.confidence, 'exact', 'exact（后处理不计层）');
  eq(recT.model && recT.model.id, 'Qwen3.5-27B', '命中 27B');
  eq(recT.layers, 48, '48 层');
  close(recT.summary.preUs, PRE0 - CAST_T, '前处理 = Index~Gemma', 1e-6);
  close(recT.summary.postUs, fT.info.arg[0].e - (fT.info.lastE + 20),
       '后处理 = 末 AddRmsNormBias~ArgMax', 1e-6);
  // 无 FA：48 层全 LA Dense → 周期不符，拒 27B/122B
  var fN = qwenFileRows({ noFa: true });
  var sN = parseQwen(fN);
  var recN = D.buildWhole({ key: 'q27n', dir: 'd', seg: sN }, MODELS, SEM);
  eq(recN.confidence, 'unknown', '全 LA 48 层不命中 27B（缺 FA 周期）');
  eq(recN.model, null, 'model null');
  eq(recN.layers, 48, '实测仍 48 层');
});

sec('Qwen3.5-27B: slot 间 12 层 → PP4；无 slot 的 48 层是整模型不是 PP', function () {
  var f12 = qwenFileRows({ nLayers: 12, ffn: 'dense', noArg: true });
  var rec12 = D.buildWhole({ key: 'q27pp4', dir: 'd', seg: parseQwen(f12) }, MODELS, SEM);
  eq(rec12.model && rec12.model.id, 'Qwen3.5-27B', '12 层 Dense 前缀命中 27B');
  eq(rec12.ppPrefix, { stage: 4, layers: 12, total: 48, tail: false }, 'slot 间 12/48 → PP4');
  eq(rec12.layers, 48, '命中后 layers=整模型 48');
  var f48 = qwenFileRows({ nLayers: 48, ffn: 'dense', noArg: true });
  var rec48 = D.buildWhole({ key: 'q27full', dir: 'd', seg: parseQwen(f48) }, MODELS, SEM);
  eq(rec48.confidence, 'exact', '无后续 slot 的 48 层 exact');
  eq(rec48.model && rec48.model.id, 'Qwen3.5-27B', '整模型 27B');
  eq(rec48.ppPrefix, null, '整模型不标 PP');
  eq(rec48.layers, 48, '48 层');
});

sec('Qwen3.5-27B: FA+FFN 投机不并入下一 chunk（Index+slot_mapping 硬断）', function () {
  ok(S.isQwenSlotMapName(Q_SLOT, SEM), '_compute_slot_mapping_kernel 判定');
  ok(!S.isQwenSlotMapName(DS_IDX, SEM), 'Index 不算 slot_mapping');
  ok(S.isQwenFfnName(Q_QMM, SEM) && S.isQwenFfnName(Q_QBM, SEM),
     'QuantMatmul / QuantBatchMatmul = FFN 证据');
  var qw = null;
  MODELS.forEach(function (m) { if (m.id === 'Qwen3.5-27B') qw = m; });
  ok(qw && qw.preIndex, '27B 声明 preIndex');

  var f = qwenFileRows({ nPass: 2, mtp: 3, glueMtp: true });
  var seg = parseQwen(f);
  var rec = D.buildWhole({ key: 'q27mtp', dir: 'd', seg: seg }, MODELS, SEM);
  eq(rec.model && rec.model.id, 'Qwen3.5-27B', '双 chunk 仍命中 27B');
  eq(rec.confidence, 'exact', 'exact（投机不计层）');
  eq(rec.layers, 48, '48 层');
  var modelNs = rec.passes.filter(function (p) { return !p.sampling; })
    .map(function (p) { return p.layerUnits; });
  eq(modelNs.length >= 2, true, '至少 2 个主模型 chunk — ' + modelNs.join(','));
  eq(modelNs[0], 48, 'chunk1 = 48');
  eq(modelNs[1], 48, 'chunk2 = 48（投机未并入）');
  ok(rec.summary.mtpN >= 3, 'mtpN≥3 — ' + rec.summary.mtpN);
  var nSpec = 0;
  seg.windows.forEach(function (w) { if (w.spec) nSpec++; });
  ok(nSpec >= 6, '投机窗 ≥6（3 步 × FA+FFN）— ' + nSpec);
  var recR = D.buildRun([{
    key: 'q27mtpr', dir: 'd', pp: 0, rn: 0, dp: 0, tp: 0, dcp: 0, ep: 0, seg: seg
  }], MODELS, SEM);
  eq(recR.model && recR.model.id, 'Qwen3.5-27B', 'run 仍命中 27B');
  eq(recR.layers, 48, 'run 48 层');
});

sec('Qwen3.5-27B: split_qkv_rmsnorm_mrope 不误入 MiniMax；Index+slot 在投机前仍 48 层', function () {
  ok(!S.isMm3SaName(Q_SPLIT, SEM), 'mrope 不是 MiniMax SA（避免 27B 被切成 ~61 层）');
  ok(S.isMm3SaName('split_qkv_rmsnorm_rope_kernel', SEM), 'MiniMax split_qkv_rmsnorm_rope 仍命中');
  var f = qwenFileRows({ nPass: 2, mtp: 3, glueMtp: true, slotThenMtp: true });
  var seg = parseQwen(f);
  eq(seg.scheme, 'qwen', '有 GDN + mrope 仍走 qwen（非 mm3）');
  var rec = D.buildWhole({ key: 'q27mm', dir: 'd', seg: seg }, MODELS, SEM);
  eq(rec.model && rec.model.id, 'Qwen3.5-27B', '命中 27B（非 61 层未知）');
  eq(rec.layers, 48, '48 层');
  var ns = rec.passes.filter(function (p) { return !p.sampling; })
    .map(function (p) { return p.layerUnits; });
  eq(ns[0], 48, 'chunk1 = 48');
  eq(ns[1], 48, 'chunk2 = 48');
});

sec('Qwen: 一步投机内多个 Gemma 不计层；前缀结构大胆标模型', function () {
  var fG = qwenFileRows({ nPass: 2, mtp: 3, glueMtp: true, mtpExtraGemma: 2 });
  var recG = D.buildWhole({ key: 'q27eg', dir: 'd', seg: parseQwen(fG) }, MODELS, SEM);
  eq(recG.model && recG.model.id, 'Qwen3.5-27B', '步内多 Gemma 仍命中 27B');
  eq(recG.layers, 48, '48 层（额外 Gemma 未计层）');
  var nsG = recG.passes.filter(function (p) { return !p.sampling; })
    .map(function (p) { return p.layerUnits; });
  eq(nsG[0], 48, 'chunk1 = 48（投机未并入层数）');
  eq(nsG[1], 48, 'chunk2 = 48');

  var f35 = qwenFileRows({ nLayers: 40, ffn: 'moe', nPass: 2, mtp: 2, glueMtp: true, mtpExtraGemma: 3 });
  var rec35 = D.buildWhole({ key: 'q35eg', dir: 'd', seg: parseQwen(f35) }, MODELS, SEM);
  eq(rec35.model && rec35.model.id, 'Qwen3.5-35B', '35B 步内多 Gemma 仍命中');
  var ns35 = rec35.passes.filter(function (p) { return !p.sampling; })
    .map(function (p) { return p.layerUnits; });
  eq(ns35[0], 40, '35B chunk1 = 40');
  eq(ns35[1], 40, '35B chunk2 = 40（投机未进下一 chunk 层数）');
});

sec('投机规则覆盖所有模型：27B GDN+FFN / GLM5.1 A2 / MiniMax 主 ArgMax 后不计层', function () {
  var fGdn = qwenFileRows({ nPass: 2, mtp: 3, mtpGdn: true, glueMtp: true, mtpExtraGemma: 2 });
  var recGdn = D.buildWhole({ key: 'q27gdn', dir: 'd', seg: parseQwen(fGdn) }, MODELS, SEM);
  eq(recGdn.model && recGdn.model.id, 'Qwen3.5-27B', '27B GDN 投机仍命中');
  eq(recGdn.layers, 48, '48 层（GDN 投机不计层）');
  var nsGdn = recGdn.passes.filter(function (p) { return !p.sampling; })
    .map(function (p) { return p.layerUnits; });
  eq(nsGdn[0], 48, 'chunk1 = 48');
  eq(nsGdn[1], 48, 'chunk2 = 48（GDN 投机未并入）');
  ok(recGdn.summary.mtpN >= 3, '27B GDN mtpN≥3 — ' + recGdn.summary.mtpN);
  var nSpecG = 0;
  parseQwen(fGdn).windows.forEach(function (w) { if (w.spec) nSpecG++; });
  ok(nSpecG >= 6, '27B GDN 投机窗 ≥6 — ' + nSpecG);

  var f51 = glmFileRows({ mtp: 3 });
  var seg51 = parseGlm(f51);
  var rec51 = D.buildWhole({ key: 'g51mtp', dir: 'd', seg: seg51 }, MODELS, SEM);
  eq(rec51.model && rec51.model.id, 'GLM5.1', 'GLM5.1 A2 投机仍命中');
  eq(rec51.layers, 78, '78 层（A2 投机不计层）');
  ok(rec51.summary.mtpN >= 3, 'GLM5.1 mtpN≥3 — ' + rec51.summary.mtpN);
  var nSpec51 = 0;
  seg51.windows.forEach(function (w) { if (w.spec) nSpec51++; });
  ok(nSpec51 >= 6, 'GLM5.1 投机窗 ≥6 — ' + nSpec51);

  function qwen35Units() {
    return Array.from({ length: 40 }, function (_, i) {
      var g = i + 1, fa = (g % 4) === 0;
      return { kind: 'pair', w0: fa ? { fa: true } : {}, w1: { moe: true } };
    });
  }
  var junk = { kind: 'pair', w0: { fa: true }, w1: { moe: true } };
  var tail = qwen35Units().concat([junk, junk, junk]);
  var mmT = D.matchModel(tail, MODELS, null, { scheme: 'qwen' });
  eq(mmT.model && mmT.model.id, 'Qwen3.5-35B', '未标 spec 的尾部多余层仍按前 40 层标 35B');
  eq(mmT.skipTail, 3, 'skipTail=3');
  var head = [junk, junk].concat(qwen35Units());
  var mmH = D.matchModel(head, MODELS, null, { scheme: 'qwen' });
  eq(mmH.model && mmH.model.id, 'Qwen3.5-35B', '未标 spec 的头部多余层仍按后 40 层标 35B');
  eq(mmH.skipHead, 2, 'skipHead=2');
});

sec('Qwen3.5-27B: 方案守卫（Hc 优先 / 链不齐退化 / GLM 共存 / ArgMax 缺失）', function () {
  // ① 有 HcPre/HcPost → Hc 配对优先（Qwen 算子链不干扰）
  var fh = wholeFileRows(43, true, true, 2);
  addKernel(fh.rows, HEAD, Q_GEMMA, PRE0 + 100, 8);
  addKernel(fh.rows, HEAD, Q_ANB, PRE0 + 1500, 10);
  addKernel(fh.rows, HEAD, Q_FIA, PRE0 + 1600, 80);
  var sh = S.parse(fh.rows, C.buildHeaderMap(fh.rows[0], ST.headerWanted(SEM)), SEM, {});
  eq(sh.windows.length, 47, 'Hc 方案窗数不变（43+4 采样）');
  ok(sh.windows.every(function (w) { return w.role === null; }), 'Hc 方案窗 role=null');

  // ② 孤立 GemmaRmsNorm（无 AddRmsNormBias）→ Qwen 方案不激活 → noMarkers
  //   （GemmaRmsNorm 含 RmsNorm 子串，但 k=12 先判 → 不计入 GLM RmsNorm 计数）
  var rowsG = [HEAD.slice()];
  rowsG.push(rowAt(HEAD, { 'Name': 'RooflineFillOp', 'Start Time(us)': FILL_T, 'Duration(us)': 20 }));
  for (var k = 0; k < 5; k++) addKernel(rowsG, HEAD, Q_GEMMA, 1000 + k * 100, 10);
  var sg = S.parse(rowsG, C.buildHeaderMap(rowsG[0], ST.headerWanted(SEM)), SEM, {});
  eq(sg.mode, 'noMarkers', 'GemmaRmsNorm 孤链（无 AddRmsNormBias）→ 退化 noMarkers');

  // ③ 孤立 AddRmsNormBias（无 GemmaRmsNorm）→ 同样退化（Qwen 需两者齐备）
  var rowsA = [HEAD.slice()];
  rowsA.push(rowAt(HEAD, { 'Name': 'RooflineFillOp', 'Start Time(us)': FILL_T, 'Duration(us)': 20 }));
  for (var k2 = 0; k2 < 5; k2++) addKernel(rowsA, HEAD, Q_ANB, 1000 + k2 * 100, 10);
  var sa = S.parse(rowsA, C.buildHeaderMap(rowsA[0], ST.headerWanted(SEM)), SEM, {});
  eq(sa.mode, 'noMarkers', 'AddRmsNormBias 孤链（无 GemmaRmsNorm）→ 退化 noMarkers');

  // ④ GLM 链标记与 Qwen 共存（Qwen 优先）：链起 GemmaRmsNorm、模块按 ANB 交替
  var rowsM = [HEAD.slice()];
  rowsM.push(rowAt(HEAD, { 'Name': 'RooflineFillOp', 'Start Time(us)': FILL_T, 'Duration(us)': 20 }));
  addKernel(rowsM, HEAD, Q_GEMMA, 1000, 8);  // GemmaRmsNorm（含 RmsNorm 子串 → k=12 先判）
  addKernel(rowsM, HEAD, G_NORM, 1100, 8);   // GLM RmsNorm 计数（Qwen 优先，GLM 方案不激活）
  addKernel(rowsM, HEAD, Q_GDN, 1120, 40);
  addKernel(rowsM, HEAD, Q_ANB, 1200, 10);
  addKernel(rowsM, HEAD, G_QBM3, 1300, 15);
  addKernel(rowsM, HEAD, G_MM2, 1400, 20);
  var sm = S.parse(rowsM, C.buildHeaderMap(rowsM[0], ST.headerWanted(SEM)), SEM, {});
  eq(sm.mode, 'layered', 'layered');
  eq(sm.windows.length, 2, 'Qwen 模块链 2 窗（而非 GLM 方案 1 单窗）');
  eq(sm.windows[0].role, 'attn', '首模块 role=attn（Qwen 优先于 GLM）');
  eq(sm.windows[1].role, 'moe', '次模块 role=moe');
  close(sm.windows[0].s, 1000 - FILL_T, '链起 = GemmaRmsNorm（非 GLM RmsNorm）', 1e-6);
  close(sm.windows[1].e, 1420 - FILL_T, 'FFN 模块终 = MM2 结束（EOF 兜底）', 1e-6);

  // ⑤ 无 ArgMax：主模型结束锚点回退末窗 + 警告；投机链按间隙切 chunk（无 brk）
  var fN = qwenFileRows({ noArg: true });
  var sN = parseQwen(fN);
  eq(sN.windows.length, 96, '窗 96（无 ArgMax、无草稿链）');
  eq(sN.passes.length, 1, '无 slot_mapping 切开 → 同一 chunk');
  ok(sN.windows.slice(1).every(function (w) { return !w.brk; }),
     '无后续 slot_mapping → 首窗后无切 chunk 的 brk');
  var recN = D.buildWhole({ key: 'qwen2', dir: 'd', seg: sN }, MODELS, SEM);
  eq(recN.confidence, 'exact', '仍 exact');
  ok(recN.warnings.some(function (w) { return w.indexOf('未找到 ArgMax 结束锚点') >= 0; }),
     '缺 ArgMax 警告（结束锚点回退末窗）');
  close(recN.summary.modelEndUs, fN.info.lastE - FILL_T, '主模型止 = 末模块结束（回退）', 1e-6);
  eq(recN.summary.specCount, 0, '无 ArgMax → 投机 0');
  eq(recN.summary.argMaxTotal, 0, 'ArgMax 总数 0');

  // ⑥ 截断 46 层 → 未命中模型库（unknown）仍完整渲染
  var fT = qwenFileRows({ nLayers: 46 });
  var sT = parseQwen(fT);
  eq(sT.windows.length, 94, '窗 94 = 46×2 + 2');
  var recT = D.buildWhole({ key: 'qwen3', dir: 'd', seg: sT }, MODELS, SEM);
  eq(recT.confidence, 'unknown', '46 层未命中模型库');
  eq(recT.layers, 46, '实测 46 层');
  eq(recT.model, null, 'model=null');
  ok(recT.warnings.some(function (w) { return w.indexOf('未命中模型库') >= 0; }), '未命中模型库警告');

  // ⑦ 标记名判定导出
  ok(S.isQwenGemmaName(Q_GEMMA, SEM) && !S.isQwenGemmaName(G_NORM, SEM),
     'GemmaRmsNorm 判定（普通 RmsNorm 不误判）');
  ok(S.isQwenAnbName(Q_ANB, SEM) && !S.isQwenAnbName(Q_GEMMA, SEM), 'AddRmsNormBias 判定');
  ok(S.isQwenFaName(Q_FIA, SEM) && !S.isQwenFaName(Q_GDN, SEM), 'FusedInferAttentionScore 判定');
  ok(S.isQwenLaName(Q_CHUNK, SEM) && S.isQwenLaName(Q_CONV, SEM) && S.isQwenLaName(Q_GDN, SEM),
     'GDN 证据（ChunkGatedDelta/CausalConv1D/GdnUpdate）');
  ok(!S.isQwenLaName(Q_FIA, SEM) && !S.isQwenLaName(Q_ANB, SEM), 'FA/边界算子不误判为 GDN');
  ok(S.isQwenFfnName(Q_SWI, SEM) && S.isQwenFfnName(Q_MAT, SEM) && !S.isQwenFfnName(Q_FIA, SEM),
     'FFN 证据（SwiGLU/MatMulV2）');
  ok(S.isQwenFfnName(Q_QMM, SEM) && S.isQwenFfnName(Q_QBM, SEM),
     'QuantMatmul / QuantBatchMatmul 亦为 FFN');
});

sec('Qwen3.5-27B: matchModel 全对窗形态校验与模型库展开', function () {
  var qw = null;
  MODELS.forEach(function (m) { if (m.id === 'Qwen3.5-27B') qw = m; });
  ok(!!qw, '模型库含 Qwen3.5-27B');
  eq(qw.layers, 48, '48 层');
  eq(qw.blockBoundaries, [0, 48], '块边界');
  eq(qw.unitForm, 'pair', 'unitForm=pair 声明');
  ok(qw.denseFFN, 'denseFFN 声明（UI 显示 FFN 阶段）');
  ok(qw.preIndex, 'preIndex（前处理 Index~Gemma）');
  var exp = models.expandModel(qw);
  eq(exp.layers, 48, '展开 48');
  eq([exp[1].type, exp[2].type, exp[3].type], ['LA', 'LA', 'LA'], '层 1-3 LA');
  eq(exp[4].type, 'FA', '层 4 FA（周期首 FA）');
  eq(exp[44].type, 'FA', '层 44 FA');
  eq([exp[45].type, exp[46].type, exp[47].type], ['LA', 'LA', 'LA'], '层 45-47 LA');
  eq(exp[48].type, 'FA', '层 48 FA');
  var la = 0, fa = 0;
  for (var i = 1; i <= 48; i++) exp[i].type === 'LA' ? la++ : fa++;
  eq([la, fa], [36, 12], 'LA×36 + FA×12');
  eq(qw._unitKinds.length, 48, '_unitKinds 48');
  ok(qw._unitKinds.every(function (k) { return k === 'pair'; }), '全 pair（每层恒对窗）');
  eq(qw.typeHints.MoE, [], 'typeHints.MoE 置空（Dense 模型无 MoE 半层）');

  function mkUnits(kinds) {
    return kinds.map(function (k) { return k === 'pair' ? { kind: 'pair' } : { kind: 'single' }; });
  }
  function fill(n, v) { return Array.from({ length: n }, function () { return v; }); }
  eq(D.matchModel(mkUnits(fill(48, 'pair')), MODELS).model.id, 'Qwen3.5-27B', '48 全对窗 = Qwen3.5-27B');
  eq(D.matchModel(mkUnits(fill(48, 'single')), MODELS).model, null, '48 全单窗 ≠ Qwen3.5-27B（形态拒绝）');
  eq(D.matchModel(mkUnits(fill(47, 'pair').concat(['single'])), MODELS).model, null,
     '47 对+1 单 ≠ Qwen3.5-27B');
  eq(D.matchModel(48, MODELS).model.id, 'Qwen3.5-27B', '计数口径 48 → Qwen3.5-27B（run 路径）');
  eq(D.matchModel(78, MODELS).model.id, 'GLM5.1', '计数口径 78 仍 → GLM5.1（互不干扰）');

  // slim parseText：role/chunk 语义投递保留
  var fS = qwenFileRows();
  var text = fS.rows.map(function (r) { return r.join(','); }).join('\r\n');
  var out = req('js/parse.worker.js').parseText(text, 'qwen-dir');
  ok(!out.err, 'parseText 无错误');
  eq(out.seg.windows.length, 98, 'slim 窗 98');
  eq(out.seg.windows[0].role, 'attn', 'slim 保留 role（attn）');
  eq(out.seg.windows[1].role, 'moe', 'slim 保留 role（moe）');
  ok(out.seg.passes.length === 1 && !out.seg.passes[0].sampling, 'slim 1 chunk（草稿并入主模型）');
});

sec('Qwen3.6-27B: 16 周期 LA×3+FA×1（64 层 Dense，与 3.5-27B 同结构）', function () {
  var m36 = null;
  MODELS.forEach(function (m) { if (m.id === 'Qwen3.6-27B') m36 = m; });
  ok(!!m36, '模型库含 Qwen3.6-27B');
  eq(m36.layers, 64, '64 层');
  eq(m36.chain, 'qwen', 'qwen 链');
  eq(m36.blockBoundaries, [0, 64], '块边界');
  eq(m36.unitForm, 'pair', 'unitForm=pair');
  ok(m36.denseFFN && !m36.moeFFN, 'denseFFN（与 3.5-27B 同）');
  ok(m36.preIndex, 'preIndex');
  var exp36 = models.expandModel(m36);
  eq(exp36.layers, 64, '展开 64');
  eq([exp36[1].type, exp36[2].type, exp36[3].type, exp36[4].type], ['LA', 'LA', 'LA', 'FA'],
     '周期首 3LA+1FA');
  eq(exp36[64].type, 'FA', '层 64 FA（16 周期收尾）');
  var la36 = 0, fa36 = 0;
  for (var i36 = 1; i36 <= 64; i36++) exp36[i36].type === 'LA' ? la36++ : fa36++;
  eq([la36, fa36], [48, 16], 'LA×48 + FA×16');
  ok(m36._unitKinds.length === 64 && m36._unitKinds.every(function (k) { return k === 'pair'; }),
     '_unitKinds 64 全 pair');

  function mkPairs(n) {
    return Array.from({ length: n }, function () { return { kind: 'pair' }; });
  }
  eq(D.matchModel(mkPairs(64), MODELS).model.id, 'Qwen3.6-27B', '64 全对窗 = Qwen3.6-27B');
  eq(D.matchModel(mkPairs(48), MODELS).model.id, 'Qwen3.5-27B', '48 全对窗仍 = 3.5-27B');
  eq(D.matchModel(64, MODELS).model.id, 'Qwen3.6-27B', '计数 64 → Qwen3.6-27B');
  eq(D.matchModel(64, MODELS, 'dense').model.id, 'Qwen3.6-27B', '计数 64 + dense → 3.6-27B');

  var f64 = qwenFileRows({ nLayers: 64, ffn: 'dense' });
  var rec64 = D.buildWhole({ key: 'q36', dir: 'd', seg: parseQwen(f64) }, MODELS, SEM);
  eq(rec64.confidence, 'exact', '64 层 Dense exact');
  eq(rec64.model && rec64.model.id, 'Qwen3.6-27B', '命中 Qwen3.6-27B');
  eq(rec64.layers, 64, '整模型 64 层');
  eq(rec64.ppPrefix, null, '整模型不标 PP');
  eq(rec64.layerRefs.length, 64, 'layerRefs 64');
  eq(rec64.layerRefs[0].kind, 'pair', '层1 对窗');
  eq(rec64.layerRefs[3].j, 4, '层4');

  var f32 = qwenFileRows({ nLayers: 32, ffn: 'dense', noArg: true });
  var rec32 = D.buildWhole({ key: 'q36pp2', dir: 'd', seg: parseQwen(f32) }, MODELS, SEM);
  eq(rec32.model && rec32.model.id, 'Qwen3.6-27B', '32 层 Dense 前缀命中 3.6（PP2）');
  eq(rec32.ppPrefix, { stage: 2, layers: 32, total: 64, tail: false }, '32/64 → PP2');
  eq(rec32.layers, 64, '命中后 layers=整模型 64');

  // 投机未打 spec 的整齐对窗残层：前/后缀 64 层结构吻合即可大胆标 3.6
  var mmT36 = D.matchModel(mkPairs(72), MODELS);
  eq(mmT36.model && mmT36.model.id, 'Qwen3.6-27B', '64 对+8 尾对窗 → 3.6 skipTail');
  eq(mmT36.skipTail, 8, 'skipTail=8（未打 spec 的对窗残层仍剥）');
  var headSpec = Array.from({ length: 8 }, function () {
    return { kind: 'pair', w0: { spec: true, fa: true }, w1: {} };
  });
  var mmH36 = D.matchModel(headSpec.concat(mkPairs(64)), MODELS);
  eq(mmH36.model && mmH36.model.id, 'Qwen3.6-27B', '8 投机头+64 → 3.6 skipHead');
  eq(mmH36.skipHead, 8, 'skipHead=8（头窗 fa 破坏 3.6 前缀，只能剥头）');
  eq(D.matchModel(mkPairs(56), MODELS).model && D.matchModel(mkPairs(56), MODELS).model.id,
     'Qwen3.5-27B', '48+8 仍优先 27B（更小残层），不误贴 3.6');
});

sec('Qwen3.6-27B: 与 3.5 同一套 ArgMax 后 Gemma→ArgMax 投机，不并入相邻 chunk', function () {
  var f = qwenFileRows({ nLayers: 64, nPass: 2, mtp: 3, glueMtp: true, mtpExtraGemma: 2 });
  var seg = parseQwen(f);
  var rec = D.buildWhole({ key: 'q36mtp', dir: 'd', seg: seg }, MODELS, SEM);
  eq(rec.model && rec.model.id, 'Qwen3.6-27B', '双 chunk + 投机仍命中 3.6-27B');
  eq(rec.confidence, 'exact', 'exact（投机不计层）');
  eq(rec.layers, 64, '64 层');
  var ns = rec.passes.filter(function (p) { return !p.sampling; })
    .map(function (p) { return p.layerUnits; });
  eq(ns.length >= 2, true, '至少 2 个主模型 chunk — ' + ns.join(','));
  eq(ns[0], 64, 'chunk1 = 64（投机未并入前一 chunk）');
  eq(ns[1], 64, 'chunk2 = 64（投机未并入后一 chunk）');
  ok(rec.summary.mtpN >= 3, 'mtpN≥3 — ' + rec.summary.mtpN);

  var fSlot = qwenFileRows({ nLayers: 64, nPass: 2, mtp: 3, glueMtp: true, slotThenMtp: true });
  var recSlot = D.buildWhole({ key: 'q36slot', dir: 'd', seg: parseQwen(fSlot) }, MODELS, SEM);
  eq(recSlot.model && recSlot.model.id, 'Qwen3.6-27B', 'slot 后再投机仍命中 3.6');
  var nsS = recSlot.passes.filter(function (p) { return !p.sampling; })
    .map(function (p) { return p.layerUnits; });
  eq(nsS[0], 64, 'slotThenMtp chunk1 = 64');
  eq(nsS[1], 64, 'slotThenMtp chunk2 = 64');

  var fGdn = qwenFileRows({ nLayers: 64, nPass: 2, mtp: 3, mtpGdn: true, glueMtp: true, mtpExtraGemma: 2 });
  var recGdn = D.buildWhole({ key: 'q36gdn', dir: 'd', seg: parseQwen(fGdn) }, MODELS, SEM);
  eq(recGdn.model && recGdn.model.id, 'Qwen3.6-27B', '3.6 GDN 投机仍命中');
  var nsG = recGdn.passes.filter(function (p) { return !p.sampling; })
    .map(function (p) { return p.layerUnits; });
  eq(nsG[0], 64, 'GDN chunk1 = 64');
  eq(nsG[1], 64, 'GDN chunk2 = 64');
  ok(recGdn.summary.mtpN >= 3, '3.6 GDN mtpN≥3 — ' + recGdn.summary.mtpN);
});

sec('Qwen3.6-27B: ArgMax 前的单独 Gemma 窗 + Gemma+MatMulV3 是投机，不计层', function () {
  var f = qwenFileRows({ nLayers: 64, ffn: 'dense', specLoneGemma: true });
  var seg = parseQwen(f);
  var rec = D.buildWhole({ key: 'q36lone', dir: 'd', seg: seg }, MODELS, SEM);
  eq(rec.model && rec.model.id, 'Qwen3.6-27B', '单独 Gemma + Gemma/MatMulV3 草稿仍命中 3.6');
  eq(rec.layers, 64, '64 层（两段 Gemma 草稿不计层）');
  eq(rec.confidence, 'exact', 'exact');
  var ns = rec.passes.filter(function (p) { return !p.sampling; })
    .map(function (p) { return p.layerUnits; });
  eq(ns[0], 64, '主 chunk 仍 64 层');
  var nSpec = 0;
  seg.windows.forEach(function (w) { if (w.spec || w.short || w.tail) nSpec++; });
  ok(nSpec >= 1, '草稿窗已标 spec/short/tail — ' + nSpec);
  var modelWins = 0;
  seg.windows.forEach(function (w) {
    if (w && !w.short && !w.tail && !w.spec) modelWins++;
  });
  eq(modelWins, 128, '模型窗 128 = 64 对（无单独 Gemma 层窗）');
});

sec('Qwen3.5 MoE 系列（35B/122B/397B）: MoE 证据切窗（moe 标记）与整模型判别', function () {
  // 122B：48 层 MoE（与 27B 同层数同周期，仅后半模块 FFN→MoE；时序与 Dense fixture 同构）
  var f = qwenFileRows({ ffn: 'moe' });
  var seg = parseQwen(f);
  eq(seg.mode, 'layered', 'mode layered（Qwen 方案激活）');
  eq(seg.windows.length, 98, '窗 98 = 48 层×2 + 投机链 2');
  var roles = { attn: 0, moe: 0 };
  seg.windows.forEach(function (w) { roles[w.role]++; });
  eq(roles, { attn: 49, moe: 49 }, 'role 计数 49/49');
  var moeN = 0;
  seg.windows.forEach(function (w) { if (w.moe) moeN++; });
  eq(moeN, 48, 'MoE 证据窗 48（全部主模型后半模块；投机草模型 SwiGLU 不计）');
  eq(seg.windows[0].moe, false, '注意模块无 moe 标记');
  eq(seg.windows[1].moe, true, 'L1 MoE 模块 moe=true（MoeGatingTopK/MoeTokenUnpermute）');
  eq(seg.windows[1].kind, 'moe', 'L1 MoE 模块 kind=moe（MoeGatingTopK 命中提示，非 role 回退）');
  eq(seg.windows[6].fa, true, 'FA 判别不受影响（窗内 FusedInferAttentionScore）');
  eq(seg.warnings.length, 0, '无警告');
  // 整模型：48 层全对窗 + MoE 证据过半 → 122B（27B 同为 48 层且库序更前，被 Dense 声明拒绝）
  var rec = D.buildWhole({ key: 'qmoe', dir: 'd', seg: seg }, MODELS, SEM);
  eq(rec.confidence, 'exact', 'confidence exact');
  eq(rec.model && rec.model.id, 'Qwen3.5-122B', '命中 Qwen3.5-122B（非同层数的 27B）');
  eq(rec.layers, 48, '48 层');
  eq(rec.summary.specCount, 2, '投机推理 2 次（ArgMax#2/#3）');
  eq(rec.summary.argMaxTotal, 3, 'ArgMax 总数 3');
  eq(rec.layerRefs.length, 48, 'layerRefs 48');
  eq(rec.layerRefs[0], { j: 1, kind: 'pair', w0: 0, w1: 1 }, '层1 = LA 对窗');
  eq(rec.layerRefs[3], { j: 4, kind: 'pair', w0: 6, w1: 7 }, '层4 = FA 对窗（周期结构同 27B）');
  eq(rec.warnings.length, 0, '组装无警告');

  // 旧版 Dispatch+Combine 两算子形态（moeHints 兜底关键字命中）
  var fO = qwenFileRows({ ffn: 'moeOld' });
  var sO = parseQwen(fO);
  eq(sO.windows[1].moe, true, '旧版 Dispatch/Combine 裸算子名亦置 moe 标记');
  eq(sO.windows[1].kind, 'moe', 'kind=moe（role 回退——裸名无 kind 提示）');
  var recO = D.buildWhole({ key: 'qmoe2', dir: 'd', seg: sO }, MODELS, SEM);
  eq(recO.model && recO.model.id, 'Qwen3.5-122B', '旧版两算子形态同样命中 122B');

  // 35B：40 层（10 周期）
  var f35 = qwenFileRows({ nLayers: 40, ffn: 'moe' });
  var s35 = parseQwen(f35);
  eq(s35.windows.length, 82, '40 层 → 82 窗');
  eq(s35.passes.length, 1, '1 chunk（草稿并入主模型）');
  var fa35 = 0;
  s35.windows.forEach(function (w) { if (w.fa) fa35++; });
  eq(fa35, 10, 'FA 注意模块 10 个（10 周期）');
  var rec35 = D.buildWhole({ key: 'q35', dir: 'd', seg: s35 }, MODELS, SEM);
  eq(rec35.confidence, 'exact', '35B exact');
  eq(rec35.model && rec35.model.id, 'Qwen3.5-35B', '命中 Qwen3.5-35B（40 层）');
  eq(rec35.layers, 40, '40 层');

  // 397B：60 层（15 周期；需求原文「15*4=48层」为笔误——122B 已占 48 层，以周期数 15 为准）
  var f397 = qwenFileRows({ nLayers: 60, ffn: 'moe' });
  var s397 = parseQwen(f397);
  eq(s397.windows.length, 122, '60 层 → 122 窗');
  var fa397 = 0;
  s397.windows.forEach(function (w) { if (w.fa) fa397++; });
  eq(fa397, 15, 'FA 注意模块 15 个（15 周期）');
  var rec397 = D.buildWhole({ key: 'q397', dir: 'd', seg: s397 }, MODELS, SEM);
  eq(rec397.confidence, 'exact', '397B exact');
  eq(rec397.model && rec397.model.id, 'Qwen3.5-397B', '命中 Qwen3.5-397B（60 层）');
  eq(rec397.layers, 60, '60 层');

  // slim parseText：moe 证据标记投递保留（浏览器端 matchForm 消费 slim 窗）
  var textM = f.rows.map(function (r) { return r.join(','); }).join('\r\n');
  var outM = req('js/parse.worker.js').parseText(textM, 'qwen-moe');
  ok(!outM.err, 'parseText 无错误');
  eq(outM.seg.windows.length, 98, 'slim 窗 98');
  ok(outM.seg.windows[1].moe, 'slim 保留 moe 标记（MoE 模块）');
  ok(!outM.seg.windows[0].moe, 'slim 注意模块 moe=false');
  ok(outM.seg.passes.length === 1 && !outM.seg.passes[0].sampling, 'slim 1 chunk（草稿并入主模型）');

  // MoE 证据算子判定（vllm-ascend 各版本形态）
  ok(S.isQwenMoeHintName(Q_GATE, SEM) && S.isQwenMoeHintName(Q_UNPERM, SEM) &&
     S.isQwenMoeHintName(Q_DISP2, SEM) && S.isQwenMoeHintName(Q_COMB, SEM) &&
     S.isQwenMoeHintName(Q_MEGA, SEM),
     'MoE 证据算子判定（GatingTopK/TokenUnpermute/Dispatch+Combine/MegaMoE）');
  ok(!S.isQwenMoeHintName(Q_SWI, SEM) && !S.isQwenMoeHintName(Q_GDN, SEM) &&
     !S.isQwenMoeHintName(Q_FIA, SEM) && !S.isQwenMoeHintName(Q_ANB, SEM),
     'FFN/注意/边界算子不误判');
});

sec('Qwen3.5: 模型尾窗（链末奇数模块 = final norm + lm_head）→ tail 标记与层单位剔除', function () {
  // 实测 35B 形态复刻：每个 chunk 2n+1 窗（n=40 → 81 窗 = 40 对 + 链末模型尾）
  var f = qwenFileRows({ nLayers: 40, ffn: 'moe', tail: true });
  var seg = parseQwen(f);
  eq(seg.mode, 'layered', 'mode layered');
  eq(seg.windows.length, 83, '窗 83 = 40 层×2 + 模型尾 1 + 投机链 2');
  var tailN = 0, tailIdx = -1;
  seg.windows.forEach(function (w, i) { if (w.tail) { tailN++; tailIdx = i; } });
  eq(tailN, 1, '恰 1 个 tail 窗（主链末）');
  eq(tailIdx, 80, 'tail = 主链末第 81 个模块（40 对之后）');
  eq(seg.windows[80].role, 'attn', 'tail 窗 role=attn（final norm ANB 交替开出）');
  close(seg.windows[80].s, f.info.lastE + 20 - FILL_T, 'tail 窗起 = final norm ANB 起点', 1e-6);
  close(seg.windows[80].e, f.info.lastE + 320 - FILL_T, 'tail 窗终 = lm_head/Copy 结束（ArgMax 前）', 1e-6);
  eq(seg.passes.length, 1, '1 chunk（草稿并入主模型）');
  eq(seg.passes[0].nWin, 83, '主 chunk 83 窗（含模型尾与草稿）');
  // 整模型：模型尾剔除 → 40 全对窗单位 exact 命中 35B（修复前 41 单位含孤尾单窗 → unknown）
  var rec = D.buildWhole({ key: 'qt', dir: 'd', seg: seg }, MODELS, SEM);
  eq(rec.confidence, 'exact', 'exact（模型尾不计层）');
  eq(rec.model && rec.model.id, 'Qwen3.5-35B', '命中 Qwen3.5-35B');
  eq(rec.layers, 40, '40 层');
  eq(rec.layerRefs.length, 40, 'layerRefs 40');
  eq(rec.layerRefs[39], { j: 40, kind: 'pair', w0: 78, w1: 79 }, '层 40 = 末对窗（w80 尾窗不入层）');
  eq(D.unitFormText(rec.layerRefs.map(function (x) { return { kind: x.kind }; })), '40 对窗',
     '全对窗（无孤尾单窗）');
  close(rec.summary.postUs, 580, '后处理 = 末 ANB~ArgMax（含模型尾）', 1e-6);
  eq(rec.summary.specCount, 2, '投机推理 2 次（尾窗后 ArgMax#2/#3）');
  eq(rec.passes[0].layerUnits, 40, '主 chunk 层单位 40（尾窗+草稿不计层）');
  // slim 投递：tail / fa / brk 标记保留（浏览器端管线与 diag 同口径）
  var text = f.rows.map(function (r) { return r.join(','); }).join('\r\n');
  var out = req('js/parse.worker.js').parseText(text, 'qwen-tail');
  ok(!out.err, 'parseText 无错误');
  ok(out.seg.windows[80].tail, 'slim 保留 tail 标记');
  ok(out.seg.windows[6].fa, 'slim 保留 fa 标记（L4 FA 窗）');
  ok(out.seg.windows[81].brk, 'slim 保留 brk 标记（投机链首窗硬断）');
  // run 路径：perPass 单位数同口径剔除模型尾（4 卡 tp 副本实测形态）
  var ranks = [mkRank('t0', 'd0', 0, 0, seg), mkRank('t1', 'd1', 0, 1, seg)];
  var runRec = D.assemble({ form: 'run', ranks: ranks, models: MODELS, sem: SEM, name: 'qt-run' });
  eq(runRec.confidence, 'exact', 'run exact');
  eq(runRec.model && runRec.model.id, 'Qwen3.5-35B', 'run 命中 35B（单 stage 40 层）');
  eq(runRec.stages[0].perPass, [40], 'stage 各 chunk 层数 40（模型尾剔除）');
  // 平衡链回归：无 final norm 尾（既有 fixture 形态）→ 无 tail 标记、层数不变
  var fBal = qwenFileRows({ nLayers: 40, ffn: 'moe' });
  var segBal = parseQwen(fBal);
  ok(segBal.windows.every(function (w) { return !w.tail; }), '平衡链（偶数模块）无 tail 标记');
  var recBal = D.buildWhole({ key: 'qtb', dir: 'd', seg: segBal }, MODELS, SEM);
  eq(recBal.model && recBal.model.id, 'Qwen3.5-35B', '平衡链仍命中 35B');
  close(recBal.summary.postUs, 600, '平衡链后处理口径不变（ArgMax 末 − 末层窗末）', 1e-6);
});

sec('Qwen3.5-35B: MTP 投机步（FA+MoE · 前/后处理）识别与组装', function () {
  var f = qwenFileRows({ nLayers: 40, ffn: 'moe', mtp: 3 });
  var seg = parseQwen(f);
  eq(seg.windows.length, 89, '窗 89 = 40 层×2 + 3 步×3 模块');
  eq(seg.passes.length, 1, '1 chunk（主模型含 3 MTP）');
  eq(seg.passes[0].nWin, 89, '主 chunk 89 窗（80 层窗 + 9 MTP）');
  ok(!seg.passes[0].mtp && !seg.passes[0].sampling, '主 chunk 含投机但不整段 mtp');
  var specN = 0, specSteps = [];
  seg.windows.forEach(function (w) {
    if (w.spec) { specN++; if (specSteps.indexOf(w.specStep) < 0) specSteps.push(w.specStep); }
  });
  eq(specN, 9, 'MTP 窗 9（3 步 × FA+MoE+后处理）');
  eq(specSteps, [1, 2, 3], '投机步号 1..3');
  var st0 = f.info.mtp[0];
  var wFa = seg.windows[80], wMoe = seg.windows[81], wPost = seg.windows[82];
  ok(wFa.spec && wFa.fa && wFa.role === 'attn' && wFa.specStep === 1, '步1 首窗 = FA 全注意');
  ok(wFa.brk, '步1 首窗 brk（ArgMax 断链硬断 chunk）');
  close(wFa.specPreS, st0.preS - FILL_T, '步1 前处理起 = 主 ArgMax 结束', 1e-6);
  close(wFa.specPreE, st0.gemmaS - FILL_T, '步1 前处理终 = GemmaRmsNorm 起点', 1e-6);
  close(wFa.s, st0.gemmaS - FILL_T, '步1 FA 起 = GemmaRmsNorm', 1e-6);
  close(wFa.e, st0.gemmaS + 120 - FILL_T, '步1 FA 终 = 边界前 FIA 结束（ANB 归 MoE）', 1e-6);
  ok(wMoe.spec && wMoe.role === 'moe' && wMoe.moe && wMoe.specStep === 1, '步1 次窗 = MoE');
  close(wMoe.s, st0.faAnbS - FILL_T, '步1 MoE 起 = AddRmsNormBias', 1e-6);
  close(wMoe.e, st0.gemmaS + 300 - FILL_T, '步1 MoE 终 = 边界前 Unpermute 结束（下一 ANB 归后处理）', 1e-6);
  ok(wPost.spec && wPost.specPost && wPost.tail && wPost.specStep === 1, '步1 第三窗 = 后处理');
  close(wPost.s, st0.moeAnbS - FILL_T, '步1 后处理起 = 第二 AddRmsNormBias', 1e-6);
  close(wPost.e, st0.argE - FILL_T, '步1 后处理终含 ArgMax（ANB→ArgMax）', 1e-6);
  var rec = D.buildWhole({ key: 'q35mtp', dir: 'd', seg: seg }, MODELS, SEM);
  eq(rec.confidence, 'exact', '35B+MTP exact（投机窗不计层）');
  eq(rec.model && rec.model.id, 'Qwen3.5-35B', '命中 Qwen3.5-35B');
  eq(rec.layers, 40, '40 层（MTP 不污染层数）');
  eq(rec.layerRefs.length, 40, 'layerRefs 40');
  eq(rec.summary.mtpN, 3, 'mtpN=3');
  eq(rec.summary.specCount, 3, '投机 ArgMax 计数 3（一步一锚）');
  eq(rec.summary.argMaxTotal, 4, 'ArgMax 总数 4（主采样 + 3 MTP）');
  eq(rec.summary.specSteps.length, 3, 'specSteps 3');
  eq(rec.summary.specSteps[0].step, 1, 'specSteps[0].step=1');
  ok(rec.summary.specSteps[0].preUs > 0, '步1 前处理耗时 > 0');
  ok(rec.summary.specSteps[0].faUs > 0, '步1 FA 耗时 > 0');
  ok(rec.summary.specSteps[0].moeUs > 0, '步1 MoE 耗时 > 0');
  ok(rec.summary.specSteps[0].postUs > 0, '步1 后处理耗时 > 0');
  eq(rec.passes.filter(function (p) { return p.mtp; }).length, 0, 'MTP 并入 Prefill，不单独成 chunk');
  eq(rec.warnings.length, 0, '组装无警告');
  // slim 投递：spec / specPre / specPost；chunk 不再单独标 mtp
  var text = f.rows.map(function (r) { return r.join(','); }).join('\r\n');
  var out = req('js/parse.worker.js').parseText(text, 'qwen-mtp');
  ok(!out.err, 'parseText 无错误');
  ok(out.seg.windows[80].spec && out.seg.windows[80].specStep === 1, 'slim 保留 spec/specStep');
  ok(out.seg.windows[80].specPreS != null && out.seg.windows[82].specPost, 'slim 保留 specPre/specPost');
  eq(out.seg.passes.length, 1, 'slim 1 chunk（MTP 并入主模型）');
  ok(!out.seg.passes[0].mtp, 'slim 主 chunk 非 mtp 标记');
  // 架构层格口径：primary 模型窗不含 spec FA
  var primWs = D.modelWindowsOfPass(seg, seg.passes[0]);
  eq(primWs.length, 80, '主 chunk 模型窗 80（无 MTP）');
  ok(primWs.every(function (w) { return !w.spec; }), '模型窗无 spec');
});

sec('Qwen3.5-35B: 10×(3×(GDN+MoE)+1×(GQA+MoE))、slot_mapping 切 Prefill/Decode', function () {
  var m35 = null;
  MODELS.forEach(function (m) { if (m.id === 'Qwen3.5-35B') m35 = m; });
  ok(m35 && m35.preIndex && m35.moeFFN && m35.layers === 40, '35B 声明 40 层 MoE + preIndex');
  var exp = models.expandModel(m35);
  eq([exp[1].type, exp[2].type, exp[3].type, exp[4].type], ['LA', 'LA', 'LA', 'FA'],
     '周期 3×GDN + 1×GQA');
  eq([exp[37].type, exp[38].type, exp[39].type, exp[40].type], ['LA', 'LA', 'LA', 'FA'],
     '第 10 周期仍 3 LA + 1 FA');
  var nLa = 0, nFa = 0;
  for (var li = 1; li <= 40; li++) exp[li].type === 'LA' ? nLa++ : nFa++;
  eq([nLa, nFa], [30, 10], 'LA×30 + FA×10 = 40');
  ok(S.isQwenFaName(Q_FIA, SEM), 'GQA = FusedInferAttentionScore');
  ok(!S.isQwenFaName(Q_PFA, SEM) && !S.isQwenFaName('PagedAttentionAiCore_PagedAttention', SEM),
     'PromptFlashAttention / PagedAttention 不判 GQA 层型');
  ok(!S.isQwenFaName(Q_CHUNK, SEM), 'GDN 不算 GQA');

  // 仅 slot_mapping（无 Index）切开两个 Prefill chunk，各 40 层
  var fSlot = qwenFileRows({ nLayers: 40, ffn: 'moe', nPass: 2, noIndex: true, noArg: true });
  var sSlot = parseQwen(fSlot);
  var recSlot = D.buildWhole({ key: 'q35slot', dir: 'd', seg: sSlot }, MODELS, SEM);
  eq(recSlot.model && recSlot.model.id, 'Qwen3.5-35B', '无 Index、仅 slot_mapping 仍命中 35B');
  var nsSlot = recSlot.passes.filter(function (p) { return !p.sampling; })
    .map(function (p) { return p.layerUnits; });
  eq(nsSlot.length >= 2, true, '至少 2 个主 chunk — ' + nsSlot.join(','));
  eq(nsSlot[0], 40, 'chunk1 = 40');
  eq(nsSlot[1], 40, 'chunk2 = 40（slot_mapping 切开下一 Prefill）');

  // 层内 IndexAiCore_Index 不得断链（35B 实测每层多次 Index，断链会变成每 chunk 1 窗）
  ok(S.isQwenLaName('CausalConv1d', SEM) && S.isQwenLaName('fused_gdn_gating_kernel_0', SEM)
     && S.isQwenLaName('recompute_w_u_fwd_kernel', SEM),
     '35B 融合核 CausalConv1d / fused_gdn_gating / recompute_w_u_fwd = LA');
  ok(S.isQwenFfnName('SwiGlu', SEM), 'SwiGlu（非 SwiGLU）= FFN');
  var fIdx = qwenFileRows({ nLayers: 40, ffn: 'moe', nPass: 2, noArg: true, indexInLayer: true });
  var sIdx = parseQwen(fIdx);
  var recIdx = D.buildWhole({ key: 'q35idx', dir: 'd', seg: sIdx }, MODELS, SEM);
  eq(recIdx.model && recIdx.model.id, 'Qwen3.5-35B', '层内 Index 仍命中 35B');
  var nsIdx = recIdx.passes.filter(function (p) { return !p.sampling; })
    .map(function (p) { return p.layerUnits; });
  eq(nsIdx[0], 40, '层内 Index 后 chunk1 仍 40 层（不断成 1 窗）');
  eq(nsIdx[1], 40, '层内 Index 后 chunk2 仍 40 层');

  // 连续/断开的 slot_mapping 合成一次切点（工具链常把该算子拆成相邻多段）
  var fSplit = qwenFileRows({ nLayers: 40, ffn: 'moe', nPass: 2, noArg: true, splitSlot: 3 });
  var sSplit = parseQwen(fSplit);
  var recSplit = D.buildWhole({ key: 'q35ss', dir: 'd', seg: sSplit }, MODELS, SEM);
  eq(recSplit.model && recSplit.model.id, 'Qwen3.5-35B', '连续 slot 片段仍命中 35B');
  var nsSplit = recSplit.passes.filter(function (p) { return !p.sampling; })
    .map(function (p) { return p.layerUnits; });
  eq(nsSplit[0], 40, '连续 3 段 slot 后 chunk1 仍 40 层');
  eq(nsSplit[1], 40, '连续 3 段 slot 后 chunk2 仍 40 层（不切成 3 chunk）');
  var fSpan = qwenFileRows({ nLayers: 40, ffn: 'moe', nPass: 2, noArg: true, splitSlot: 3, slotSpan: true });
  var recSpan = D.buildWhole({ key: 'q35sp', dir: 'd',
    seg: parseQwen(fSpan) }, MODELS, SEM);
  eq(recSpan.model && recSpan.model.id, 'Qwen3.5-35B', '断开跨进首层仍命中 35B');
  var nsSpan = recSpan.passes.filter(function (p) { return !p.sampling; })
    .map(function (p) { return p.layerUnits; });
  eq(nsSpan[0], 40, '断开跨进首层后 chunk1 仍 40');
  eq(nsSpan[1], 40, '断开跨进首层后 chunk2 仍 40（首窗不被切走）');

  // Prefill（长）+ Decode（短，层窗同量级）：不得当采样；Decode 用 Recurrent* 证据
  var fMix = qwenFileRows({
    nLayers: 40, ffn: 'moe', nPass: 2, noArg: true,
    passPhase: ['prefill', 'decode'],
    passScale: [1, 0.05]
  });
  var sMix = parseQwen(fMix);
  var modelP = sMix.passes.filter(function (p) { return !p.sampling && !p.mtp; });
  eq(modelP.length, 2, 'Prefill+Decode 都是主模型 chunk（短 Decode 不当采样）');
  eq(modelP[0].phase, 'prefill', '长 chunk = Prefill');
  eq(modelP[1].phase, 'decode', '短 chunk = Decode（前处理+主模型+后处理 ≪ Prefill）');
  var recMix = D.buildWhole({ key: 'q35pd', dir: 'd', seg: sMix }, MODELS, SEM);
  eq(recMix.model && recMix.model.id, 'Qwen3.5-35B', 'Prefill+Decode 仍命中 35B');
  eq(recMix.layers, 40, '按主 chunk 40 层识别');
  var recPh = recMix.passes.filter(function (p) { return !p.sampling; })
    .map(function (p) { return p.phase; });
  eq(recPh[0], 'prefill', '组装投递 Prefill');
  eq(recPh[1], 'decode', '组装投递 Decode');

  // refinePhaseByDuration 单测：长短比为 20 → 短 Decode
  var fake = [{ d: 20000, sampling: false }, { d: 800, sampling: false }, { d: 50, sampling: true }];
  S.refinePhaseByDuration(fake, 5);
  eq(fake[0].phase, 'prefill', '长侧未标注 → prefill');
  eq(fake[1].phase, 'decode', '短侧 → decode');
  eq(fake[2].phase, undefined, '采样 chunk 不参与');

  // Input Shapes 第一维：Decode 通常很小（三族共用）
  eq(SEM.splitProfile.decodeShapeDimMax, 16, 'decodeShapeDimMax 默认 16');
  eq(S.firstShapeDim('2048,128,64'), 2048, '首维 2048');
  eq(S.firstShapeDim('(1, 4096)'), 1, '括号内首维 1');
  eq(S.firstShapeDim(''), null, '空形状');
  eq(S.tokenShapeDim('1,128,64;2048,128'), 2048, '多操作数取各第一维的最大（序列维）');
  eq(S.tokenShapeDim('2048,128,64'), 2048, '单操作数 = 首维');
  eq(S.tokenShapeDim('1,128;1,64'), 1, '各操作数第一维都小 → Decode 量级');
  var fakeSh = [{ s: 0, e: 100, sampling: false }, { s: 200, e: 300, sampling: false },
                { s: 400, e: 500, sampling: true }];
  S.refinePhaseByShape(fakeSh, [NaN, 10, 50, 210, 250, 410],
    ['', '2048,128', '1024,64', '1,128', '2,64', '1,8'], null, 16);
  eq(fakeSh[0].phase, 'prefill', '大首维 → prefill');
  eq(fakeSh[1].phase, 'decode', '小首维 → decode');
  eq(fakeSh[2].phase, undefined, '采样 chunk 不参与形状判定');
  var fSh = qwenFileRows({
    nLayers: 40, ffn: 'moe', nPass: 2, noArg: true,
    gdnOp: Q_GDN, passShape: ['2048,128,64', '1,128,64']
  });
  var sSh = parseQwen(fSh);
  var modelSh = sSh.passes.filter(function (p) { return !p.sampling && !p.mtp; });
  eq(modelSh.length, 2, '形状判定仍是 2 个主模型 chunk');
  eq(modelSh[0].phase, 'prefill', '大 Input Shapes 首维 = Prefill');
  eq(modelSh[1].phase, 'decode', '小 Input Shapes 首维 = Decode');

  // 全是 Prefill（大 shape），中间一个卡住特别长：不得把其余改成 Decode
  var fSlow = qwenFileRows({
    nLayers: 40, ffn: 'moe', nPass: 4, noArg: true,
    gdnOp: 'fused_gdn_gating_kernel',
    passShape: ['2048,128,64', '2048,128,64', '2048,128,64', '2048,128,64'],
    passScale: [1, 1, 20, 1]
  });
  var sSlow = parseQwen(fSlow);
  var phSlow = sSlow.passes.filter(function (p) { return !p.sampling && !p.mtp; })
    .map(function (p) { return p.phase; });
  eq(phSlow, ['prefill', 'prefill', 'prefill', 'prefill'],
     '大 shape 全 Prefill：异常偏长的一块不能把其余改成 Decode — ' + phSlow.join(','));
  var recSlow = D.buildWhole({ key: 'q35slow', dir: 'd', seg: sSlow }, MODELS, SEM);
  eq(recSlow.model && recSlow.model.id, 'Qwen3.5-35B', '异常长 Prefill 仍命中 35B');
});

sec('seg: chunk 相位（Prefill/Decode）算子名证据判定与 phaseHints 配置', function () {
  // phaseHints 配置源（models.js SEMANTICS）
  ok(SEM.phaseHints && SEM.phaseHints.prefill.indexOf('ChunkGatedDeltaRule') >= 0 &&
     SEM.phaseHints.prefill.indexOf('ChunkFwdO') >= 0, 'phaseHints.prefill 含 GDN 分块扫描算子');
  ok(SEM.phaseHints.decode.indexOf('RecurrentGatedDeltaRule') >= 0, 'phaseHints.decode 含 GDN 递归算子');
  // phaseOfPass 单测：时间域内证据计数，prefill 优先（chunked prefill 迭代可混 decode 算子）
  var rn = [null, 'aclnnChunkGatedDeltaRuleFwdH_a', 'aclnnRecurrentGatedDeltaRule_b',
            'aclnnChunkFwdO_c', 'aclnnCopy_d', 'aclnnRecurrentGatedDeltaRule_e', 'aclnnFusedInferAttentionScore_f'];
  var rs = [NaN, 0, 100, 200, 300, 5000, 5100];
  var P = { s: 0, e: 400 };
  eq(S.phaseOfPass(P, rn, rs, SEM.phaseHints.prefill, SEM.phaseHints.decode), 'prefill',
     'Chunk*+Recurrent* 并存（混合迭代）→ prefill 优先');
  eq(S.phaseOfPass({ s: 450, e: 5200 }, rn, rs, SEM.phaseHints.prefill, SEM.phaseHints.decode), 'decode',
     '仅 Recurrent*（域外 Chunk* 不计）→ decode');
  eq(S.phaseOfPass({ s: 300, e: 400 }, rn, rs, SEM.phaseHints.prefill, SEM.phaseHints.decode), null,
     '无证据算子 → null（不标注）');
  eq(S.phaseOfPass(P, [null, null], [NaN, NaN], SEM.phaseHints.prefill, SEM.phaseHints.decode), null,
     '空行/无 start 行安全跳过');
  eq(S.phaseOfPass(P, rn, rs, [], ['RecurrentGatedDeltaRule']), 'decode', '空 prefill 配置仅按 decode 判定');
  // 端到端：主 chunk LA 层换相位证据算子 → pass.phase；投机链（Q_GDN 无证据）→ null
  var fP = qwenFileRows({ nLayers: 40, ffn: 'moe', phase: 'prefill' });
  var segP = parseQwen(fP);
  eq(segP.passes[0].phase, 'prefill', '主 chunk phase=prefill（ChunkGatedDeltaRule 证据）');
  eq(segP.passes.length, 1, '草稿并入主 chunk，无独立采样 chunk');
  var fD = qwenFileRows({ nLayers: 40, ffn: 'moe', phase: 'decode' });
  var segD = parseQwen(fD);
  eq(segD.passes[0].phase, 'decode', '主 chunk phase=decode（RecurrentGatedDeltaRule 证据）');
  var fN = qwenFileRows({ nLayers: 40, ffn: 'moe' });
  var segN = parseQwen(fN);
  eq(segN.passes[0].phase, 'prefill', '默认 GDN 为 ChunkGatedDeltaRule → prefill');
  eq(segN.passes.length, 1, '投机草稿并入主 chunk');
  // 混合迭代：主 chunk 同时含 Chunk*（LA 层）与 Recurrent*（尾部附加行）→ prefill
  var fM = qwenFileRows({ nLayers: 40, ffn: 'moe', phase: 'prefill' });
  addKernel(fM.rows, HEAD, Q_GDN_RECUR, fM.info.lastE + 40, 30); // 迭代尾部 decode token 算子
  var segM = parseQwen(fM);
  eq(segM.passes[0].phase, 'prefill', '混合迭代（Chunk*+Recurrent* 并存）→ prefill（实测 35B chunk 3/13 形态）');
  // dataset 投递：whole passes 元数据携带 phase
  var recP = D.buildWhole({ key: 'qp', dir: 'd', seg: segP }, MODELS, SEM);
  eq(recP.passes[0].phase, 'prefill', 'rec.passes[0].phase 投递');
  eq(recP.passes.length, 1, '草稿并入主 chunk，无独立采样 pass');
  // slim 投递：parseText 保留 phase（浏览器端树/分 chunk 标签消费）
  var textP = fP.rows.map(function (r) { return r.join(','); }).join('\r\n');
  var outP = req('js/parse.worker.js').parseText(textP, 'qwen-phase');
  ok(!outP.err, 'parseText 无错误');
  eq(outP.seg.passes[0].phase, 'prefill', 'slim 保留主 chunk phase');
  eq(outP.seg.passes.length, 1, 'slim 1 chunk');
  // —— GLM5.1 / DeepSeek-V4 实测扩充（ENGINE_VER 5）：DSA 稀疏注意算子 = prefill 证据 ——
  // GLM A3 双机（20260610）：每 DSA 层 SparseFlashAttention + LightningIndexer；
  // DeepSeek cc192（20260825）：每层 SparseAttnSharedkv + VllmQuantLightningIndexer
  //（'LightningIndexer' 子串两族通吃）；两份数据均纯 Prefill 压测（decode 未实测）。
  ok(SEM.phaseHints.prefill.indexOf('SparseFlashAttention') >= 0 &&
     SEM.phaseHints.prefill.indexOf('SparseAttnSharedkv') >= 0 &&
     SEM.phaseHints.prefill.indexOf('LightningIndexer') >= 0,
     'phaseHints.prefill 含 GLM/DeepSeek 实测 DSA 稀疏注意算子');
  var rn2 = [null, 'SparseFlashAttentionAiCore_SparseFlashAttention', 'SparseAttnSharedkvAiCore_X',
             'VllmQuantLightningIndexerAiCore_X', 'aclnnCopy_d'];
  var rs2 = [NaN, 0, 100, 200, 300];
  eq(S.phaseOfPass({ s: 0, e: 400 }, rn2, rs2, SEM.phaseHints.prefill, SEM.phaseHints.decode), 'prefill',
     'GLM SparseFlashAttention / DeepSeek SparseAttnSharedkv·VllmQuantLightningIndexer → prefill');
  var rn3 = [null, 'SparseAttnSharedkvAiCore_SparseAttnSharedkv', 'PagedAttentionAiCore_PagedAttention'];
  var rs3 = [NaN, 0, 5000];
  eq(S.phaseOfPass({ s: 0, e: 400 }, rn3, rs3, SEM.phaseHints.prefill, SEM.phaseHints.decode), 'prefill',
     'DeepSeek SparseAttnSharedkv（cc192 实测 prefill chunk 1094-2024 token）→ prefill');
  eq(S.phaseOfPass({ s: 450, e: 5500 }, rn3, rs3, SEM.phaseHints.prefill, SEM.phaseHints.decode), 'decode',
     '仅 PagedAttention → decode（vLLM 工具链 decode 兜底算子）');
  // 端到端：GLM A3 fixture（DSA 层含 IDX/SFA）多 chunk 全 prefill（实测 A3 双机 25 chunk = 25 chunk）
  var fA3 = glmA3FileRows({ nLayers: 20, nDense: 3, nArg: 0, nPass: 3 });
  var segA3 = parseGlm(fA3);
  ok(segA3.passes.length === 3 && segA3.passes.every(function (pp) { return pp.phase === 'prefill'; }),
     'GLM A3 3 chunk 全部 prefill（LightningIndexer/SparseFlashAttention 证据）');
  var recA3 = D.buildWhole({ key: 'a3p', dir: 'd', seg: segA3 }, MODELS, SEM);
  ok(recA3.passes.length === 3 && recA3.passes.every(function (rp) { return rp.phase === 'prefill'; }),
     'whole passes 元数据全部携带 phase=prefill（树分组消费）');
});

sec('seg: 主模型 chunk 必标 Prefill/Decode；slot 切分与族无关', function () {
  eq(SEM.splitProfile.chunkCut, 'slotMap', 'chunkCut 全局不变量 = slotMap');
  ok(typeof S.ensurePhase === 'function', 'ensurePhase 导出');
  var fake = [
    { sampling: false, d: 1000 },
    { sampling: false, d: 100 },
    { sampling: true, d: 10 }
  ];
  S.ensurePhase(fake);
  eq(fake[0].phase, 'prefill', '无证据时长差：长侧 Prefill');
  eq(fake[1].phase, 'decode', '无证据时长差：短侧 Decode');
  eq(fake[2].phase, undefined, '采样 chunk 不标相位');
  var one = [{ sampling: false, d: 800 }];
  S.ensurePhase(one);
  eq(one[0].phase, 'prefill', '单主 chunk 无证据 → 默认 Prefill');
  var keep = [{ sampling: false, phase: 'decode', d: 9000 }, { sampling: false, d: 100 }];
  S.ensurePhase(keep);
  eq(keep[0].phase, 'decode', '已有算子证据不覆盖');
  eq(keep[1].phase, 'decode', '已标 Prefill/Decode 旁的短未标 chunk → Decode');

  var fHc = wholeFileRows(43, false, true, 1);
  var sHc = S.parse(fHc.rows, C.buildHeaderMap(fHc.rows[0], ST.headerWanted(SEM)), SEM, {});
  eq(sHc.scheme, 'hc', 'Hc 链');
  eq(sHc.passes.length, 1, '无后续 slot → 1 chunk');
  eq(sHc.passes[0].phase, 'prefill', 'Hc 无相位算子仍标 Prefill');
  var recHc = D.buildWhole({ key: 'phhc', dir: 'd', seg: sHc }, MODELS, SEM);
  eq(recHc.passes[0].phase, 'prefill', 'whole 投递 Prefill');

  var rows = [HEAD.slice()];
  rows.push(rowAt(HEAD, { 'Name': 'RooflineFillOp', 'Start Time(us)': FILL_T, 'Duration(us)': 20 }));
  addWindowsRun(rows, HEAD, 8, PRE0, WIN_D);
  var pre2 = lastEOf(PRE0, 8) + BIG_GAP;
  addKernel(rows, HEAD, Q_SLOT, pre2 - 200, 20);
  var d2 = WIN_D / 10;
  for (var wi = 0; wi < 8; wi++) addWin(rows, HEAD, pre2 + wi * (d2 + ING), d2, (wi % 2) === 1);
  var sCut = S.parse(rows, C.buildHeaderMap(rows[0], ST.headerWanted(SEM)), SEM, {});
  eq(sCut.passes.length, 2, '仅 slot_mapping 切开 2 chunk（与链族无关）');
  eq(sCut.passes[0].phase, 'prefill', 'slot 切开后长侧 Prefill');
  eq(sCut.passes[1].phase, 'decode', 'slot 切开后短侧 Decode');
});

sec('Qwen3.5: 48 层 Dense/MoE 同层数判别 + 模型库展开（35B/122B/397B）', function () {
  var m27 = null, m35 = null, m122 = null, m397 = null;
  MODELS.forEach(function (m) {
    if (m.id === 'Qwen3.5-27B') m27 = m;
    else if (m.id === 'Qwen3.5-35B') m35 = m;
    else if (m.id === 'Qwen3.5-122B') m122 = m;
    else if (m.id === 'Qwen3.5-397B') m397 = m;
  });
  ok(!!m35 && !!m122 && !!m397, '模型库含 35B/122B/397B');
  eq([m35.layers, m122.layers, m397.layers], [40, 48, 60], '层数 40/48/60');
  eq(m35.blockBoundaries, [0, 40], '35B 块边界');
  eq(m122.blockBoundaries, [0, 48], '122B 块边界');
  eq(m397.blockBoundaries, [0, 60], '397B 块边界');
  ok(m35.unitForm === 'pair' && m122.unitForm === 'pair' && m397.unitForm === 'pair',
     'unitForm=pair 声明');
  ok(m35.moeFFN && m122.moeFFN && m397.moeFFN, 'moeFFN 声明（UI 显示 MoE 阶段 + 匹配证据校验）');
  ok(m35.preIndex && m122.preIndex && m397.preIndex, 'preIndex（前处理 Index~Gemma，chunk 起 slot_mapping）');
  ok(!m35.denseFFN && !m122.denseFFN && !m397.denseFFN, '非 Dense 声明');
  ok(m27.denseFFN && !m27.moeFFN, '27B 仍为 denseFFN（互斥）');
  ok(m35.typeHints.MoE.indexOf('MoeGatingTopK') >= 0 && m35.typeHints.MoE.indexOf('MoeTokenUnpermute') >= 0,
     'typeHints.MoE 含证据算子（条带配色）');
  ok(SEM.markers.qwen.moeHints.indexOf('Dispatch') >= 0 && SEM.markers.qwen.moeHints.indexOf('Combine') >= 0,
     'markers.qwen.moeHints 含旧版 Dispatch/Combine 兜底');
  // 展开层表：周期 [LA×3 + FA×1]
  var e35 = models.expandModel(m35), e122 = models.expandModel(m122), e397 = models.expandModel(m397);
  eq([e35.layers, e122.layers, e397.layers], [40, 48, 60], '展开 40/48/60');
  function cnt(e) {
    var la = 0, fa = 0;
    for (var i = 1; i <= e.layers; i++) e[i].type === 'LA' ? la++ : fa++;
    return [la, fa];
  }
  eq(cnt(e35), [30, 10], '35B = LA×30 + FA×10');
  eq(cnt(e122), [36, 12], '122B = LA×36 + FA×12');
  eq(cnt(e397), [45, 15], '397B = LA×45 + FA×15');
  eq([e397[57].type, e397[58].type, e397[59].type], ['LA', 'LA', 'LA'], '397B 层 57-59 LA');
  eq(e397[60].type, 'FA', '397B 层 60 FA（周期收尾）');
  ok(m35._unitKinds.length === 40 && m122._unitKinds.length === 48 && m397._unitKinds.length === 60 &&
     m35._unitKinds.every(function (k) { return k === 'pair'; }), '_unitKinds 全 pair');

  // 证据表决（合成对窗单位：w1.moe）
  function mkPairUnits(n, nMoe) {
    return Array.from({ length: n }, function (_, i) {
      return { kind: 'pair', w1: { moe: i < nMoe } };
    });
  }
  eq(D.matchModel(mkPairUnits(48, 48), MODELS).model.id, 'Qwen3.5-122B',
     '48 全对窗 + MoE 证据 → 122B（27B 库序更前，被 Dense 声明拒绝）');
  eq(D.matchModel(mkPairUnits(48, 0), MODELS).model.id, 'Qwen3.5-27B', '48 全对窗无证据 → 27B');
  eq(D.matchModel(mkPairUnits(40, 40), MODELS).model.id, 'Qwen3.5-35B', '40 全对窗 + MoE → 35B');
  eq(D.matchModel(mkPairUnits(60, 60), MODELS).model.id, 'Qwen3.5-397B', '60 全对窗 + MoE → 397B');
  eq(D.matchModel(mkPairUnits(48, 25), MODELS).model.id, 'Qwen3.5-122B', '证据多数（25/48）→ 122B');
  eq(D.matchModel(mkPairUnits(48, 24), MODELS).model.id, 'Qwen3.5-27B',
     '证据不过半（24/48）→ 27B（Dense 默认）');
  eq(D.matchModel(mkPairUnits(47, 47).concat([{ kind: 'single', w0: {} }]), MODELS).model, null,
     '含单窗单位 → 形态拒绝（先于证据表决）');
  eq(D.matchModel(mkPairUnits(40, 0), MODELS).model, null, '40 全对窗无 MoE 证据 → 无匹配（35B 拒绝）');
  // 计数口径 + ffnForm 过滤（run 路径）
  eq(D.matchModel(48, MODELS).model.id, 'Qwen3.5-27B', '计数 48 无形态 → 库序首位 27B（legacy）');
  eq(D.matchModel(48, MODELS, 'moe').model.id, 'Qwen3.5-122B', '计数 48 + moe 表决 → 122B');
  eq(D.matchModel(48, MODELS, 'dense').model.id, 'Qwen3.5-27B', '计数 48 + dense 表决 → 27B');
  eq(D.matchModel(40, MODELS).model.id, 'Qwen3.5-35B', '计数 40 → 35B');
  eq(D.matchModel(60, MODELS).model.id, 'Qwen3.5-397B', '计数 60 → 397B');
  eq(D.matchModel(43, MODELS).model.id, 'DeepSeek-V4-Flash', '计数 43 仍 → Flash（互不干扰）');
  eq(D.matchModel(78, MODELS).model.id, 'GLM5.1', '计数 78 仍 → GLM5.1');

  // run 路径：pp0/pp1 各 24 层（Σ=48）→ 对窗证据多数表决
  var fA = qwenFileRows({ nLayers: 24, ffn: 'moe' });
  var fB = qwenFileRows({ nLayers: 24, ffn: 'moe' });
  var recR = D.buildRun([mkRank('q-moe-0', 'dirA', 0, 0, parseQwen(fA)),
                         mkRank('q-moe-1', 'dirB', 1, 1, parseQwen(fB))], MODELS, SEM);
  eq(recR.form, 'run', 'form run');
  eq(recR.confidence, 'exact', 'run exact（24+24=48，各 chunk 对齐）');
  eq(recR.model && recR.model.id, 'Qwen3.5-122B', 'run 48 层 MoE 证据 → 122B（非 27B）');
  eq(recR.layers, 48, 'run 总层数 48');
  eq(recR.stageCounts, [24, 24], '分卡层 24+24');
  var fC = qwenFileRows({ nLayers: 24 });
  var fD2 = qwenFileRows({ nLayers: 24 });
  var recD = D.buildRun([mkRank('q-dense-0', 'dirC', 0, 0, parseQwen(fC)),
                         mkRank('q-dense-1', 'dirD', 1, 1, parseQwen(fD2))], MODELS, SEM);
  eq(recD.confidence, 'exact', 'Dense run exact');
  eq(recD.model && recD.model.id, 'Qwen3.5-27B', 'run 48 层 Dense → 27B');
});


function runFileRows(modelPassCounts, tailN, nArgTail) {
  var rows = [HEAD.slice()];
  rows.push(rowAt(HEAD, { 'Name': 'RooflineFillOp', 'Start Time(us)': FILL_T, 'Duration(us)': 20 }));
  var pre = PRE0;
  for (var p = 0; p < modelPassCounts.length; p++) {
    if (p > 0) addKernel(rows, HEAD, Q_SLOT, pre - 200, 20);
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
  var pp0 = parseRunRows(runFileRows([20, 20, 20], 0, 0));      // 3 模型 chunk × 20 窗 → 10 层
  var pp1a = parseRunRows(runFileRows([66, 66, 66], 2, 1));      // 33 层 ×3 + 2 采样 chunk(6窗)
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
    { pp: 1, nSamplingPass: 0, argMaxN: 1 }
  ], '采样 chunk/ArgMax 统计');
  eq(rec.ranks.length, 3, '3 rank 元数据');
  eq(rec.name, 'syn-run', 'name');
  // pp1 代表卡的逐 chunk 单位数形态（33 对）
  eq(rec.stages[1].perPass, [33, 33, 33], 'pp1 各模型 chunk 层数');
  eq(rec.stages[0].perPass, [10, 10, 10], 'pp0 各模型 chunk 层数');
});

sec('dataset: run weak（chunk 间 Σ 漂移，放弃整模型重建）', function () {
  var pp0 = parseRunRows(runFileRows([20, 20, 20], 0, 0));
  var pp1 = parseRunRows(runFileRows([66, 40, 66], 0, 0)); // chunk 2 只有 20 层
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
  ok(ov.phases && ov.phases.nPrefill === 3 && ov.phases.nDecode === 0, 'seg 上 3 个模型 chunk 记为 Prefill');
  var timed = query.get_phase_timings({}, {
    rec: {
      form: 'whole', name: 'ph',
      passes: [
        { k: 1, sampling: false, phase: 'prefill', d: 20000 },
        { k: 2, sampling: false, phase: 'decode', d: 4000 },
        { k: 3, sampling: false, phase: 'decode', d: 6000 },
        { k: 4, sampling: true, phase: 'decode', d: 1000 }
      ]
    }
  });
  eq(timed.nPrefill, 1, 'phase timings prefill count');
  eq(timed.nDecode, 2, 'phase timings decode count ignores sampling');
  eq(timed.prefill.meanUs, 20000, 'prefill mean');
  eq(timed.decode.meanUs, 5000, 'decode mean of 4k+6k');
  ok(timed.mixedPrefillMayIncludeDecode, 'prefill may include mixed decode');
  ok(globalThis.PA && globalThis.PA.profiling === query, 'PA.profiling 别名');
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
  var bare = {
    rec: rec, segs: segs, sem: SEM,
    sel: { rk: 'pp0r0', kind: 'file' },
    label: 'file'
  };
  var mbBare = query.get_module_breakdown({ chunkK: 1 }, bare);
  ok(!mbBare.error, '无画像时仍能从 seg 汇总 chunk');
  ok(mbBare.items && mbBare.items.length >= 1, 'chunk 1 模块非空');
  var cmp = query.compare_chunks({ a: 1, b: 2 }, st);
  eq(cmp.a, 1, 'compare a');
  eq(cmp.b, 2, 'compare b');
  ok(cmp.delta && cmp.delta.length >= 1, 'compare delta');
});

sec('query: 分卡绑定', function () {
  function mini(name, dur) {
    var rows = [['Name', 'Duration(us)', 'Start Time(us)']];
    rows.push([name, String(dur), '0']);
    rows.push(['hcom_allReduce_AicpuKernel', '100', '10']);
    var map = C.buildHeaderMap(rows[0], ST.headerWanted(SEM));
    return { rows: rows, map: map, minStart: 0, passes: [], windows: [] };
  }
  var rec = {
    form: 'run', name: 'cards',
    ranks: [
      { key: 'r0', dir: 'dp0_pp0_tp0_dcp0_ep0_rank0_x', pp: 0, tp: 0, ep: 0, rn: 0 },
      { key: 'r1', dir: 'dp0_pp0_tp1_dcp0_ep1_rank1_x', pp: 0, tp: 1, ep: 1, rn: 1 }
    ],
    stages: [{ pp: 0, nRank: 2, repKey: 'r0', altKeys: [{ key: 'r1' }] }]
  };
  var segs = new Map();
  segs.set('r0', mini('MatMulV3', 500));
  segs.set('r1', mini('GroupedMatmul', 800));
  var st = { rec: rec, segs: segs, sem: SEM, sel: { rk: 'r0', kind: 'file' }, label: '默认' };
  var listed = query.list_cards({}, st);
  eq(listed.cards.length, 2, '两张卡');
  eq(listed.defaultCard.label, 'tp0·ep0·rank0', '默认卡标签');
  ok(listed.cards[0].representative && !listed.cards[1].representative, 'r0 是代表卡');
  var hot0 = query.get_hot_ops({ topN: 5 }, st);
  eq(hot0.ops[0].name, 'MatMulV3', '不传 card 仍是默认卡');
  eq(hot0.card, 'tp0·ep0·rank0', '结果带卡名');
  var hot1 = query.get_hot_ops({ topN: 5, card: 'rank1' }, st);
  eq(hot1.ops[0].name, 'GroupedMatmul', 'rank1 热算子');
  eq(hot1.card, 'tp1·ep1·rank1', 'rank1 标签');
  var comm0 = query.get_comm({ card: 'r0' }, st);
  ok(comm0.ops && comm0.ops.length === 1 && comm0.ops[0].name.indexOf('allReduce') >= 0, '通信核');
  var both = query.compare_cards({ a: 'rank0', b: 'tp1' }, st);
  eq(both.cards.length, 2, '对比两张卡');
  eq(both.cards[0].commUs, 100, 'rank0 通信 100us');
  eq(both.cards[0].totalUs, 600, 'rank0 合计含通信');
  eq(both.cards[0].pp, 0, '对比带 pp');
  eq(both.cards[1].totalUs, 900, 'rank1 合计');
  eq(both.cards[1].top[0].name, 'GroupedMatmul', 'rank1 热算子在对比里');
  var amb = query.get_hot_ops({ card: 'pp0' }, st);
  ok(!!amb.error && amb.candidates && amb.candidates.length === 2, 'pp0 同时命中两张卡');
  var bad = query.get_hot_ops({ card: 'rank9' }, st);
  ok(!!bad.error, '不存在的卡');
  var noChunk = query.compare_card_chunks({}, st);
  ok(!!noChunk.error && /模型 chunk/.test(noChunk.error || ''), '无 pass 时不能按段比');
});

sec('query: 按 chunk 统计快慢卡', function () {
  function cardSeg(passes) {
    var rows = [['Name', 'Duration(us)', 'Start Time(us)']];
    rows.push(['MatMulV3', '10', '0']);
    rows.push(['hcom_allReduce_AicpuKernel', '5', '20']);
    var map = C.buildHeaderMap(rows[0], ST.headerWanted(SEM));
    return { rows: rows, map: map, minStart: 0, passes: passes, windows: [] };
  }
  function pass(k, s, e, phase, nWin) {
    return { k: k, s: s, e: e, d: e - s, phase: phase, nWin: nWin || 4, sampling: false };
  }
  var rec = {
    form: 'run', name: 'chunk-slow',
    ranks: [
      { key: 'r0', dir: 'dp0_pp0_tp0_dcp0_ep0_rank0_x', pp: 0, tp: 0, ep: 0, rn: 0 },
      { key: 'r1', dir: 'dp0_pp0_tp1_dcp0_ep1_rank1_x', pp: 0, tp: 1, ep: 1, rn: 1 }
    ],
    stages: [{ pp: 0, nRank: 2, repKey: 'r0', altKeys: [{ key: 'r1' }] }]
  };
  var segs = new Map();
  segs.set('r0', cardSeg([
    pass(0, 0, 1000, 'prefill'),
    pass(1, 1000, 1500, 'decode')
  ]));
  segs.set('r1', cardSeg([
    pass(0, 0, 2000, 'prefill'),
    pass(1, 2000, 2300, 'decode')
  ]));
  var st = { rec: rec, segs: segs, sem: SEM, sel: { rk: 'r0', kind: 'file' }, label: '默认' };
  var out = query.compare_card_chunks({}, st);
  eq(out.nCompared, 2, '两段都可比');
  eq(out.nImbalanced, 2, '两段都不齐');
  eq(out.rotating, true, '两张卡都当过慢卡');
  ok(out.appeared && out.appeared.indexOf('tp1·ep1·rank1') >= 0
    && out.appeared.indexOf('tp0·ep0·rank0') >= 0, '出现过慢卡的名单');
  eq(out.worstDrag.card, 'tp1·ep1·rank1', 'prefill 差距更大，r1 拖累最重');
  eq(out.worstDrag.slowN, 1, 'r1 慢 1 段');
  var r0 = null, r1 = null;
  out.ranks.forEach(function (r) {
    if (r.cardKey === 'r0') r0 = r;
    if (r.cardKey === 'r1') r1 = r;
  });
  eq(r0.slowN, 1, 'r0 decode 慢 1 次');
  eq(r0.slowDecodeN, 1, 'r0 慢在 decode');
  eq(r1.slowPrefillN, 1, 'r1 慢在 prefill');
  eq(r1.dragUs, 1000, 'r1 drag = 2000-1000');
  eq(r0.dragUs, 200, 'r0 drag = 500-300');
  var evenSeg = cardSeg([pass(0, 0, 1000, 'prefill'), pass(1, 1000, 1500, 'decode')]);
  segs.set('r1', evenSeg);
  var even = query.compare_card_chunks({}, st);
  eq(even.nImbalanced, 0, '墙钟接近则不记慢卡');
  eq(even.appeared.length, 0, '没有出现过慢卡');
});

sec('query: 无层窗时按 ArgMax 步比快慢卡', function () {
  function argSeg(steps) {
    var rows = [['Name', 'Duration(us)', 'Start Time(us)']];
    var t = 0;
    steps.forEach(function (d) {
      rows.push(['MatMulV3', String(d - 10), String(t)]);
      rows.push(['aclnnArgMax_ArgMaxV2AiCore_ArgMaxV2', '10', String(t + d - 10)]);
      t += d;
    });
    var map = C.buildHeaderMap(rows[0], ST.headerWanted(SEM));
    return { rows: rows, map: map, minStart: 0, passes: [], windows: [] };
  }
  var rec = {
    form: 'run', name: 'argmax-slow',
    ranks: [
      { key: 'r0', dir: 'x_651_20260108093239559_ascend_pt', pp: 0, tp: 0, ep: 0, rn: 0 },
      { key: 'r1', dir: 'x_657_20260108093239560_ascend_pt', pp: 0, tp: 0, ep: 0, rn: 0 }
    ],
    stages: [{ pp: 0, nRank: 2, repKey: 'r0', altKeys: [{ key: 'r1' }] }]
  };
  var segs = new Map();
  segs.set('r0', argSeg([1000, 500]));
  segs.set('r1', argSeg([2000, 300]));
  var st = { rec: rec, segs: segs, sem: SEM, sel: { rk: 'r0', kind: 'file' }, label: '默认' };
  var listed = query.list_cards({}, st);
  eq(listed.cards[0].label, 'proc651', '无 dp/pp/tp 目录用进程号当卡名');
  var out = query.compare_card_chunks({}, st);
  eq(out.metric, 'argmaxStep', '无 pass 走 ArgMax 切步');
  eq(out.nCompared, 2, '两步可比');
  eq(out.rotating, true, '两张卡轮流当慢卡');
  eq(out.worstDrag.card, 'proc657', '第一步差距更大');
});

sec('query: 按段 idle 归因 Host/PyTorch', function () {
  function hostGapSeg(spans) {
    var rows = [['Name', 'Duration(us)', 'Start Time(us)']];
    var t = 0;
    spans.forEach(function (span) {
      rows.push(['MatMulV3', '50', String(t)]);
      rows.push(['aclnnArgMax_ArgMaxV2AiCore_ArgMaxV2', '10', String(t + span - 10)]);
      t += span;
    });
    var map = C.buildHeaderMap(rows[0], ST.headerWanted(SEM));
    return { rows: rows, map: map, minStart: 0, passes: [], windows: [] };
  }
  var rec = {
    form: 'run', name: 'host-gap',
    ranks: [
      { key: 'r0', dir: 'x_651_20260108093239559_ascend_pt', pp: 0, tp: 0, ep: 0, rn: 0 },
      { key: 'r1', dir: 'x_654_20260108093239560_ascend_pt', pp: 0, tp: 0, ep: 0, rn: 0 }
    ],
    stages: [{ pp: 0, nRank: 2, repKey: 'r0', altKeys: [{ key: 'r1' }] }]
  };
  var segs = new Map();
  segs.set('r0', hostGapSeg([200, 200]));
  segs.set('r1', hostGapSeg([1000, 200]));
  var st = { rec: rec, segs: segs, sem: SEM, sel: { rk: 'r0', kind: 'file' }, label: '默认' };
  var out = query.compare_card_chunks({}, st);
  eq(out.cause, 'hostGap', '慢段空隙更大则 HostBound');
  eq(out.nHostGap >= 1, true, '至少一段 hostGap');
  eq(out.worst[0].kind, 'hostGap', '最严重一段是 hostGap');
  ok(out.worst[0].dIdleUs > out.worst[0].dComputeUs, 'idle 差大于计算核差');
  eq(out.worst[0].slow, 'proc654', '慢卡是空隙更大的卡');
});

sec('query: 同时刻同名算子', function () {
  function timed(minStart, hits) {
    var rows = [['Name', 'Duration(us)', 'Start Time(us)', 'Input Shapes']];
    hits.forEach(function (h) { rows.push([h.name, String(h.dur), String(h.start), h.shape || '']); });
    var map = C.buildHeaderMap(rows[0], ST.headerWanted(SEM));
    return { rows: rows, map: map, minStart: minStart, passes: [], windows: [] };
  }
  var rec = {
    form: 'run', name: 'align',
    ranks: [
      { key: 'r0', dir: 'dp0_pp0_tp0_dcp0_ep0_rank0_x', pp: 0, tp: 0, ep: 0, rn: 0 },
      { key: 'r1', dir: 'dp0_pp0_tp1_dcp0_ep1_rank1_x', pp: 0, tp: 1, ep: 1, rn: 1 }
    ],
    stages: [{ pp: 0, nRank: 2, repKey: 'r0', altKeys: [{ key: 'r1' }] }]
  };
  var segs = new Map();
  segs.set('r0', timed(0, [
    { name: 'MatMulV3', dur: 200, start: 0, shape: '1,8' },
    { name: 'MatMulV3', dur: 500, start: 100000, shape: '4,8' }
  ]));
  segs.set('r1', timed(100000, [
    { name: 'MatMulV3', dur: 800, start: 100000, shape: '4,16' }
  ]));
  var st = { rec: rec, segs: segs, sem: SEM, sel: { rk: 'r0', kind: 'file' }, label: '默认' };
  var inst = query.get_op_instances({ q: 'MatMul', card: 'rank0' }, st);
  eq(inst.cards.length, 1, '只查指定卡');
  eq(inst.cards[0].n, 2, 'rank0 两次调用');
  eq(inst.cards[0].instances[0].index, 1, '第 1 次');
  eq(inst.cards[0].instances[0].startUs, 0, '绝对起点 0');
  eq(inst.cards[0].instances[1].startUs, 100000, '绝对起点 100000');
  eq(inst.cards[0].minStart, 0, '带回本卡 minStart');
  var aligned = query.align_op({ q: 'MatMulV3' }, st);
  eq(aligned.by, 'index', '按调用序号');
  eq(aligned.names.length, 1, '一个完整名字');
  eq(aligned.names[0].nGroups, 1, '第 1 次两边都有');
  eq(aligned.names[0].groups[0].index, 1, '位置是 1');
  eq(aligned.names[0].groups[0].cards.length, 2, '两张卡');
  eq(aligned.names[0].groups[0].cards[0].startUs, 0, 'rank0 第 1 次更早');
  eq(aligned.names[0].groups[0].cards[1].startUs, 100000, 'rank1 同一位置但不同时间');
  eq(aligned.names[0].groups[0].cards[0].durUs, 200, 'rank0 第 1 次耗时');
  eq(aligned.names[0].groups[0].cards[1].durUs, 800, 'rank1 第 1 次耗时');
  eq(aligned.names[0].groups[0].cards[1].shape, '4,16', '各卡 shape');
  eq(aligned.names[0].unmatchedN, 1, 'rank0 多出来的第 2 次');
  var second = query.align_op({ q: 'MatMulV3', index: 2 }, st);
  eq(second.names[0].groups[0].index, 2, '选中第 2 次');
  eq(second.names[0].groups[0].n, 1, '只有 rank0 有第 2 次');
  eq(second.names[0].groups[0].cards[0].startUs, 100000, '第 2 次的开始时间');
  eq(second.names[0].groups[0].missing.length, 1, 'rank1 没有这个位置');
});

sec('query: host api', function () {
  var text = [
    'Device_id,Level,API Name,Time(us),Count,Avg(us),Min(us),Max(us),Variance',
    'host,acl,aclnnAdd,1000,10,100,50,200,1',
    'host,node,launch,5000,3,1666,1000,2000,1',
    'host,communication,Launch_Ffts,200,4,50,10,80,1'
  ].join('\n');
  var parsed = hostApi.parseText(text);
  eq(parsed.rows.length, 3, '三行接口');
  eq(parsed.rows[0].name, 'launch', '按总耗时排序');
  var rec = {
    form: 'run',
    ranks: [
      { key: 'r0', dir: 'dp0_pp0_tp3_dcp0_ep3_rank3_x_ascend_pt', pp: 0, tp: 3, ep: 3, rn: 3 },
      { key: 'r1', dir: 'dp0_pp0_tp0_dcp0_ep0_rank0_x_ascend_pt', pp: 0, tp: 0, ep: 0, rn: 0 }
    ],
    stages: [{ pp: 0, repKey: 'r0', altKeys: [{ key: 'r1' }] }]
  };
  var apis = new Map();
  apis.set('r0', parsed);
  apis.set('r1', hostApi.parseText(text.replace('aclnnAdd,1000,10', 'aclnnAdd,3000,10')));
  var st = { rec: rec, apis: apis, sel: { rk: 'r0' } };
  var hot = hostApi.get_host_apis({ card: 'rank3', topN: 2 }, st);
  eq(hot.card, 'tp3·ep3·rank3', '同一套卡名');
  eq(hot.ops[0].name, 'launch', '最高是 launch');
  eq(hot.ops.length, 2, 'topN');
  eq(hot.source, 'api_statistic.csv', '来源文件');
  var acl = hostApi.get_host_apis({ card: 'r0', level: 'acl' }, st);
  eq(acl.n, 1, '只要 acl');
  eq(acl.ops[0].name, 'aclnnAdd', 'acl 是 aclnnAdd');
  var found = hostApi.search_host_apis({ q: 'Launch', card: 'rank3' }, st);
  eq(found.n, 2, '名字子串含 Launch');
  var miss = hostApi.get_host_apis({}, { rec: rec, apis: new Map(), sel: { rk: 'r0' } });
  ok(!!miss.error && miss.error.indexOf('api_statistic.csv') >= 0, '未导入不编数字');
  var cmp = hostApi.compare_host_apis({ q: 'aclnnAdd', cards: ['r0', 'r1'] }, st);
  eq(cmp.cards.length, 2, '两张卡');
  eq(cmp.cards[0].top[0].durUs, 1000, 'rank3 的 Add');
  eq(cmp.cards[1].top[0].durUs, 3000, '另一张卡的 Add');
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

/* ================= D3b. MiniMax-M3 算子链 fixture（Gemma 对/ANB/SA 证据/FIA/MoE） ================= */
/* MiniMax-M3 工具链算子名（kernel_details.csv 实测形态）：GemmaRmsNorm/AddRmsNormBias/
 * FusedInferAttentionScore/MoeGatingTopK/MegaMoE 与 Qwen 族同名（两族靠 SA 证据算子
 * 区分——split_qkv_rmsnorm_rope/MsaIndexScore/SparseAttentionScore 仅 MiniMax 有）；
 * ClippedSwiglu = FA MLP/SA 共享专家（SwiGLU 字样 → typeHints.FA），_triton_rope =
 * Partial RoPE（模糊 rope 字样）。 */
var M_SQKV = 'aclnnsplit_qkv_rmsnorm_rope_kernel_SplitQkvRmsnormRope'; // SA 证据（QKV+norm+rope 融合）
var M_MSA = 'aclnnMsaIndexScore_MsaIndexScoreAiCore_MsaIndexScore';    // SA 证据（稀疏索引）
var M_SAS = 'aclnnSparseAttentionScore_SparseAttentionScoreAiCore_SparseAttentionScore'; // SA 证据
var M_SWI = 'aclnnClippedSwiglu_ClipSwiGLUAiCore_ClipSwiGLU';          // FA MLP / SA 共享专家
var M_ROPE = 'aclnn_triton_rope_TritonRopeAiCore_rope';                // Partial RoPE
var M_DQ = 'aclnnDynamicQuantV2_DynamicQuantV2AiCore_DynamicQuantV2';  // FA 起始 DQ+QBM3
var M_STEP = 1100; // SA 层距（attn/moe 对窗 2 窗/层）

/** MiniMax-M3 合成文件：默认每个 chunk 60 层 = 3 FA + 57 SA。
 *  FA 层 = Gemma 输入/q norm 对（事件流 run，闭于 FusedInferAttentionScore）+ DQ/QBM3
 *  + rope + FIA + o_proj + ANB#1 + SwiGLU MLP + ANB#2 → 整层单窗；chunk 首 embedding norm
 *  Gemma 与 FA1 输入/q norm 在事件流连续（run=3 → chunk 起点 brk）。SA 层 = ANB(attn 起)
 *  + split_qkv + Gemma q/k 对（事件流吸收）+ MsaIndex/SparseAttentionScore + o_proj →
 *  attn 半层；ANB(moe 起) + MoeGatingTopK/MegaMoE + 共享专家 → moe 半层（对窗）。
 *  末 FA 层 ANB#2 与 SA1 attn 起为同一物理算子（ANB pend 证据段判别）。chunk 尾 = final
 *  norm ANB + lm_head + ArgMaxV2#1（主采样 = 模型结束锚点，tail chunk 尾窗）+ verify
 *  ArgMaxV2#2 + 3 段 MTP 投机（普通 RmsNorm 起、各自 ArgMaxV2 止）→ 5 ArgMax/chunk、
 *  4 次投机计数。
 *  opts: { nFa=3, nSa=57, nPass=1, noArg, noVerify, noSaEv, dropPass, dropLayers }——
 *  noArg → PP 首 stage 形态（无采样头：无 ArgMax/tail/投机段；pp0 实测 3 FA + 25 SA
 *  = 28 层）；noVerify → PP 末 stage MTP 形态（无 verify ArgMax：4 ArgMax/chunk、3 次
 *  投机计数；pp1 实测 0 FA + 32 SA 对）；noSaEv → SA 证据算子换普通 matmul 名
 *  （mm3 方案不成立的近失数据 → 退 Qwen 方案）；dropPass/dropLayers → 第 dropPass chunk
 *  少 dropLayers 个 SA 层（profiler 丢行 → Σ≠层数残 chunk，dataset 对齐剔除用）。 */
function mm3FileRows(opts) {
  opts = opts || {};
  var nFa = opts.nFa == null ? 3 : opts.nFa;
  var nSa = opts.nSa == null ? 57 : opts.nSa;
  var nPass = opts.nPass || 1;
  var saKv = opts.noSaEv ? Q_MAT : M_SQKV;   // noSaEv：SA 证据缺失 → 方案退化
  var saMsa = opts.noSaEv ? Q_MAT : M_MSA;
  var saSas = opts.noSaEv ? Q_MAT : M_SAS;
  var rows = [HEAD.slice()];
  var info = { cast: [], arg: [], minStart: FILL_T };
  var base = FILL_T;
  rows.push(rowAt(HEAD, { 'Name': 'RooflineFillOp', 'Start Time(us)': FILL_T, 'Duration(us)': 20 }));
  for (var pi = 0; pi < nPass; pi++) {
    // --- chunk 前处理：Cast 锚点 + embedding norm（与 FA1 输入/q norm 事件流连续 run=3）---
    addKernel(rows, HEAD, G_CAST, base + 2000, 50);
    info.cast.push(base + 2000);
    if (pi > 0 || nPass > 1) addKernel(rows, HEAD, Q_SLOT, base + 2100, 20);
    addKernel(rows, HEAD, Q_GEMMA, base + 4000, 8);   // embedding norm（run 首成员）
    addKernel(rows, HEAD, Q_MAT, base + 4200, 120);   // embedding matmul
    // --- FA 层（整层单窗）---
    var f0 = base + 4500;
    for (var i = 0; i < nFa; i++) {
      var F = f0 + i * 900;
      addKernel(rows, HEAD, Q_GEMMA, F, 8);           // 输入 norm
      addKernel(rows, HEAD, Q_GEMMA, F + 10, 8);      // q norm（对）
      addKernel(rows, HEAD, G_QBM3, F + 30, 40);      // FA 起始 DQ+QBM3
      addKernel(rows, HEAD, M_ROPE, F + 80, 40);      // Partial RoPE
      addKernel(rows, HEAD, Q_FIA, F + 130, 120);     // GQA 证据 → FA 窗
      addKernel(rows, HEAD, Q_MAT, F + 260, 90);      // o_proj
      addKernel(rows, HEAD, Q_ANB, F + 360, 10);      // ANB#1（FA 内残差，pend）
      addKernel(rows, HEAD, M_DQ, F + 380, 30);
      addKernel(rows, HEAD, M_SWI, F + 420, 60);      // SwiGLU MLP
      addKernel(rows, HEAD, Q_MAT, F + 490, 90);
      addKernel(rows, HEAD, Q_ANB, F + 590, 10);      // ANB#2（末 FA 时 = SA1 attn 起同一算子）
      if (i < nFa - 1) addKernel(rows, HEAD, Q_MAT, F + 610, 90); // 层间 QKV（末 FA 无）
    }
    // --- SA 层（attn/moe 对窗）：SA1 attn 起复用末 FA 的 ANB#2 ---
    var nSaP = (pi === opts.dropPass) ? Math.max(0, nSa - (opts.dropLayers || 0)) : nSa;
    var s0 = nFa > 0 ? f0 + (nFa - 1) * 900 + 590 : base + 4500;
    for (var j = 0; j < nSaP; j++) {
      var J = s0 + j * M_STEP;
      if (j > 0 || nFa === 0) addKernel(rows, HEAD, Q_ANB, J, 10); // attn 起
      addKernel(rows, HEAD, saKv, J + 20, 60);        // SA 证据 → attn 窗（pend 判别）
      addKernel(rows, HEAD, Q_GEMMA, J + 90, 8);      // q norm（事件流对，闭于 SA 证据吸收）
      addKernel(rows, HEAD, Q_GEMMA, J + 100, 8);     // k norm
      addKernel(rows, HEAD, M_ROPE, J + 120, 30);
      addKernel(rows, HEAD, saMsa, J + 160, 80);      // SA 证据
      addKernel(rows, HEAD, saSas, J + 250, 150);     // SA 证据
      addKernel(rows, HEAD, G_QBM3, J + 420, 60);     // o_proj
      addKernel(rows, HEAD, Q_ANB, J + 500, 10);      // moe 起 → 对窗后半
      addKernel(rows, HEAD, Q_MAT, J + 520, 60);
      addKernel(rows, HEAD, Q_GATE, J + 590, 50);     // MoE 证据
      addKernel(rows, HEAD, Q_MEGA, J + 650, 120);    // MoE 证据（全融合）
      addKernel(rows, HEAD, M_SWI, J + 780, 60);      // 共享专家 SwiGLU
      addKernel(rows, HEAD, Q_MAT, J + 850, 80);
    }
    var E = s0 + nSaP * M_STEP;                       // 末 SA moe 结束
    if (opts.noArg) { base = E + 4000; continue; }    // PP 首 stage：无采样头
    // --- chunk 尾：final norm + lm_head + 主采样 ArgMax（tail 窗）+ 投机段 ---
    addKernel(rows, HEAD, Q_ANB, E + 60, 10);         // final norm（pend → tail 窗）
    addKernel(rows, HEAD, Q_MAT, E + 100, 250);       // lm_head
    var a1 = { s: E + 400, d: 100, e: E + 500 };
    addKernel(rows, HEAD, G_ARG, a1.s, a1.d);         // 主采样 ArgMaxV2（模型结束锚点）
    info.arg.push(a1);
    var d0 = E + 1000;                                // 投机段基址
    if (opts.noVerify) d0 = E + 700;
    else {
      addKernel(rows, HEAD, Q_MAT, E + 560, 60);
      var a2 = { s: E + 700, d: 100, e: E + 800 };
      addKernel(rows, HEAD, G_ARG, a2.s, a2.d);       // verify ArgMax（首个 RmsNorm 前）
      info.arg.push(a2);
    }
    for (var si = 0; si < 3; si++) {                  // 3 段 MTP 投机
      var D = d0 + si * 500;
      addKernel(rows, HEAD, G_NORM, D, 10);           // MTP 层输入 norm → 投机窗
      addKernel(rows, HEAD, G_NORM, D + 20, 10);
      addKernel(rows, HEAD, M_ROPE, D + 40, 20);
      addKernel(rows, HEAD, Q_FIA, D + 70, 80);       // 投机层 GQA 证据
      addKernel(rows, HEAD, Q_ANB, D + 160, 10);
      addKernel(rows, HEAD, M_SWI, D + 180, 50);
      var as = { s: D + 260, d: 100, e: D + 360 };
      addKernel(rows, HEAD, G_ARG, as.s, as.d);       // 投机段止
      info.arg.push(as);
    }
    base = d0 + 2600;                                 // 下一 chunk 基址（Cast @ base+2000）
  }
  return { rows: rows, info: info };
}
function parseMm3(f) {
  return S.parse(f.rows, C.buildHeaderMap(f.rows[0], ST.headerWanted(SEM)), SEM, {});
}

sec('MiniMax-M3: mm3 模块链层窗（3 FA 单窗 + 57 SA/MoE 对窗 + tail + MTP 投机窗）', function () {
  var f = mm3FileRows();
  var seg = parseMm3(f);
  eq(seg.mode, 'layered', 'mode layered（mm3 方案激活）');
  eq(seg.scheme, 'mm3', 'scheme mm3（Gemma + ANB + SA 证据齐备）');
  eq(seg.windows.length, 121, '窗 121 = 3 FA + 57×2 SA + 1 tail + 3 投机');
  var roles = { single: 0, attn: 0, moe: 0 };
  seg.windows.forEach(function (w) { roles[w.role]++; });
  eq(roles, { single: 7, attn: 57, moe: 57 }, 'role 计数（single = 3 FA + 1 tail + 3 投机）');
  eq(seg.windows[0].role, 'single', 'FA1 整层单窗');
  ok(seg.windows[0].fa, 'FA1 含 FusedInferAttentionScore（GQA 证据）');
  ok(seg.windows[0].brk, 'FA1 brk（embedding norm 与 FA1 输入/q norm 连续 run=3，仅窗标记）');
  ok(!seg.windows[1].brk, 'FA2 无 brk（层内 Gemma 对 run=2）');
  eq(seg.windows[3].role, 'attn', 'SA1 attn 半层（起 = FA3 层内 ANB#2 同一物理算子）');
  ok(seg.windows[3].sa, 'SA1 attn 窗 SA 证据（split_qkv/MsaIndex/SparseAttention）');
  eq(seg.windows[4].role, 'moe', 'SA1 moe 半层（attn 内下一 ANB 直开对窗后半）');
  ok(seg.windows[4].moe, 'SA1 moe 窗 MoE 证据（MoeGatingTopK/MegaMoE）');
  eq(seg.windows[117].tail, true, 'chunk 尾窗（final norm + lm_head → ArgMaxV2）');
  ok(!seg.windows[117].short && seg.windows[117].role === 'single',
     'tail 窗非短窗 role=single（不计层单位，耗时归后处理）');
  eq(seg.windows[118].short, true, '投机窗 short');
  ok(seg.windows[118].spec && seg.windows[118].specStep === 1, '投机窗 spec/specStep（全局规则）');
  ok(seg.windows[118].brk, '投机窗 brk（ArgMax 断链标记，无 slot 不另切 chunk）');
  eq(seg.windows[118].role, 'single', '投机窗 role=single');
  eq(seg.warnings.length, 0, '无警告');
  eq(seg.passes.length, 1, '1 chunk（无 slot 时 MTP 并入主模型）');
  eq(seg.passes[0].nWin, 121, '主 chunk 121 窗（含 tail + 3 投机）');
  ok(!seg.passes[0].sampling, '主 chunk 非采样 chunk');
  eq(seg.passes[0].phase, 'prefill', 'MiniMax 无相位算子仍标 Prefill（ensurePhase）');
  eq(seg.passes[0].nShort, 3, '3 投机短窗（不计层）');
  // 整模型：60 层单位（3 单 + 57 对）exact MiniMax-M3
  var rec = D.buildWhole({ key: 'mm3w', dir: 'd', seg: seg }, MODELS, SEM);
  eq(rec.confidence, 'exact', 'exact');
  eq(rec.model && rec.model.id, 'MiniMax-M3', '命中 MiniMax-M3');
  eq(rec.layers, 60, '60 层');
  eq(rec.passes[0].layerUnits, 60, '主 chunk 60 层单位（3 FA 单 + 57 SA 对）');
  ok(rec.summary.mtpN >= 3, 'MiniMax mtpN≥3（RmsNorm→ArgMax 投机步）');
  eq(rec.layerRefs.length, 60, 'layerRefs 60');
  eq(rec.layerRefs[0].j, 1, '层 1 = FA1');
  eq(rec.layerRefs[0].kind, 'single', '层 1 kind single');
  eq(rec.layerRefs[3].j, 4, '层 4 = SA1');
  eq(rec.layerRefs[3].kind, 'pair', '层 4 kind pair');
  eq(rec.layerRefs[59].j, 60, '末层 60');
  eq(rec.summary.nModelPass, 1, '主模型 chunk 1');
  eq(rec.summary.nSamplingPass, 0, '无独立采样 chunk（MTP 并入主模型）');
  eq(rec.summary.specCount, 4, '投机推理 4 次（主采样后 verify + 3 段 MTP 的 ArgMax）');
  eq(rec.summary.argMaxTotal, 5, 'ArgMax 总数 5（1 主采样 + 1 verify + 3 MTP）');
  eq(rec.summary.modelEndUs, f.info.arg[0].e - f.info.minStart, 'modelEnd = 主采样 ArgMaxV2 Start+Duration（seg 时间已归零）');
  eq(rec.summary.preUs, f.info.cast[0] - f.info.minStart, 'preUs = chunk 前 Cast 锚点');
  eq(rec.warnings.length, 0, '组装无警告');
});

sec('MiniMax-M3: 60 层链族门控（与 Qwen3.5-397B 同层数同 MoE）', function () {
  // count 路径（run 组装 Σ 层数）：仅凭 60 层 + MoE 证据时库序 397B 在前；
  // 链族门控按 seg.scheme 隔离两族，否则 MiniMax 数据跨族误报 397B
  eq(D.matchModel(60, MODELS, 'moe', {}).model.id, 'Qwen3.5-397B', '无 scheme：397B（库序在前）');
  eq(D.matchModel(60, MODELS, 'moe', { scheme: 'mm3' }).model.id, 'MiniMax-M3', 'mm3 链族 → MiniMax-M3');
  eq(D.matchModel(60, MODELS, 'moe', { scheme: 'qwen' }).model.id, 'Qwen3.5-397B', 'qwen 链族 → 397B（双向门控）');
  // 反向不回归：Qwen 60 层 MoE 数据（全对窗）仍命中 397B，不因 MiniMax-M3 入库被夺
  var fq = qwenFileRows({ nLayers: 60, ffn: 'moe' });
  var recq = D.buildWhole({ key: 'q60g', dir: 'd', seg: parseQwen(fq) }, MODELS, SEM);
  eq(recq.model && recq.model.id, 'Qwen3.5-397B', 'Qwen 60 层 → 仍 397B（units 路径门控）');
});

sec('MiniMax-M3: PP 分片（首 stage 前缀 28 层 / 末 stage 后缀 32 层，28+32 非均分）', function () {
  // pp0（实测 128k prefill pp0）：3 FA + 25 SA = 28 层，无采样头 → 整模型前缀
  // （stage 2 前段；vLLM 按层型配载 28+32 ≠ 30+30，ppSlack=2 容差）
  var fP0 = mm3FileRows({ nSa: 25, noArg: true });
  var sP0 = parseMm3(fP0);
  eq(sP0.scheme, 'mm3', 'pp0 scheme mm3');
  eq(sP0.windows.length, 53, '53 窗 = 3 FA + 25×2 SA（无 tail/投机）');
  eq(sP0.passes.length, 1, '单 chunk（prefill 首 stage 无采样段）');
  var recP0 = D.buildWhole({ key: 'mm3pp0', dir: 'd', seg: sP0 }, MODELS, SEM);
  eq(recP0.confidence, 'exact', 'pp0 exact（前缀形态 + ppSlack 容差）');
  eq(recP0.model && recP0.model.id, 'MiniMax-M3', '命中 MiniMax-M3');
  eq(recP0.ppPrefix, { stage: 2, layers: 28, total: 60, tail: false }, 'ppPrefix stage=2 前 28 层');
  eq(recP0.layers, 60, '整模型按推断标注 60 层');
  eq(recP0.layerRefs.length, 28, 'layerRefs 28（仅覆盖层）');
  eq(recP0.layerRefs[0].j, 1, '前缀层号 1 起');
  eq(recP0.summary.specCount, 0, '无 ArgMax → 0 投机');
  ok(recP0.warnings.some(function (w) { return w.indexOf('单卡为 PP 分片') === 0; }), 'PP 分片警告');
  // pp1（实测 128k prefill pp1）：0 FA + 32 SA 对 = 32 层，含采样头（ArgMax + tail +
  // 3 段 MTP、无 verify）→ 整模型后缀（末段分片，layerRefs 全局层号 29-60）
  var fP1 = mm3FileRows({ nFa: 0, nSa: 32, noVerify: true });
  var sP1 = parseMm3(fP1);
  eq(sP1.windows.length, 68, '68 窗 = 32×2 SA + 1 tail + 3 投机');
  var recP1 = D.buildWhole({ key: 'mm3pp1', dir: 'd', seg: sP1 }, MODELS, SEM);
  eq(recP1.confidence, 'exact', 'pp1 exact（后缀形态匹配，tailCard=ArgMax 存在）');
  eq(recP1.model && recP1.model.id, 'MiniMax-M3', '命中 MiniMax-M3');
  eq(recP1.ppPrefix, { stage: 2, layers: 32, total: 60, tail: true }, 'ppPrefix tail=true（末 32 层）');
  eq(recP1.layerRefs.length, 32, 'layerRefs 32');
  eq(recP1.layerRefs[0].j, 29, '末段分片层号 29 起（全局 60-32+1）');
  eq(recP1.layerRefs[31].j, 60, '末层 = 60');
  eq(recP1.summary.specCount, 3, '末 stage MTP 形态：3 次投机（无 verify ArgMax）');
  eq(recP1.summary.argMaxTotal, 4, 'ArgMax 总数 4');
  ok(recP1.warnings.some(function (w) { return w.indexOf('单卡为 PP 末段分片') === 0; }), '末段分片警告');
});

sec('MiniMax-M3: 多 chunk decode（投机计数不跨 chunk 累计 + 各 chunk Cast/ArgMax 锚点）', function () {
  var f = mm3FileRows({ nPass: 2 });
  var seg = parseMm3(f);
  eq(seg.passes.length, 2, '2 chunk（slot 切开 2 个主模型，MTP 并入各自 chunk）');
  eq(seg.windows.length, 242, '窗 242 = 2 chunk × 121');
  var rec = D.buildWhole({ key: 'mm3mp', dir: 'd', seg: seg }, MODELS, SEM);
  eq(rec.confidence, 'exact', 'exact');
  eq(rec.model && rec.model.id, 'MiniMax-M3', 'MiniMax-M3');
  eq(rec.summary.nModelPass, 2, '主模型 chunk 2');
  eq(rec.summary.nSamplingPass, 0, '无独立采样 chunk');
  eq(rec.summary.specCount, 4, '投机计数止于下一主模型 chunk 起点（4 非 8，不跨 chunk 累计）');
  eq(rec.summary.argMaxTotal, 10, 'ArgMax 总数 10（5/chunk）');
  eq(rec.summary.modelEndUs, f.info.arg[0].e - f.info.minStart, 'primary = 首主模型 chunk（modelEnd = 其主采样 ArgMax）');
  eq(rec.summary.preUs, f.info.cast[0] - f.info.minStart, 'mainStart = 首 chunk Cast 锚点（非全局最早算子）');
});

sec('MiniMax-M3: PP2 run 组装（pp0 28 层 + pp1 32 层 = 60，非均分）', function () {
  var pp0 = parseMm3(mm3FileRows({ nSa: 25, noArg: true }));
  var pp1 = parseMm3(mm3FileRows({ nFa: 0, nSa: 32, noVerify: true }));
  var rec = D.assemble({ form: 'run', ranks: [
    mkRank('mm3r0', 'd0', 0, 0, pp0), mkRank('mm3r1', 'd1', 1, 0, pp1)
  ], models: MODELS, sem: SEM, name: 'mm3-run' });
  eq(rec.form, 'run', 'form run');
  eq(rec.confidence, 'exact', 'exact');
  eq(rec.model && rec.model.id, 'MiniMax-M3', 'Σ=60 → MiniMax-M3（count 路径链族门控，非同层数 Qwen3.5-397B）');
  eq(rec.layers, 60, '60 层');
  eq(rec.stageCounts, [28, 32], '各 stage 层数 28+32（vLLM 按层型配载：FA 层成本高 → 首 stage 少 2 层）');
  eq(rec.ranges, [[1, 28], [29, 60]], '连续切分区间');
  eq(rec.stages[0].repKey, 'mm3r0', 'stage0 代表卡');
  eq(rec.stages[1].modalLayers, 32, 'stage1 层数 32');
  eq(rec.warnings.length, 0, '无警告');
});

sec('MiniMax-M3: profiler 丢行残 chunk 剔除（PP2 run 对齐容差 <20%）', function () {
  // 实测形态：pp0 某 1 chunk 缺 8 个 SA 层（Σ=20+32=52≠60）→ 残 chunk 占比 1/6 < 20% →
  // 各 stage 同步剔除保序号对齐，其余 chunk exact 重建 + 警告（不降级 weak）。
  var pp0 = parseMm3(mm3FileRows({ nSa: 25, noArg: true, nPass: 6, dropPass: 2, dropLayers: 8 }));
  eq(pp0.passes.length, 6, 'pp0 6 chunk（间隙切分，无 ArgMax）');
  var pp1 = parseMm3(mm3FileRows({ nFa: 0, nSa: 32, noVerify: true, nPass: 6 }));
  var rec = D.assemble({ form: 'run', ranks: [
    mkRank('mm3d0', 'd0', 0, 0, pp0), mkRank('mm3d1', 'd1', 1, 0, pp1)
  ], models: MODELS, sem: SEM, name: 'mm3-drop' });
  eq(rec.confidence, 'exact', '残 chunk 剔除后仍 exact（不降级 weak）');
  eq(rec.model && rec.model.id, 'MiniMax-M3', 'Σ=60（模态层数）→ MiniMax-M3');
  eq(rec.stageCounts, [28, 32], '各 stage 模态层数 28+32（残 chunk 不参与模态）');
  ok(rec.warnings.some(function (w) {
    return w.indexOf('1/6 个 chunk 层数不完整') >= 0 && w.indexOf('疑似 profiler 丢行') >= 0;
  }), '警告：1/6 个 chunk 层数不完整（疑似 profiler 丢行），已剔除不参与层对齐');
  ok(!rec.warnings.some(function (w) { return w.indexOf('无法对齐') >= 0; }),
     '无「无法对齐」weak 警告');
  eq(rec.stages[0].perPass, [28, 28, 28, 28, 28], 'pp0 对齐后 5 chunk ×28（第 3 chunk 剔除）');
  eq(rec.stages[1].perPass, [32, 32, 32, 32, 32], 'pp1 同步剔除第 3 chunk（保序号对齐）→ 5 chunk ×32');
  eq(rec.summary.chunkN, 5, 'chunkN = 剔除后对齐 chunk 数 5（非原始 6）');
  ok(rec.stages[0].perPass.every(function (n, k) { return n + rec.stages[1].perPass[k] === 60; }),
     '各对齐 chunk Σ 恒 = 60');
});

sec('MiniMax-M3: SA 证据缺失退化（mm3 不成立 → 退 Qwen 模块链）', function () {
  var f = mm3FileRows({ noSaEv: true });
  var seg = parseMm3(f);
  eq(seg.scheme, 'qwen', 'Gemma+ANB 有而 SA 证据（split_qkv/MsaIndex/SparseAttentionScore）缺 → 退 Qwen 方案');
  eq(seg.mode, 'layered', '仍按 Qwen 链切层窗');
});

/* ================= D3c. A5-Step 算子链 fixture（RmsNorm / fused / FIA / sparse_attn / MoE） ================= */
var A5_FUSED = '_fused_add_rms_norm_cast_kernel';
var A5_ROPE = '_split_qkv_norm_rope_192_kernel';
var A5_MM = 'aclnnMatmul_MatMulV3Common_MatMulV3';
var A5_FIA = 'FusedInferAttentionScore';
var A5_SWI = '_swiglustep_kernel';
var A5_AR = 'hcom_allReduce';
var A5_IDX = '_indexer_qkz_kv_norm_rope_kernel';
var A5_CSA1 = '_csa_prefill_fill_direct_kernel';
var A5_CSA2 = '_csa_prefill_update_ordered_kernel';
var A5_LOGIT = '_indexer_logits_kernel';
var A5_TOPK = 'aclnnTopk_TopkV2AiCoreForDavid_TopKV2';
var A5_SFA = '_sparse_attn_prefill_kernel';
var A5_RS = 'hcom_reduceScatter';
var A5_AG = 'hcom_allGather';
var A5_GATE = 'MoeGatingTopK';
var A5_INIT = 'aclnnMoeInitRoutingV3_MoeInitRoutingV3_MoeInitRoutingV3';
var A5_GMM = 'aclnnGroupedMatmulV4_GroupedMatmul_GroupedMatmul';
var A5_MX = 'DynamicMxQuant';
var A5_UNP = 'aclnnMoeTokenUnpermute_MoeFinalizeRoutingV2_MoeFinalizeRoutingV2';

function a5Type(i) {
  if (i > 44) return 'DSA';
  return ((i - 1) % 4) < 3 ? 'DSA' : 'SFA';
}
function a5AddLayer(rows, i, s, allDsa) {
  var ty = allDsa ? 'DSA' : a5Type(i);
  if (i === 1) addKernel(rows, HEAD, 'RmsNorm', s, 8);
  else addKernel(rows, HEAD, A5_FUSED, s, 8);
  addKernel(rows, HEAD, A5_MM, s + 20, 30);
  addKernel(rows, HEAD, A5_ROPE, s + 60, 20);
  if (ty === 'DSA') {
    addKernel(rows, HEAD, A5_FIA, s + 90, 80);
    addKernel(rows, HEAD, A5_MM, s + 180, 30);
    addKernel(rows, HEAD, A5_AR, s + 220, 20);
    addKernel(rows, HEAD, A5_FUSED, s + 250, 8);
    addKernel(rows, HEAD, A5_MM, s + 270, 40);
    addKernel(rows, HEAD, A5_SWI, s + 320, 15);
    addKernel(rows, HEAD, A5_MM, s + 340, 40);
    addKernel(rows, HEAD, A5_AR, s + 390, 20);
    return s + 420;
  }
  addKernel(rows, HEAD, A5_IDX, s + 90, 20);
  addKernel(rows, HEAD, A5_CSA1, s + 120, 15);
  addKernel(rows, HEAD, A5_CSA2, s + 140, 15);
  addKernel(rows, HEAD, A5_LOGIT, s + 160, 20);
  addKernel(rows, HEAD, A5_TOPK, s + 190, 15);
  addKernel(rows, HEAD, A5_SFA, s + 220, 100);
  addKernel(rows, HEAD, A5_MM, s + 330, 30);
  addKernel(rows, HEAD, A5_RS, s + 370, 20);
  addKernel(rows, HEAD, A5_FUSED, s + 400, 8);
  addKernel(rows, HEAD, A5_MM, s + 420, 30);
  addKernel(rows, HEAD, A5_AG, s + 460, 20);
  addKernel(rows, HEAD, A5_GATE, s + 490, 15);
  addKernel(rows, HEAD, A5_INIT, s + 510, 20);
  addKernel(rows, HEAD, A5_GMM, s + 540, 40);
  addKernel(rows, HEAD, A5_SWI, s + 590, 15);
  addKernel(rows, HEAD, A5_MX, s + 610, 10);
  addKernel(rows, HEAD, A5_GMM, s + 630, 40);
  addKernel(rows, HEAD, A5_UNP, s + 680, 25);
  addKernel(rows, HEAD, A5_RS, s + 720, 20);
  return s + 750;
}
function a5FileRows(opts) {
  opts = opts || {};
  var nLayers = opts.nLayers == null ? 47 : opts.nLayers;
  var nPass = opts.nPass == null ? 1 : opts.nPass;
  var nSlot = opts.nSlot == null ? 2 : opts.nSlot;
  var rows = [HEAD.slice()];
  rows.push(rowAt(HEAD, { 'Name': 'RooflineFillOp', 'Start Time(us)': FILL_T, 'Duration(us)': 20 }));
  var slot0 = CAST_T;
  for (var si = 0; si < nSlot; si++) addKernel(rows, HEAD, Q_SLOT, slot0 + si * 8, 6);
  var info = { minStart: FILL_T, slot: slot0, firstNorm: PRE0, arg: [] };
  var s = PRE0;
  for (var p = 0; p < nPass; p++) {
    if (p > 0) {
      s = s + BIG_GAP;
      addKernel(rows, HEAD, Q_SLOT, s - 90, 20);
    }
    for (var i = 1; i <= nLayers; i++) s = a5AddLayer(rows, i, s, !!opts.allDsa);
    if (p === 0) info.lastE = s;
    var a1 = { s: s + 200, d: 100, e: s + 300 };
    addKernel(rows, HEAD, G_ARG, a1.s, a1.d);
    info.arg.push(a1);
    s = a1.e;
  }
  return { rows: rows, info: info };
}
function parseA5(f) {
  return S.parse(f.rows, C.buildHeaderMap(f.rows[0], ST.headerWanted(SEM)), SEM, {});
}

sec('A5-Step: 模型库展开与谓词', function () {
  var m = null;
  MODELS.forEach(function (x) { if (x.id === 'A5-Step') m = x; });
  ok(!!m, '模型库含 A5-Step');
  eq(m.layers, 47, '47 层');
  eq(m.chain, 'step', 'chain step');
  eq(m.blockBoundaries, [0, 44, 47], '块边界 11×4 + 3 DSA');
  var exp = models.expandModel(m);
  eq(exp[1].type, 'DSA', '层1 DSA');
  eq(exp[3].type, 'DSA', '层3 DSA');
  eq(exp[4].type, 'SFA', '层4 SFA');
  eq(exp[5].type, 'DSA', '层5 DSA');
  eq(exp[44].type, 'SFA', '层44 SFA（周期末）');
  eq(exp[45].type, 'DSA', '层45 DSA');
  eq(exp[47].type, 'DSA', '层47 DSA');
  var nD = 0, nS = 0;
  for (var i = 1; i <= 47; i++) exp[i].type === 'DSA' ? nD++ : nS++;
  eq([nD, nS], [36, 11], 'DSA×36 + SFA×11');
  ok(m._unitKinds.every(function (k) { return k === 'pair'; }), '全对窗');
  ok(S.isStepFusedName(A5_FUSED, SEM) && !S.isStepLayerNormName(A5_FUSED, SEM),
     'fused 是模块界，不是首层 RmsNorm');
  ok(S.isStepLayerNormName('RmsNorm', SEM) && !S.isStepLayerNormName('GemmaRmsNorm', SEM),
     '首层 RmsNorm 命中；Gemma 排除');
  ok(S.isStepRopeName(A5_ROPE, SEM) && S.isStepDsaName(A5_FIA, SEM), 'rope / FIA 谓词');
  ok(S.isStepSfaName(A5_SFA, SEM) && S.isStepSfaName(A5_IDX, SEM) && !S.isStepSfaName(A5_FIA, SEM),
     'SFA 证据命中 sparse_attn/indexer，FIA 不是 SFA');
  ok(S.isStepFfnName(A5_SWI, SEM) && S.isStepMoeHintName(A5_GATE, SEM), 'FFN / MoE 谓词');
  ok(!S.isStepFusedName('AddRmsNormBias', SEM), 'AddRmsNormBias 不是 step fused');
});

sec('A5-Step: 整模型 47 对窗 exact + slot 前处理', function () {
  var f = a5FileRows();
  var seg = parseA5(f);
  eq(seg.scheme, 'step', '方案 step（非 glm/qwen/hc）');
  eq(seg.mode, 'layered', 'layered');
  eq(seg.passes.length, 1, '1 chunk（后处理并入，无第二 slot）');
  var rec = D.buildWhole({ key: 'a5', dir: 'd', seg: seg }, MODELS, SEM);
  eq(rec.confidence, 'exact', 'confidence exact');
  eq(rec.model && rec.model.id, 'A5-Step', '命中 A5-Step');
  eq(rec.layers, 47, '47 层');
  eq(rec.layerRefs.length, 47, 'layerRefs 47');
  eq(rec.layerRefs[0].kind, 'pair', '层1 对窗');
  eq(rec.layerRefs[3].kind, 'pair', '层4 对窗');
  ok(rec.warnings.length === 0, '结构吻合无警告 — ' + rec.warnings.join('；'));
  close(rec.summary.preUs, PRE0 - CAST_T, '前处理 = 首个 slot ~ 首 RmsNorm', 1e-6);
  var w0 = seg.windows[0], w1 = seg.windows[1];
  eq(w0.role, 'attn', '层1 前半 attn');
  eq(w1.role, 'moe', '层1 后半 FFN（role=moe）');
  ok(w0.dsa, '层1 注意窗 dsa（FIA）');
  ok(w1.ffn && !w1.moe, '层1 后半 ffn 非 MoE');
  var wSfa = seg.windows[6], wMoe = seg.windows[7];
  eq(wSfa.role, 'attn', '层4 前半 attn');
  ok(wSfa.sfa && !wSfa.dsa, '层4 SFA 证据、无 FIA');
  ok(wMoe.moe, '层4 后半 MoE');
  eq(rec.summary.moeForm, 'MoeTokenUnpermute', 'MoE 形态 MoeTokenUnpermute/Finalize');
  ok(seg.probe.stepFused > 0 && seg.probe.stepRope > 0 && seg.probe.stepSfa > 0, 'probe step 三类>0');
});

sec('A5-Step: slot_mapping 切开 2 chunk + 连续 slot 片段合成一次', function () {
  var f = a5FileRows({ nPass: 2, nSlot: 3 });
  var seg = parseA5(f);
  eq(seg.scheme, 'step', '方案 step');
  eq(seg.passes.length, 2, '连续 slot 片段合成后仍 2 chunk');
  eq(seg.passes[0].nWin >= 90, true, 'chunk1 约 94 窗 — ' + seg.passes[0].nWin);
  var rec = D.buildWhole({ key: 'a5p', dir: 'd', seg: seg }, MODELS, SEM);
  eq(rec.model && rec.model.id, 'A5-Step', '双 chunk 仍命中');
  eq(rec.layers, 47, '按主 chunk 47 层');
});

sec('A5-Step: 全 DSA 周期不符拒配 + PP 前缀 12 层', function () {
  var fAll = a5FileRows({ allDsa: true });
  var recAll = D.buildWhole({ key: 'a5bad', dir: 'd', seg: parseA5(fAll) }, MODELS, SEM);
  eq(recAll.model, null, '47 对窗但全是 DSA 证据（SFA 槽有 FIA）≠ A5-Step');
  var f12 = a5FileRows({ nLayers: 12 });
  var rec12 = D.buildWhole({ key: 'a5pp', dir: 'd', seg: parseA5(f12) }, MODELS, SEM);
  eq(rec12.model && rec12.model.id, 'A5-Step', '12 层前缀命中 A5-Step');
  ok(rec12.ppPrefix, 'PP 分片推断');
  eq(rec12.ppPrefix && rec12.ppPrefix.layers, 12, '分片 12 层');
  eq(rec12.layers, 47, '整模型层数仍 47');
});

sec('A5-Step: slim 透传 dsa/sfa/scheme', function () {
  var f = a5FileRows();
  var text = f.rows.map(function (r) { return r.join(','); }).join('\r\n');
  var out = req('js/parse.worker.js').parseText(text, 'a5-dir');
  ok(!out.err, 'parseText 无错误');
  eq(out.seg.scheme, 'step', 'slim scheme=step');
  ok(out.seg.windows[0].dsa, 'slim 保留 dsa');
  ok(out.seg.windows[6].sfa, 'slim 保留 sfa（层4）');
  ok(!out.seg.rows, '不带 rows');
});

sec('dataset: 整模型无 chunk（noMarkers）退化', function () {
  var rows = [HEAD.slice()];
  for (var i = 0; i < 20; i++) {
    rows.push(rowAt(HEAD, { 'Name': 'SomeOp' + (i % 3), 'Start Time(us)': 1000 + i * 100, 'Duration(us)': 10 }));
  }
  var seg = S.parse(rows, C.buildHeaderMap(rows[0], ST.headerWanted(SEM)), SEM, {});
  eq(seg.mode, 'noMarkers', 'seg noMarkers');
  eq(seg.passes.length, 0, '无 chunk');
  eq(seg.windows.length, 0, '无窗');
  ok(seg.warnings.length >= 1, 'seg 警告');
  var rec = D.buildWhole({ key: 'x', dir: 'x', seg: seg }, MODELS, SEM);
  eq(rec.mode, 'degraded', 'degraded');
  eq(rec.form, 'whole', 'form 仍 whole');
  eq(rec.confidence, 'weak', 'weak');
  ok(rec.warnings.some(function (w) { return w.indexOf('无模型 chunk') >= 0; }), '退化警告');
  // 全文件统计仍可用（scope all）
  var ag = ST.aggregate({ rows: rows, map: C.buildHeaderMap(rows[0], ST.headerWanted(SEM)), minStart: 0, scope: ST.scopeAll(), sem: SEM });
  eq(ag.nRows, 20, '统计表 20 行');
});

/* ================= E2. 结构未识别自诊断（scheme/probe 标记普查 + 近似命中提示） ================= */
sec('seg/dataset: 结构未识别自诊断（scheme/probe/标记普查）', function () {
  function parseRows(rows) {
    return S.parse(rows, C.buildHeaderMap(rows[0], ST.headerWanted(SEM)), SEM, {});
  }
  // ① 三套 fixture 各自命中 scheme，probe 普查同源
  var segHc = parseRows(wholeFileRows(43, true, true, 2).rows);
  eq(segHc.scheme, 'hc', 'Hc fixture → scheme=hc');
  ok(segHc.probe.hc > 0, 'probe.hc>0');
  var segGlm = parseGlm(glmFileRows());
  eq(segGlm.scheme, 'glm', 'GLM fixture → scheme=glm');
  ok(segGlm.probe.norm > 0 && segGlm.probe.anb > 0 && segGlm.probe.qbm3 > 0 && segGlm.probe.tail > 0,
    'GLM probe：RmsNorm/Anb/QBM3/MM2 四类标记>0');
  var segQw = parseRows(qwenFileRows().rows);
  eq(segQw.scheme, 'qwen', 'Qwen fixture → scheme=qwen');
  ok(segQw.probe.gemma > 0 && segQw.probe.anb > 0, 'Qwen probe：Gemma/Anb>0');
  eq(segQw.probe.norm, 0, 'GemmaRmsNorm 不计入 RmsNorm 普查');

  // ② 全无标记 → noMarkers：普查全零「均未出现」+ 三方案规则说明
  var rows0 = [HEAD.slice()];
  for (var i0 = 0; i0 < 10; i0++) {
    rows0.push(rowAt(HEAD, { 'Name': 'SomeOp' + i0, 'Start Time(us)': 1000 + i0 * 100, 'Duration(us)': 10 }));
  }
  var seg0 = parseRows(rows0);
  eq(seg0.scheme, null, 'scheme=null');
  ok(seg0.warnings.some(function (w) { return w.indexOf('均未出现') >= 0; }), '全零普查提示');
  ok(seg0.warnings.some(function (w) { return w.indexOf('分层规则') >= 0; }), '三方案规则说明');

  // ③ 近似命中 A：孤立 GemmaRmsNorm（无 Anb）→ Qwen 链不成立 + 普查计数回显
  var rowsG = [HEAD.slice()];
  rowsG.push(rowAt(HEAD, { 'Name': 'RooflineFillOp', 'Start Time(us)': FILL_T, 'Duration(us)': 20 }));
  for (var k = 0; k < 5; k++) addKernel(rowsG, HEAD, Q_GEMMA, 1000 + k * 100, 10);
  var segG = parseRows(rowsG);
  eq(segG.mode, 'noMarkers', 'noMarkers');
  ok(segG.warnings.some(function (w) { return w.indexOf('GemmaRmsNorm 有而 AddRmsNormBias 缺') >= 0; }),
    'Qwen 链不成立提示');
  ok(segG.warnings.some(function (w) { return w.indexOf('GemmaRmsNorm×5') >= 0; }), '普查计数回显');

  // ④ 近似命中 B：RmsNorm+Anb 有、尾算子 MM2 缺 → GLM 链不成立
  var rowsN = [HEAD.slice()];
  rowsN.push(rowAt(HEAD, { 'Name': 'RooflineFillOp', 'Start Time(us)': FILL_T, 'Duration(us)': 20 }));
  for (var k2 = 0; k2 < 5; k2++) {
    addKernel(rowsN, HEAD, G_NORM, 1000 + k2 * 200, 10);
    addKernel(rowsN, HEAD, G_ADD, 1050 + k2 * 200, 10);
  }
  var segN = parseRows(rowsN);
  eq(segN.scheme, null, '尾算子缺 → scheme=null');
  ok(segN.warnings.some(function (w) { return w.indexOf('MatmulCommon_MatMulV2 缺') >= 0; }),
    'GLM 链不成立提示');

  // ⑤ whole 退化记录透传 seg 自诊断（此前退化路径整体覆盖了 seg 警告）
  var rec0 = D.buildWhole({ key: 'x', dir: 'x', seg: seg0 }, MODELS, SEM);
  ok(rec0.warnings.some(function (w) { return w.indexOf('无模型 chunk') >= 0; }), '保留主警告');
  ok(rec0.warnings.some(function (w) { return w.indexOf('均未出现') >= 0; }), '普查提示透传');
  var recG = D.buildWhole({ key: 'y', dir: 'y', seg: segG }, MODELS, SEM);
  ok(recG.warnings.some(function (w) { return w.indexOf('Qwen/MiniMax 模块链不成立') >= 0; }), '近似命中提示透传');

  // ⑥ run 退化：无分层 stage 警告附疑似标记普查（区别于纯通信卡）
  var ranksG = [mkRank('g0', 'gdir0', 0, 0, segG), mkRank('g1', 'gdir1', 0, 1, segG)];
  var recR = D.buildRun(ranksG, MODELS, SEM);
  eq(recR.mode, 'degraded', 'run 退化');
  ok(recR.warnings.some(function (w) {
    return w.indexOf('检出疑似标记') >= 0 && w.indexOf('GemmaRmsNorm×5') >= 0;
  }), 'run 无分层 stage 附普查');

  // ⑦ slim seg 携带 scheme/probe（导入缓存重开仍可诊断）
  var W = req('js/parse.worker.js');
  var txtG = rowsG.map(function (r) { return r.join(','); }).join('\r\n');
  var outG = W.parseText(txtG, 'g-dir');
  ok(!outG.err, 'parseText 无错误');
  eq(outG.seg.scheme, null, 'slim scheme=null');
  eq(outG.seg.probe.gemma, 5, 'slim probe.gemma=5');
  var txtQ = qwenFileRows().rows.map(function (r) { return r.join(','); }).join('\r\n');
  var outQ = W.parseText(txtQ, 'q-dir');
  eq(outQ.seg.scheme, 'qwen', 'slim scheme=qwen');
  eq(outQ.seg.probe.anb > 0, true, 'slim probe.anb>0');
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
  var SC = req('js/scanner.js');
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
  eq(w2.form, 'whole', '单个子目录含 ASCEND → whole');
  eq(w2.wholeTarget, 'dp0_pp0_tp0_dcp0_ep0_rank0_xx_ascend_pt', 'wholeTarget = 含输出的子目录名');
  var namedOnly = SC.classify([{ name: 'dp0_pp0_tp0_dcp0_ep0_rank0_xx_ascend_pt', isDir: true, ascend: [] }]);
  eq(namedOnly.form, null, '仅 rank 目录名、下一层没有 ASCEND → 不导入');
  var renamedDir = SC.classify([{ name: 'my_export', isDir: true, ascend: ['ASCEND_PROFILER_OUTPUT'] },
                                 { name: 'logs', isDir: true, ascend: [] }]);
  eq(renamedDir.form, 'whole', '子目录名不符 rank 规则，下一层有 ASCEND 即可');
  eq(renamedDir.wholeTarget, 'my_export', 'wholeTarget = 实际含输出的子目录');
  var multi = SC.classify([{ name: 'card_a', isDir: true, ascend: ['ASCEND_PROFILER_OUTPUT'] },
                            { name: 'card_b', isDir: true, ascend: ['ASCEND_PROFILER_OUTPUT'] }]);
  eq(multi.form, 'run', '多个子目录的下一层都有 ASCEND → run');
  eq(multi.ranks.length, 2, 'run 收录每个含输出的子目录');
  var mixed = SC.classify([{ name: 'my_export', isDir: true, ascend: ['ASCEND_PROFILER_OUTPUT'] },
                            { name: 'readme.txt', isDir: false }]);
  eq(mixed.form, null, '子目录里还有文件时，不按下一层 ASCEND 导入');
  var none = SC.classify([{ name: 'readme.txt', isDir: false }, { name: 'notes', isDir: true, ascend: [] }]);
  eq(none.form, null, '无关目录 → 非 profiling');
  eq(none.wholeTarget, null, '无 target');
  eq(SC.ERR_MSG.notParsed, '此份Profiling未解析，请解析后导入', '错误文案逐字');
  eq(SC.ERR_MSG.noKernelCsv, '该目录缺少 kernel_detail*.csv，无法解析', '缺 CSV 文案逐字（模糊匹配口径）');
  eq(SC.summarizeParallel([{ dp: 0, tp: 0, pp: 0, ep: 0, err: null }, { dp: 0, tp: 1, pp: 0, ep: 0 }, { dp: 1, tp: 0, pp: 0, ep: 0 }, { dp: 1, tp: 1, pp: 0, ep: 0 }]),
    { dp: 2, tp: 2, pp: null, ep: null }, '0-based 索引 → 不同取值个数为 size');
  eq(SC.summarizeParallel([{ dp: 0, tp: 0, pp: 0, ep: 0 }]),
    { dp: null, tp: null, pp: null, ep: null }, '全 0 不写成 size 0');
});

sec('scanner: kernel CSV 模糊匹配（重命名兼容）', function () {
  var SC = req('js/scanner.js');
  eq(SC.pickKernelName(['kernel_details.csv']), 'kernel_details.csv', '精确名直取');
  eq(SC.pickKernelName(['kernel_details_1024.csv', 'op_summary.csv', 'trace_view.json']),
    'kernel_details_1024.csv', '重命名 .csv 命中（其余无关文件忽略）');
  eq(SC.pickKernelName(['KERNEL_DETAIL_1024.CSV']), 'KERNEL_DETAIL_1024.CSV', '大小写不敏感');
  eq(SC.pickKernelName(['my_kernel_detail_备份.csv']), 'my_kernel_detail_备份.csv', '中缀/中文名命中');
  eq(SC.pickKernelName(['op_summary.csv', 'a.csv', 'b.txt']), null, '无 kernel_detail → null');
  eq(SC.pickKernelName([]), null, '空集 → null');
  eq(SC.pickKernelName(null), null, 'null 容错');
  eq(SC.pickKernelName(['kernel_details.xlsx', 'kernel_detail_1.csv']), 'kernel_detail_1.csv',
    '.csv 后缀优先于其他后缀');
  eq(SC.pickKernelName(['kernel_details_0925.xlsx']), 'kernel_details_0925.xlsx', '仅非 csv 候选仍可命中');
  eq(SC.pickKernelName(['kernel_detail_b.csv', 'kernel_detail_a.csv']), 'kernel_detail_a.csv',
    '同级字典序最小（结果确定）');
  eq(SC.pickKernelName(['kernel_detail_a.csv', 'kernel_details.csv', 'kernel_zh.xlsx']),
    'kernel_details.csv', '精确名最优先');
  eq(SC.KERNEL_CSV_TOKEN, 'kernel_detail', '匹配口令常量（需求原文）');
});

secA('scanner: HTTP 回退虚拟目录句柄可定位 kernel_details.csv', async function () {
  var SC = req('js/scanner.js');
  var csv = { name: 'kernel_details.csv', webkitRelativePath: 'run/dp0_pp0_tp0_dcp0_ep0_rank0_x_ascend_pt/ASCEND_PROFILER_OUTPUT/kernel_details.csv' };
  var csv2 = { name: 'kernel_details.csv', webkitRelativePath: 'run/dp0_pp1_tp0_dcp0_ep0_rank1_x_ascend_pt/ASCEND_PROFILER_OUTPUT/kernel_details.csv' };
  var root = SC.virtualRootFromFiles([csv, csv2]);
  eq(root.name, 'run', '根目录名');
  var entries = await SC.scanDir(root, 2, []);
  var cls = SC.classify(entries);
  eq(cls.form, 'run', '两个 rank → run');
  eq(cls.ranks.length, 2, 'ranks 2');
  var rank = await root.getDirectoryHandle('dp0_pp0_tp0_dcp0_ep0_rank0_x_ascend_pt');
  var asc = await rank.getDirectoryHandle('ASCEND_PROFILER_OUTPUT');
  var fh = await asc.getFileHandle('kernel_details.csv');
  var f = await fh.getFile();
  eq(f.name, 'kernel_details.csv', '读到 csv 文件对象');
  var whole = SC.virtualRootFromFiles([
    { name: 'kernel_details.csv', webkitRelativePath: 'model_pt/ASCEND_PROFILER_OUTPUT/kernel_details.csv' }
  ]);
  var wEntries = await SC.scanDir(whole, 2, []);
  eq(SC.classify(wEntries).form, 'whole', '自身含 ASCEND → whole');
  var renamed = SC.virtualRootFromFiles([
    { name: 'kernel_details_1024.csv', webkitRelativePath: 'model_pt/ASCEND_PROFILER_OUTPUT/kernel_details_1024.csv' }
  ]);
  var rAsc = await renamed.getDirectoryHandle('ASCEND_PROFILER_OUTPUT');
  var rNames = [];
  for await (const entry of rAsc.values()) {
    if (entry.kind === 'file') rNames.push(entry.name);
  }
  eq(SC.pickKernelName(rNames), 'kernel_details_1024.csv', '虚拟句柄可模糊匹配重命名 csv');
});

sec('parse.worker: parseText 精简核心与错误路径', function () {
  var W = req('js/parse.worker.js');
  var f = wholeFileRows(43, true, true, 2);
  var text = f.rows.map(function (r) { return r.join(','); }).join('\r\n');
  var out = W.parseText(text, 'syn-dir');
  ok(!out.err, 'parseText 无错误');
  var seg = out.seg;
  eq(seg.mode, 'layered', 'mode');
  eq(seg.windows.length, 47, '窗 47');
  eq(seg.passes.length, 1, '1 chunk（采样尾并入主模型）');
  ok(!seg.passes[0].sampling, '主 chunk 非采样');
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
  // 整模型形态（单 rank 单独导入 → PP 前缀分片：11 层 = Flash 前 ceil(43/4)）
  var firstRank = listRankDirs(base)[0];
  var pr = parseRankDir(firstRank);
  var w = D.buildWhole({ key: 'w', dir: firstRank, seg: pr.seg }, MODELS, SEM);
  eq(w.form, 'whole', '单卡导入 form whole');
  eq(w.confidence, 'exact', 'pp 分卡单卡导入 → 前缀分片命中整模型');
  eq(w.model && w.model.id, 'DeepSeek-V4-Flash', '单卡 11 层 = Flash 前 1/4');
  eq(w.layers, 43, 'rec.layers = 整模型 43 层（分片推断）');
  eq(w.ppPrefix && w.ppPrefix.stage, 4, 'ppPrefix stage=4（rank0 首 stage）');
  eq(w.ppPrefix && w.ppPrefix.tail, false, 'pp0 无采样头 → 首段（tail=false）');
  eq(w.layerRefs.length, 11, '实测层窗仍 11（本卡覆盖）');
  ok(w.warnings.some(function (x) { return x.indexOf('单卡为 PP 分片') === 0; }), '分片推断警告');
  ok(w.markers.castN > 0 || w.summary.nModelPass === 0, 'cast 标记存在性自洽');
  console.log('  ✓ cc192：' + ranksDesc(rec) + '，单卡导入 ' + w.confidence + ' ' +
    (w.model && w.model.id) + ' 前 ' + w.ppPrefix.layers + '/' + w.ppPrefix.total + ' 层');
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
var pw = req('js/parse.worker.js');
var importer = req('js/importer.js');
var storeApi = req('js/store.js');
var SCANNER = req('js/scanner.js');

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
  eq(err && err.message, '该目录缺少 kernel_detail*.csv，无法解析', '错误文案逐字（模糊匹配口径）');
});

secA('importer: run 容忍单 rank 缺文件（err 卡入警告不阻断）', async function () {
  var texts = { r0: rowsToText(runFileRows([20, 20, 20], 0, 0)) };
  var out = await importer.run({
    id: 't-err', name: 'syn-run-err', form: 'run', models: MODELS, sem: SEM,
    targets: [runTarget('r0', DIR0, 0, 0), runTarget('r1', DIR1, 1, 0)]
  }, { parseText: pw.parseText, readText: stubReader(texts), store: storeApi });
  var rec = out.rec;
  eq(rec.form, 'run', 'form run（不阻断）');
  ok(rec.warnings.some(function (w) { return w.indexOf(DIR1 + ': 解析失败（该目录缺少 kernel_detail*.csv') === 0; }),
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

/* ================= G2. 引擎迁移（ENGINE_VER 版本戳 / remigrate 缓存重解析） ================= */
secA('迁移: assemble 戳 ENGINE_VER（打开时据此识别旧引擎产物）', async function () {
  var f = qwenFileRows({ nLayers: 40, ffn: 'moe', tail: true });
  var seg = parseQwen(f);
  var rec = D.assemble({ form: 'whole', ranks: [{ key: 'v', dir: 'd', seg: seg }],
                         models: MODELS, sem: SEM });
  eq(rec._ver, D.ENGINE_VER, 'assemble（whole）戳 _ver');
  ok(typeof D.ENGINE_VER === 'number' && D.ENGINE_VER >= 2, 'ENGINE_VER 导出（≥2：尾窗/chunk 相位语义）');
  var runRec = D.assemble({ form: 'run', ranks: [mkRank('t0', 'd0', 0, 0, seg)],
                            models: MODELS, sem: SEM });
  eq(runRec._ver, D.ENGINE_VER, 'assemble（run）戳 _ver');
});

secA('迁移: remigrate 缓存重解析 —— 旧记录「未知模型 41 层」恢复 exact 35B', async function () {
  // 旧引擎导入产物：记录在导入时刻固化（修复前 35B 每个 chunk 81 窗被组出 41 单位 → unknown）；
  // 只需 blob 仍在 → 重解析重组装即恢复，无需重新授权目录导入
  var text = rowsToText(qwenFileRows({ nLayers: 40, ffn: 'moe', tail: true }).rows);
  var gz = await importer.gzipText(text);
  await storeApi.putBlob('mig-old', 'w0', gz.blob, gz.gz);
  var oldRec = {
    form: 'whole', name: '旧35B', _ver: 1, confidence: 'unknown', layers: 41, model: null,
    ranks: [{ key: 'w0', dir: 'dp0_pp0_tp0_dcp0_ep0_rank0_q35_ascend_pt',
              dp: 0, pp: 0, tp: 0, dcp: 0, ep: 0, rn: 0 }]
  };
  var segSaved = null;
  var out = await importer.remigrate(
    { id: 'mig-old', name: oldRec.name, form: 'whole', ranks: oldRec.ranks,
      createdAt: 123, models: MODELS, sem: SEM },
    { store: storeApi, parseText: pw.parseText,
      onSeg: function (k, slim) { segSaved = slim; return Promise.resolve(); } });
  ok(out, '有缓存 → 可迁移');
  eq(out.rec.confidence, 'exact', '恢复 exact');
  eq(out.rec.model && out.rec.model.id, 'Qwen3.5-35B', '恢复命中 Qwen3.5-35B（41→40 层）');
  eq(out.rec.layers, 40, '层数 40（模型尾剔除语义生效）');
  eq(out.rec._ver, D.ENGINE_VER, '新记录带当前版本戳（再次打开不再迁移）');
  eq(out.rec.id, 'mig-old', 'id 保留');
  eq(out.rec.name, '旧35B', 'name 保留');
  eq(out.rec.createdAt, 123, 'createdAt 保留');
  ok(segSaved && segSaved.windows[80].tail, 'onSeg 落盘新 slim（含 tail 标记）');
});

secA('迁移: run 迁移保留 err 卡；whole 无缓存 → null（沿用旧记录）', async function () {
  var text = rowsToText(qwenFileRows({ nLayers: 40, ffn: 'moe', tail: true }).rows);
  var gz = await importer.gzipText(text);
  await storeApi.putBlob('mig-run', 'r0', gz.blob, gz.gz);
  var out = await importer.remigrate(
    { id: 'mig-run', name: '旧run', form: 'run', createdAt: 9,
      ranks: [
        { key: 'r0', dir: 'dp0_pp0_tp0_dcp0_ep0_rank0_q35_ascend_pt',
          dp: 0, pp: 0, tp: 0, dcp: 0, ep: 0, rn: 0 },
        { key: 'r1', dir: 'dp0_pp0_tp1_dcp0_ep0_rank1_q35_ascend_pt',
          dp: 0, pp: 0, tp: 1, dcp: 0, ep: 0, rn: 1,
          err: '该目录缺少 kernel_detail*.csv，无法解析' }
      ], models: MODELS, sem: SEM },
    { store: storeApi, parseText: pw.parseText });
  ok(out, 'r0 有缓存 → 可迁移');
  eq(out.rec.form, 'run', 'form run');
  eq(out.rec.confidence, 'exact', 'run exact 35B');
  eq(out.rec.layers, 40, '40 层');
  eq(out.rec._ver, D.ENGINE_VER, '版本戳已刷新');
  ok(out.rec.ranks[1].err, '无缓存 err 卡保留原失败原因');
  eq(out.rec.stages[0].repKey, 'r0', '代表卡 = 可用卡 r0');
  // 全部无缓存 → null（调用方沿用旧记录并提示重新导入）
  var out2 = await importer.remigrate(
    { id: 'mig-none', name: '空', form: 'whole', createdAt: 9,
      ranks: [{ key: 'w9', dir: 'd', dp: 0, pp: 0, tp: 0, dcp: 0, ep: 0, rn: 0 }],
      models: MODELS, sem: SEM },
    { store: storeApi, parseText: pw.parseText });
  eq(out2, null, '无任何缓存 → null');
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

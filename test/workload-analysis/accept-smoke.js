/* accept-smoke.js — 浏览器无头验收（Chrome CDP + Node ≥22 内置 fetch/WebSocket）
 *
 * 用途：file:// 双击路径的真实页面冒烟 —— 脚本加载、PA.boot 自启动、空态画廊；
 * 再注入多套合成数据（whole/run Flash 回归、GLM5.1 算子链/A3/PP 分片、Qwen3.5
 * 27B/122B/35B run、MiniMax-M3 整模型/PP 末段、DeepSeek-V4-Flash 层型证据/MoE
 * 形态/MTP 投机步、退化 whole 与旧缓存回归）走真实 ui.mount 渲染管线，校验结构
 * 树 / 条带 / 统计表 DOM 结果与引擎 rec 断言。
 *
 * 运行（仓库根）：node test/workload-analysis/accept-smoke.js
 *   自动找 Chrome；可用 CHROME 环境变量指定。
 * 退出码：0 全过 / 1 任一断言或页面错误
 */
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const PORT = 9337;
const REPO = path.join(__dirname, '..', '..');
const PAGE = path.join(REPO, 'frontend', 'workload-analysis', 'index.html');
const FILE_URL = 'file://' + PAGE.replace(/\\/g, '/');
function resolveChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  const cands = [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
  ];
  for (const p of cands) if (fs.existsSync(p)) return p;
  return 'google-chrome';
}
const CHROME = resolveChrome();
const PROFILE = path.join(process.env.TEMP || '/tmp', 'pa-accept-' + Date.now());

let failed = 0;
function ok(cond, msg, extra) {
  if (cond) console.log('  ✓ ' + msg);
  else { failed++; console.error('  ✗ ' + msg + (extra != null ? ' — ' + JSON.stringify(extra) : '')); }
}

/* ---------------- CDP 客户端 ---------------- */
async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  const pending = new Map();
  let id = 0;
  const events = [];
  await new Promise((res, rej) => {
    ws.onopen = res;
    ws.onerror = () => rej(new Error('ws 连接失败 ' + wsUrl));
  });
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id != null) {
      const p = pending.get(m.id);
      if (p) { pending.delete(m.id); m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result); }
    } else if (m.method) events.push(m);
  };
  return {
    ws,
    events,
    send(method, params) {
      return new Promise((resolve, reject) => {
        const mid = ++id;
        pending.set(mid, { resolve, reject });
        ws.send(JSON.stringify({ id: mid, method, params: params || {} }));
      });
    },
    close() { try { ws.close(); } catch (e) { } }
  };
}

async function evalJS(cdp, expr, awaitPromise) {
  const r = await cdp.send('Runtime.evaluate', {
    expression: expr, awaitPromise: !!awaitPromise, returnByValue: true
  });
  if (r.exceptionDetails) {
    throw new Error('页面异常: ' + (r.exceptionDetails.exception ?
      (r.exceptionDetails.exception.description || r.exceptionDetails.exception.value)
      : r.exceptionDetails.text));
  }
  return r.result && r.result.value;
}

async function waitFor(cdp, expr, ms) {
  for (let i = 0; i < ms / 100; i++) {
    try { if (await evalJS(cdp, expr)) return true; } catch (e) { }
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}
function dlgBtns(cdp) { // 当前对话框按钮文本列表
  return evalJS(cdp, `[].slice.call(document.querySelectorAll('#dgFoot button')).map(function(b){return b.textContent;})`);
}

/* ---------------- 页面内合成场景（与 test.js fixture 同构） ---------------- */
const SCEN = String.raw`
(async function () {
  var PA = window.PA, out = { err: null };
  var HEAD = ['Name','Start Time(us)','Duration(us)','Input Shapes',
    'aic_mac_time(us)','aic_mac_ratio','aic_scalar_ratio','aic_mte1_ratio',
    'aic_mte2_ratio','aic_fixpipe_ratio','aiv_vec_ratio','aiv_scalar_ratio',
    'aiv_mte2_ratio','aiv_mte3_ratio','aic_scalar_time(us)','aic_mte1_time(us)',
    'aic_mte2_time(us)','aic_fixpipe_time(us)','aiv_vec_time(us)',
    'aiv_scalar_time(us)','aiv_mte2_time(us)','aiv_mte3_time(us)','aiv_time(us)'];
  function rowAt(vals) {
    var r = new Array(HEAD.length).fill('');
    for (var k in vals) { var i = HEAD.indexOf(k); if (i >= 0) r[i] = vals[k]; }
    return r;
  }
  function addWin(rows, preS, d, kind) {
    var f = kind ? ['MegaMoeMoeGatingTopKHashFusionOp','MegaMoeExpertsAiCoreOp']
                 : ['SparseAttentionSparseAttnSoftmaxFusionOp','QuantMatmulWeightNzOp'];
    rows.push(rowAt({ 'Name':'HcPre','Start Time(us)':preS,'Duration(us)':0 }));
    // 合成 ratio：attn 算子 aic_mac 高、MoE 算子 aiv_vec 高 → 行内最高分色可断言
    rows.push(rowAt({ 'Name':f[0],'Start Time(us)':preS+d/2,'Duration(us)':10,
      'aic_mac_ratio': kind ? 0.25 : 0.95, 'aiv_vec_ratio': kind ? 0.8 : 0.15 }));
    rows.push(rowAt({ 'Name':f[1],'Start Time(us)':preS+d*3/4,'Duration(us)':10,
      'aic_mac_ratio': kind ? 0.2 : 0.85, 'aiv_vec_ratio': kind ? 0.85 : 0.1 }));
    rows.push(rowAt({ 'Name':'HcPost','Start Time(us)':preS+d,'Duration(us)':0 }));
    return { s: preS, e: preS + d };
  }
  function addWindowsRun(rows, nWin, firstPre, d) {
    var pre = firstPre, lastE = 0;
    for (var i = 0; i < nWin; i++) { lastE = addWin(rows, pre, d, (i % 2) === 1).e; pre += d + 35; }
    return lastE;
  }
  function addKernel(rows, nm, s, d) {
    rows.push(rowAt({ 'Name': nm, 'Start Time(us)': s, 'Duration(us)': d }));
  }
  function csvOf(rows) { return HEAD.join(',') + '\n' + rows.map(function (r) { return r.join(','); }).join('\n'); }
  /* 旧版工具链表头（GLM5.1 A3 双机 2026-06 实测形态）：kernel_details.csv 无任何
   * aic/aiv 利用率列 → 统计表应呈现「未采集」提示而非静默缺列。行仍由 rowAt 按
   * 全 HEAD 构建（前 4 列对齐，多余字段被表头映射忽略）。 */
  var HEAD_NU = ['Name', 'Start Time(us)', 'Duration(us)', 'Input Shapes'];
  function csvOfNoUtil(rows) { return HEAD_NU.join(',') + '\n' + rows.map(function (r) { return r.join(','); }).join('\n'); }
  function phaseTileLabels() {
    return [].slice.call(document.querySelectorAll('#modbar .mb-ph .nm')).map(function (e) {
      return e.textContent;
    });
  }
  function buildWhole(nHalf, nArgAfter) {
    var rows = [];
    addKernel(rows, 'RooflineFillOp', 100, 20);          // 首行 → minStart=100
    addKernel(rows, 'GeScalar_CastAiCore_Cast', 2000, 50);
    var lastE = addWindowsRun(rows, nHalf, 4000, 4000);
    for (var i = 0; i < nArgAfter; i++) {
      addKernel(rows, 'ArgMaxV2AiCore_ArgMaxV2', lastE + 2000 + i * 30000, 50);
    }
    return csvOf(rows);
  }
  function mountWhole(id) {
    var text = buildWhole(86, 2);
    var full = PA.parse.parseFull(text, 'w0');
    var slim = PA.parse.parseText(text, 'w0').seg;
    var rec = PA.dataset.assemble({ form: 'whole', ranks: [{ key: 'w0', dir: '合成', seg: slim }],
                                    models: PA.models.MODELS, sem: PA.models.SEMANTICS });
    var vm = { id: id, rec: rec, meta: { name: '合成·整模型' }, segs: new Map([['w0', full]]) };
    PA.ui.mount(vm);
    return {
      rec: { form: rec.form, conf: rec.confidence, model: rec.model && rec.model.id, layers: rec.layers,
             primaryIdx: rec.primaryIdx, nPass: rec.passes.length,
             modelStartUs: rec.summary.modelStartUs, preUs: rec.summary.preUs,
             specCount: rec.summary.specCount, argMaxTotal: rec.summary.argMaxTotal,
             warns: rec.warnings.length, mode: rec.mode },
      dom: {
        tRows: document.querySelectorAll('#tree .t-row').length,
        bandTitle: (document.getElementById('bandTitle') || {}).textContent,
        bandStat: (document.getElementById('bandStat') || {}).textContent,
        legend: (document.getElementById('legend') || {}).textContent || '',
        tabRows: document.querySelectorAll('#tabWrap tbody tr').length,
        foot: (function () { var f = document.querySelector('#tabWrap tfoot'); return f && f.textContent; })(),
        scopeBtns: document.querySelectorAll('#scopeSeg button').length,
        phaseTiles: phaseTileLabels()
      }
    };
  }
  function mountRun(id) {
    // pp0: 3 chunk × 22 半窗 → 11 层；pp1: 3 chunk × 64 半窗 → 32 层；Σ = 43 exact
    function rankSeg(text) { return PA.parse.parseText(text, 'r').seg; }
    var r0 = [];
    var pre0 = 4000;
    for (var i = 0; i < 3; i++) {
      if (i === 0) addKernel(r0, 'RooflineFillOp', 100, 20);
      else addKernel(r0, '_compute_slot_mapping_kernel', pre0 - 200, 20);
      pre0 = addWindowsRun(r0, 22, pre0, 4000) + 30000;
    }
    var r1 = [];
    var pre1 = 4000;
    for (var j = 0; j < 3; j++) {
      if (j === 0) addKernel(r1, 'RooflineFillOp', 100, 20);
      else addKernel(r1, '_compute_slot_mapping_kernel', pre1 - 200, 20);
      pre1 = addWindowsRun(r1, 64, pre1, 4000) + 30000;
    }
    var s0 = rankSeg(csvOf(r0)), s1 = rankSeg(csvOf(r1));
    var f0 = PA.parse.parseFull(csvOf(r0), 'r0'), f1 = PA.parse.parseFull(csvOf(r1), 'r1');
    var rec = PA.dataset.assemble({ form: 'run', name: 'syn-run', ranks: [
      { key: 'r0', dir: 'pp0_0_rank0', dp: 0, pp: 0, tp: 0, dcp: 0, ep: 0, rn: 0, seg: s0 },
      { key: 'r1', dir: 'pp1_0_rank0', dp: 0, pp: 1, tp: 0, dcp: 0, ep: 0, rn: 0, seg: s1 }
    ], models: PA.models.MODELS, sem: PA.models.SEMANTICS });
    var vm = { id: id, rec: rec, meta: { name: '合成·run' }, segs: new Map([['r0', f0], ['r1', f1]]) };
    PA.ui.mount(vm);
    return {
      rec: { form: rec.form, conf: rec.confidence, model: rec.model && rec.model.id, layers: rec.layers,
             nStage: rec.summary.nStage, chunkN: rec.summary.chunkN,
             ranges: JSON.parse(JSON.stringify(rec.ranges)),
             stageCounts: JSON.parse(JSON.stringify(rec.stageCounts)), warns: rec.warnings.length },
      dom: {
        tRows: document.querySelectorAll('#tree .t-row').length,
        bandTitle: (document.getElementById('bandTitle') || {}).textContent,
        bandStat: (document.getElementById('bandStat') || {}).textContent,
        legend: (document.getElementById('legend') || {}).textContent || '',
        tabRows: document.querySelectorAll('#tabWrap tbody tr').length,
        archCells: document.querySelectorAll('#arch .arch-cell').length,
        archNote: (document.getElementById('archNote') || {}).textContent || '',
        modChips: document.querySelectorAll('#modbar .mc').length,
        modTopHi: !!document.querySelector('#modbar .mc.hi .badge'),
        modText: (document.getElementById('modbar') || {}).textContent || '',
        phaseTiles: phaseTileLabels()
      }
    };
  }
  function mountGlm(id) {
    // GLM5.1 算子链合成：3 Dense 层（整层单窗）+ 75 DSA+MoE 层（对窗）= 153 窗 / 78 层
    var SLICE='aclnnContiguous_SliceAiCore_Slice', NORM='aclnnRmsNorm_RmsNormAiCore_RmsNorm',
        ADD='aclnnAddRmsNormBias_AddRmsNormBiasAiCore_AddRmsNormBias',
        QBM3='aclnnQuantBatchMatmulV3_Qbm3AiCore_QuantBatchMatmulV3',
        MM2='aclnnMatmul_MatmulCommon_MatMulV2',
        IDX='LightningIndexerAiCore_LightningIndexer', SFA='SparseFlashAttentionAiCore_SparseFlashAttention',
        GATE='MoeGatingTopKAiCore_MoeGatingTopK', DISP='DispatchFFNCombineAiCore_DispatchFFNCombine',
        SWI='SwiGLUFfAiCore_SwiGLU';
    var DD=3500, DA=3000, DM=2500, IG=35;
    var rows = [];
    addKernel(rows, 'RooflineFillOp', 100, 20);           // 首行 → minStart=100
    addKernel(rows, 'GeScalar_CastAiCore_Cast', 2000, 50);
    var base = 4000;
    for (var i = 1; i <= 78; i++) {
      var s = base, hasSlice = (i === 1 || i === 4);
      if (hasSlice) addKernel(rows, SLICE, s, 5);          // 层起点（可选，早于 RmsNorm）
      addKernel(rows, NORM, s + 10, 8);
      if (i <= 3) { // Dense：无 QBM3、AddRmsNormBias 后无 MoE 提示 → 整层单窗
        addKernel(rows, SWI, s + 100, 50);
        addKernel(rows, ADD, s + 1700, 10);
        addKernel(rows, SWI, s + 1800, 55);
        addKernel(rows, MM2, s + DD, 20);
        base = s + DD + 20 + IG;
      } else {      // DSA+MoE：QBM3 封注意半层 → AddRmsNormBias 起 MoE 半层 → MM2 层尾
        addKernel(rows, IDX, s + 100, 40);
        addKernel(rows, SFA, s + 600, 400);
        addKernel(rows, QBM3, s + DA, 15);
        addKernel(rows, ADD, s + DA + IG, 10);
        addKernel(rows, GATE, s + DA + IG + 65, 30);
        addKernel(rows, DISP, s + DA + IG + 165, 200);
        addKernel(rows, MM2, s + DA + IG + DM, 20);
        base = s + DA + IG + DM + 20 + IG;
      }
    }
    for (var a = 0; a < 3; a++) addKernel(rows, 'ArgMaxV2AiCore_ArgMaxV2', base - IG + 500 + a * 400, 100);
    var text = csvOf(rows);
    var full = PA.parse.parseFull(text, 'g0');
    var slim = PA.parse.parseText(text, 'g0').seg;
    var rec = PA.dataset.assemble({ form: 'whole', ranks: [{ key: 'g0', dir: '合成GLM', seg: slim }],
                                    models: PA.models.MODELS, sem: PA.models.SEMANTICS });
    PA.ui.mount({ id: id, rec: rec, meta: { name: '合成·GLM5.1' }, segs: new Map([['g0', full]]) });
    function rowOf(g) {
      return [].slice.call(document.querySelectorAll('#tree .t-row')).filter(function (r) {
        var lb = r.querySelector('.lb');
        return lb && lb.textContent === '层 ' + g;
      })[0] || null;
    }
    function tagOfRow(r) { var t = r && r.querySelector('.tag'); return t ? t.textContent : null; }
    function phaseText(r) { var c = r ? r.parentNode.querySelector('.t-children') : null; return c ? c.textContent : ''; }
    var r1 = rowOf(1), r2 = rowOf(2), r4 = rowOf(4);
    var arch = [].slice.call(document.querySelectorAll('#arch .arch-cell'));
    return {
      rec: { form: rec.form, conf: rec.confidence, model: rec.model && rec.model.id, layers: rec.layers,
             primaryIdx: rec.primaryIdx, nPass: rec.passes.length, nWin: slim.windows.length,
             specCount: rec.summary.specCount, argMaxTotal: rec.summary.argMaxTotal,
             postUs: rec.summary.postUs, preUs: rec.summary.preUs, warns: rec.warnings.length },
      dom: {
        archCells: arch.length,
        archMeta: (document.getElementById('archMeta') || {}).textContent || '',
        archNote: (document.getElementById('archNote') || {}).textContent || '',
        archTitle1: arch[0] ? arch[0].title : null,
        archTitle4: arch[3] ? arch[3].title : null,
        modText: (document.getElementById('modbar') || {}).textContent || '',
        summText: (document.getElementById('summbar') || {}).textContent || '',
        bandStat: (document.getElementById('bandStat') || {}).textContent || '',
        legend: (document.getElementById('legend') || {}).textContent || '',
        l1: r1 ? r1.querySelector('.lb').textContent : null, tag1: tagOfRow(r1), phase1: phaseText(r1),
        tag2: tagOfRow(r2),
        l4: r4 ? r4.querySelector('.lb').textContent : null, tag4: tagOfRow(r4), phase4: phaseText(r4),
        phaseTiles: phaseTileLabels()
      }
    };
  }
  function glmA3Rows(nLayers, nArg) {
    // GLM5.1 A3 层链行合成（nLayers 层：前 3 Dense 单窗 + 其余 DSA+MoE 对窗；
    // nArg 个 ArgMax 收尾。mountGlmA3（整模型 78 层）与 mountGlmA3Shard（PP 分片）
    // 共用。
    var SLICE='aclnnContiguous_SliceAiCore_Slice', NORM='aclnnRmsNorm_RmsNormAiCore_RmsNorm',
        ADD='aclnnAddRmsNormBias_AddRmsNormBiasAiCore_AddRmsNormBias',
        QBM3='aclnnQuantBatchMatmulV3_Qbm3AiCore_QuantBatchMatmulV3',
        MM2A3='aclnnMatmul_MatMulCommon_MatMulV2',
        IDX='LightningIndexerAiCore_LightningIndexer', SFA='SparseFlashAttentionAiCore_SparseFlashAttention',
        GATE='MoeGatingTopKAiCore_MoeGatingTopK', DISP='DispatchFFNCombineAiCore_DispatchFFNCombine',
        SWI='SwiGLUFfAiCore_SwiGLU';
    var IG = 80;                                          // 层间窗间隙（层间尾 QBM3/Slice 60µs 在内）
    var rows = [];
    addKernel(rows, 'RooflineFillOp', 100, 20);           // 首行 → minStart=100
    var base = 4000;
    addKernel(rows, 'GeScalar_CastAiCore_Cast', base - 600, 50); // chunk 起点 Cast
    addKernel(rows, NORM, base, 8);                       // chunk 首额外 RmsNorm（→ L1 窗起）
    addKernel(rows, QBM3, base + 90, 30);
    addKernel(rows, SLICE, base + 180, 10);
    var s = base + 270, lastWinE = 0;
    for (var i = 1; i <= nLayers; i++) {
      var last = (i === nLayers);
      addKernel(rows, NORM, s, 8);                        // 层 RmsNorm
      addKernel(rows, QBM3, s + 90, 30);
      addKernel(rows, SLICE, s + 180, 10);
      addKernel(rows, MM2A3, s + 270, 400);               // 注意半层内 MM2（A3 改名）
      if (i <= 3) { // Dense：后半无 MoE 提示 → 整层单窗
        addKernel(rows, QBM3, s + 760, 30);
        addKernel(rows, ADD, s + 850, 10);                // ANB#1
        addKernel(rows, QBM3, s + 940, 30);
        addKernel(rows, SWI, s + 1030, 700);
        addKernel(rows, QBM3, s + 1880, 30);
        if (!last) addKernel(rows, ADD, s + 1970, 10);    // ANB#2（chunk 末层无）
        addKernel(rows, QBM3, s + 1990, 20);              // 层间尾（末层兜底终点）
        addKernel(rows, SLICE, s + 2030, 10);
        lastWinE = s + (last ? 2040 : 1980);
      } else {      // DSA+MoE：对窗（attn 止于 ANB#1 / moe 止于 ANB#2）
        addKernel(rows, IDX, s + 850, 100);
        addKernel(rows, SFA, s + 1000, 600);
        addKernel(rows, QBM3, s + 1700, 30);
        addKernel(rows, ADD, s + 1790, 10);               // ANB#1（注意半层止）
        addKernel(rows, GATE, s + 1810, 60);              // MoE 提示（#1 后才算）
        addKernel(rows, DISP, s + 1880, 400);
        addKernel(rows, QBM3, s + 2340, 30);
        if (!last) addKernel(rows, ADD, s + 2430, 10);    // ANB#2
        addKernel(rows, QBM3, s + 2450, 20);
        addKernel(rows, SLICE, s + 2490, 10);
        lastWinE = s + (last ? 2500 : 2440);
      }
      s = lastWinE + IG;                                  // 下一层 RmsNorm = 本层窗止 + 间隙
    }
    for (var a = 0; a < nArg; a++) addKernel(rows, 'ArgMaxV2AiCore_ArgMaxV2', lastWinE + 500 + a * 400, 100);
    return rows;
  }
  function mountGlmA3(id) {
    // GLM5.1 A3 工具链合成（双 AddRmsNormBias 层链；实测【GLM5.1】Prefill-PP4DP1TP8-A3
    // 双机）：每层 RmsNorm 起 → ANB#1（注意半层止）→ [MoE 提示] → ANB#2（层止）；
    // MM2 改名 MatMulCommon_MatMulV2（大写 M——A2 尾标记 'MatmulCommon…' 不命中）且
    // 只在注意半层内；QBM3/Slice 层内多处不作边界；chunk 首额外 RmsNorm 吸收进 L1 窗
    // （首个为准）；chunk 末层无 ANB#2 → 层间尾 QBM3/Slice 兜底封窗。
    var rows = glmA3Rows(78, 3);
    var text = csvOfNoUtil(rows);
    var full = PA.parse.parseFull(text, 'a0');
    var slim = PA.parse.parseText(text, 'a0').seg;
    var rec = PA.dataset.assemble({ form: 'whole', ranks: [{ key: 'a0', dir: '合成GLM-A3', seg: slim }],
                                    models: PA.models.MODELS, sem: PA.models.SEMANTICS });
    PA.ui.mount({ id: id, rec: rec, meta: { name: '合成·GLM5.1-A3' }, segs: new Map([['a0', full]]) });
    function rowOf(g) {
      return [].slice.call(document.querySelectorAll('#tree .t-row')).filter(function (r) {
        var lb = r.querySelector('.lb');
        return lb && lb.textContent === '层 ' + g;
      })[0] || null;
    }
    function tagOfRow(r) { var t = r && r.querySelector('.tag'); return t ? t.textContent : null; }
    function phaseText(r) { var c = r ? r.parentNode.querySelector('.t-children') : null; return c ? c.textContent : ''; }
    var r1 = rowOf(1), r4 = rowOf(4);
    // 点击架构图 层 4 → 联动定位（分组树下 openToPath 展开祖先组 + band 标题相位标签）
    var arch4 = [].slice.call(document.querySelectorAll('#arch .arch-cell'))[3];
    if (arch4) arch4.click();
    var bandAfter = (document.getElementById('bandTitle') || {}).textContent || '';
    return {
      rec: { form: rec.form, conf: rec.confidence, model: rec.model && rec.model.id, layers: rec.layers,
             primaryIdx: rec.primaryIdx, nPass: rec.passes.length, nWin: slim.windows.length,
             specCount: rec.summary.specCount, argMaxTotal: rec.summary.argMaxTotal,
             warns: rec.warnings.length },
      scheme: slim.scheme, anbPair: slim.probe && slim.probe.anbPair, tail: slim.probe && slim.probe.tail,
      dom: {
        archCells: document.querySelectorAll('#arch .arch-cell').length,
        archCls: (document.getElementById('arch') || {}).className,
        archGrid: (document.getElementById('arch') || {}).style.gridTemplateColumns || '',
        archNote: (document.getElementById('archNote') || {}).textContent || '',
        utilHint: (function (el) { return el ? el.textContent : ''; })(
          document.querySelector('#tabWrap .tbl-noutil')),
        utilHintBg: (function (el) { return el ? getComputedStyle(el).backgroundColor : ''; })(
          document.querySelector('#tabWrap .tbl-noutil')),
        tag1: tagOfRow(r1), tag4: tagOfRow(r4), phase4: phaseText(r4),
        legend: (document.getElementById('legend') || {}).textContent || '',
        bandAfter: bandAfter,
        passLabels: [].slice.call(document.querySelectorAll('#tree .t-row .lb')).map(function (e) {
          return e.textContent;
        }).filter(function (t) { return /^(chunk 序列|Prefill|Decode|Chunk|chunk )/.test(t); }),
        phaseTiles: phaseTileLabels()
      }
    };
  }
  function mountGlmA3Shard(id) {
    // GLM5.1 A3 单卡 PP 分片（实测【GLM5.1】Prefill-PP4DP1TP8-A3 双机，单卡只有
    // 前 20/78 层、无 ArgMax 收尾）：整模型匹配失败 → PP 前缀分片回退命中整模型
    // GLM5.1（stage≥4）；架构图渲染整 78 格、未覆盖 58 格淡显（.na）。
    var rows = glmA3Rows(20, 0);                          // 前 20 层（3 Dense + 17 对窗），无采样头
    var text = csvOfNoUtil(rows);
    var full = PA.parse.parseFull(text, 'a0');
    var slim = PA.parse.parseText(text, 'a0').seg;
    var rec = PA.dataset.assemble({ form: 'whole', ranks: [{ key: 'a0', dir: '合成GLM-A3-PP分片', seg: slim }],
                                    models: PA.models.MODELS, sem: PA.models.SEMANTICS });
    PA.ui.mount({ id: id, rec: rec, meta: { name: '合成·GLM5.1-A3-PP分片' }, segs: new Map([['a0', full]]) });
    function rowOf(g) {
      return [].slice.call(document.querySelectorAll('#tree .t-row')).filter(function (r) {
        var lb = r.querySelector('.lb');
        return lb && lb.textContent === '层 ' + g;
      })[0] || null;
    }
    var arch = [].slice.call(document.querySelectorAll('#arch .arch-cell'));
    return {
      rec: { form: rec.form, conf: rec.confidence, model: rec.model && rec.model.id, layers: rec.layers,
             nLayerRefs: (rec.layerRefs || []).length, nPass: rec.passes.length,
             ppPrefix: rec.ppPrefix || null, warns: rec.warnings.length,
             warnText: rec.warnings.join('；') },
      dom: {
        archCells: arch.length,
        archCls: (document.getElementById('arch') || {}).className,
        archGrid: (document.getElementById('arch') || {}).style.gridTemplateColumns || '',
        archNa: document.querySelectorAll('#arch .arch-cell.na').length,
        archCovered: arch.filter(function (c) { return c.className.indexOf('na') < 0; }).length,
        archTitle1: arch[0] ? arch[0].title : null,
        archTitle21: arch[20] ? arch[20].title : null,   // 第 21 格 = 未覆盖层
        archMeta: (document.getElementById('archMeta') || {}).textContent || '',
        archNote: (document.getElementById('archNote') || {}).textContent || '',
        summText: (document.getElementById('summbar') || {}).textContent || '',
        l1: (rowOf(1) || {}).textContent || '', l20: (rowOf(20) || {}).textContent || '',
        hasL21: !!rowOf(21),
        passLabels: [].slice.call(document.querySelectorAll('#tree .t-row .lb')).map(function (e) {
          return e.textContent;
        }).filter(function (t) { return /^(chunk 序列|Prefill|Decode|Chunk|chunk )/.test(t); }),
        phaseTiles: phaseTileLabels()
      }
    };
  }
  function glm52Type(i) {
    if (i <= 3) return 'DSA';
    if (i > 75) return 'SFA';
    return ((i - 4) % 4 === 3) ? 'DSA' : 'SFA';
  }
  function glm52Rows(nLayers, nMtp, nArg) {
    // GLM5.2：78 层全对窗 3×(DSA+FFN)+18×(SFA×3+DSA)+SFA×3；前处理 Index 锚；
    // 可选 MTP（主 ArgMax 后 Indexer+SFA+MoE）。nArg=0 用于 PP 前缀分片。
    var NORM='aclnnRmsNorm_RmsNormAiCore_RmsNorm',
        ADD='aclnnAddRmsNormBias_AddRmsNormBiasAiCore_AddRmsNormBias',
        FFNN='aclnnAddRmsNorm_AddRmsNormAiCore_AddRmsNorm',
        QMM='aclnnQuantMatmul_QuantMatmulAiCore_QuantMatmul',
        IDX='LightningIndexerAiCore_LightningIndexer',
        SFA='SparseFlashAttentionAiCore_SparseFlashAttention',
        GATE='MoeGatingTopKAiCore_MoeGatingTopK', MEGA='MegaMoEFusionOp',
        ROPE='KvRmsNormRopeCacheAiCore_KvRmsNormRopeCache',
        INDEX='aclnnIndex_IndexAiCore_Index',
        INDEXCK='aclnnIndex_IndexCheck_IndexCheck';
    nMtp = nMtp || 0;
    nArg = nArg == null ? 1 : nArg;
    var rows = [];
    addKernel(rows, 'RooflineFillOp', 100, 20);
    addKernel(rows, INDEXCK, 1600, 10);
    addKernel(rows, INDEX, 2000, 40);
    addKernel(rows, 'GeScalar_CastAiCore_Cast', 2080, 50);
    var s = 4000;
    for (var i = 1; i <= nLayers; i++) {
      var ty = glm52Type(i), dsaFfn = i <= 3;
      if (i === 1) addKernel(rows, NORM, s, 8);
      else addKernel(rows, ADD, s, 10);
      addKernel(rows, ROPE, s + 40, 20);
      if (ty === 'DSA') addKernel(rows, IDX, s + 80, 40);
      addKernel(rows, SFA, s + 160, 180);
      if (dsaFfn) {
        addKernel(rows, FFNN, s + 400, 10);
        addKernel(rows, QMM, s + 520, 60);
        s = s + 620;
      } else {
        addKernel(rows, ADD, s + 400, 10);
        addKernel(rows, GATE, s + 430, 25);
        addKernel(rows, MEGA, s + 470, 100);
        addKernel(rows, QMM, s + 600, 40);
        s = s + 680;
      }
    }
    var cursor = s;
    if (nArg > 0) {
      addKernel(rows, 'ArgMaxV2AiCore_ArgMaxV2', s + 200, 100);
      cursor = s + 300;
    }
    for (var m = 0; m < nMtp; m++) {
      var ms = cursor + 40;
      addKernel(rows, NORM, ms, 8);
      addKernel(rows, IDX, ms + 30, 25);
      addKernel(rows, SFA, ms + 70, 70);
      addKernel(rows, ADD, ms + 160, 10);
      addKernel(rows, GATE, ms + 180, 20);
      addKernel(rows, MEGA, ms + 210, 50);
      addKernel(rows, QMM, ms + 280, 25);
      addKernel(rows, 'ArgMaxV2AiCore_ArgMaxV2', ms + 330, 80);
      cursor = ms + 410;
    }
    return rows;
  }
  function mountGlm52(id) {
    var rows = glm52Rows(78, 2, 1);
    var text = csvOf(rows);
    var full = PA.parse.parseFull(text, 'g52');
    var slim = PA.parse.parseText(text, 'g52').seg;
    var rec = PA.dataset.assemble({ form: 'whole', ranks: [{ key: 'g52', dir: '合成GLM5.2', seg: slim }],
                                    models: PA.models.MODELS, sem: PA.models.SEMANTICS });
    PA.ui.mount({ id: id, rec: rec, meta: { name: '合成·GLM5.2' }, segs: new Map([['g52', full]]) });
    function rowOf(g) {
      return [].slice.call(document.querySelectorAll('#tree .t-row')).filter(function (r) {
        var lb = r.querySelector('.lb');
        return lb && lb.textContent === '层 ' + g;
      })[0] || null;
    }
    function tagOfRow(r) { var t = r && r.querySelector('.tag'); return t ? t.textContent : null; }
    function phaseText(r) { var c = r ? r.parentNode.querySelector('.t-children') : null; return c ? c.textContent : ''; }
    var r1 = rowOf(1), r4 = rowOf(4);
    var arch = [].slice.call(document.querySelectorAll('#arch .arch-cell'));
    return {
      rec: { form: rec.form, conf: rec.confidence, model: rec.model && rec.model.id, layers: rec.layers,
             nPass: rec.passes.length, nWin: slim.windows.length, nLayerRefs: (rec.layerRefs || []).length,
             mtpN: rec.summary.mtpN, moeForm: rec.summary.moeForm, specCount: rec.summary.specCount,
             modelStartUs: rec.summary.modelStartUs, preUs: rec.summary.preUs,
             warns: rec.warnings.length, warnText: rec.warnings.join('；') },
      dom: {
        archCells: arch.length,
        archMeta: (document.getElementById('archMeta') || {}).textContent || '',
        archNote: (document.getElementById('archNote') || {}).textContent || '',
        archTitle1: arch[0] ? arch[0].title : null,
        archTitle4: arch[3] ? arch[3].title : null,
        modText: (document.getElementById('modbar') || {}).textContent || '',
        summText: (document.getElementById('summbar') || {}).textContent || '',
        legend: (document.getElementById('legend') || {}).textContent || '',
        treeLabels: [].slice.call(document.querySelectorAll('#tree .t-row .lb')).map(function (e) {
          return e.textContent;
        }),
        tag1: tagOfRow(r1), phase1: phaseText(r1),
        tag4: tagOfRow(r4), phase4: phaseText(r4),
        phaseTiles: phaseTileLabels()
      }
    };
  }
  function mountGlm52Shard(id) {
    var rows = glm52Rows(20, 0, 0);
    var text = csvOf(rows);
    var full = PA.parse.parseFull(text, 'g52s');
    var slim = PA.parse.parseText(text, 'g52s').seg;
    var rec = PA.dataset.assemble({ form: 'whole', ranks: [{ key: 'g52s', dir: '合成GLM5.2-PP', seg: slim }],
                                    models: PA.models.MODELS, sem: PA.models.SEMANTICS });
    PA.ui.mount({ id: id, rec: rec, meta: { name: '合成·GLM5.2-PP分片' }, segs: new Map([['g52s', full]]) });
    var arch = [].slice.call(document.querySelectorAll('#arch .arch-cell'));
    return {
      rec: { form: rec.form, conf: rec.confidence, model: rec.model && rec.model.id, layers: rec.layers,
             nLayerRefs: (rec.layerRefs || []).length, ppPrefix: rec.ppPrefix || null,
             warns: rec.warnings.length, warnText: rec.warnings.join('；') },
      dom: {
        archCells: arch.length,
        archNa: document.querySelectorAll('#arch .arch-cell.na').length,
        archMeta: (document.getElementById('archMeta') || {}).textContent || '',
        archNote: (document.getElementById('archNote') || {}).textContent || '',
        summText: (document.getElementById('summbar') || {}).textContent || '',
        phaseTiles: phaseTileLabels()
      }
    };
  }
  function mountDegraded(id) {
    // 退化 whole（无任何链标记）→ noMarkers → buildWhole degraded。回归：用户实测
    // 「打开失败：Cannot read properties of undefined (reading 'length')」——退化记录
    // 缺 passes 字段时 renderSummary 读 rec.passes.length 抛错；schema 补全后须正常
    // 渲染，且旧缓存记录（缺字段）经 ui 判空防崩同样可打开。
    var rows = [];
    addKernel(rows, 'RooflineFillOp', 100, 20);
    for (var k = 0; k < 6; k++) addKernel(rows, 'SomeAiCoreOp', 1000 + k * 600, 120);
    var text = csvOf(rows);
    var full = PA.parse.parseFull(text, 'dg0');
    var slim = PA.parse.parseText(text, 'dg0').seg;
    var rec = PA.dataset.assemble({ form: 'whole', ranks: [{ key: 'dg0', dir: '合成退化', seg: slim }],
                                    models: PA.models.MODELS, sem: PA.models.SEMANTICS });
    PA.ui.mount({ id: id, rec: rec, meta: { name: '合成·退化whole' }, segs: new Map([['dg0', full]]) });
    var summNew = (document.getElementById('summbar') || {}).textContent || '';
    // 模拟老缓存：迁移前导入的退化记录缺 passes/layerRefs 字段 → mount 须判空防崩
    var old = JSON.parse(JSON.stringify(rec));
    delete old.passes; delete old.layerRefs;
    PA.ui.mount({ id: id + '-legacy', rec: old, meta: { name: '合成·退化whole(旧记录)' },
                  segs: new Map([['dg0', full]]) });
    var summOld = (document.getElementById('summbar') || {}).textContent || '';
    return {
      rec: { form: rec.form, mode: rec.mode, conf: rec.confidence, layers: rec.layers,
             passesIsArray: Array.isArray(rec.passes), nPass: rec.passes.length,
             primaryIdx: rec.primaryIdx, warns: rec.warnings.length },
      summText: summNew, legacySumm: summOld
    };
  }
  function mountQwen(id, opts) {
    // Qwen3.5 模块链合成：默认 27B Dense（12 周期 × [LA×3 + FA×1] = 48 层，每层注意+FFN
    // 对窗）；opts.moe → 122B MoE 变体（后半模块 MoeGatingTopK/MoeTokenUnpermute，同层数
    // 同周期，验证 48 层 Dense/MoE 证据判别）。尾接首个 ArgMax（主模型止）+ 投机草模型链
    // （GemmaRmsNorm 起，ArgMaxV2 断链）= nLayers×2+2 窗 / 主 chunk + 投机采样 chunk。
    opts = opts || {};
    var nLayers = opts.nLayers || 48;
    var moe = !!opts.moe;
    var GEMMA='aclnnGemmaRmsNorm_GemmaRmsNormAiCore_GemmaRmsNorm',
        ANB='aclnnAddRmsNormBias_AddRmsNormBiasAiCore_AddRmsNormBias',
        FIA='aclnnFusedInferAttentionScore_FusedInferAttentionScoreAiCore_FusedInferAttentionScore',
        GDN='aclnnGdnUpdate_GdnUpdateAiCore_GdnUpdate', SWI='aclnnSwiGLU_SwiGLUFfAiCore_SwiGLU',
        CHUNK='aclnnChunkGatedDeltaRule_ChunkGatedDeltaRuleAiCore_ChunkGatedDeltaRule',
        CONV='aclnnCausalConv1D_CausalConv1DAiCore_CausalConv1D',
        MM2='aclnnMatmul_MatmulCommon_MatMulV2', COPY='aclnnCopy_CopyAiCore_Copy',
        GATE='aclnnMoeGatingTopK_MoeGatingTopKAiCore_MoeGatingTopK',
        UNPERM='aclnnMoeTokenUnpermute_MoeTokenUnpermuteAiCore_MoeTokenUnpermute';
    var ffnA = moe ? GATE : SWI, ffnB = moe ? UNPERM : MM2; // 后半模块算子（时序同构）
    var STEP = 800;
    var rows = [];
    addKernel(rows, 'RooflineFillOp', 100, 20);           // 首行 → minStart=100
    addKernel(rows, 'GeScalar_CastAiCore_Cast', 2000, 50);
    var base = 4000;
    for (var i = 1; i <= nLayers; i++) {
      var s = base + (i - 1) * STEP;
      if (i === 1) addKernel(rows, GEMMA, s, 8);          // 链起点（主模型首层）
      else addKernel(rows, ANB, s, 10);                   // 上一层 FFN/MoE 边界 = 本层注意模块起
      if (i % 4 === 0) { // FA：GQA（窗内含 FIA）
        addKernel(rows, COPY, s + 100, 30);
        addKernel(rows, FIA, s + 150, 80);
        addKernel(rows, COPY, s + 260, 50);
      } else {            // LA：GDN（CausalConv1D + ChunkGatedDelta）
        addKernel(rows, CONV, s + 80, 20);
        addKernel(rows, CHUNK, s + 100, 40);
        addKernel(rows, CHUNK, s + 200, 60);
      }
      addKernel(rows, ANB, s + 400, 10);                  // 注意模块终 → 后半模块起
      addKernel(rows, ffnA, s + 450, 60);
      addKernel(rows, ffnB, s + 520, 70);
    }
    var lastE = base + (nLayers - 1) * STEP + 590;        // 末层后半模块内容结束
    addKernel(rows, 'ArgMaxV2AiCore_ArgMaxV2', lastE + 500, 100); // 主模型止锚
    var d0 = lastE + 900;                                 // 投机草模型链（断链后）
    addKernel(rows, GEMMA, d0, 8);
    addKernel(rows, GDN, d0 + 100, 30);
    addKernel(rows, ANB, d0 + 200, 10);
    addKernel(rows, SWI, d0 + 250, 40);
    addKernel(rows, 'ArgMaxV2AiCore_ArgMaxV2', d0 + 400, 100);
    addKernel(rows, 'ArgMaxV2AiCore_ArgMaxV2', d0 + 1000, 100);
    var text = csvOf(rows);
    var full = PA.parse.parseFull(text, 'q0');
    var slim = PA.parse.parseText(text, 'q0').seg;
    var rec = PA.dataset.assemble({ form: 'whole', ranks: [{ key: 'q0', dir: '合成Qwen', seg: slim }],
                                    models: PA.models.MODELS, sem: PA.models.SEMANTICS });
    PA.ui.mount({ id: id, rec: rec,
                  meta: { name: moe ? '合成·Qwen3.5-122B（MoE）' : '合成·Qwen3.5-27B' },
                  segs: new Map([['q0', full]]) });
    function rowOf(g) {
      return [].slice.call(document.querySelectorAll('#tree .t-row')).filter(function (r) {
        var lb = r.querySelector('.lb');
        return lb && lb.textContent === '层 ' + g;
      })[0] || null;
    }
    function tagOfRow(r) { var t = r && r.querySelector('.tag'); return t ? t.textContent : null; }
    function phaseText(r) { var c = r ? r.parentNode.querySelector('.t-children') : null; return c ? c.textContent : ''; }
    var r1 = rowOf(1), r4 = rowOf(4);
    var arch = [].slice.call(document.querySelectorAll('#arch .arch-cell'));
    return {
      rec: { form: rec.form, conf: rec.confidence, model: rec.model && rec.model.id, layers: rec.layers,
             primaryIdx: rec.primaryIdx, nPass: rec.passes.length, nWin: slim.windows.length,
             specCount: rec.summary.specCount, argMaxTotal: rec.summary.argMaxTotal,
             postUs: rec.summary.postUs, preUs: rec.summary.preUs, warns: rec.warnings.length },
      dom: {
        archCells: arch.length,
        archMeta: (document.getElementById('archMeta') || {}).textContent || '',
        archNote: (document.getElementById('archNote') || {}).textContent || '',
        archCls: (document.getElementById('arch') || {}).className,
        archGrid: (document.getElementById('arch') || {}).style.gridTemplateColumns || '',
        archTitle1: arch[0] ? arch[0].title : null,
        archTitle4: arch[3] ? arch[3].title : null,
        modText: (document.getElementById('modbar') || {}).textContent || '',
        summText: (document.getElementById('summbar') || {}).textContent || '',
        bandStat: (document.getElementById('bandStat') || {}).textContent || '',
        legend: (document.getElementById('legend') || {}).textContent || '',
        l1: r1 ? r1.querySelector('.lb').textContent : null, tag1: tagOfRow(r1), phase1: phaseText(r1),
        tag2: tagOfRow(rowOf(2)),
        l4: r4 ? r4.querySelector('.lb').textContent : null, tag4: tagOfRow(r4), phase4: phaseText(r4),
        phaseTiles: phaseTileLabels()
      }
    };
  }
  function mountQwenRun(id) {
    // Qwen3.5-35B 实测形态合成 run（4 卡 tp 副本单 stage）：每个 chunk 40 层 MoE + 模型尾
    // （final norm ANB + lm_head → 链末奇数模块）+ ArgMax；chunk 1 prefill（Chunk 分块扫描）/
    // chunk 2 decode（Recurrent 递归）→ chunk 标签 Prefill/Decode 相位化。
    var GEMMA='aclnnGemmaRmsNorm_GemmaRmsNormAiCore_GemmaRmsNorm',
        ANB='aclnnAddRmsNormBias_AddRmsNormBiasAiCore_AddRmsNormBias',
        FIA='aclnnFusedInferAttentionScore_FusedInferAttentionScoreAiCore_FusedInferAttentionScore',
        CHUNK='aclnnChunkGatedDeltaRuleFwdH_ChunkGatedDeltaRuleFwdH_ChunkGatedDeltaRuleFwdH',
        RECUR='aclnnRecurrentGatedDeltaRule_RecurrentGatedDeltaRule_RecurrentGatedDeltaRule',
        MM2='aclnnMatmul_MatmulCommon_MatMulV2', COPY='aclnnCopy_CopyAiCore_Copy',
        GATE='aclnnMoeGatingTopK_MoeGatingTopKAiCore_MoeGatingTopK',
        UNPERM='aclnnMoeTokenUnpermute_MoeTokenUnpermuteAiCore_MoeTokenUnpermute';
    var nLayers = 40, STEP = 800, phases = ['prefill', 'decode'];
    var rows = [];
    addKernel(rows, 'RooflineFillOp', 100, 20);           // 首行 → minStart=100
    addKernel(rows, 'GeScalar_CastAiCore_Cast', 2000, 50);
    var base = 4000;
    for (var p = 0; p < phases.length; p++) {
      var gdn = phases[p] === 'prefill' ? CHUNK : RECUR;
      for (var i = 1; i <= nLayers; i++) {
        var s = base + (i - 1) * STEP;
        if (i === 1) addKernel(rows, GEMMA, s, 8);        // 链起点（每个 chunk 重新起链）
        else addKernel(rows, ANB, s, 10);
        if (i % 4 === 0) { addKernel(rows, COPY, s + 100, 30); addKernel(rows, FIA, s + 150, 80); addKernel(rows, COPY, s + 260, 50); }
        else { addKernel(rows, gdn, s + 100, 40); addKernel(rows, gdn, s + 200, 60); }
        addKernel(rows, ANB, s + 400, 10);
        addKernel(rows, GATE, s + 450, 60);
        addKernel(rows, UNPERM, s + 520, 70);
      }
      var lastE = base + (nLayers - 1) * STEP + 590;
      addKernel(rows, ANB, lastE + 20, 10);               // final norm → 模型尾模块起
      addKernel(rows, MM2, lastE + 70, 200);              // lm_head
      addKernel(rows, COPY, lastE + 280, 40);
      addKernel(rows, 'ArgMaxV2AiCore_ArgMaxV2', lastE + 500, 100); // 主模型止 + 断链
      base = lastE + 900;                                 // 下一 chunk
      if (p + 1 < phases.length) {
        addKernel(rows, '_compute_slot_mapping_kernel', base - 30, 15);
      }
    }
    var text = csvOf(rows);
    var ranks = [], segs = new Map();
    for (var r = 0; r < 4; r++) {
      var key = 'qr' + r, dir = 'dp0_pp0_tp' + r + '_dcp0_ep' + r + '_rank' + r + '_syn_ascend_pt';
      ranks.push({ key: key, dir: dir, dp: 0, pp: 0, tp: r, dcp: 0, ep: r, rn: r,
                   seg: PA.parse.parseText(text, dir).seg });
      segs.set(key, PA.parse.parseFull(text, dir));
    }
    var rec = PA.dataset.assemble({ form: 'run', name: '合成·Qwen3.5-35B-run', ranks: ranks,
                                    models: PA.models.MODELS, sem: PA.models.SEMANTICS });
    PA.ui.mount({ id: id, rec: rec, meta: { name: '合成·Qwen3.5-35B（4卡 run）' }, segs: segs });
    function labels(sel) {
      return [].slice.call(document.querySelectorAll(sel)).map(function (e) { return e.textContent; });
    }
    // tp 副本卡组：卡行可见、代表标记；点 tp1 副本 → 条带切到该卡
    var rowsAll = [].slice.call(document.querySelectorAll('#tree .t-row'));
    var cardRows = rowsAll.filter(function (r) {
      return /^tp\d+·ep\d+·rank\d+$/.test((r.querySelector('.lb') || {}).textContent || '');
    });
    var cardLabels2 = cardRows.map(function (r) { return r.querySelector('.lb').textContent; });
    var repTags = cardRows.filter(function (r) {
      return (r.querySelector('.tag') || {}).textContent === '代表';
    }).length;
    var grpRow = rowsAll.filter(function (r) {
      return ((r.querySelector('.lb') || {}).textContent || '').indexOf('卡（4）') === 0;
    })[0] || null;
    var cardGroupSub = grpRow ? ((grpRow.querySelector('.sub') || {}).textContent || '') : '';
    var tp1 = cardRows.filter(function (r) {
      return ((r.querySelector('.lb') || {}).textContent || '').indexOf('tp1·') === 0;
    })[0] || null;
    var bandAfterCard = '';
    if (tp1) { tp1.click(); bandAfterCard = (document.getElementById('bandTitle') || {}).textContent || ''; }
    var phaseTiles = labels('#modbar .mb-ph .nm');
    var decTile = document.querySelector('#modbar .mb-ph.dec');
    var treeSelAfterDecode = '';
    if (decTile) {
      decTile.click();
      var sr = document.querySelector('#tree .t-row.sel');
      treeSelAfterDecode = sr ? ((sr.querySelector('.lb') || {}).textContent || '') : '';
    }
    return {
      rec: { form: rec.form, conf: rec.confidence, model: rec.model && rec.model.id, layers: rec.layers,
             nStage: rec.summary.nStage, chunkN: rec.summary.chunkN,
             stageCounts: JSON.parse(JSON.stringify(rec.stageCounts)),
             perPass: JSON.parse(JSON.stringify(rec.stages[0].perPass)),
             passPhases: rec.stages[0].passPhases || null, warns: rec.warnings.length },
      dom: {
        stageLabel: labels('#tree .t-row .lb').filter(function (t) { return t.indexOf('4 卡并行') === 0; })[0] || null,
        cardLabels: cardLabels2,
        cardGroupSub: cardGroupSub,
        repTags: repTags,
        bandAfterCard: bandAfterCard,
        summText: (document.getElementById('summbar') || {}).textContent || '',
        chunkLabels: labels('#tree .t-row .lb').filter(function (t) { return /^(Prefill|Decode|Chunk|chunk)/.test(t); }),
        phaseTiles: phaseTiles,
        treeSelAfterDecode: treeSelAfterDecode,
        archNote: (document.getElementById('archNote') || {}).textContent || '',
        modText: (document.getElementById('modbar') || {}).textContent || '',
        legend: (document.getElementById('legend') || {}).textContent || '',
        bandStat: (document.getElementById('bandStat') || {}).textContent || ''
      }
    };
  }
  function mm3Rows(opts) {
    // MiniMax-M3 模块链合成（与 test.js mm3FileRows 同构）：每个 chunk nFa FA 整层单窗 +
    // nSa SA 对窗 + final norm/lm_head（tail 窗）+ verify ArgMax + 3 段 MTP 投机。
    // opts: { nFa=3, nSa=57, noArg, noVerify }——noArg → PP 首 stage（无采样头）；
    // noVerify → PP 末 stage MTP 形态（无 verify ArgMax：4 ArgMax/chunk、3 次投机）。
    opts = opts || {};
    var nFa = opts.nFa == null ? 3 : opts.nFa;
    var nSa = opts.nSa == null ? 57 : opts.nSa;
    var GEMMA='aclnnGemmaRmsNorm_GemmaRmsNormAiCore_GemmaRmsNorm',
        ANB='aclnnAddRmsNormBias_AddRmsNormBiasAiCore_AddRmsNormBias',
        FIA='aclnnFusedInferAttentionScore_FusedInferAttentionScoreAiCore_FusedInferAttentionScore',
        SQKV='aclnnsplit_qkv_rmsnorm_rope_kernel_SplitQkvRmsnormRope',
        MSA='aclnnMsaIndexScore_MsaIndexScoreAiCore_MsaIndexScore',
        SAS='aclnnSparseAttentionScore_SparseAttentionScoreAiCore_SparseAttentionScore',
        GATE='aclnnMoeGatingTopK_MoeGatingTopKAiCore_MoeGatingTopK',
        MEGA='aclnnMegaMoE_MegaMoEAiCore_MegaMoE',
        SWI='aclnnClippedSwiglu_ClipSwiGLUAiCore_ClipSwiGLU',
        ROPE='aclnn_triton_rope_TritonRopeAiCore_rope',
        DQ='aclnnDynamicQuantV2_DynamicQuantV2AiCore_DynamicQuantV2',
        QBM3='aclnnQuantBatchMatmulV3_Qbm3AiCore_QuantBatchMatmulV3',
        MM2='aclnnMatmul_MatmulCommon_MatMulV2', NORM='aclnnRmsNorm_RmsNormAiCore_RmsNorm';
    var STEP = 1100;
    var rows = [];
    addKernel(rows, 'RooflineFillOp', 100, 20);           // 首行 → minStart=100
    addKernel(rows, 'GeScalar_CastAiCore_Cast', 2100, 50); // chunk 前处理尾（主模型起锚点）
    addKernel(rows, GEMMA, 4100, 8);                      // embedding norm（事件流 run=3 首成员）
    addKernel(rows, MM2, 4300, 120);
    var f0 = 4600;
    for (var i = 0; i < nFa; i++) {                       // FA 层（GQA 整层单窗）
      var F = f0 + i * 900;
      addKernel(rows, GEMMA, F, 8);                       // 输入 norm
      addKernel(rows, GEMMA, F + 10, 8);                  // q norm（对）
      addKernel(rows, QBM3, F + 30, 40);                  // FA 起始 DQ+QBM3
      addKernel(rows, ROPE, F + 80, 40);                  // Partial RoPE
      addKernel(rows, FIA, F + 130, 120);                 // GQA 证据 → FA 窗
      addKernel(rows, MM2, F + 260, 90);                  // o_proj
      addKernel(rows, ANB, F + 360, 10);                  // ANB#1（FA 内残差）
      addKernel(rows, DQ, F + 380, 30);
      addKernel(rows, SWI, F + 420, 60);                  // SwiGLU MLP
      addKernel(rows, MM2, F + 490, 90);
      addKernel(rows, ANB, F + 590, 10);                  // ANB#2（末 FA 时 = SA1 attn 起同一算子）
      if (i < nFa - 1) addKernel(rows, MM2, F + 610, 90); // 层间 QKV（末 FA 无）
    }
    var s0 = nFa > 0 ? f0 + (nFa - 1) * 900 + 590 : 4600; // SA1 attn 起（复用末 FA ANB#2）
    for (var j = 0; j < nSa; j++) {                       // SA 层（attn/moe 对窗）
      var J = s0 + j * STEP;
      if (j > 0 || nFa === 0) addKernel(rows, ANB, J, 10); // attn 起
      addKernel(rows, SQKV, J + 20, 60);                  // SA 证据 → attn 窗（pend 判别）
      addKernel(rows, GEMMA, J + 90, 8);                  // q/k 对（事件流吸收）
      addKernel(rows, GEMMA, J + 100, 8);
      addKernel(rows, ROPE, J + 120, 30);
      addKernel(rows, MSA, J + 160, 80);                  // SA 证据
      addKernel(rows, SAS, J + 250, 150);                 // SA 证据
      addKernel(rows, QBM3, J + 420, 60);                 // o_proj
      addKernel(rows, ANB, J + 500, 10);                  // moe 起 → 对窗后半
      addKernel(rows, MM2, J + 520, 60);
      addKernel(rows, GATE, J + 590, 50);                 // MoE 证据
      addKernel(rows, MEGA, J + 650, 120);                // MoE 证据（全融合）
      addKernel(rows, SWI, J + 780, 60);                  // 共享专家 SwiGLU
      addKernel(rows, MM2, J + 850, 80);
    }
    var E = s0 + nSa * STEP;                              // 末 SA moe 结束
    if (opts.noArg) return rows;                          // PP 首 stage：无采样头
    addKernel(rows, ANB, E + 60, 10);                     // final norm → tail 窗
    addKernel(rows, MM2, E + 100, 250);                   // lm_head
    addKernel(rows, 'ArgMaxV2AiCore_ArgMaxV2', E + 400, 100); // 主采样（模型结束锚点）
    var d0 = opts.noVerify ? E + 700 : E + 1000;          // 投机段基址
    if (!opts.noVerify) {
      addKernel(rows, MM2, E + 560, 60);
      addKernel(rows, 'ArgMaxV2AiCore_ArgMaxV2', E + 700, 100); // verify ArgMax
    }
    for (var si = 0; si < 3; si++) {                      // 3 段 MTP 投机
      var D = d0 + si * 500;
      addKernel(rows, NORM, D, 10);                       // MTP 层输入 norm → 投机窗
      addKernel(rows, NORM, D + 20, 10);
      addKernel(rows, ROPE, D + 40, 20);
      addKernel(rows, FIA, D + 70, 80);                   // 投机层 GQA 证据
      addKernel(rows, ANB, D + 160, 10);
      addKernel(rows, SWI, D + 180, 50);
      addKernel(rows, 'ArgMaxV2AiCore_ArgMaxV2', D + 260, 100); // 投机段止
    }
    return rows;
  }
  function mountMm3(id) {
    // MiniMax-M3 decode 整模型：60 层 = 3 FA 单窗 + 57 SA 对窗 + tail + 3 段 MTP →
    // 无 slot 时 MTP 并入主 chunk；首个 SA 稀疏注意类模型（60 格 2 行网格 + SA 图例/汇总/阶段名）。
    var rows = mm3Rows({});
    var text = csvOf(rows);
    var full = PA.parse.parseFull(text, 'm0');
    var slim = PA.parse.parseText(text, 'm0').seg;
    var rec = PA.dataset.assemble({ form: 'whole', ranks: [{ key: 'm0', dir: '合成MiniMax', seg: slim }],
                                    models: PA.models.MODELS, sem: PA.models.SEMANTICS });
    PA.ui.mount({ id: id, rec: rec, meta: { name: '合成·MiniMax-M3' }, segs: new Map([['m0', full]]) });
    function rowOf(g) {
      return [].slice.call(document.querySelectorAll('#tree .t-row')).filter(function (r) {
        var lb = r.querySelector('.lb');
        return lb && lb.textContent === '层 ' + g;
      })[0] || null;
    }
    function tagOfRow(r) { var t = r && r.querySelector('.tag'); return t ? t.textContent : null; }
    function phaseText(r) { var c = r ? r.parentNode.querySelector('.t-children') : null; return c ? c.textContent : ''; }
    var r1 = rowOf(1), r4 = rowOf(4);
    var arch = [].slice.call(document.querySelectorAll('#arch .arch-cell'));
    return {
      rec: { form: rec.form, conf: rec.confidence, model: rec.model && rec.model.id, layers: rec.layers,
             primaryIdx: rec.primaryIdx, nPass: rec.passes.length, nWin: slim.windows.length,
             specCount: rec.summary.specCount, argMaxTotal: rec.summary.argMaxTotal,
             nModelPass: rec.summary.nModelPass, nSamplingPass: rec.summary.nSamplingPass,
             warns: rec.warnings.length },
      dom: {
        archCells: arch.length,
        archCls: (document.getElementById('arch') || {}).className,
        archGrid: (document.getElementById('arch') || {}).style.gridTemplateColumns || '',
        archMeta: (document.getElementById('archMeta') || {}).textContent || '',
        archNote: (document.getElementById('archNote') || {}).textContent || '',
        archTitle1: arch[0] ? arch[0].title : null,
        archTitle4: arch[3] ? arch[3].title : null,
        modText: (document.getElementById('modbar') || {}).textContent || '',
        summText: (document.getElementById('summbar') || {}).textContent || '',
        bandStat: (document.getElementById('bandStat') || {}).textContent || '',
        legend: (document.getElementById('legend') || {}).textContent || '',
        l1: r1 ? r1.querySelector('.lb').textContent : null, tag1: tagOfRow(r1), phase1: phaseText(r1),
        l4: r4 ? r4.querySelector('.lb').textContent : null, tag4: tagOfRow(r4), phase4: phaseText(r4),
        phaseTiles: phaseTileLabels()
      }
    };
  }
  function mountMm3Shard(id) {
    // MiniMax-M3 单卡 PP 末段分片（实测 128k prefill pp1 形态）：0 FA + 32 SA 对 +
    // ArgMax/tail/3 段 MTP（无 verify）→ 整模型后缀匹配（tail=true）；架构图整 60 格，
    // 前 28 格淡显（.na），结构树仅层 29-60（全局层号）。
    var rows = mm3Rows({ nFa: 0, nSa: 32, noVerify: true });
    var text = csvOf(rows);
    var full = PA.parse.parseFull(text, 'm1');
    var slim = PA.parse.parseText(text, 'm1').seg;
    var rec = PA.dataset.assemble({ form: 'whole', ranks: [{ key: 'm1', dir: '合成MiniMax-PP末段', seg: slim }],
                                    models: PA.models.MODELS, sem: PA.models.SEMANTICS });
    PA.ui.mount({ id: id, rec: rec, meta: { name: '合成·MiniMax-M3-PP末段分片' }, segs: new Map([['m1', full]]) });
    function rowOf(g) {
      return [].slice.call(document.querySelectorAll('#tree .t-row')).filter(function (r) {
        var lb = r.querySelector('.lb');
        return lb && lb.textContent === '层 ' + g;
      })[0] || null;
    }
    var arch = [].slice.call(document.querySelectorAll('#arch .arch-cell'));
    return {
      rec: { form: rec.form, conf: rec.confidence, model: rec.model && rec.model.id, layers: rec.layers,
             nLayerRefs: (rec.layerRefs || []).length, nPass: rec.passes.length,
             ppPrefix: rec.ppPrefix || null, specCount: rec.summary.specCount,
             argMaxTotal: rec.summary.argMaxTotal, warns: rec.warnings.length,
             warnText: rec.warnings.join('；') },
      dom: {
        archCells: arch.length,
        archNa: document.querySelectorAll('#arch .arch-cell.na').length,
        archCovered: arch.filter(function (c) { return c.className.indexOf('na') < 0; }).length,
        archTitle1: arch[0] ? arch[0].title : null,
        archTitle29: arch[28] ? arch[28].title : null,    // 第 29 格 = 末段首个覆盖层
        archMeta: (document.getElementById('archMeta') || {}).textContent || '',
        summText: (document.getElementById('summbar') || {}).textContent || '',
        l29: (rowOf(29) || {}).textContent || '',
        hasL28: !!rowOf(28),
        phaseTiles: phaseTileLabels()
      }
    };
  }
  function dsvRows(moeForm) {
    // DeepSeek-V4-Flash 层型证据合成（与 test.js typed fixture 同构）：43 层 =
    // 2 SWA + 21 C4A + 20 C128A，层型对窗（attn+MoE）×86；前处理 = Index 锚
    // （IndexCheck 干扰项不含 IndexAiCore_Index 不误判）；主 ArgMax 后 2 步 MTP
    // 投机突发（SWA 注意 + MoE 短窗对 ×2，5000 间隙 → 独立 chunk）+ 5 个 verify
    // ArgMax（首个闭末组，其余空组容错）。
    var IDXCK='aclnnIndex_IndexCheck_IndexCheck', IDX='aclnnIndex_IndexAiCore_Index',
        VQLI='VllmQuantLightningIndexerAiCore_VllmQuantLightningIndexer',
        COMP='CompressorCompressAiCore_Compressor',
        SAS='SparseAttnSharedkvAiCore_SparseAttnSharedkv';
    function typeOf(L) { return L <= 2 ? 'SWA' : ((L - 3) % 2 === 0 ? 'C4A' : 'C128A'); }
    function attnNames(ty) {
      if (ty === 'SWA') return [SAS, 'QuantMatmulWeightNzOp'];
      if (ty === 'C4A') return [VQLI, COMP, SAS];
      return [COMP, SAS];
    }
    function moeNames(f) {
      if (f === 'dispatchpair') return ['aclnnDispatch_DispatchAiCore_Dispatch',
                                        'aclnnCombine_CombineAiCore_Combine'];
      return ['MegaMoeMoeGatingTopKHashFusionOp', 'MegaMoeExpertsAiCoreOp'];
    }
    function win(rows, preS, d, names, isMoe) { // HcPre + 层型证据算子 + HcPost → 窗
      rows.push(rowAt({ 'Name':'HcPre','Start Time(us)':preS,'Duration(us)':0 }));
      for (var i = 0; i < names.length; i++) {
        rows.push(rowAt({ 'Name':names[i],'Start Time(us)':preS + d * (i + 1) / (names.length + 1),
          'Duration(us)':10,
          'aic_mac_ratio': isMoe ? 0.25 : 0.95, 'aiv_vec_ratio': isMoe ? 0.8 : 0.15 }));
      }
      rows.push(rowAt({ 'Name':'HcPost','Start Time(us)':preS + d,'Duration(us)':0 }));
      return preS + d;
    }
    var rows = [];
    addKernel(rows, 'RooflineFillOp', 100, 20);            // 首行 → minStart=100
    addKernel(rows, 'GeScalar_CastAiCore_Cast', 2000, 50); // Cast（Index 缺席时的回退锚）
    addKernel(rows, IDXCK, 2100, 10);                      // 前处理干扰项
    addKernel(rows, IDX, 2300, 10);                        // 前处理锚：Index ~ 首窗 HcPre
    var pre = 4000, lastE = 0;
    for (var i = 0; i < 86; i++) {                         // 43 层 × attn/MoE 层型对窗
      var L = Math.floor(i / 2) + 1;
      lastE = win(rows, pre, 4000, (i % 2 === 0) ? attnNames(typeOf(L)) : moeNames(moeForm),
                  i % 2 === 1);
      pre += 4035;                                         // 4000 窗宽 + 35 间隙（同 whole 场景）
    }
    addKernel(rows, 'ArgMaxV2AiCore_ArgMaxV2', lastE + 500, 100); // 主采样（主 chunk 止锚）
    var b0 = lastE + 5000;                                 // 5000 间隙 → 投机突发独立成 chunk
    for (var m = 0; m < 2; m++) {                          // 2 步 MTP：SWA 注意窗（步界）+ MoE 窗
      lastE = win(rows, b0, 300, attnNames('SWA'), false);
      lastE = win(rows, lastE + 30, 300, moeNames(moeForm), true);
      b0 = lastE + 30;
    }
    for (var va = 0; va < 5; va++) {                       // verify ArgMax ×5（末组闭合）
      addKernel(rows, 'ArgMaxV2AiCore_ArgMaxV2', lastE + 500 + va * 200, 100);
    }
    return rows;
  }
  function mountDsv(id, opts) {
    // DeepSeek-V4-Flash 层型证据整模型：Indexer/Compressor/SparseAttn 窗证据 →
    // exact 43 层层型序校验（仅告警）；Index 前处理锚（回退 Cast）；主 ArgMax 后
    // MTP×2 投机步（SWA+MoE，不计层）；MoE 形态众数（MegaMoE 全融合 /
    // Dispatch+Combine 两算子分立 = MC2 未启用）。
    opts = opts || {};
    var text = csvOf(dsvRows(opts.moe || 'mega'));
    var full = PA.parse.parseFull(text, 'v0');
    var slim = PA.parse.parseText(text, 'v0').seg;
    var rec = PA.dataset.assemble({ form: 'whole', ranks: [{ key: 'v0', dir: '合成DSV4', seg: slim }],
                                    models: PA.models.MODELS, sem: PA.models.SEMANTICS });
    PA.ui.mount({ id: id, rec: rec, meta: { name: '合成·DeepSeek-V4-Flash' },
                  segs: new Map([['v0', full]]) });
    return {
      rec: { form: rec.form, conf: rec.confidence, model: rec.model && rec.model.id, layers: rec.layers,
             primaryIdx: rec.primaryIdx, nPass: rec.passes.length, nWin: slim.windows.length,
             modelStartUs: rec.summary.modelStartUs, preUs: rec.summary.preUs, postUs: rec.summary.postUs,
             specCount: rec.summary.specCount, argMaxTotal: rec.summary.argMaxTotal,
             mtpN: rec.summary.mtpN, moeForm: rec.summary.moeForm,
             specSteps: (rec.summary.specSteps || []).map(function (s) {
               return { step: s.step, preUs: s.preUs, faUs: s.faUs, moeUs: s.moeUs, postUs: s.postUs };
             }),
             passInfo: rec.passes.map(function (p) {
               return { sampling: p.sampling, mtp: p.mtp, specStep: p.specStep };
             }),
             warns: rec.warnings.length, warnText: rec.warnings.join('；') },
      dom: {
        summText: (document.getElementById('summbar') || {}).textContent || '',
        archCells: document.querySelectorAll('#arch .arch-cell').length,
        archMeta: (document.getElementById('archMeta') || {}).textContent || '',
        archNote: (document.getElementById('archNote') || {}).textContent || '',
        modText: (document.getElementById('modbar') || {}).textContent || '',
        legend: (document.getElementById('legend') || {}).textContent || '',
        treeLabels: [].slice.call(document.querySelectorAll('#tree .t-row .lb')).map(function (e) {
          return e.textContent;
        }),
        phaseTiles: phaseTileLabels()
      }
    };
  }
  try {
    out.whole = mountWhole('smoke-whole');
    // ===== 新增功能：#2 架构图 / #4 汇总条 / #1 阶段子行 / #3 排序筛选 =====
    (function () {
      var q = function (s) { return document.querySelector(s); };
      var qa = function (s) { return [].slice.call(document.querySelectorAll(s)); };
      var arch = qa('#arch .arch-cell');
      out.arch = { cells: arch.length,
        meta: (q('#archMeta') || {}).textContent || '',
        note: (q('#archNote') || {}).textContent || '',
        title3: arch[2] ? arch[2].title : null };
      var mb = q('#modbar');
      out.modbar = { chips: qa('#modbar .mc').length,
        text: mb ? mb.textContent : '',
        topHi: !!q('#modbar .mc.hi .badge'),
        topU: (function () { var u = q('#modbar .mc.hi .u'); return u ? u.textContent : null; })() };
      // 层类型显示证据：树 tag + 架构格 title（层 3..6）
      function tagOf(g) {
        var r0 = qa('#tree .t-row').filter(function (r) {
          var lb = r.querySelector('.lb');
          return lb && lb.textContent === '层 ' + g;
        })[0];
        var tg = r0 ? r0.querySelector('.tag') : null;
        return tg ? tg.textContent : null;
      }
      out.tyLayers = { t3: tagOf(3), t4: tagOf(4), t5: tagOf(5), t6: tagOf(6) };
      out.tyCells = { t3: arch[2] ? arch[2].title : null, t4: arch[3] ? arch[3].title : null };
      // 点击架构图 层 3 → 联动定位
      if (arch[2]) arch[2].click();
      out.nav = { band: (q('#bandTitle') || {}).textContent || '',
        on: !!q('#arch .arch-cell.on') };
      // 展开「层 3」箭头 → 注意（层型专属名，Flash 层 3 = C4A）/MoE 阶段子行可见
      var L3 = qa('#tree .t-row').filter(function (r) {
        var t = r.textContent || '';
        return t.indexOf('层 3') >= 0 && t.indexOf('阶段') < 0 && t.indexOf('注意') < 0;
      })[0];
      var tchild = L3 ? L3.parentNode.querySelector('.t-children') : null;
      out.phases = { before: tchild ? tchild.style.display : 'na' };
      if (L3) { var ar = L3.querySelector('.ar'); if (ar) ar.click(); }
      out.phases.after = tchild ? tchild.style.display : 'na';
      out.phases.attn = qa('#tree .t-row').some(function (r) {
        var lb = r.querySelector('.lb');
        return lb && lb.textContent === 'C4A';   // 注意半层阶段行 = 层型专属名（非「注意力阶段」）
      });
      out.phases.moe = qa('#tree .t-row').some(function (r) {
        return r.textContent.indexOf('MoE 阶段') >= 0;
      });
      // 选中「C4A」注意阶段子行 → 半窗作用域
      var pr = qa('#tree .t-row').filter(function (r) {
        var lb = r.querySelector('.lb');
        return lb && lb.textContent === 'C4A';
      })[0];
      if (pr) pr.click();
      out.phaseSel = { band: (q('#bandTitle') || {}).textContent || '' };
      // 表头排序三态：▲ → ▼ → 取消
      var ths = qa('#tabWrap th.sortable');
      function cth(i) { if (ths[i]) ths[i].click(); }
      var arrTxt = function () { var a = q('#tabWrap th .arr'); return a ? a.textContent : null; };
      cth(3);
      out.sort = { a1: arrTxt() };
      cth(3);
      out.sort.a2 = arrTxt();
      cth(3);
      out.sort.a0 = !!q('#tabWrap th .arr');
      // 筛选 MegaMoe（输入防抖 300ms → 无匹配 + ✕）再清除
      (function () {
        var inp = document.getElementById('tblFilter');
        inp.value = 'MegaMoe';
        inp.dispatchEvent(new Event('input'));
      })();
    })();
    await new Promise(function (r) { setTimeout(r, 550); });
    (function () {
      var q = function (s) { return document.querySelector(s); };
      out.filt = { rows: document.querySelectorAll('#tabWrap tbody tr').length,
        x: q('#tblFilterX').style.display !== 'none' };
      q('#tblFilterX').click();
      out.filtClear = document.querySelectorAll('#tabWrap tbody tr').length > 0;
    })();
    // ===== 优化 3：ratio 列两族单色（aic 暖橙 / aiv 冷青）+ 行内最高实底加亮 =====
    out.util = (function () {
      var qa = function (s) { return [].slice.call(document.querySelectorAll(s)); };
      function bgOf(el) {
        if (!el) return '';
        var bg = getComputedStyle(el).backgroundColor;
        return bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent' ? bg : '';
      }
      function chan(bg) {
        var m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(bg);
        return m ? [+m[1], +m[2], +m[3]] : null;
      }
      var idx = { warm: [], cool: [] }, tint = {};
      qa('#tabWrap th').forEach(function (t, i) {
        var tx = t.textContent;
        if (tx.slice(-6) === '_ratio') {
          (tx.indexOf('aic_') === 0 ? idx.warm : idx.cool).push(i);
          var bg = bgOf(t);
          if (bg) tint[bg] = 1;
        }
      });
      // 两族色相：暖橙 r>b（aic / cube）、冷青 b>r（aiv / vector）；底色 ∝ 占比 ⇒
      // 各家 alpha 不同，按色相通道主从归属族，跨所有 tbody 行计数
      var warm = 0, cool = 0;
      qa('#tabWrap tbody tr').forEach(function (r) {
        var tds = r.querySelectorAll('td');
        function firstOf(list) {
          for (var k = 0; k < list.length; k++) {
            var c = chan(bgOf(tds[list[k]]));
            if (c) return c;
          }
          return null;
        }
        var a = firstOf(idx.warm), v = firstOf(idx.cool);
        if (a && a[0] > a[2]) warm++;
        if (v && v[2] > v[0]) cool++;
      });
      return { warm: warm, cool: cool, tintN: Object.keys(tint).length,
        top: qa('#tabWrap td.ut.top').length,
        legend: (document.querySelector('#tabWrap .tbl-legend') || {}).textContent || '' };
    })();
    PA.ui.viewGallery();
    out.run = mountRun('smoke-run');
    // ===== 点 Prefill/Decode 方块联动条带（已取消分 chunk 模块耗时方框）=====
    out.chk = (function () {
      var qa = function (s) { return [].slice.call(document.querySelectorAll(s)); };
      var q = function (s) { return document.querySelector(s); };
      var tiles = qa('#modbar .mb-ph');
      var res = { rows: qa('#modbar .mb-crow').length, tiles: tiles.length,
        fold: (q('#modbar .mb-fold') || {}).textContent || '',
        modHasChunkBox: ((q('#modbar') || {}).textContent || '').indexOf('分 chunk') >= 0 };
      if (tiles[1]) { tiles[1].click(); res.bandAfter = (q('#bandTitle') || {}).textContent || ''; }
      return res;
    })();
    // ===== 回归：旧缓存数据集 —— 记录内 rec.model 是导入时刻的结构化克隆快照；
    // C128A 引入前导入者快照为 SWA×2+C4A×41（typeHints 无 C128A）→ mount 须按
    // id 重链当前模型库实例，否则偶数层仍渲染 C4A、模块汇总条缺 C128A（用户实测）
    out.stale = (function () {
      function rankSeg(text) { return PA.parse.parseText(text, 'r').seg; }
      var qa = function (s) { return [].slice.call(document.querySelectorAll(s)); };
      var q = function (s) { return document.querySelector(s); };
      var t0 = [], t1 = [];
      var pre0 = 4000, pre1 = 4000;
      for (var i = 0; i < 3; i++) {
        if (i === 0) addKernel(t0, 'RooflineFillOp', 100, 20);
        else addKernel(t0, '_compute_slot_mapping_kernel', pre0 - 200, 20);
        pre0 = addWindowsRun(t0, 22, pre0, 4000) + 30000;
      }
      for (var j = 0; j < 3; j++) {
        if (j === 0) addKernel(t1, 'RooflineFillOp', 100, 20);
        else addKernel(t1, '_compute_slot_mapping_kernel', pre1 - 200, 20);
        pre1 = addWindowsRun(t1, 64, pre1, 4000) + 30000;
      }
      var f0 = PA.parse.parseFull(csvOf(t0), 'r0'), f1 = PA.parse.parseFull(csvOf(t1), 'r1');
      var rec = PA.dataset.assemble({ form: 'run', name: 'syn-stale', ranks: [
        { key: 'r0', dir: 'pp0_0_rank0', dp: 0, pp: 0, tp: 0, dcp: 0, ep: 0, rn: 0, seg: rankSeg(csvOf(t0)) },
        { key: 'r1', dir: 'pp1_0_rank0', dp: 0, pp: 1, tp: 0, dcp: 0, ep: 0, rn: 0, seg: rankSeg(csvOf(t1)) }
      ], models: PA.models.MODELS, sem: PA.models.SEMANTICS });
      // 模拟 IDB 取回的快照：改写为旧结构 43 = SWA×2 + C4A×41（无 C128A 键）
      var st = JSON.parse(JSON.stringify(rec.model));
      st.blocks = [{ repeat: 2, parts: [['SWA', 1]] }, { repeat: 41, parts: [['C4A', 1]] }];
      st.typeHints = { SWA: [], C4A: [], MoE: [] };
      var sp = [], no = 0;
      st.blocks.forEach(function (b) {
        for (var r = 0; r < b.repeat; r++) b.parts.forEach(function (p) {
          for (var c = 0; c < p[1]; c++) { no++; sp.push({ no: no, type: p[0] }); }
        });
      });
      st._expanded = sp;
      rec.model = st;
      PA.ui.mount({ id: 'smoke-stale', rec: rec, meta: { name: '合成·旧快照' },
                    segs: new Map([['r0', f0], ['r1', f1]]) });
      function treeTag(g) {
        var r0 = qa('#tree .t-row').filter(function (r) {
          var lb = r.querySelector('.lb');
          return lb && lb.textContent === '层 ' + g;
        })[0];
        var tg = r0 ? r0.querySelector('.tag') : null;
        return tg ? tg.textContent : null;
      }
      var mb = q('#modbar');
      return { t3: treeTag(3), t4: treeTag(4), t5: treeTag(5), t6: treeTag(6),
               mbText: mb ? mb.textContent : '',
               modelId: rec.model && rec.model.id };
    })();

    // ===== GLM5.1：算子链整模型（3 Dense 单窗 + 75 DSA+MoE 对窗）=====
    out.glm = mountGlm('smoke-glm');

    // ===== GLM5.1 A3：双 ANB 层链整模型（MM2 改名 + QBM3/Slice 不作边界）=====
    out.glmA3 = mountGlmA3('smoke-glm-a3');

    // ===== GLM5.1 A3 单卡 PP 分片（前 20/78 层，无采样头）→ 整模型回退命中 =====
    out.glmA3Shard = mountGlmA3Shard('smoke-glm-a3-shard');

    // ===== GLM5.2：78 全对窗 DSA/SFA 周期 + Index 前处理 + MegaMoE + MTP =====
    out.glm52 = mountGlm52('smoke-glm52');

    // ===== GLM5.2 单卡 PP 前缀 20 层（无采样头）→ 整模型回退命中 =====
    out.glm52Shard = mountGlm52Shard('smoke-glm52-shard');

    // ===== 退化 whole（noMarkers）：schema 补全 + 旧记录缺字段打开回归 =====
    out.degraded = mountDegraded('smoke-degraded');

    // ===== Qwen3.5-27B：模块链整模型（12 周期 LA×3+FA×1，全对窗 + 投机链）=====
    out.qwen = mountQwen('smoke-qwen');

    // ===== Qwen3.5-122B（MoE）：同 48 层同周期，后半模块 FFN→MoE → 证据判别 =====
    out.qwenMoe = mountQwen('smoke-qwen-moe', { moe: true });

    // ===== Qwen3.5-35B run（4 卡 tp 副本 + 模型尾 + Prefill/Decode 相位，实测形态）=====
    out.qwenRun = mountQwenRun('smoke-qwen-run');

    // ===== MiniMax-M3：mm3 模块链整模型（3 FA 单窗 + 57 SA 对窗 + MTP 投机 chunk）=====
    out.mm3 = mountMm3('smoke-mm3');

    // ===== MiniMax-M3 单卡 PP 末段分片（后 32/60 层，含采样头）→ 后缀匹配 =====
    out.mm3Shard = mountMm3Shard('smoke-mm3-shard');

    // ===== DeepSeek-V4-Flash：层型证据 + Index 锚 + MTP×2 + MoE 形态（86 typed 窗）=====
    out.dsv = mountDsv('smoke-dsv');

    // ===== DeepSeek-V4-Flash Dispatch+Combine 形态（两算子分立 = MC2 未启用）=====
    out.dsvPair = mountDsv('smoke-dsv-pair', { moe: 'dispatchpair' });

    out.chunkCut = PA.models.SEMANTICS.splitProfile.chunkCut;
    PA.ui.viewGallery();
  } catch (e) {
    out.err = (e && e.stack) || String(e);
  }
  return out;
})()
`;

/* 场景 3：真实 doImport 管线 —— 显式读取阶段（✓/✗ 逐文件日志）+ 失败回显对话框。
 * 通过替换 window.showDirectoryPicker 注入 3 个 rank 目录（pp0×1 正常、pp1×2 其一
 * 重命名 CSV → kernel_detail 模糊命中、其一缺 CSV），点击走预览 → 解析并导入 →
 * 部分失败对话框 → 打开数据集。 */
const SCEN_IMPORT = String.raw`
(async function () {
  var HEAD = ['Name','Start Time(us)','Duration(us)','Input Shapes'];
  function rowAt(vals) { var r = new Array(HEAD.length).fill(''); for (var k in vals) { var i = HEAD.indexOf(k); if (i >= 0) r[i] = vals[k]; } return r; }
  function addWin(rows, preS, d, kind) {
    var f = kind ? ['MegaMoeMoeGatingTopKHashFusionOp','MegaMoeExpertsAiCoreOp']
                 : ['SparseAttentionSparseAttnSoftmaxFusionOp','QuantMatmulWeightNzOp'];
    rows.push(rowAt({ 'Name':'HcPre','Start Time(us)':preS,'Duration(us)':0 }));
    // 合成 ratio：attn 算子 aic_mac 高、MoE 算子 aiv_vec 高 → 行内最高分色可断言
    rows.push(rowAt({ 'Name':f[0],'Start Time(us)':preS+d/2,'Duration(us)':10,
      'aic_mac_ratio': kind ? 0.25 : 0.95, 'aiv_vec_ratio': kind ? 0.8 : 0.15 }));
    rows.push(rowAt({ 'Name':f[1],'Start Time(us)':preS+d*3/4,'Duration(us)':10,
      'aic_mac_ratio': kind ? 0.2 : 0.85, 'aiv_vec_ratio': kind ? 0.85 : 0.1 }));
    rows.push(rowAt({ 'Name':'HcPost','Start Time(us)':preS+d,'Duration(us)':0 }));
    return preS + d;
  }
  function addPass(rows, nWin, firstPre, d) { var pre = firstPre; for (var i = 0; i < nWin; i++) { pre = addWin(rows, pre, d, (i % 2) === 1) + 35; } return pre; }
  function csvOf(rows) { return HEAD.join(',') + '\n' + rows.map(function (r) { return r.join(','); }).join('\n'); }
  function mkRankCsv(nPass, nWin) {
    var rows = [], pre = 4000;
    for (var p = 0; p < nPass; p++) {
      if (p === 0) rows.push(rowAt({ 'Name':'RooflineFillOp','Start Time(us)':100,'Duration(us)':20 }));
      else rows.push(rowAt({ 'Name':'_compute_slot_mapping_kernel','Start Time(us)':pre - 200,'Duration(us)':20 }));
      pre = addPass(rows, nWin, pre, 4000) + 30000;
    }
    return csvOf(rows);
  }
  function NotFound() { var e = new Error('a requested file or directory was not found'); e.name = 'NotFoundError'; return e; }
  function makeDir(name) {
    return { name: name, kind: 'directory', map: {},
      values: async function* () { for (var k in this.map) yield this.map[k]; },
      getDirectoryHandle: function (n) { var c = this.map[n]; if (c && c.kind === 'directory') return Promise.resolve(c); return Promise.reject(NotFound()); },
      getFileHandle: function (n) { var c = this.map[n]; if (c && c.kind === 'file') return Promise.resolve(c); return Promise.reject(NotFound()); } };
  }
  function makeFile(name, text) { return { name: name, kind: 'file', text: text,
    getFile: function () { return Promise.resolve(new File([this.text], this.name, { type: 'text/csv' })); } }; }
  function addRank(root, dirName, csvText, csvName) {
    var d = makeDir(dirName), asc = makeDir('ASCEND_PROFILER_OUTPUT');
    if (csvText) {
      var nm = csvName || 'kernel_details.csv';
      asc.map[nm] = makeFile(nm, csvText);
    }
    d.map['ASCEND_PROFILER_OUTPUT'] = asc;
    root.map[dirName] = d;
  }
  var root = makeDir('syn-import-cc192');
  addRank(root, 'dp0_pp0_tp0_dcp0_ep0_rank0_aaa_ascend_pt', mkRankCsv(3, 22));   // ✓ 11 层×3
  // ✓ 32 层×3 —— 用户重命名 CSV（kernel_details_0925.csv）→ 须模糊命中照常导入
  addRank(root, 'dp0_pp1_tp0_dcp0_ep0_rank0_aaa_ascend_pt', mkRankCsv(3, 64), 'kernel_details_0925.csv');
  addRank(root, 'dp0_pp1_tp0_dcp0_ep0_rank1_aaa_ascend_pt', null);               // ✗ 缺 csv
  window.showDirectoryPicker = function () { return Promise.resolve(root); };
  window.PA.main.add();
  return { ok: true };
})()
`;

/* ---------------- 主流程 ---------------- */
async function main() {
  fs.mkdirSync(PROFILE, { recursive: true });
  const chrome = spawn(CHROME, [
    '--headless=new', '--no-sandbox', '--disable-gpu', '--no-first-run',
    '--disable-background-networking', '--disable-extensions',
    '--remote-debugging-port=' + PORT, '--user-data-dir=' + PROFILE, 'about:blank'
  ], { stdio: 'ignore' });
  let cdp = null;
  try {
    // 等调试端口
    let list = null;
    for (let i = 0; i < 100; i++) {
      try { list = await (await fetch('http://127.0.0.1:' + PORT + '/json/list')).json(); break; }
      catch (e) { await new Promise((r) => setTimeout(r, 200)); }
    }
    if (!list) throw new Error('Chrome 调试端口未就绪');
    const page = list.find((t) => t.type === 'page');
    cdp = await connect(page.webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');

    console.log('== 打开 file:// 页面 ==');
    await cdp.send('Page.navigate', { url: FILE_URL });
    // 等待 PA.boot 自启动完成（含 IDB 空态）
    let ready = false;
    for (let i = 0; i < 80; i++) {
      try {
        ready = await evalJS(cdp, '!!(window.PA && window.PA.main && document.readyState === "complete")');
        if (ready) break;
      } catch (e) { }
      await new Promise((r) => setTimeout(r, 250));
    }
    ok(ready, '页面加载完成且 PA.main 存在');
    await new Promise((r) => setTimeout(r, 700)); // 等 boot→updateList 落定
    const base = await evalJS(cdp, `(function () {
      var g = document.getElementById('gallery');
      return {
        pa: Object.keys(window.PA || {}),
        heroHidden: (document.getElementById('heroEmpty') || {}).style.display === 'none',
        appShown: (document.getElementById('app') || {}).className.indexOf('show') >= 0,
        statusText: (document.getElementById('statusbar') || {}).textContent
      };
    })()`);
    ok(base.pa.indexOf('main') >= 0 && base.pa.indexOf('ui') >= 0, 'PA 模块挂载齐全 ' + JSON.stringify(base.pa));
    ok(base.heroHidden === false && base.appShown === false, '空态画廊显示（无数据集）', base);

    console.log('== 场景：整模型 43 层（86 半窗）+ Cast/ArgMax ==');
    const w = await evalJS(cdp, SCEN, true);
    if (w.err) throw new Error('场景异常: ' + w.err);
    ok(!w.whole.rec.err, 'whole 装配无异常');
    const W = w.whole;
    ok(W.rec.form === 'whole' && W.rec.conf === 'exact' && W.rec.model === 'DeepSeek-V4-Flash',
      'whole: exact Flash', W.rec);
    ok(W.rec.layers === 43 && W.rec.nPass === 1 && W.rec.primaryIdx === 0, 'whole: 43 层单主 chunk', W.rec);
    ok(Math.abs(W.rec.modelStartUs - 1900) < 1e-6 && Math.abs(W.rec.preUs - 1900) < 1e-6,
      'whole: 主 chunk 起点/前处理 = Cast 1900µs', W.rec);
    ok(W.rec.argMaxTotal === 2 && W.rec.specCount === 1, 'whole: 2 ArgMax / 投机 1 次', W.rec);
    ok(W.dom.tRows >= 40, '结构树 ≥40 行（43 层叶子+chunk）', W.dom.tRows);
    ok(W.dom.bandTitle.indexOf('chunk 1') >= 0, '条带标题为首 chunk（chunk 1，去「模型 chunk」后缀）', W.dom.bandTitle);
    ok(W.dom.bandStat.indexOf('算子') >= 0 && W.dom.bandStat.indexOf('总耗时') >= 0,
      '条带统计含算子数与总耗时', W.dom.bandStat);
    ok(W.dom.tabRows >= 1, '统计表 ≥1 组', W.dom.tabRows);
    ok(W.dom.scopeBtns === 3, '作用域 3 按钮', W.dom.scopeBtns);
    // 新增功能断言
    ok(w.arch.cells === 43, '架构图 43 层格', w.arch.cells);
    ok(w.arch.meta.indexOf('DeepSeek-V4-Flash') >= 0 && w.arch.note.indexOf('C4A×21') >= 0
      && w.arch.note.indexOf('C128A×20') >= 0 && w.arch.note.indexOf('SWA×2') >= 0,
      '架构图元信息 Flash 43 = SWA×2+C4A×21+C128A×20', w.arch);
    ok(!!w.arch.title3 && w.arch.title3.indexOf('层 3') === 0, '架构图单元格 tooltip', w.arch.title3);
    ok(w.tyLayers.t3 === 'C4A' && w.tyLayers.t5 === 'C4A', '树 tag 层3/5 = C4A', w.tyLayers);
    ok(w.tyLayers.t4 === 'C128A' && w.tyLayers.t6 === 'C128A', '树 tag 层4/6 = C128A（偶数层）', w.tyLayers);
    ok(!!w.tyCells.t3 && w.tyCells.t3.indexOf('C4A') >= 0 && !!w.tyCells.t4
      && w.tyCells.t4.indexOf('C128A') >= 0, '架构格 层3 C4A / 层4 C128A', w.tyCells);
    ok(w.nav.band.indexOf('层 3') >= 0 && w.nav.on === true, '点架构图层3 → 树/条带联动定位', w.nav);
    ok(w.modbar.chips >= 5, '模块汇总条 ≥5 模块 chip', w.modbar);
    ok(w.modbar.topHi && !!w.modbar.topU, '汇总条首位 chip 高亮（耗时最高）', w.modbar);
    ok(w.modbar.text.indexOf('MoE 阶段') >= 0 && w.modbar.text.indexOf('前处理') >= 0
      && w.modbar.text.indexOf('投机') >= 0, '汇总条含 MoE/前处理/投机注记', w.modbar.text);
    ok(w.modbar.text.indexOf('C128A') >= 0, '模块汇总条含 C128A 注意 chip', w.modbar.text);
    ok(W.dom.legend.indexOf('SWA 注意层') >= 0 && W.dom.legend.indexOf('C4A 注意层') >= 0
      && W.dom.legend.indexOf('C128A 注意层') >= 0 && W.dom.legend.indexOf('Hc 标记') >= 0
      && W.dom.legend.indexOf('MoE 阶段') >= 0,
      '图例按模型裁剪：Flash 含 SWA/C4A/C128A + Hc 标记 + MoE 阶段', W.dom.legend);
    ok(W.dom.legend.indexOf('LA 线性注意层') < 0 && W.dom.legend.indexOf('FA 全注意层') < 0
      && W.dom.legend.indexOf('Dense 稠密层') < 0 && W.dom.legend.indexOf('DSA 注意层') < 0,
      '图例按模型裁剪：Flash 无 LA/FA/Dense/DSA 条目', W.dom.legend);
    ok((w.phases.after === '' || w.phases.before === '') && w.phases.attn && w.phases.moe,
      '层 3 展开出注意（层型专属名）/MoE 阶段子行', w.phases);
    ok(w.phaseSel.band.indexOf('C4A') >= 0 && w.phaseSel.band.indexOf('层 ') >= 0,
      '选注意阶段子行 → 半窗作用域（条带标题带层型专属名 C4A）', w.phaseSel);
    ok(w.sort.a1 === '▲' && w.sort.a2 === '▼' && w.sort.a0 === false, '表头排序 ▲/▼/取消三态', w.sort);
    ok(w.filt.rows === 0 && w.filt.x === true, '筛选 MegaMoe → 无匹配 + ✕ 显示', w.filt);
    ok(w.filtClear === true, '清除筛选恢复行', w.filtClear);

    console.log('== 场景：run 2 stage（11 层 + 32 层）==');
    const R = w.run;
    ok(R.rec.form === 'run' && R.rec.conf === 'exact' && R.rec.model === 'DeepSeek-V4-Flash',
      'run: exact Flash', R.rec);
    ok(R.rec.layers === 43 && R.rec.nStage === 2 && R.rec.chunkN === 3, 'run: 43 层 / 2 stage / 3 chunk', R.rec);
    ok(JSON.stringify(R.rec.ranges) === '[[1,11],[12,43]]', 'run: 连续层区间 [1,11]/[12,43]', R.rec.ranges);
    ok(R.dom.tRows >= 30, 'run 结构树行数（首 stage chunk 展开）', R.dom.tRows);
    ok(R.dom.bandTitle.indexOf('Prefill 1') >= 0, 'run 默认选中首 chunk（Prefill 1）', R.dom.bandTitle);
    ok(R.dom.bandStat.indexOf('算子') >= 0, 'run 条带统计渲染', R.dom.bandStat);
    ok(R.dom.tabRows >= 1, 'run 统计表渲染', R.dom.tabRows);
    ok(R.dom.archCells === 43 && R.dom.archNote.indexOf('C4A×21') >= 0,
      'run 架构图 43 层格 + 结构注记', R.dom.archCells);
    ok(R.dom.modChips >= 3 && R.dom.modTopHi && R.dom.modText.indexOf('MoE') >= 0,
      'run 跨 stage 模块汇总条渲染', R.dom.modChips);
    ok(R.dom.legend.indexOf('SWA 注意层') >= 0 && R.dom.legend.indexOf('C128A 注意层') >= 0,
      'run 图例：Flash 层型条目齐全', R.dom.legend);

    console.log('== 场景：分 chunk 方框取消 + ratio 两族单色/加亮 ==');
    const C = w.chk;
    ok(C && C.rows === 0 && !C.fold && !C.modHasChunkBox,
      '已取消「分 chunk模块耗时」方框', C);
    ok(C && C.tiles >= 2 && C.bandAfter && C.bandAfter.indexOf('Prefill 2') >= 0,
      '点第 2 个 Prefill/Decode 方块 → 条带定位 Prefill 2', C);
    const U = w.util;
    ok(U && U.warm >= 1 && U.cool >= 1,
      'ratio 列两族单色：aic 族暖橙格 ≥1 & aiv 族冷青格 ≥1（看 cube/vector 利用率）', U);
    ok(U && U.tintN === 2, 'ratio 表头同族淡染恰两种颜色', U);
    ok(U && U.top >= 1, '行内占比最高格实底加亮（td.ut.top ≥1）', U.top);
    ok(U && !U.legend, '统计表不再展示利用率 ratio 颜色说明', U);

    console.log('== 场景：旧缓存数据集（过时模型快照 → mount 重链当前模型库）==');
    const S = w.stale;
    ok(!!S && S.modelId === 'DeepSeek-V4-Flash', 'stale 场景装配完成', S);
    ok(S.t3 === 'C4A' && S.t5 === 'C4A', '旧快照重链后：奇数层 3/5 = C4A', S);
    ok(S.t4 === 'C128A' && S.t6 === 'C128A', '旧快照重链后：偶数层 4/6 = C128A（修复回归）', S);
    ok(S.mbText.indexOf('C128A') >= 0, '旧快照重链后：模块汇总条含 C128A 注意 chip', S.mbText);

    console.log('== 场景：GLM5.1 整模型（3 Dense 单窗 + 75 DSA+MoE 对窗）==');
    const G = w.glm;
    ok(!!G && G.rec.model === 'GLM5.1' && G.rec.conf === 'exact' && G.rec.form === 'whole',
      'GLM 装配完成：exact GLM5.1', G && G.rec);
    ok(G && G.rec.layers === 78 && G.rec.nWin === 153 && G.rec.nPass === 1 && G.rec.primaryIdx === 0,
      'GLM 结构：78 层 / 153 窗（3 单 + 75 对）/ 单主 chunk', G && G.rec);
    ok(G && G.rec.specCount === 2 && G.rec.argMaxTotal === 3 && G.rec.warns === 0,
      'GLM 摘要：投机 2 次 / ArgMax 共 3 / 无警告', G && G.rec);
    ok(G && Math.abs(G.rec.postUs - 600) < 1e-6, 'GLM 摘要：后处理 = 末窗→首 ArgMax 600µs', G && G.rec.postUs);
    ok(G && G.dom.archCells === 78 && G.dom.archMeta.indexOf('GLM5.1') >= 0,
      'GLM 架构图：78 格 + 元信息含 GLM5.1', G && G.dom);
    ok(G && G.dom.archNote.indexOf('Dense×3') >= 0 && G.dom.archNote.indexOf('DSA×75') >= 0,
      'GLM 架构注记：Dense×3 · DSA×75', G && G.dom.archNote);
    ok(G && G.dom.archTitle1.indexOf('Dense 稠密层') >= 0 && G.dom.archTitle4.indexOf('DSA') >= 0,
      'GLM 架构格 tooltip：层1 Dense / 层4 DSA', { t1: G && G.dom.archTitle1, t4: G && G.dom.archTitle4 });
    ok(G && G.dom.l1 === '层 1' && G.dom.tag1 === 'Dense' && G.dom.tag2 === 'Dense',
      'GLM 结构树：层1/2 = Dense（单窗层标「层」）', G && G.dom);
    ok(G && G.dom.l4 === '层 4' && G.dom.tag4 === 'DSA', 'GLM 结构树：层4 = DSA 对窗', G && G.dom);
    ok(G && G.dom.phase1.indexOf('阶段') < 0, 'GLM 结构树：Dense 层无阶段子行', G && G.dom.phase1);
    ok(G && G.dom.phase4.indexOf('DSA') >= 0 && G.dom.phase4.indexOf('MoE 阶段') >= 0
      && G.dom.phase4.indexOf('注意力阶段') < 0,
      'GLM 结构树：DSA 层展开出 DSA 注意/MoE 阶段子行（层型专属名替代通用「注意力阶段」）', G && G.dom.phase4);
    ok(G && G.dom.modText.indexOf('Dense 层') >= 0 && G.dom.modText.indexOf('DSA 注意') >= 0
      && G.dom.modText.indexOf('MoE 阶段') >= 0, 'GLM 模块汇总条：Dense/DSA/MoE chip 齐全', G && G.dom.modText);
    ok(G && G.dom.summText.indexOf('层形态') >= 0 && G.dom.summText.indexOf('3 单窗 + 75 对窗') >= 0,
      'GLM 摘要条：层形态 3 单窗 + 75 对窗', G && G.dom.summText);
    ok(G && G.dom.bandStat.indexOf('Dense') >= 0 && G.dom.bandStat.indexOf('DSA') >= 0,
      'GLM 条带图例计数：含 Dense/DSA 模型专属类别', G && G.dom);
    ok(G && G.dom.legend.indexOf('Dense 稠密层') >= 0 && G.dom.legend.indexOf('DSA 注意层') >= 0
      && G.dom.legend.indexOf('Hc 标记') < 0 && G.dom.legend.indexOf('SWA 注意层') < 0
      && G.dom.legend.indexOf('LA 线性注意层') < 0,
      'GLM 图例：Dense/DSA 条目（GLM 链方案无 Hc 标记，无 SWA/LA）', G && G.dom.legend);

    console.log('== 场景：GLM5.1 A3 工具链（双 ANB 层链 + MM2 改名 MatMulCommon）==');
    const GA = w.glmA3;
    ok(!!GA && GA.rec.model === 'GLM5.1' && GA.rec.conf === 'exact' && GA.rec.form === 'whole',
      'GLM A3 装配完成：exact GLM5.1（双 ANB 链识别，退化根因修复）', GA && GA.rec);
    ok(GA && GA.rec.layers === 78 && GA.rec.nWin === 153 && GA.rec.nPass === 1 && GA.rec.warns === 0,
      'GLM A3 结构：78 层 / 153 窗（3 单 + 75 对）/ 单 chunk / 无警告', GA && GA.rec);
    ok(GA && GA.rec.specCount === 2 && GA.rec.argMaxTotal === 3,
      'GLM A3 摘要：投机 2 次 / ArgMax 共 3', GA && GA.rec);
    ok(GA && GA.scheme === 'glm' && GA.anbPair === 77 && GA.tail === 0,
      'GLM A3 方案判别：anbPair=77 / A2 尾标记 0 命中（改名大小写敏感）',
      { scheme: GA && GA.scheme, anbPair: GA && GA.anbPair, tail: GA && GA.tail });
    ok(GA && GA.dom.archCells === 78 && GA.dom.archNote.indexOf('Dense×3') >= 0
      && GA.dom.archNote.indexOf('DSA×75') >= 0,
      'GLM A3 架构图：78 格 + Dense×3 · DSA×75 注记', GA && GA.dom);
    ok(GA && GA.dom.archCls.indexOf('multi') >= 0 && GA.dom.archGrid === 'repeat(39, 1fr)',
      'GLM A3 架构图 78 层溢出防护：切网格 2 行均分（39 列/行，不再溢出左列）',
      { cls: GA && GA.dom.archCls, grid: GA && GA.dom.archGrid });
    ok(GA && GA.dom.tag1 === 'Dense' && GA.dom.tag4 === 'DSA' && GA.dom.phase4.indexOf('MoE 阶段') >= 0,
      'GLM A3 结构树：层1 Dense / 层4 DSA 对窗 + MoE 阶段子行', GA && GA.dom);
    ok(GA && GA.dom.legend.indexOf('Dense 稠密层') >= 0 && GA.dom.legend.indexOf('DSA 注意层') >= 0,
      'GLM A3 图例：Dense/DSA 条目', GA && GA.dom.legend);
    ok(GA && GA.dom.passLabels.join('|') === 'chunk 序列（1）|Prefill（1 chunk · 分块预填充）|Chunk 1/1 · 主模型',
      'GLM A3 chunk 序列相位分组：Prefill 组 → Chunk 1（DSA 稀疏注意算子证据，实测 25 chunk 全 Prefill）',
      GA && GA.dom.passLabels);
    ok(GA && GA.dom.bandAfter.indexOf('层 4') >= 0 && GA.dom.bandAfter.indexOf('Prefill 1') >= 0,
      'GLM A3 分组树下点架构图层4 → 条带标题「chunk 1 · Prefill 1 · 层 4」（openToPath + 相位标签链路）',
      GA && GA.dom.bandAfter);
    ok(GA && GA.dom.utilHint.indexOf('当前Profiling数据中未包含vec_time、vec_ratio等参数') >= 0
      && GA.dom.utilHint.indexOf('请显示开启PipeUtilization') >= 0,
      'GLM A3 统计表（无利用率列数据）：警示文案「未包含vec_time、vec_ratio等参数，请显示开启PipeUtilization」（任意模型列缺失同规则）',
      GA && GA.dom.utilHint);
    ok(GA && /^rgb\(/.test(GA.dom.utilHintBg || '') && GA.dom.utilHintBg !== 'rgb(0, 0, 0)',
      'GLM A3 统计表（无利用率列数据）：警示条高亮样式（warn 底色非透明，区别于灰色图例）',
      GA && GA.dom.utilHintBg);

    console.log('== 场景：GLM5.1 A3 单卡 PP 分片（前 20/78 层 → 整模型回退命中）==');
    const GS = w.glmA3Shard;
    ok(!!GS && GS.rec.model === 'GLM5.1' && GS.rec.conf === 'exact' && GS.rec.form === 'whole',
      'GLM A3 分片装配：exact GLM5.1（整模型识别，分片推断）', GS && GS.rec);
    ok(GS && GS.rec.layers === 78 && GS.rec.nLayerRefs === 20 && GS.rec.nPass === 1,
      'GLM A3 分片结构：整模型 78 层 / 实测层单位 20 / 单 chunk', GS && GS.rec);
    ok(GS && GS.rec.ppPrefix && GS.rec.ppPrefix.stage === 4 && GS.rec.ppPrefix.layers === 20
      && GS.rec.ppPrefix.total === 78 && GS.rec.ppPrefix.tail === false,
      'GLM A3 分片 ppPrefix：{stage:4, layers:20, total:78, tail:false}（PP4 前 1/4）', GS && GS.rec.ppPrefix);
    ok(GS && GS.rec.warns === 2 && GS.rec.warnText.indexOf('单卡为 PP 分片') >= 0
      && GS.rec.warnText.indexOf('层 1-20') >= 0 && GS.rec.warnText.indexOf('前 20/78 层') >= 0
      && GS.rec.warnText.indexOf('未找到 ArgMax 结束锚点') >= 0,
      'GLM A3 分片警告：单卡为 PP 分片 · 层 1-20（前 20/78 层）+ ArgMax 锚点缺失（无采样头）',
      GS && GS.rec.warnText);
    ok(GS && GS.dom.archCells === 78 && GS.dom.archNa === 58 && GS.dom.archCovered === 20,
      'GLM A3 分片架构图：整 78 格（20 实格 + 58 淡格 .na）', GS && GS.dom);
    ok(GS && GS.dom.archCls.indexOf('multi') >= 0 && GS.dom.archGrid === 'repeat(39, 1fr)',
      'GLM A3 分片架构图 78 层溢出防护：网格 2 行均分（与整模型同规则）',
      { cls: GS && GS.dom.archCls, grid: GS && GS.dom.archGrid });
    ok(GS && GS.dom.archMeta.indexOf('GLM5.1') >= 0 && GS.dom.archMeta.indexOf('单卡 PP 分片') >= 0
      && GS.dom.archMeta.indexOf('前 20/78 层') >= 0,
      'GLM A3 分片架构元信息：单卡 PP 分片（前 20/78 层）', GS && GS.dom.archMeta);
    ok(GS && GS.dom.archNote.indexOf('淡格 = 本卡未覆盖层') >= 0,
      'GLM A3 分片架构注记：淡格说明（本卡未覆盖 58 层）', GS && GS.dom.archNote);
    ok(GS && GS.dom.summText.indexOf('已匹配（分片推断）') >= 0 && GS.dom.summText.indexOf('PP 分片') >= 0
      && GS.dom.summText.indexOf('前 20/78 层') >= 0,
      'GLM A3 分片摘要条：已匹配（分片推断）+ PP 分片 KV（单卡前 20/78 层）', GS && GS.dom.summText);
    ok(GS && GS.dom.archTitle1.indexOf('点击定位') >= 0 && GS.dom.archTitle21.indexOf('本卡未覆盖') >= 0,
      'GLM A3 分片架构格 tooltip：层1 可点击定位 / 层21 本卡未覆盖',
      { t1: GS && GS.dom.archTitle1, t21: GS && GS.dom.archTitle21 });
    ok(GS && GS.dom.l1.indexOf('层 1') >= 0 && GS.dom.l20.indexOf('层 20') >= 0 && GS.dom.hasL21 === false,
      'GLM A3 分片结构树：层 1-20（覆盖段），无层 21+', GS && GS.dom);
    ok(GS && GS.dom.passLabels.join('|') === 'chunk 序列（1）|Prefill（1 chunk · 分块预填充）|Chunk 1/1 · 主模型',
      'GLM A3 分片 chunk 序列相位分组：Prefill 组 → Chunk 1（分片与整模型同规则）', GS && GS.dom.passLabels);

    console.log('== 场景：GLM5.2 整模型（78 对窗 DSA×21+SFA×57 + Index 前处理 + MTP）==');
    const G52 = w.glm52;
    ok(!!G52 && G52.rec.model === 'GLM5.2' && G52.rec.conf === 'exact' && G52.rec.form === 'whole',
      'GLM5.2 装配完成：exact GLM5.2（非 5.1 混合形态）', G52 && G52.rec);
    ok(G52 && G52.rec.layers === 78 && G52.rec.nLayerRefs === 78 && G52.rec.warns === 0,
      'GLM5.2 结构：78 层全对窗 / MTP 不计层 / 无结构警告', G52 && G52.rec);
    ok(G52 && G52.rec.moeForm === 'MegaMoE' && G52.rec.mtpN === 2,
      'GLM5.2 摘要：MoE 形态 MegaMoE + MTP×2', G52 && G52.rec);
    ok(G52 && Math.abs(G52.rec.modelStartUs - 1900) < 1e-6,
      'GLM5.2 前处理锚：主模型起 = Index（2000−100 Fill）', G52 && G52.rec.modelStartUs);
    ok(G52 && G52.dom.archCells === 78 && G52.dom.archNote.indexOf('DSA×21') >= 0
      && G52.dom.archNote.indexOf('SFA×57') >= 0 && G52.dom.archNote.indexOf('DSA+FFN') >= 0,
      'GLM5.2 架构注记：DSA×21 · SFA×57 · 前 3 层 DSA+FFN', G52 && G52.dom.archNote);
    ok(G52 && G52.dom.archTitle1.indexOf('DSA+FFN') >= 0 && G52.dom.archTitle4.indexOf('SFA') >= 0,
      'GLM5.2 架构格 tooltip：层1 DSA+FFN / 层4 SFA', { t1: G52 && G52.dom.archTitle1, t4: G52 && G52.dom.archTitle4 });
    ok(G52 && G52.dom.tag1 === 'DSA' && G52.dom.tag4 === 'SFA',
      'GLM5.2 结构树：层1 DSA / 层4 SFA', G52 && G52.dom);
    ok(G52 && G52.dom.phase1.indexOf('DSA') >= 0 && G52.dom.phase1.indexOf('FFN 阶段') >= 0
      && G52.dom.phase4.indexOf('SparseFlashAttention') >= 0 && G52.dom.phase4.indexOf('MoE 阶段') >= 0,
      'GLM5.2 阶段子行：层1 DSA+FFN / 层4 SparseFlashAttention+MoE', G52 && G52.dom);
    ok(G52 && G52.dom.summText.indexOf('MegaMoE') >= 0 && G52.dom.summText.indexOf('MTP×2（Indexer+SFA+MoE）') >= 0,
      'GLM5.2 摘要条：MegaMoE + MTP×2（Indexer+SFA+MoE）', G52 && G52.dom.summText);
    ok(G52 && G52.dom.legend.indexOf('DSA 注意层') >= 0 && G52.dom.legend.indexOf('SFA 注意层') >= 0
      && G52.dom.legend.indexOf('Dense 稠密层') < 0,
      'GLM5.2 图例：DSA/SFA（无 Dense）', G52 && G52.dom.legend);
    ok(G52 && G52.dom.treeLabels.indexOf('投机推理（MTP×2 · Indexer+SFA+MoE）') >= 0,
      'GLM5.2 结构树：MTP 分组标签 Indexer+SFA+MoE', G52 && G52.dom.treeLabels);

    console.log('== 场景：GLM5.2 单卡 PP 前缀 20 层 → 整模型回退命中 ==');
    const G52S = w.glm52Shard;
    ok(!!G52S && G52S.rec.model === 'GLM5.2' && G52S.rec.conf === 'exact',
      'GLM5.2 分片装配：exact GLM5.2（前缀周期吻合）', G52S && G52S.rec);
    ok(G52S && G52S.rec.ppPrefix && G52S.rec.ppPrefix.stage === 4 && G52S.rec.ppPrefix.layers === 20
      && G52S.rec.ppPrefix.total === 78 && !G52S.rec.ppPrefix.tail,
      'GLM5.2 分片 ppPrefix：PP≥4 前 20/78（非末段）', G52S && G52S.rec.ppPrefix);
    ok(G52S && G52S.dom.archCells === 78 && G52S.dom.archNa === 58
      && G52S.dom.archMeta.indexOf('GLM5.2') >= 0 && G52S.dom.summText.indexOf('PP 分片') >= 0,
      'GLM5.2 分片界面：78 格 58 淡格 + PP 分片标注', G52S && G52S.dom);

    console.log('== 场景：退化 whole 打开（noMarkers schema 补全 + 旧记录缺字段防崩）==');
    const DG = w.degraded;
    ok(!!DG && DG.rec.form === 'whole' && DG.rec.mode === 'degraded' && DG.rec.conf === 'weak',
      '退化 whole：mode degraded / weak 置信', DG && DG.rec);
    ok(DG && DG.rec.passesIsArray && DG.rec.nPass === 0 && DG.rec.primaryIdx === 0,
      '退化 whole：passes 空数组（schema 字段齐备）', DG && DG.rec);
    ok(DG && /主 [Cc]hunk/.test(DG.summText) && DG.summText.indexOf('0/0') >= 0,
      '退化 whole 打开：摘要条渲染 主 Chunk 0/0（不再抛 Cannot read length）', DG && DG.summText);
    ok(DG && DG.legacySumm.indexOf('0/0') >= 0,
      '旧缓存记录（缺 passes/layerRefs 字段）打开不崩（ui 判空防崩回归）', DG && DG.legacySumm);

    console.log('== 场景：Qwen3.5-27B 整模型（12 周期 LA×3+FA×1 全对窗 + 投机链）==');
    const Q = w.qwen;
    ok(!!Q && Q.rec.model === 'Qwen3.5-27B' && Q.rec.conf === 'exact' && Q.rec.form === 'whole',
      'Qwen 装配完成：exact Qwen3.5-27B', Q && Q.rec);
    ok(Q && Q.rec.layers === 48 && Q.rec.nWin === 98 && Q.rec.nPass === 1 && Q.rec.primaryIdx === 0,
      'Qwen 结构：48 层 / 98 窗（全对窗）/ 1 chunk（草稿并入主模型）', Q && Q.rec);
    ok(Q && Q.rec.specCount === 2 && Q.rec.argMaxTotal === 3 && Q.rec.warns === 0,
      'Qwen 摘要：投机 2 次 / ArgMax 共 3 / 无警告', Q && Q.rec);
    ok(Q && Math.abs(Q.rec.postUs - 600) < 1e-6 && Math.abs(Q.rec.preUs - 2000) < 1e-6,
      'Qwen 摘要：前处理 2000µs（Index~Gemma）/ 后处理 600µs', Q && Q.rec);
    ok(Q && Q.dom.archCells === 48 && Q.dom.archMeta.indexOf('Qwen3.5-27B') >= 0,
      'Qwen 架构图：48 格 + 元信息含 Qwen3.5-27B', Q && Q.dom);
    ok(Q && Q.dom.archCls && Q.dom.archCls.indexOf('multi') >= 0
      && Q.dom.archGrid === 'repeat(24, 1fr)',
      'Qwen 48 层架构图换行：2 行均分（与 GLM/MiniMax 同一溢出规则，不再单行撑出左列）',
      { cls: Q && Q.dom.archCls, grid: Q && Q.dom.archGrid });
    ok(Q && Q.dom.archNote.indexOf('LA×36') >= 0 && Q.dom.archNote.indexOf('FA×12') >= 0
      && Q.dom.archNote.indexOf('注意+FFN 两阶段') >= 0,
      'Qwen 架构注记：LA×36 · FA×12 · 每层含注意+FFN 两阶段', Q && Q.dom.archNote);
    ok(Q && Q.dom.archTitle1.indexOf('LA 线性注意') >= 0 && Q.dom.archTitle4.indexOf('FA 全注意') >= 0,
      'Qwen 架构格 tooltip：层1 LA / 层4 FA', { t1: Q && Q.dom.archTitle1, t4: Q && Q.dom.archTitle4 });
    ok(Q && Q.dom.l1 === '层 1' && Q.dom.tag1 === 'GDN+FFN' && Q.dom.tag2 === 'GDN+FFN' && Q.dom.tag4 === 'GQA+FFN',
       'Qwen 结构树：层1/2 tag GDN+FFN，层4 tag GQA+FFN', Q && Q.dom);
    ok(Q && Q.dom.phase1.indexOf('LinearAttention') >= 0 && Q.dom.phase1.indexOf('FFN 阶段') >= 0
      && Q.dom.phase1.indexOf('MoE 阶段') < 0 && Q.dom.phase1.indexOf('注意力阶段') < 0,
      'Qwen 阶段子行：LinearAttention/FFN 阶段（LA 层型专属名；Dense 模型不显示 MoE）', Q && Q.dom.phase1);
    ok(Q && Q.dom.phase4.indexOf('FullAttention') >= 0 && Q.dom.phase4.indexOf('FFN 阶段') >= 0,
      'Qwen 阶段子行：FA 层（层4）= FullAttention（同式）', Q && Q.dom.phase4);
    ok(Q && Q.dom.modText.indexOf('LA 线性注意') >= 0 && Q.dom.modText.indexOf('FA 全注意') >= 0
      && Q.dom.modText.indexOf('FFN 阶段') >= 0 && Q.dom.modText.indexOf('MoE 阶段') < 0,
      'Qwen 模块汇总条：LA/FA/FFN 阶段 chip 齐全（无 MoE）', Q && Q.dom.modText);
    ok(Q && Q.dom.summText.indexOf('层形态') < 0,
      'Qwen 摘要条：全对窗无「层形态」KV（区别 GLM 混合形态）', Q && Q.dom.summText);
    ok(Q && Q.dom.bandStat.indexOf('LA') >= 0 && Q.dom.bandStat.indexOf('FA') >= 0,
      'Qwen 条带图例计数：含 LA/FA 模型专属类别', Q && Q.dom);
    ok(Q && Q.dom.legend.indexOf('LA 线性注意层') >= 0 && Q.dom.legend.indexOf('FA 全注意层') >= 0
      && Q.dom.legend.indexOf('FFN 阶段') >= 0 && Q.dom.legend.indexOf('MoE 阶段') < 0
      && Q.dom.legend.indexOf('SWA 注意层') < 0 && Q.dom.legend.indexOf('Hc 标记') < 0,
      'Qwen 图例：LA/FA/FFN 阶段（Dense 模型），无 SWA/Hc 条目', Q && Q.dom.legend);

    console.log('== 场景：Qwen3.5-122B MoE 整模型（同 48 层周期，后半模块 MoE 证据判别）==');
    const QM = w.qwenMoe;
    ok(!!QM && QM.rec.model === 'Qwen3.5-122B' && QM.rec.conf === 'exact' && QM.rec.form === 'whole',
      'Qwen MoE 装配完成：exact Qwen3.5-122B（非同层数 27B，slim moe 证据端到端）', QM && QM.rec);
    ok(QM && QM.rec.layers === 48 && QM.rec.nWin === 98 && QM.rec.nPass === 1,
      'Qwen MoE 结构：48 层 / 98 窗 / 1 chunk（草稿并入主模型）', QM && QM.rec);
    ok(QM && QM.rec.specCount === 2 && QM.rec.argMaxTotal === 3 && QM.rec.warns === 0,
      'Qwen MoE 摘要：投机 2 次 / ArgMax 共 3 / 无警告', QM && QM.rec);
    ok(QM && QM.dom.archCells === 48 && QM.dom.archMeta.indexOf('Qwen3.5-122B') >= 0,
      'Qwen MoE 架构图：48 格 + 元信息含 Qwen3.5-122B', QM && QM.dom);
    ok(QM && QM.dom.archCls && QM.dom.archCls.indexOf('multi') >= 0
      && QM.dom.archGrid === 'repeat(24, 1fr)',
      'Qwen 122B 48 层架构图同样换行（溢出规则不按模型名特判）',
      { cls: QM && QM.dom.archCls, grid: QM && QM.dom.archGrid });
    ok(QM && QM.dom.archNote.indexOf('LA×36') >= 0 && QM.dom.archNote.indexOf('FA×12') >= 0
      && QM.dom.archNote.indexOf('注意+MoE 两阶段') >= 0 && QM.dom.archNote.indexOf('FFN') < 0,
      'Qwen MoE 架构注记：LA×36 · FA×12 · 每层含注意+MoE 两阶段（非 FFN）', QM && QM.dom.archNote);
    ok(QM && QM.dom.archTitle1.indexOf('LA 线性注意') >= 0 && QM.dom.archTitle4.indexOf('FA 全注意') >= 0,
      'Qwen MoE 架构格 tooltip：层1 LA / 层4 FA（周期结构同 27B）',
      { t1: QM && QM.dom.archTitle1, t4: QM && QM.dom.archTitle4 });
    ok(QM && QM.dom.tag1 === 'GDN+MoE' && QM.dom.tag4 === 'GQA+MoE',
       'Qwen MoE 结构树：层1 tag GDN+MoE / 层4 tag GQA+MoE', QM && QM.dom);
    ok(QM && QM.dom.phase1.indexOf('LinearAttention') >= 0 && QM.dom.phase1.indexOf('MoE 阶段') >= 0
      && QM.dom.phase1.indexOf('FFN 阶段') < 0,
      'Qwen MoE 阶段子行：LinearAttention/MoE 阶段（MoE 模型不显示 FFN）', QM && QM.dom.phase1);
    ok(QM && QM.dom.modText.indexOf('LA 线性注意') >= 0 && QM.dom.modText.indexOf('FA 全注意') >= 0
      && QM.dom.modText.indexOf('MoE 阶段') >= 0 && QM.dom.modText.indexOf('FFN 阶段') < 0,
      'Qwen MoE 模块汇总条：LA/FA/MoE 阶段 chip 齐全（无 FFN）', QM && QM.dom.modText);
    ok(QM && QM.dom.bandStat.indexOf('LA') >= 0 && QM.dom.bandStat.indexOf('FA') >= 0
      && QM.dom.bandStat.indexOf('MoE') >= 0,
      'Qwen MoE 条带图例计数：含 LA/FA/MoE 类别', QM && QM.dom);

    console.log('== 场景：Qwen3.5-35B run（4 卡 tp + 模型尾 + Prefill/Decode 相位）==');
    const QR = w.qwenRun;
    ok(!!QR && QR.rec.model === 'Qwen3.5-35B' && QR.rec.conf === 'exact' && QR.rec.form === 'run',
      'Qwen run 装配完成：exact Qwen3.5-35B（模型尾窗剔除端到端，修复前 41 单位 unknown）', QR && QR.rec);
    ok(QR && QR.rec.layers === 40 && QR.rec.nStage === 1 && QR.rec.chunkN === 2
      && QR.rec.stageCounts.join() === '40' && QR.rec.perPass.join() === '40,40',
      'Qwen run 结构：单 stage 4 卡 / 2 chunk × 40 层（每个 chunk = 81 窗 − 1 模型尾 = 40 对）', QR && QR.rec);
    ok(QR && QR.rec.passPhases && QR.rec.passPhases.join() === 'prefill,decode',
      'Qwen run stage passPhases：[prefill, decode]（算子名证据端到端投递）', QR && QR.rec.passPhases);
    ok(QR && QR.rec.warns === 0, 'Qwen run 组装无警告', QR && QR.rec);
    ok(QR && QR.dom.chunkLabels.join('|') ===
      'Prefill（1 · 分块预填充）|Chunk 1/1|Decode（1 · 自回归解码）|Chunk 1/1',
      '结构树 chunk 相位分组：Prefill 组（Chunk 1/1）+ Decode 组（Chunk 1/1）',
      QR && QR.dom.chunkLabels);
    ok(QR && QR.dom.phaseTiles && QR.dom.phaseTiles[0] === 'Prefill 1'
      && QR.dom.phaseTiles[1] === 'Decode 1',
      '模块汇总上方 Prefill/Decode 方块：Prefill 1 / Decode 1', QR && QR.dom.phaseTiles);
    ok(QR && QR.dom.treeSelAfterDecode === 'Chunk 1/1',
      '点 Decode 1 方块 → 左树展开并选中该 Decode chunk', QR && QR.dom.treeSelAfterDecode);
    ok(QR && QR.dom.modText.indexOf('口径介绍') < 0
      && QR.dom.modText.indexOf('分 chunk') < 0,
      '模块汇总条已去掉右侧口径介绍和分 chunk 方框', QR && QR.dom.modText.slice(0, 80));
    ok(QR && QR.dom.archNote.indexOf('LA×30') >= 0 && QR.dom.archNote.indexOf('FA×10') >= 0,
      'Qwen run 架构注记：LA×30 · FA×10（35B 10 周期）', QR && QR.dom.archNote);
    ok(QR && QR.dom.stageLabel === '4 卡并行',
      '单 stage（无 PP 切分）节点直接标「4 卡并行」，不冠 pp 前缀（多 stage 才有 pp 区分）',
      QR && QR.dom.stageLabel);
    ok(QR && QR.dom.cardLabels.length === 4 && QR.dom.cardLabels[0] === 'tp0·ep0·rank0'
      && QR.dom.cardLabels[3] === 'tp3·ep3·rank3',
      '「卡（4）」组逐卡列出 4 个 tp 副本（短卡名）', QR && QR.dom.cardLabels);
    ok(QR && QR.dom.cardGroupSub.indexOf('tp/ep 并行副本') >= 0 && QR.dom.repTags === 1,
      '卡组副标题 tp/ep 并行副本 + 恰一个「代表」tag',
      { sub: QR && QR.dom.cardGroupSub, rep: QR && QR.dom.repTags });
    ok(QR && QR.dom.bandAfterCard.indexOf('tp1·ep1·rank1') >= 0
      && QR.dom.bandAfterCard.indexOf('整份文件') >= 0,
      '点 tp1 副本卡行 → 条带/统计切到该卡（按需解析占位由 main.ensure 补）', QR && QR.dom.bandAfterCard);
    ok(QR && QR.dom.summText.indexOf('4 卡并行（无 PP 切分）') >= 0,
      '摘要形态：4 卡并行（无 PP 切分）——未做 PP 切分不用 PP 字样', QR && QR.dom.summText);
    ok(QR && QR.dom.modText.indexOf('MoE 阶段') >= 0 && QR.dom.modText.indexOf('FFN 阶段') < 0,
      'Qwen run 模块汇总条：MoE 阶段 chip（35B 为 MoE 模型）', QR && QR.dom.modText);
    ok(QR && QR.dom.legend.indexOf('LA 线性注意层') >= 0 && QR.dom.legend.indexOf('FA 全注意层') >= 0
      && QR.dom.legend.indexOf('MoE 阶段') >= 0 && QR.dom.legend.indexOf('Hc 标记') < 0
      && QR.dom.legend.indexOf('SWA 注意层') < 0 && QR.dom.legend.indexOf('C4A 注意层') < 0
      && QR.dom.legend.indexOf('C128A 注意层') < 0 && QR.dom.legend.indexOf('Dense 稠密层') < 0
      && QR.dom.legend.indexOf('DSA 注意层') < 0,
      'Qwen run 图例按 35B 裁剪：仅 LA/FA + 通用条目（无 SWA/C4A/C128A/Dense/DSA/Hc）',
      QR && QR.dom.legend);

    console.log('== 场景：MiniMax-M3 整模型（3 FA 单窗 + 57 SA 对窗 + MTP 投机 chunk）==');
    const M = w.mm3;
    ok(!!M && M.rec.model === 'MiniMax-M3' && M.rec.conf === 'exact' && M.rec.form === 'whole',
       'MiniMax 装配完成：exact MiniMax-M3（mm3 链命中，非同 60 层同 MoE 的 Qwen3.5-397B）', M && M.rec);
    ok(M && M.rec.layers === 60 && M.rec.nWin === 121 && M.rec.nPass === 1 && M.rec.warns === 0,
       'MiniMax 结构：60 层 / 121 窗（3 FA 单 + 57×2 SA 对 + tail + 3 投机短窗）/ 1 chunk / 无警告',
       M && M.rec);
    ok(M && M.rec.nModelPass === 1 && M.rec.nSamplingPass === 0
       && M.rec.specCount === 4 && M.rec.argMaxTotal === 5,
       'MiniMax 摘要：主 chunk 1（MTP 并入）/ 投机 4 次（ArgMax 口径：5−1 主采样）/ ArgMax 共 5',
       M && M.rec);
    ok(M && M.dom.archCells === 60 && M.dom.archCls.indexOf('multi') >= 0
       && M.dom.archGrid === 'repeat(30, 1fr)',
       'MiniMax 架构图：60 格 2 行网格（30 列/行，>48 层溢出防护）',
       { n: M && M.dom.archCells, cls: M && M.dom.archCls, grid: M && M.dom.archGrid });
    ok(M && M.dom.archMeta.indexOf('MiniMax-M3') >= 0 && M.dom.archMeta.indexOf('60 层') >= 0
       && M.dom.archMeta.indexOf('PP') < 0,
       'MiniMax 架构元信息：MiniMax-M3 · 60 层（整卡无 PP 字样）', M && M.dom.archMeta);
    ok(M && M.dom.archNote.indexOf('FA×3') >= 0 && M.dom.archNote.indexOf('SA×57') >= 0
       && M.dom.archNote.indexOf('注意+MoE 两阶段') >= 0,
       'MiniMax 架构注记：FA×3 · SA×57 · 每层含注意+MoE 两阶段', M && M.dom.archNote);
    ok(M && M.dom.archTitle1.indexOf('FA 全注意（GQA）') >= 0
       && M.dom.archTitle4.indexOf('SA 稀疏注意（MoE 层，SparseAttention）') >= 0,
       'MiniMax 架构格 tooltip：层1 FA 全注意（GQA）/ 层4 SA 稀疏注意',
       { t1: M && M.dom.archTitle1, t4: M && M.dom.archTitle4 });
    ok(M && M.dom.l1 === '层 1' && M.dom.tag1 === 'FA' && M.dom.l4 === '层 4' && M.dom.tag4 === 'SA',
       'MiniMax 结构树：层1 tag FA / 层4 tag SA', { t1: M && M.dom.tag1, t4: M && M.dom.tag4 });
    ok(M && M.dom.phase1.indexOf('阶段') < 0,
       'MiniMax 结构树：FA 单窗层无阶段子行（整层一个窗）', M && M.dom.phase1);
    ok(M && M.dom.phase4.indexOf('SparseAttention') >= 0 && M.dom.phase4.indexOf('MoE 阶段') >= 0,
       'MiniMax 结构树：SA 层展开 SparseAttention/MoE 阶段子行', M && M.dom.phase4);
    ok(M && M.dom.modText.indexOf('FA 全注意') >= 0 && M.dom.modText.indexOf('SA 稀疏注意') >= 0
       && M.dom.modText.indexOf('MoE 阶段') >= 0,
       'MiniMax 模块汇总条：FA/SA/MoE 阶段 chip 齐全', M && M.dom.modText);
    ok(M && M.dom.summText.indexOf('层形态') >= 0 && M.dom.summText.indexOf('3 单窗 + 57 对窗') >= 0,
       'MiniMax 摘要条：层形态 3 单窗 + 57 对窗', M && M.dom.summText);
    ok(M && M.dom.bandStat.indexOf('FA') >= 0 && M.dom.bandStat.indexOf('SA') >= 0,
       'MiniMax 条带图例计数：含 FA/SA 模型专属类别', M && M.dom.bandStat);
    ok(M && M.dom.legend.indexOf('FA 全注意层') >= 0 && M.dom.legend.indexOf('SA 稀疏注意层') >= 0
       && M.dom.legend.indexOf('LA 线性注意层') < 0 && M.dom.legend.indexOf('Hc 标记') < 0
       && M.dom.legend.indexOf('Dense 稠密层') < 0,
       'MiniMax 图例按模型裁剪：仅 FA/SA + 通用条目（无 LA/Dense/Hc）', M && M.dom.legend);

    console.log('== 场景：MiniMax-M3 单卡 PP 末段分片（后 32/60 层，含采样头）==');
    const MS = w.mm3Shard;
    ok(!!MS && MS.rec.model === 'MiniMax-M3' && MS.rec.conf === 'exact' && MS.rec.form === 'whole',
       'MiniMax 末段分片装配：exact MiniMax-M3（后缀形态匹配，非 397B 前缀匹配）', MS && MS.rec);
    ok(MS && MS.rec.ppPrefix && MS.rec.ppPrefix.stage === 2 && MS.rec.ppPrefix.layers === 32
       && MS.rec.ppPrefix.total === 60 && MS.rec.ppPrefix.tail === true,
       'MiniMax 末段分片 ppPrefix：{stage:2, layers:32, total:60, tail:true}（28+32 非均分）',
       MS && MS.rec.ppPrefix);
    ok(MS && MS.rec.layers === 60 && MS.rec.nLayerRefs === 32 && MS.rec.specCount === 3
       && MS.rec.argMaxTotal === 4,
       'MiniMax 末段分片：整模型标注 60 层 / 实测 32 层位 / 投机 3 次（无 verify ArgMax）',
       MS && MS.rec);
    ok(MS && MS.rec.warnText.indexOf('单卡为 PP 末段分片') >= 0 && MS.rec.warnText.indexOf('层 29-60') >= 0,
       'MiniMax 末段分片警告：单卡为 PP 末段分片（层 29-60）', MS && MS.rec.warnText);
    ok(MS && MS.dom.archCells === 60 && MS.dom.archNa === 28 && MS.dom.archCovered === 32,
       'MiniMax 末段分片架构图：整 60 格（32 实格 + 28 淡格 .na）',
       { n: MS && MS.dom.archCells, na: MS && MS.dom.archNa });
    ok(MS && MS.dom.archMeta.indexOf('单卡 PP 末段分片') >= 0 && MS.dom.archMeta.indexOf('后 32/60 层') >= 0,
       'MiniMax 末段分片架构元信息：单卡 PP 末段分片（后 32/60 层）', MS && MS.dom.archMeta);
    ok(MS && MS.dom.archTitle1.indexOf('本卡未覆盖') >= 0 && MS.dom.archTitle29.indexOf('SA 稀疏注意') >= 0
       && MS.dom.archTitle29.indexOf('点击定位') >= 0,
       'MiniMax 末段分片架构格 tooltip：层1 本卡未覆盖 / 层29 SA 稀疏注意（点击定位）',
       { t1: MS && MS.dom.archTitle1, t29: MS && MS.dom.archTitle29 });
    ok(MS && MS.dom.l29.indexOf('层 29') >= 0 && MS.dom.hasL28 === false,
       'MiniMax 末段分片结构树：层 29 起全局层号（无层 28）',
       { l29: MS && MS.dom.l29, has28: MS && MS.dom.hasL28 });
    ok(MS && MS.dom.summText.indexOf('已匹配（分片推断）') >= 0 && MS.dom.summText.indexOf('后 32/60 层') >= 0,
       'MiniMax 末段分片摘要条：已匹配（分片推断）+ 后 32/60 层', MS && MS.dom.summText);

    console.log('== 场景：DeepSeek-V4-Flash 层型证据（typed 86 窗 + Index 锚 + MTP×2 + MoE 形态）==');
    const V = w.dsv;
    ok(!!V && V.rec.model === 'DeepSeek-V4-Flash' && V.rec.conf === 'exact' && V.rec.form === 'whole',
       'DSV 装配完成：exact DeepSeek-V4-Flash（Indexer/Compressor 层型证据对窗）', V && V.rec);
    ok(V && V.rec.layers === 43 && V.rec.nWin === 90 && V.rec.nPass === 1 && V.rec.primaryIdx === 0,
       'DSV 结构：43 层 / 90 窗（86 层型对 + 4 投机短窗）/ MTP 并入主 chunk', V && V.rec);
    ok(V && Math.abs(V.rec.modelStartUs - 2200) < 1e-6 && Math.abs(V.rec.preUs - 1700) < 1e-6,
       'DSV 前处理：主模型起 = Index 锚 2200µs / 前处理 1700µs（IndexCheck 干扰不误判，非 Cast 回退 1900）',
       V && { ms: V.rec.modelStartUs, pre: V.rec.preUs });
    ok(V && Math.abs(V.rec.postUs - 600) < 1e-6,
       'DSV 后处理：末模型窗 → 主 ArgMax 600µs（既有口径不变）', V && V.rec.postUs);
    ok(V && V.rec.mtpN === 2 && V.rec.specCount === 5 && V.rec.argMaxTotal === 6 && V.rec.warns === 0,
       'DSV 摘要：MTP×2（结构口径，不计层）/ 投机 5 次（ArgMax 口径）/ ArgMax 共 6 / 无警告',
       V && V.rec);
    ok(V && V.rec.moeForm === 'MegaMoE', 'DSV MoE 形态：MegaMoE（众数）', V && V.rec.moeForm);
    ok(V && V.rec.passInfo.length === 1 && !V.rec.passInfo[0].mtp
       && !V.rec.passInfo[0].sampling,
       'DSV MTP 并入主 chunk，不单独成采样组', V && V.rec.passInfo);
    ok(V && JSON.stringify(V.rec.specSteps) === JSON.stringify([
         { step: 1, preUs: 4400, faUs: 300, moeUs: 300, postUs: 0 },
         { step: 2, preUs: 0, faUs: 300, moeUs: 300, postUs: 600 }]),
       'DSV 投机步四段：步1 前处理 4400µs（主 ArgMax→首窗）/ 步2 后处理 600µs（末窗→verify），SWA/MoE 各 300µs',
       V && V.rec.specSteps);
    ok(V && V.dom.summText.indexOf('MoE 形态') >= 0 && V.dom.summText.indexOf('MegaMoE 全融合') >= 0
       && V.dom.summText.indexOf('MTP×2（SWA+MoE）') >= 0,
       'DSV 摘要条：MoE 形态 MegaMoE 全融合 + 投机推理 MTP×2（SWA+MoE）', V && V.dom.summText);
    ok(V && V.dom.archCells === 43 && V.dom.archNote.indexOf('C4A×21') >= 0
       && V.dom.archNote.indexOf('MoE 形态 MegaMoE 全融合') >= 0,
       'DSV 架构图：43 格 + 注记 C4A×21 · MoE 形态 MegaMoE 全融合', V && V.dom.archNote);
    ok(V && V.dom.treeLabels.indexOf('投机步 1') >= 0 && V.dom.treeLabels.indexOf('投机步 2') >= 0
       && V.dom.treeLabels.indexOf('投机推理（MTP×2 · SWA+MoE）') >= 0
       && V.dom.treeLabels.indexOf('SWA 注意') >= 0,
       'DSV 结构树：MTP×2 · SWA+MoE 分组 + 投机步 1/2（SWA 注意/MoE/前后处理子行）',
       V && V.dom.treeLabels);
    ok(V && V.dom.modText.indexOf('MTP×2（SWA+MoE，未计入占比）') >= 0,
       'DSV 模块汇总条：投机注记（SWA+MoE，未计入占比）', V && V.dom.modText);
    ok(V && V.dom.legend.indexOf('MTP 投机（SWA+MoE）') >= 0,
       'DSV 图例：MTP 投机（SWA+MoE）条目', V && V.dom.legend);

    console.log('== 场景：DeepSeek-V4-Flash Dispatch+Combine 形态（MC2 未启用标注）==');
    const VP = w.dsvPair;
    ok(!!VP && VP.rec.model === 'DeepSeek-V4-Flash' && VP.rec.conf === 'exact'
       && VP.rec.layers === 43 && VP.rec.mtpN === 2 && VP.rec.warns === 0,
       'DSV Dispatch+Combine：仍 exact 43 层 / MTP×2 / 无警告（裸 Dispatch/Combine 靠窗内成对证据补强 kind）',
       VP && VP.rec);
    ok(VP && VP.rec.moeForm === 'Dispatch+Combine',
       'DSV Dispatch+Combine：MoE 形态 = Dispatch+Combine（两算子分立）', VP && VP.rec.moeForm);
    ok(VP && VP.dom.summText.indexOf('Dispatch+Combine（MC2 未启用）') >= 0
       && VP.dom.archNote.indexOf('Dispatch+Combine（MC2 未启用）') >= 0,
       'DSV Dispatch+Combine：摘要条/架构注记标「MC2 未启用」', VP && VP.dom.summText);

    console.log('== 场景：每份导入必识别 Prefill/Decode 并显示方块（现有模型全覆盖）==');
    function tilesOk(name, tiles, exp) {
      ok(!!tiles && tiles.join('|') === exp.join('|'),
        name + ' Prefill/Decode 方块：' + exp.join(' / '), tiles);
    }
    tilesOk('Flash whole', W.dom.phaseTiles, ['Prefill 1']);
    tilesOk('Flash run（首 stage 3 chunk）', R.dom.phaseTiles, ['Prefill 1', 'Prefill 2', 'Prefill 3']);
    tilesOk('GLM5.1', G.dom.phaseTiles, ['Prefill 1']);
    tilesOk('GLM5.1 A3', GA.dom.phaseTiles, ['Prefill 1']);
    tilesOk('GLM5.1 A3 PP 分片', GS.dom.phaseTiles, ['Prefill 1']);
    tilesOk('GLM5.2', G52.dom.phaseTiles, ['Prefill 1']);
    tilesOk('GLM5.2 PP 分片', G52S.dom.phaseTiles, ['Prefill 1']);
    tilesOk('Qwen3.5-27B', Q.dom.phaseTiles, ['Prefill 1']);
    tilesOk('Qwen3.5-122B', QM.dom.phaseTiles, ['Prefill 1']);
    tilesOk('Qwen3.5-35B run', QR.dom.phaseTiles, ['Prefill 1', 'Decode 1']);
    tilesOk('MiniMax-M3', M.dom.phaseTiles, ['Prefill 1']);
    tilesOk('MiniMax-M3 PP 末段', MS.dom.phaseTiles, ['Prefill 1']);
    tilesOk('DeepSeek-V4-Flash', V.dom.phaseTiles, ['Prefill 1']);
    tilesOk('DeepSeek Dispatch+Combine', VP.dom.phaseTiles, ['Prefill 1']);
    ok(w.chunkCut === 'slotMap',
      'chunkCut 全局不变量 = slotMap（未来新增模型共用，禁止按模型另开切分）',
      w.chunkCut);

    console.log('== 场景：doImport 显式读取 + 失败回显（stub 目录选择器） ==');
    await evalJS(cdp, SCEN_IMPORT, true);
    ok(await waitFor(cdp, `(function () { var t = (document.getElementById('dgTitle') || {}).textContent || ''; return t.indexOf('确认导入') >= 0; })()`, 8000),
      '预览确认弹层出现');
    await evalJS(cdp, `(function () { var bs = [].slice.call(document.querySelectorAll('#dgFoot button')); var b = bs.filter(function (x) { return x.textContent === '解析并导入'; })[0]; if (b) b.click(); return !!b; })()`);
    ok(await waitFor(cdp, `(function () { var t = (document.getElementById('dgTitle') || {}).textContent || ''; return t.indexOf('导入进度') >= 0 || t.indexOf('导入完成') >= 0 || t.indexOf('导入失败') >= 0; })()`, 8000),
      '进度模态进入（读取/解析阶段）');
    ok(await waitFor(cdp, `(function () { var t = (document.getElementById('dgTitle') || {}).textContent || ''; return t.indexOf('导入完成') === 0 || t.indexOf('导入失败') === 0; })()`, 20000),
      '导入流程结束（结果回显对话框）');
    const imp = await evalJS(cdp, `(function () {
      var t = (document.getElementById('dgTitle') || {}).textContent || '';
      var ta = document.querySelector('#dgBody details textarea');
      return {
        title: t,
        body: (document.getElementById('dgBody') || {}).textContent || '',
        log: ta ? ta.value : '',
        btns: [].slice.call(document.querySelectorAll('#dgFoot button')).map(function (b) { return b.textContent; })
      };
    })()`);
    ok(imp.title === '导入完成（部分失败）', '部分失败回显标题', imp.title);
    ok(imp.log.indexOf('✓ 读取成功 [1/3]') >= 0 && imp.log.indexOf('✓ 读取成功 [2/3]') >= 0,
      '✓ 逐文件读取成功日志行', imp.log.split('\n').slice(0, 6));
    ok(imp.log.indexOf('✓ 读取成功 [2/3]：dp0_pp1_tp0_dcp0_ep0_rank0_aaa_ascend_pt/kernel_details_0925.csv') >= 0,
      '重命名 CSV（kernel_details_0925.csv）模糊命中，日志回显实际文件名', imp.log.split('\n').slice(0, 6));
    ok(/(?:KB|MB) · [\d,]+ 行/.test(imp.log), '日志含字节与行数');
    ok(imp.log.indexOf('✗ 读取失败 [3/3]') >= 0, '✗ 读取失败日志行', imp.log.split('\n').slice(-6));
    ok(imp.log.indexOf('该目录缺少 kernel_detail*.csv，无法解析') >= 0, '✗ 日志含精确错误文案');
    ok(imp.btns.indexOf('打开数据集') >= 0 && imp.btns.indexOf('复制错误日志') >= 0, '失败回显按钮齐全', imp.btns);
    await evalJS(cdp, `(function () { var bs = [].slice.call(document.querySelectorAll('#dgFoot button')); var b = bs.filter(function (x) { return x.textContent === '打开数据集'; })[0]; if (b) b.click(); return !!b; })()`);
    ok(await waitFor(cdp, `(function () { var t = (document.getElementById('bandTitle') || {}).textContent || ''; return t.indexOf('chunk 1') >= 0; })()`, 15000),
      '失败数据集仍可打开（首 chunk 渲染）');
    const impOpen = await evalJS(cdp, `(function () {
      return {
        tRows: document.querySelectorAll('#tree .t-row').length,
        tabRows: document.querySelectorAll('#tabWrap tbody tr').length
      };
    })()`);
    ok(impOpen.tRows >= 30 && impOpen.tabRows >= 1, '打开后结构树与统计表渲染', impOpen);

    // ===== 引擎迁移：旧版本记录（_ver 固化错误结论「未知模型 41 层」）重开自动恢复 =====
    // 记录在导入时刻由当时的引擎组装并固化进 IndexedDB——篡改为旧版本（_ver=1 +
    // unknown/41 层）后重新打开，应触发用缓存 CSV 重解析迁移，恢复正确结论
    const mig = await evalJS(cdp, `(async function () {
      var S = PA.store, DS = PA.dataset;
      var ls = await S.list();
      var meta = ls[ls.length - 1];                  // 刚导入（并已打开）的数据集
      var rec = await S.getRecord(meta.id);
      var before = { ver: rec._ver || null, model: rec.model && rec.model.id,
                     layers: rec.layers, conf: rec.confidence };
      rec._ver = 1; rec.model = null; rec.layers = 41; rec.confidence = 'unknown';
      await S.putRecord(rec);                        // 模拟旧引擎导入时固化的缓存记录
      await PA.main._internal.open(meta.id);         // 重新打开 → 自动迁移
      var rec2 = await S.getRecord(meta.id);
      return { before: before,
               after: { ver: rec2._ver || null, model: rec2.model && rec2.model.id,
                        layers: rec2.layers, conf: rec2.confidence },
               ver: DS.ENGINE_VER };
    })()`, true);
    ok(mig && mig.before.ver === mig.ver, '当前引擎导入即带版本戳（迁移前 _ver = ENGINE_VER）', mig);
    ok(mig && mig.after.ver === mig.ver,
      '旧版本记录重开 → 用缓存 CSV 自动重解析迁移，_ver 刷新（无需重新导入）', mig && mig.after);
    ok(mig && mig.after.model === mig.before.model && mig.after.layers === mig.before.layers
      && mig.after.conf === mig.before.conf,
      '迁移恢复正确结论（篡改的「未知模型/41 层」还原为导入时的命中结论）', mig);
    const migDom = await evalJS(cdp, `(function () {
      return { tree: (document.querySelector('#tree .t-row .lb') || {}).textContent || '',
               summ: (document.getElementById('summbar') || {}).textContent || '' };
    })()`);
    ok(migDom.summ.indexOf('形态') >= 0 && migDom.tree.length > 0,
      '迁移后界面按新记录正常渲染', migDom);

    // 打开记录的「解析算子明细」进度框：解析完成后自动关闭直接展示界面（无需点「完成」）
    ok(await waitFor(cdp,
      `(function () { return !document.getElementById('mask').classList.contains('show'); })()`, 8000),
      '算子明细解析完成 → 进度框自动关闭（无需点击「完成」）');

    // 页面级错误检查
    const errs = cdp.events.filter((e) =>
      (e.method === 'Runtime.exceptionThrown') ||
      (e.method === 'Log.entryAdded' && e.params.entry && e.params.entry.level === 'error') ||
      (e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error')
    );
    const errDesc = errs.slice(0, 3).map((e) =>
      (e.params.entry && e.params.entry.text) ||
      (e.params.exceptionDetails && e.params.exceptionDetails.text) ||
      (e.params.args && e.params.args[0] && e.params.args[0].value) || e.method);
    ok(errs.length === 0, '无未捕获异常 / console.error', errDesc);
  } finally {
    if (cdp) {
      try { await cdp.send('Browser.close'); } catch (e) { }
      cdp.close();
    }
    try { chrome.kill('SIGKILL'); } catch (e) { }
    try { fs.rmSync(PROFILE, { recursive: true, force: true }); } catch (e) { }
  }
  console.log(failed ? ('失败 ' + failed + ' 项') : '全部通过 ✔');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error('冒烟失败:', e && e.message || e); process.exit(1); });
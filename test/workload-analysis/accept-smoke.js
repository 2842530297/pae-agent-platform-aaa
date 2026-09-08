/* accept-smoke.js — 浏览器无头验收（Chrome CDP + Node ≥22 内置 fetch/WebSocket）
 *
 * 用途：file:// 双击路径的真实页面冒烟 —— 脚本加载、PA.boot 自启动、空态画廊；
 * 再注入两套合成数据（whole 43 层 ×2 半窗 exact Flash；run 2 stage 对齐）走真实
 * ui.mount 渲染管线，校验结构树 / 条带 / 统计表 DOM 结果与引擎 rec 断言。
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
const PAGE = path.join(REPO, 'frontend', 'static', 'workload-analysis', 'index.html');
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
        tabRows: document.querySelectorAll('#tabWrap tbody tr').length,
        foot: (function () { var f = document.querySelector('#tabWrap tfoot'); return f && f.textContent; })(),
        scopeBtns: document.querySelectorAll('#scopeSeg button').length
      }
    };
  }
  function mountRun(id) {
    // pp0: 3 遍 × 22 半窗 → 11 层；pp1: 3 遍 × 64 半窗 → 32 层；Σ = 43 exact
    function rankSeg(text) { return PA.parse.parseText(text, 'r').seg; }
    var r0 = [];
    var pre0 = 4000;
    for (var i = 0; i < 3; i++) {
      if (i === 0) addKernel(r0, 'RooflineFillOp', 100, 20);
      pre0 = addWindowsRun(r0, 22, pre0, 4000) + 30000;
    }
    var r1 = [];
    var pre1 = 4000;
    for (var j = 0; j < 3; j++) {
      if (j === 0) addKernel(r1, 'RooflineFillOp', 100, 20);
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
        tabRows: document.querySelectorAll('#tabWrap tbody tr').length,
        archCells: document.querySelectorAll('#arch .arch-cell').length,
        archNote: (document.getElementById('archNote') || {}).textContent || '',
        modChips: document.querySelectorAll('#modbar .mc').length,
        modTopHi: !!document.querySelector('#modbar .mc.hi .badge'),
        modText: (document.getElementById('modbar') || {}).textContent || ''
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
      // 展开「层 3」箭头 → 注意力/MoE 阶段子行可见
      var L3 = qa('#tree .t-row').filter(function (r) {
        var t = r.textContent || '';
        return t.indexOf('层 3') >= 0 && t.indexOf('阶段') < 0 && t.indexOf('注意力') < 0;
      })[0];
      var tchild = L3 ? L3.parentNode.querySelector('.t-children') : null;
      out.phases = { before: tchild ? tchild.style.display : 'na' };
      if (L3) { var ar = L3.querySelector('.ar'); if (ar) ar.click(); }
      out.phases.after = tchild ? tchild.style.display : 'na';
      out.phases.attn = qa('#tree .t-row').some(function (r) {
        return r.textContent.indexOf('注意力阶段') >= 0;
      });
      out.phases.moe = qa('#tree .t-row').some(function (r) {
        return r.textContent.indexOf('MoE 阶段') >= 0;
      });
      // 选中「注意力阶段」子行 → 半窗作用域
      var pr = qa('#tree .t-row').filter(function (r) {
        return r.textContent.indexOf('注意力阶段') >= 0;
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
    // ===== 优化 1：run 逐 chunk 模块耗时明细（整体条下方）→ 点行联动 =====
    out.chk = (function () {
      var qa = function (s) { return [].slice.call(document.querySelectorAll(s)); };
      var q = function (s) { return document.querySelector(s); };
      var crows = qa('#modbar .mb-crow');
      var r2 = null;
      crows.forEach(function (cr) {
        var c = cr.querySelector('.ck');
        if (c && c.textContent === 'chunk 2') r2 = cr;
      });
      var fold = q('#modbar .mb-fold');
      var res = { rows: crows.length, mc2: qa('#modbar .mc2').length,
        fold: fold ? fold.textContent : '', chips1Txt: crows.length ? (crows[0].textContent || '') : '' };
      if (r2) { r2.click(); res.bandAfter = (q('#bandTitle') || {}).textContent || ''; }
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
        pre0 = addWindowsRun(t0, 22, pre0, 4000) + 30000;
      }
      for (var j = 0; j < 3; j++) {
        if (j === 0) addKernel(t1, 'RooflineFillOp', 100, 20);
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
    PA.ui.viewGallery();
  } catch (e) {
    out.err = (e && e.stack) || String(e);
  }
  return out;
})()
`;

/* 场景 3：真实 doImport 管线 —— 显式读取阶段（✓/✗ 逐文件日志）+ 失败回显对话框。
 * 通过替换 window.showDirectoryPicker 注入 3 个 rank 目录（pp0×1 全、pp1×2 其一缺
 * kernel_details.csv），点击走预览 → 解析并导入 → 部分失败对话框 → 打开数据集。 */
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
  function mkRankCsv(nPass, nWin) { var rows = [], pre = 4000; for (var p = 0; p < nPass; p++) { if (p === 0) rows.push(rowAt({ 'Name':'RooflineFillOp','Start Time(us)':100,'Duration(us)':20 })); pre = addPass(rows, nWin, pre, 4000) + 30000; } return csvOf(rows); }
  function NotFound() { var e = new Error('a requested file or directory was not found'); e.name = 'NotFoundError'; return e; }
  function makeDir(name) {
    return { name: name, kind: 'directory', map: {},
      values: async function* () { for (var k in this.map) yield this.map[k]; },
      getDirectoryHandle: function (n) { var c = this.map[n]; if (c && c.kind === 'directory') return Promise.resolve(c); return Promise.reject(NotFound()); },
      getFileHandle: function (n) { var c = this.map[n]; if (c && c.kind === 'file') return Promise.resolve(c); return Promise.reject(NotFound()); } };
  }
  function makeFile(name, text) { return { name: name, kind: 'file', text: text,
    getFile: function () { return Promise.resolve(new File([this.text], this.name, { type: 'text/csv' })); } }; }
  function addRank(root, dirName, csvText) {
    var d = makeDir(dirName), asc = makeDir('ASCEND_PROFILER_OUTPUT');
    if (csvText) asc.map['kernel_details.csv'] = makeFile('kernel_details.csv', csvText);
    d.map['ASCEND_PROFILER_OUTPUT'] = asc;
    root.map[dirName] = d;
  }
  var root = makeDir('syn-import-cc192');
  addRank(root, 'dp0_pp0_tp0_dcp0_ep0_rank0_aaa_ascend_pt', mkRankCsv(3, 22));   // ✓ 11 层×3
  addRank(root, 'dp0_pp1_tp0_dcp0_ep0_rank0_aaa_ascend_pt', mkRankCsv(3, 64));   // ✓ 32 层×3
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
    ok(W.rec.layers === 43 && W.rec.nPass === 1 && W.rec.primaryIdx === 0, 'whole: 43 层单主遍', W.rec);
    ok(Math.abs(W.rec.modelStartUs - 1900) < 1e-6 && Math.abs(W.rec.preUs - 1900) < 1e-6,
      'whole: 主遍起点/前处理 = Cast 1900µs', W.rec);
    ok(W.rec.argMaxTotal === 2 && W.rec.specCount === 1, 'whole: 2 ArgMax / 投机 1 次', W.rec);
    ok(W.dom.tRows >= 40, '结构树 ≥40 行（43 层叶子+遍）', W.dom.tRows);
    ok(W.dom.bandTitle.indexOf('主遍') >= 0 || W.dom.bandTitle.indexOf('模型遍') >= 0,
      '条带标题为主遍', W.dom.bandTitle);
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
    ok(w.phases.after === '' && w.phases.attn && w.phases.moe, '层 3 展开出注意力/MoE 阶段子行', w.phases);
    ok(w.phaseSel.band.indexOf('注意力阶段') >= 0, '选阶段子行 → 半窗作用域', w.phaseSel);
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
    ok(R.dom.bandTitle.indexOf('chunk 1') >= 0, 'run 默认选中首 chunk', R.dom.bandTitle);
    ok(R.dom.bandStat.indexOf('算子') >= 0, 'run 条带统计渲染', R.dom.bandStat);
    ok(R.dom.tabRows >= 1, 'run 统计表渲染', R.dom.tabRows);
    ok(R.dom.archCells === 43 && R.dom.archNote.indexOf('C4A×21') >= 0,
      'run 架构图 43 层格 + 结构注记', R.dom.archCells);
    ok(R.dom.modChips >= 3 && R.dom.modTopHi && R.dom.modText.indexOf('MoE') >= 0,
      'run 跨 stage 模块汇总条渲染', R.dom.modChips);

    console.log('== 场景：分 chunk 汇总 + ratio 两族单色/加亮 ==');
    const C = w.chk;
    ok(C && C.rows === 3 && C.mc2 >= 3 && C.fold.indexOf('分 chunk') >= 0,
      '整体条下方分 chunk 明细 3 行 + 模块 chip', C);
    ok(C && C.bandAfter.indexOf('chunk 2') >= 0, '点 chunk 2 汇总行 → 树/条带定位 chunk 2', C.bandAfter);
    const U = w.util;
    ok(U && U.warm >= 1 && U.cool >= 1,
      'ratio 列两族单色：aic 族暖橙格 ≥1 & aiv 族冷青格 ≥1（看 cube/vector 利用率）', U);
    ok(U && U.tintN === 2, 'ratio 表头同族淡染恰两种颜色', U);
    ok(U && U.top >= 1, '行内占比最高格实底加亮（td.ut.top ≥1）', U.top);
    ok(U && U.legend.indexOf('cube') >= 0 && U.legend.indexOf('vector') >= 0,
      '统计表 ratio 图例说明显示（cube/vector 口径）', U.legend);

    console.log('== 场景：旧缓存数据集（过时模型快照 → mount 重链当前模型库）==');
    const S = w.stale;
    ok(!!S && S.modelId === 'DeepSeek-V4-Flash', 'stale 场景装配完成', S);
    ok(S.t3 === 'C4A' && S.t5 === 'C4A', '旧快照重链后：奇数层 3/5 = C4A', S);
    ok(S.t4 === 'C128A' && S.t6 === 'C128A', '旧快照重链后：偶数层 4/6 = C128A（修复回归）', S);
    ok(S.mbText.indexOf('C128A') >= 0, '旧快照重链后：模块汇总条含 C128A 注意 chip', S.mbText);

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
    ok(/(?:KB|MB) · [\d,]+ 行/.test(imp.log), '日志含字节与行数');
    ok(imp.log.indexOf('✗ 读取失败 [3/3]') >= 0, '✗ 读取失败日志行', imp.log.split('\n').slice(-6));
    ok(imp.log.indexOf('该目录缺少 kernel_details.csv，无法解析') >= 0, '✗ 日志含精确错误文案');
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

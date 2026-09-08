/* seg.js — Profiling 语义解析引擎（纯函数，无 DOM/IDB；window.PA.seg / Node 双挂载）
 *
 * 输入：kernel_details.csv 的行数组（rows[0]=表头）+ HeaderMap + 语义常量
 * 输出：时间归零后的层窗序列 windows[]、遍(处理片)切分 passes[]、主模型标记 markers[]。
 * 不做模型匹配/跨卡拼接（dataset.js 职责）；不聚合统计（stats.js 职责）。
 *
 * 窗语义（阶段0 实测校准，详见 probe-report.md 结论段）：
 *   - HcPre..HcPost 一个「半层窗」：注意力半层或 MoE 半层，严格交替；模型 1 层 = 2 窗（attn+moe）。
 *   - 遍切分：层窗边界间隙三峰（窗内 ~35µs / pp3 采样段界 ~8ms / 处理片间 ~300ms），
 *     阈值 T = max(p90×K1, p50+K2)，K1=2.5、K2=100µs（PA_SEMANTICS.splitProfile 定稿）。
 *   - 短窗：窗耗时 < 该文件众数窗耗时 × shortWindowFrac(0.3) → 采样/投机解码窗（不计模型层数）。
 *   - 层标记名容错：Name 精确等于或 startsWith('HcPre_')/('HcPost_')（A2 工具链哈希后缀形态）。
 */
(function (root, factory) {
  var api = factory();
  root.PA = root.PA || {};
  root.PA.seg = api;
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; }
})(typeof globalThis !== 'undefined' ? globalThis
  : typeof window !== 'undefined' ? window
  : typeof self !== 'undefined' ? self
  : this,
function () {
  'use strict';

  // 模块查找：Node 直接 require；浏览器取先前 <script> 挂载的全局（工厂体内无外层 root 引用）
  var g = typeof globalThis !== 'undefined' ? globalThis
        : typeof window !== 'undefined' ? window
        : typeof self !== 'undefined' ? self : this;
  var csv = (typeof module !== 'undefined' && module.exports)
    ? require('./csv.js') : (g.PA && g.PA.csv);
  if (!csv) throw new Error('seg.js: 未找到 PA.csv（请先加载 js/csv.js）');

  /* ---------- 基础工具 ---------- */
  function pct(sortedArr, p) { // sortedArr 升序数值，p∈[0,1]，线性插值
    if (!sortedArr.length) return 0;
    var pos = (sortedArr.length - 1) * p;
    var lo = Math.floor(pos), hi = Math.ceil(pos);
    return sortedArr[lo] + (sortedArr[hi] - sortedArr[lo]) * (pos - lo);
  }
  function median(arr) {
    if (!arr.length) return 0;
    var s = arr.slice().sort(function (a, b) { return a - b; });
    return pct(s, 0.5);
  }

  /* ---------- 标记名判定 ---------- */
  function isLayerStartName(nm, sem) {
    var v = sem.markers.layerStart.value;
    return nm === v || nm.indexOf(v + '_') === 0;
  }
  function isLayerEndName(nm, sem) {
    var v = sem.markers.layerEnd.value;
    return nm === v || nm.indexOf(v + '_') === 0;
  }
  function isMainStartName(nm, sem) { // Cast（前处理/主模型起始锚点）
    return nm.indexOf(sem.markers.mainStart.value) >= 0;
  }
  function isMainEndName(nm, sem) { // ArgMax 精确名
    return nm.indexOf(sem.markers.mainEnd.value) >= 0;
  }
  function isAnyArgMaxName(nm, sem) { // ArgMax 子串全计（旧工具链回退）
    return nm.indexOf(sem.markers.mainEndAlt.value) >= 0;
  }

  /* 半层窗类型提示（仅用于配对校验与未知模型灰字猜测；不做结构断言）。
   * 命中关键字从 kernel Name 里查（小写 contains）。 */
  var KIND_HINTS = {
    attn: ['sparseattn', 'flashattention', 'fmha', 'pagedattention', 'attention',
           'transposebatchmatmul', 'compressor', 'partialrotary', 'mladecode',
           'rotary', 'c4attention'],
    moe:  ['megamoe', 'moegating', 'experts', 'dequantswiglu', 'groupedmatmulswiglu',
           'gatedffn', 'ffnexperts']
  };

  /** 判定一个窗的类型：统计窗内 kernel 命中的 attn/moe 提示数 */
  function windowKindHint(nameHits /* {name: count} 或 iterator */) {
    var a = 0, m = 0;
    for (var nm in nameHits) {
      var lc = nm.toLowerCase();
      for (var i = 0; i < KIND_HINTS.attn.length; i++) {
        if (lc.indexOf(KIND_HINTS.attn[i]) >= 0) { a++; break; }
      }
      for (var j = 0; j < KIND_HINTS.moe.length; j++) {
        if (lc.indexOf(KIND_HINTS.moe[j]) >= 0) { m++; break; }
      }
    }
    if (m >= a && m > 0) return 'moe';
    if (a > 0) return 'attn';
    return null;
  }

  /* ---------- 主入口 ----------
   * parse(rows2d, headerMap, sem, opts)
   *   rows2d 由 csv.parseCsvText 产出（rows2d[0] = 表头行）
   *   opts.exactTime 保留开关（未来可开）；opts.nameIntern 字符串驻留表（可选）
   * 返回：
   * {
   *   map, rows,                 // 表头映射与原始行引用（详情抽屉用）
   *   nKernels, minStart,        // 有效行数、文件最小 start（归零基准, µs）
   *   windows: [{ k, s, e, d, short, kind, preIdx, postIdx }],   // 时间序；s/e/d 已归零
   *   passes:  [{ k, s, e, d, nWin, nShort, winLo, winHi }],     // 遍；winLo..winHi 为 windows 下标
   *   markers: { cast: [{s}], argMaxExact: [{s}], argMaxAll: [{s}] },
   *   unpairedPre / unpairedPost, mode, warnings
   * }
   * mode: 'layered' 有层窗 / 'noMarkers' 无任何 HcPre/HcPost
   */
  function parse(rows, map, sem, opts) {
    opts = opts || {};
    var warnings = [];
    var intern = opts.nameIntern || null;
    var nameKey = 'name', startKey = 'start', durKey = 'dur';

    var minStart = Infinity;
    var rowS = new Array(rows.length);   // 每行归零后 start；无 start 行 = NaN
    var rowD = new Array(rows.length);   // 每行 duration
    var rowN = new Array(rows.length);   // 驻留 name（null = 无）

    for (var ri = 1; ri < rows.length; ri++) {
      var row = rows[ri];
      if (!row) { rowS[ri] = NaN; continue; }
      var nm = map.getTrim(row, nameKey);
      rowN[ri] = nm ? (intern ? intern(nm) : nm) : null;
      var s = csv.num(map.get(row, startKey));
      rowS[ri] = (s === null) ? NaN : s;
      if (s !== null && s < minStart) minStart = s;
      rowD[ri] = csv.num(map.get(row, durKey));
    }
    var nKernels = 0, nWithTime = 0;
    for (var ri2 = 1; ri2 < rows.length; ri2++) {
      if (rowN[ri2] === null) continue;
      nKernels++;
      if (!isNaN(rowS[ri2])) nWithTime++;
    }
    if (!isFinite(minStart)) minStart = 0;
    for (var ri3 = 1; ri3 < rows.length; ri3++) {
      if (!isNaN(rowS[ri3])) rowS[ri3] -= minStart;
    }

    // --- 事件扫描（层标记 FIFO/LIFO 配对 + Cast/ArgMax）---
    var evs = []; // {ri, s, d, k(1=pre 2=post 3=cast 4=argmaxExact 5=argmaxAlt), nm}
    for (var ri4 = 1; ri4 < rows.length; ri4++) {
      var nm4 = rowN[ri4];
      if (!nm4) continue;
      var s4 = rowS[ri4];
      if (isNaN(s4)) continue;
      if (isLayerStartName(nm4, sem)) evs.push({ ri: ri4, s: s4, k: 1 });
      else if (isLayerEndName(nm4, sem)) evs.push({ ri: ri4, s: s4, k: 2 });
      else if (isMainStartName(nm4, sem)) evs.push({ ri: ri4, s: s4, k: 3 });
      else if (isMainEndName(nm4, sem)) evs.push({ ri: ri4, s: s4, k: 4 });
      else if (isAnyArgMaxName(nm4, sem)) evs.push({ ri: ri4, s: s4, k: 5 });
    }
    evs.sort(function (a, b) { return a.s - b.s || a.k - b.k; });

    var wins = [];
    var stack = []; // LIFO：兼容嵌套与串行两种形态；串行时等价 FIFO
    var unpairedPre = [], unpairedPost = [];
    var cast = [], argMaxExact = [], argMaxAll = [];
    for (var ei = 0; ei < evs.length; ei++) {
      var ev = evs[ei];
      if (ev.k === 1) stack.push(ev);
      else if (ev.k === 2) {
        if (!stack.length) { unpairedPost.push(ev); continue; }
        var pre = stack.pop();
        var d = (ev.s + (rowD[ev.ri] || 0)) - pre.s;
        wins.push({ k: wins.length, s: pre.s, e: ev.s + (rowD[ev.ri] || 0),
                    d: d, short: false, kind: null, preIdx: pre.ri, postIdx: ev.ri });
      }
      else {
        var mEnd = ev.s + (rowD[ev.ri] || 0); // 结束 = Start + Duration
        if (ev.k === 3) cast.push({ s: ev.s, e: mEnd, ri: ev.ri });
        else if (ev.k === 4) { argMaxExact.push({ s: ev.s, e: mEnd, ri: ev.ri }); argMaxAll.push({ s: ev.s, e: mEnd, ri: ev.ri }); }
        else argMaxAll.push({ s: ev.s, e: mEnd, ri: ev.ri });
      }
    }
    if (stack.length) unpairedPre = stack;

    var mode = wins.length ? 'layered' : 'noMarkers';
    if (wins.length) {
      if (unpairedPre.length || unpairedPost.length) {
        warnings.push('HcPre/HcPost 配对不完整：未配 pre=' + unpairedPre.length +
                      '，未配 post=' + unpairedPost.length);
      }
    } else {
      warnings.push('未找到 HcPre/HcPost 层标记，按无分层退化形态处理');
    }

    if (!argMaxExact.length && argMaxAll.length) {
      warnings.push('未命中精确 ArgMaxV2 名称，按 ArgMax 子串回退（主模型结束定位或受影响）');
    }

    // --- 层窗类型提示（抽样扫描窗内行，最多 400 行/窗）---
    for (var wi = 0; wi < wins.length; wi++) {
      var w = wins[wi];
      var hints = {};
      var scanned = 0;
      // 行号区间 [preIdx, postIdx] 的行即窗内容（文件按时间序时精确）
      var lo = Math.min(w.preIdx, w.postIdx), hi = Math.max(w.preIdx, w.postIdx);
      for (var rj = lo + 1; rj < hi && scanned < 400; rj++) {
        var n5 = rowN[rj];
        if (!n5) continue;
        hints[n5] = (hints[n5] || 0) + 1;
        scanned++;
      }
      w.kind = windowKindHint(hints);
    }

    // --- 遍（处理片）切分 ---
    var passes = [];
    if (wins.length) {
      wins.sort(function (a, b) { return a.s - b.s || a.k - b.k; });
      // 重新编号
      for (var wi2 = 0; wi2 < wins.length; wi2++) wins[wi2].k = wi2;
      var gaps = [];
      for (var gi = 1; gi < wins.length; gi++) gaps.push(wins[gi].s - wins[gi - 1].e);
      gaps.sort(function (a, b) { return a - b; });
      var sp = sem.splitProfile || {};
      var T = 0;
      if (gaps.length) {
        T = Math.max(pct(gaps, 0.9) * (sp.K1 != null ? sp.K1 : 2.5),
                     pct(gaps, 0.5) + (sp.K2 != null ? sp.K2 : 100));
      }
      // 短窗阈值：文件级众数窗耗时
      var durs = wins.map(function (w) { return w.d; });
      var modalDur = median(durs);
      var frac = (sp.shortWindowFrac != null) ? sp.shortWindowFrac : 0.3;
      for (var wj = 0; wj < wins.length; wj++) {
        if (wins[wj].d < modalDur * frac) wins[wj].short = true;
      }
      // 切遍
      var cur = { k: 0, winLo: 0, winHi: -1, s: wins[0].s, e: wins[0].e };
      for (var wk = 0; wk < wins.length; wk++) {
        if (wk > 0 && wins[wk].s - wins[wk - 1].e > T) {
          cur.winHi = wk - 1;
          finalizePass(cur, wins);
          passes.push(cur);
          cur = { k: passes.length, winLo: wk, winHi: -1, s: wins[wk].s, e: wins[wk].e };
        }
        cur.e = Math.max(cur.e, wins[wk].e);
      }
      cur.winHi = wins.length - 1;
      finalizePass(cur, wins);
      passes.push(cur);

      // 遍级两分类（兜底）：遍总耗时 < 中位遍总耗时×samplingPassFrac → 整遍为采样/投机遍
      // （cc192 pp3：12 层遍 ≈100-160ms vs 12 采样遍 ≈3-4ms；个别采样窗时长可越过窗级短窗
      //   阈值混入，遍级判定修正——采样遍所有窗一律 short，不贡献模型层数）
      var totals = passes.map(function (p) { return p.d; });
      totals.sort(function (a, b) { return a - b; });
      var medTotal = pct(totals, 0.5);
      var pFrac = (sp.samplingPassFrac != null) ? sp.samplingPassFrac : 0.5;
      for (var pi = 0; pi < passes.length; pi++) {
        if (passes[pi].d < medTotal * pFrac) {
          passes[pi].sampling = true;
          for (var wl = passes[pi].winLo; wl <= passes[pi].winHi; wl++) wins[wl].short = true;
        }
      }
    }

    return {
      map: map, rows: rows,
      nKernels: nKernels, nWithTime: nWithTime, minStart: minStart,
      windows: wins, passes: passes, markers: { cast: cast, argMaxExact: argMaxExact, argMaxAll: argMaxAll },
      unpairedPre: unpairedPre.length, unpairedPost: unpairedPost.length,
      mode: mode, warnings: warnings
    };
  }

  function finalizePass(p, wins) {
    var nShort = 0, total = 0;
    for (var i = p.winLo; i <= p.winHi; i++) {
      total++;
      if (wins[i].short) nShort++;
    }
    p.nWin = total;
    p.nShort = nShort;
    p.sampling = false;
    p.d = p.e - p.s;
  }

  return {
    parse: parse,
    isLayerStartName: isLayerStartName,
    isLayerEndName: isLayerEndName,
    isMainStartName: isMainStartName,
    isMainEndName: isMainEndName,
    isAnyArgMaxName: isAnyArgMaxName,
    windowKindHint: windowKindHint,
    KIND_HINTS: KIND_HINTS,
    pct: pct, median: median
  };
});

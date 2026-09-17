/* probe.js — 阶段0：样本探测与口径校准（Node 专用，零依赖）
 *
 * 用法：
 *   node probe.js [样本根目录1 根目录2 ...]
 *   （无参数时使用内置默认根：cc192 / A2 / prof_0728）
 *
 * 产物：
 *   probe-report.json  — 全部原始探测数据（机器可读）
 *   probe-report.md    — 人类可读校准报告
 *
 * 目标：核对标记计数、HcPre 间隙分布、pass/层段划分候选、
 *       Cast/ArgMax 落点、ratio 值域与利用率列覆盖率、旧样本退化行为，
 *       据此定稿 js/models.js 中 PA_SEMANTICS.splitProfile 常量。 */
'use strict';
const fs = require('fs');
const path = require('path');
const csv = require('./js/csv.js');
const m = require('./js/models.js');

const SEM = m.SEMANTICS;
const OUT_MD = path.join(__dirname, 'probe-report.md');
const OUT_JSON = path.join(__dirname, 'probe-report.json');

const DEFAULT_ROOTS = [
  'C:\\project\\性能专项\\Deepseek瓶颈分析\\P-3.5K_1.5K-cc192',
  'C:\\project\\性能专项\\Deepseek瓶颈分析\\A2-P-3.5K_1.5K-cc192',
  'C:\\project\\性能分析\\prof_0728'
];

const RANK_RE = /^dp(\d+)_pp(\d+)_tp(\d+)_dcp(\d+)_ep(\d+)_rank(\d+)(?=_)/
const WANTED = SEM.headers.kernel;

/* ---------------- 目录收集 ---------------- */
function findRankDirs(root) {
  const out = [];
  const queue = [{ d: root, depth: 0 }];
  let guard = 0;
  while (queue.length && guard < 60000) {
    guard++;
    const { d, depth } = queue.shift();
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); }
    catch (e) { continue; }
    for (const en of entries) {
      if (!en.isDirectory()) continue;
      const sub = path.join(d, en.name);
      if (fs.existsSync(path.join(sub, 'ASCEND_PROFILER_OUTPUT', 'kernel_details.csv'))) {
        out.push(sub);
        continue; // 不再深入已命中目录
      }
      if (en.name.startsWith('.') || en.name.endsWith('.tar') || en.name.endsWith('.gz')) continue;
      if (depth < 5) queue.push({ d: sub, depth: depth + 1 });
    }
  }
  return out;
}

/* ---------------- 单个 rank 分析 ---------------- */
function analyzeRank(dir, root) {
  const po = path.join(dir, 'ASCEND_PROFILER_OUTPUT');
  const kdPath = path.join(po, 'kernel_details.csv');
  const text = fs.readFileSync(kdPath, 'utf8');
  const t0 = Date.now();
  const rows = csv.parseCsvText(text);
  const headers = rows[0];
  const map = csv.buildHeaderMap(headers, WANTED);
  const hdrNorm = headers.map(function (h) { return csv.normHeader(h); });

  // 利用率列索引：按表头规范名精确比对（含 / 不含 "(us)" 两种形态）
  const utilIdx = {};
  const utilDefs = SEM.utilCols.byKey;
  Object.keys(utilDefs).forEach(function (key) {
    const ex = utilDefs[key].exact.map(function (e) { return csv.normHeader(e); });
    for (let i = 0; i < hdrNorm.length; i++) {
      if (ex.indexOf(hdrNorm[i]) >= 0) { utilIdx[key] = i; break; }
    }
  });

  // 第一遍：规范化行（仅 Name/Start/Duration）+ 名字聚合
  const krows = [];
  const nameAgg = Object.create(null); // name -> {dur, cnt}
  for (let ri = 1; ri < rows.length; ri++) {
    const r = rows[ri];
    const name = map.getTrim(r, 'name');
    if (!name) continue;
    const s = csv.num(map.get(r, 'start'));
    const d = csv.num(map.get(r, 'dur'));
    krows.push({ n: name, s: s, d: d });
    const ag = nameAgg[name];
    if (!ag) nameAgg[name] = { dur: (d === null ? 0 : d), cnt: 1 };
    else { ag.dur += (d === null ? 0 : d); ag.cnt++; }
  }

  // 第二遍：利用率列覆盖率 / 值域
  function utilPass() {
    const stat = {};
    Object.keys(utilDefs).forEach(function (k) {
      stat[k] = { found: utilIdx[k] !== undefined, nonEmpty: 0, numeric: 0, nan: 0, min: Infinity, max: -Infinity };
    });
    const keys = Object.keys(utilIdx);
    for (let ri = 1; ri < rows.length; ri++) {
      const r = rows[ri];
      for (let ki = 0; ki < keys.length; ki++) {
        const k = keys[ki];
        const raw = r[utilIdx[k]];
        if (raw === undefined || raw === null) continue;
        const t = String(raw).trim();
        if (t === '') continue;
        const st = stat[k];
        st.nonEmpty++;
        const x = parseFloat(t);
        if (isNaN(x)) { st.nan++; continue; }
        st.numeric++;
        if (x < st.min) st.min = x;
        if (x > st.max) st.max = x;
      }
    }
    return stat;
  }
  const utilStat = utilPass();

  // 标记计数
  function countContain(sub) { let c = 0; for (let i = 0; i < krows.length; i++) if (krows[i].n.indexOf(sub) >= 0) c++; return c; }
  function countExact(v) { let c = 0; for (let i = 0; i < krows.length; i++) if (krows[i].n === v) c++; return c; }

  const nPre = countExact('HcPre');
  const nPost = countExact('HcPost');
  const nCast = countContain('GeScalar_CastAiCore_Cast');
  const nArg2 = countContain('ArgMaxV2AiCore_ArgMaxV2');
  const nArgAll = countContain('ArgMax');

  // 配对层窗（HcPre/HcPost 按时间 FIFO 配对）
  const evs = [];
  for (let i = 0; i < krows.length; i++) {
    const k = krows[i];
    if (k.s === null) continue;
    if (k.n === 'HcPre') evs.push({ s: k.s, d: null, kind: 1 });
    else if (k.n === 'HcPost') evs.push({ s: k.s, d: k.d, kind: 2 });
  }
  evs.sort(function (a, b) { return a.s - b.s || a.kind - b.kind; });
  const preQ = [];
  const windows = [];
  let unmatchedPost = 0;
  for (let ei = 0; ei < evs.length; ei++) {
    const ev = evs[ei];
    if (ev.kind === 1) preQ.push(ev.s);
    else {
      if (preQ.length === 0) { unmatchedPost++; continue; }
      const ps = preQ.shift();
      const pd = (ev.d === null ? 0 : ev.d);
      windows.push({ preS: ps, end: ev.s + pd, postS: ev.s, postD: pd, dur: (ev.s + pd) - ps });
    }
  }
  const unmatchedPre = preQ.length;
  windows.sort(function (a, b) { return a.preS - b.preS; });

  // 间隙：pre→pre 与 post结束→下一 pre 起点
  const preGaps = [];
  const bGaps = [];
  for (let i = 1; i < windows.length; i++) {
    preGaps.push(windows[i].preS - windows[i - 1].preS);
    bGaps.push(windows[i].preS - windows[i - 1].end);
  }

  function qtl(arr, p) {
    if (!arr.length) return null;
    const s = arr.slice().sort(function (a, b) { return a - b; });
    return s[Math.min(s.length - 1, Math.floor(s.length * p))];
  }

  // 最优 chunk 切分候选评估（阈值 → 组窗口数序列 → cv 最小）
  function bestSplit(bGapsList) {
    if (!bGapsList.length) return null;
    const sorted = bGapsList.slice().sort(function (a, b) { return a - b; });
    const cand = new Set();
    for (let p = 60; p <= 99; p++) cand.add(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p / 100))]);
    for (let i = 0; i < sorted.length && cand.size < 300; i++) cand.add(sorted[i]);
    let best = null;
    cand.forEach(function (T) {
      const sizes = [];
      let cur = 1;
      for (let i = 0; i < bGapsList.length; i++) {
        if (bGapsList[i] > T) { sizes.push(cur); cur = 1; }
        else cur++;
      }
      sizes.push(cur);
      if (sizes.length < 2) return;
      const m0 = sizes.reduce(function (a, b) { return a + b; }, 0) / sizes.length;
      let v = 0;
      sizes.forEach(function (x) { const dd = x - m0; v += dd * dd; });
      const sd = Math.sqrt(v / (sizes.length - 1));
      const c = sd / m0;
      const score = c + (sizes.length < 3 ? 0.05 : 0);
      if (!best || score < best.score) best = { T: T, groups: sizes, cv: c, score: score };
    });
    return best;
  }

  // Cast/ArgMax 时间落点 → 相对层窗位置
  const castS = [], argS = [];
  for (let i = 0; i < krows.length; i++) {
    const k = krows[i];
    if (k.s === null) continue;
    if (k.n.indexOf('GeScalar_CastAiCore_Cast') >= 0) castS.push(k.s);
    if (k.n.indexOf('ArgMax') >= 0) argS.push(k.s);
  }
  castS.sort(function (a, b) { return a - b; });
  argS.sort(function (a, b) { return a - b; });

  function windowIndexOf(t) {
    if (!windows.length) return -3;
    if (t < windows[0].preS) return -2;            // 首窗前
    if (t > windows[windows.length - 1].end) return -1; // 末窗后
    for (let i = 0; i < windows.length; i++) if (t >= windows[i].preS && t <= windows[i].end) return i;
    return -3;
  }
  function landCount(list) {
    const land = list.map(function (t) { return windowIndexOf(t); });
    return {
      count: land.length,
      beforeFirstWindow: land.filter(function (x) { return x === -2; }).length,
      insideWindows: land.filter(function (x) { return x >= 0; }).length,
      afterLastWindow: land.filter(function (x) { return x === -1; }).length
    };
  }

  // top 名字
  const nameList = Object.keys(nameAgg).map(function (k) { return { name: k, durUs: nameAgg[k].dur, cnt: nameAgg[k].cnt }; });
  nameList.sort(function (a, b) { return b.durUs - a.durUs; });

  // 辅助 CSV 存在性与大小
  const csvFiles = {};
  ['api_statistic.csv', 'op_statistic.csv', 'operator_details.csv', 'step_trace_time.csv', 'task_time.csv', 'kernel_details.csv'].forEach(function (f) {
    const p2 = path.join(po, f);
    try { csvFiles[f] = fs.statSync(p2).size; } catch (e) { csvFiles[f] = null; }
  });

  const cfgM = String(path.basename(dir)).match(RANK_RE);
  const config = cfgM ? { dp: +cfgM[1], pp: +cfgM[2], tp: +cfgM[3], dcp: +cfgM[4], ep: +cfgM[5], rank: +cfgM[6] } : null;
  const winDurs = windows.map(function (w) { return w.dur; });

  const best = bestSplit(bGaps);

  return {
    dir: path.relative(root, dir).replace(/\\/g, '/'),
    name: path.basename(dir),
    config: config,
    rows: krows.length,
    parseMs: Date.now() - t0,
    headers: { count: headers.length, mapped: map.keys.length, unkeyed: map.unkeyed.map(function (i) { return headers[i]; }) },
    markers: { pre: nPre, post: nPost, cast: nCast, argmax2: nArg2, argmaxAll: nArgAll, unmatchedPre: unmatchedPre, unmatchedPost: unmatchedPost },
    windows: windows.length,
    windowDurUs: windows.length ? { min: Math.min.apply(null, winDurs), max: Math.max.apply(null, winDurs), p50: qtl(winDurs, .5) } : null,
    preGaps: preGaps.length ? { p50: qtl(preGaps, .5), p90: qtl(preGaps, .9), p99: qtl(preGaps, .99), max: Math.max.apply(null, preGaps) } : null,
    bGaps: bGaps.length ? { p50: qtl(bGaps, .5), p90: qtl(bGaps, .9), p95: qtl(bGaps, .95), p99: qtl(bGaps, .99), max: Math.max.apply(null, bGaps) } : null,
    bestSplit: best ? { T: best.T, groups: best.groups, cv: best.cv, score: best.score } : null,
    castLanding: landCount(castS),
    argLanding: landCount(argS),
    topByDur: nameList.slice(0, 15),
    topByCnt: nameList.slice().sort(function (a, b) { return b.cnt - a.cnt; }).slice(0, 10),
    util: utilStat,
    ratioDomain: (function () {
      const res = {};
      Object.keys(utilStat).forEach(function (k) {
        if (k.indexOf('_ratio') < 0) return;
        const st = utilStat[k];
        res[k] = { max: st.max === -Infinity ? null : st.max, min: st.min === Infinity ? null : st.min, numeric: st.numeric, nonEmpty: st.nonEmpty };
      });
      return res;
    })(),
    csvFiles: csvFiles
  };
}

/* ---------------- 根目录分析 ---------------- */
function analyzeRoot(root) {
  const dirs = findRankDirs(root);
  const ranks = dirs.map(function (d) { return analyzeRank(d, root); });
  return { root: root, rankDirs: dirs.length, ranks: ranks };
}

/* ---------------- Markdown 报告 ---------------- */
function mdReport(groups) {
  let s = '# Profiling 样本探测报告（阶段 0）\n\n生成时间：' + new Date().toISOString() + '\n\n';
  groups.forEach(function (g) {
    s += '## 样本组：' + g.root + '\n\n命中 rank 目录数：' + g.rankDirs + '\n\n';
    g.ranks.forEach(function (r) {
      s += '### ' + r.name + '\n\n';
      const cfg = r.config ? 'dp' + r.config.dp + ' pp' + r.config.pp + ' tp' + r.config.tp + ' dcp' + r.config.dcp + ' ep' + r.config.ep + ' rank' + r.config.rank : '（非标准命名）';
      s += '- 并行配置：' + cfg + '\n';
      s += '- 行数：' + r.rows + '，解析 ' + r.parseMs + 'ms，表头 ' + r.headers.count + ' 列（映射 ' + r.headers.mapped + '，未映射：' + (r.headers.unkeyed.length ? r.headers.unkeyed.join(' | ') : '无') + '）\n';
      s += '- 标记：HcPre=' + r.markers.pre + '，HcPost=' + r.markers.post + '，Cast(GeScalar)=' + r.markers.cast + '，ArgMaxV2=' + r.markers.argmax2 + '，ArgMax(子串全计)=' + r.markers.argmaxAll + '；未配对 pre=' + r.markers.unmatchedPre + '，未配对 post=' + r.markers.unmatchedPost + '\n';
      if (r.windows) {
        const w = r.windowDurUs, pg = r.preGaps, bg = r.bGaps;
        s += '- 层窗数：' + r.windows + '；窗耗时 µs：min=' + w.min.toFixed(0) + ' max=' + w.max.toFixed(0) + ' p50=' + w.p50.toFixed(0) + '\n';
        s += '- HcPre 起点间隙 µs：p50=' + pg.p50.toFixed(1) + ' p90=' + pg.p90.toFixed(1) + ' p99=' + pg.p99.toFixed(1) + ' max=' + pg.max.toFixed(1) + '\n';
        s += '- 窗边界间隙(post结束→下窗pre) µs：p50=' + bg.p50.toFixed(1) + ' p90=' + bg.p90.toFixed(1) + ' p95=' + bg.p95.toFixed(1) + ' p99=' + bg.p99.toFixed(1) + ' max=' + bg.max.toFixed(1) + '\n';
        if (r.bestSplit) {
          const bs = r.bestSplit;
          const arr = bs.groups.length > 40 ? '组数=' + bs.groups.length + '，窗口数 [min=' + Math.min.apply(null, bs.groups) + ', max=' + Math.max.apply(null, bs.groups) + ']，前 40 组：' + bs.groups.slice(0, 40).join(',') + '…' : '各组窗口数：' + bs.groups.join(',');
          s += '- 最优 chunk 切分（cv=' + bs.cv.toFixed(3) + '，阈值=' + bs.T.toFixed(1) + 'µs）：' + arr + '\n';
        } else {
          s += '- 最优 chunk 切分：无（边界间隙不足以切分）\n';
        }
        s += '- Cast 落点：共 ' + r.castLanding.count + '（首窗前 ' + r.castLanding.beforeFirstWindow + '，窗内 ' + r.castLanding.insideWindows + '，末窗后 ' + r.castLanding.afterLastWindow + '）\n';
        s += '- ArgMax 落点：共 ' + r.argLanding.count + '（首窗前 ' + r.argLanding.beforeFirstWindow + '，窗内 ' + r.argLanding.insideWindows + '，末窗后 ' + r.argLanding.afterLastWindow + '）\n';
      } else {
        s += '- 无 HcPre/HcPost 层窗（旧工具链或无标记形态）\n';
      }
      s += '- 总耗时 Top10：' + r.topByDur.slice(0, 10).map(function (t) { return t.name + '(' + t.cnt + '次,' + t.durUs.toFixed(0) + 'µs)'; }).join('、') + '\n';
      const doms = Object.keys(r.ratioDomain).map(function (k) {
        const d = r.ratioDomain[k];
        return k + '∈[' + (d.min === null ? '-' : d.min) + ',' + (d.max === null ? '-' : d.max) + '](' + d.numeric + '/' + d.nonEmpty + ')';
      });
      if (doms.length) s += '- ratio 值域：' + doms.join('，') + '\n';
      const noU = Object.keys(r.util).filter(function (k) { return !r.util[k].found; });
      if (noU.length) s += '- 未找到利用率列：' + noU.join(', ') + '\n';
      const missCsv = Object.keys(r.csvFiles).filter(function (k) { return r.csvFiles[k] === null; });
      if (missCsv.length) s += '- 缺失辅助 CSV：' + missCsv.join(', ') + '\n';
      s += '\n';
    });
  });
  s += '## 结论与建议\n\n（依据上方数据定稿 PA_SEMANTICS.splitProfile：K1/K2、期望层数、置信阈值；ratio 显示域 0-1/0-100）\n';
  return s;
}

/* ---------------- main ---------------- */
function main() {
  const roots = process.argv.length > 2 ? process.argv.slice(2) : DEFAULT_ROOTS;
  const groups = [];
  for (const root of roots) {
    if (!fs.existsSync(root)) { console.log('skip missing root: ' + root); continue; }
    console.log('probe root: ' + root);
    groups.push(analyzeRoot(root));
  }
  fs.writeFileSync(OUT_JSON, JSON.stringify(groups, null, 1), 'utf8');
  fs.writeFileSync(OUT_MD, mdReport(groups), 'utf8');
  console.log('OK. probe-report.json / probe-report.md written to ' + __dirname);
}

main();

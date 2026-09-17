/* phase-probe.js — chunk 相位（Prefill/Decode）算子证据侦查（Node 专用，零依赖，只读不改库）
 *
 * 用法：node phase-probe.js <rank 目录或根目录> [更多…]
 * 输出（每 rank 一段）：
 *   1) 逐 chunk 摘要：时长 / 窗数 / 采样标记 / 当前 phase / 算子数
 *   2) 每个 chunk Top 算子（按时长降序，前 10）：算子名简化 · 次数 · 总时长
 *   3) 跨 chunk 对比建议：只在某组 chunk 出现的算子（区分 prefill/decode 的候选证据）
 * 目的：为 models.js phaseHints 补充 GLM（A3）/ DeepSeek（cc192）的实测算子名。 */
'use strict';
const fs = require('fs');
const path = require('path');
const csv = require('./js/csv.js');
const m = require('./js/models.js');
const pw = require('./js/parse.worker.js');

const SEM = m.SEMANTICS;

function findRankDirs(root) {
  const out = [];
  const kd0 = path.join(root, 'ASCEND_PROFILER_OUTPUT');
  if (fs.existsSync(path.join(kd0, 'kernel_details.csv'))) return [root];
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
      const po = path.join(sub, 'ASCEND_PROFILER_OUTPUT');
      let hit = false;
      if (fs.existsSync(po)) {
        hit = fs.readdirSync(po).some(function (f) { return f.toLowerCase().indexOf('kernel_detail') >= 0; });
      }
      if (hit) { out.push(sub); continue; }
      if (en.name.startsWith('.') || en.name.endsWith('.tar') || en.name.endsWith('.gz')) continue;
      if (depth < 5) queue.push({ d: sub, depth: depth + 1 });
    }
  }
  return out;
}

/** 算子名简化：aclnnX_XAiCore_X → X（取第一段大写驼峰主体） */
function shortName(nm) {
  return String(nm).replace(/^aclnn/, '').replace(/AiCore_.*$/, '').replace(/_.*$/, function (s) {
    return s.length > 4 ? '' : s;
  });
}

function probeRank(dir) {
  const po = path.join(dir, 'ASCEND_PROFILER_OUTPUT');
  const kd = fs.readdirSync(po).filter(function (f) {
    return f.toLowerCase().indexOf('kernel_detail') >= 0;
  })[0];
  const text = fs.readFileSync(path.join(po, kd || 'kernel_details.csv'), 'utf8');
  const rows = csv.parseCsvText(text);
  const map = csv.buildHeaderMap(rows[0], SEM.headers.kernel);
  // 与 seg.js 同口径：start 减去全文件 minStart 归零（pass 时间域为归零后值）
  let minStart = Infinity;
  const rawS = new Array(rows.length);
  for (let ri = 1; ri < rows.length; ri++) {
    const s = csv.num(map.get(rows[ri], 'start'));
    rawS[ri] = (s === null) ? NaN : s;
    if (s !== null && s < minStart) minStart = s;
  }
  if (!isFinite(minStart)) minStart = 0;
  const r = pw.parseText(text, path.basename(dir));
  const seg = r.seg;
  if (!seg) { console.log('  解析失败：' + r.err); return; }
  console.log('\n---- ' + path.basename(dir) + '：' + seg.passes.length + ' chunk · 方案=' + (seg.scheme || '无') +
    ' · mode=' + seg.mode);
  // 逐 chunk 算子直方图（时间域归属，同 phaseOfPass 口径）
  const perPassHist = [];
  seg.passes.forEach(function (p, pi) {
    const hist = {};
    for (let ri = 1; ri < rows.length; ri++) {
      if (isNaN(rawS[ri])) continue;
      const s = rawS[ri] - minStart;
      if (s < p.s || s > p.e) continue;
      const nm = map.getTrim(rows[ri], 'name');
      if (!nm) continue;
      const du = csv.num(map.get(rows[ri], 'dur')) || 0;
      const k = shortName(nm);
      if (!hist[k]) hist[k] = { n: 0, us: 0, full: nm };
      hist[k].n++; hist[k].us += du;
    }
    const top = Object.keys(hist).map(function (k) { return hist[k]; })
      .sort(function (a, b) { return b.us - a.us; }).slice(0, 10);
    perPassHist.push({ p: p, top: top, nOps: Object.keys(hist).length });
    console.log('  chunk ' + (pi + 1) + (p.sampling ? '(采样)' : '') + ' [' + (p.phase || '?') + ']' +
      ' ' + (p.e - p.s) + 'µs · 窗' + p.nWin + ' · 算子' + Object.keys(hist).length);
    console.log('    ' + top.map(function (t) {
      return t.full.replace(/^aclnn/, '').slice(0, 44) + '×' + t.n + '(' + Math.round(t.us / 1000) + 'ms)';
    }).join('\n    '));
  });
  // 跨 chunk 对比：把 chunk 按时长中位数粗分两组（长=疑似 prefill、短=疑似 decode/采样），
  // 找只在一组出现的算子（按时长占比排序）
  const durs = seg.passes.map(function (p) { return p.e - p.s; }).sort(function (a, b) { return a - b; });
  const med = durs.length ? durs[Math.floor(durs.length / 2)] : 0;
  const longOps = {}, shortOps = {};
  perPassHist.forEach(function (h) {
    const isLong = (h.p.e - h.p.s) >= med;
    h.top.forEach(function (t) {
      (isLong ? longOps : shortOps)[t.full] = (isLong ? longOps : shortOps)[t.full] || { n: 0, us: 0 };
      (isLong ? longOps : shortOps)[t.full].n += t.n;
      (isLong ? longOps : shortOps)[t.full].us += t.us;
    });
  });
  const onlyLong = Object.keys(longOps).filter(function (k) { return !shortOps[k]; })
    .sort(function (a, b) { return longOps[b].us - longOps[a].us; }).slice(0, 12);
  const onlyShort = Object.keys(shortOps).filter(function (k) { return !longOps[k]; })
    .sort(function (a, b) { return shortOps[b].us - shortOps[a].us; }).slice(0, 12);
  console.log('  == 中位时长 ' + med + 'µs 分组：仅长 chunk 出现（prefill 候选证据）==');
  onlyLong.forEach(function (k) {
    console.log('    ' + k.replace(/^aclnn/, '').slice(0, 60) + ' ×' + longOps[k].n + ' (' + Math.round(longOps[k].us / 1000) + 'ms)');
  });
  console.log('  == 仅短 chunk 出现（decode/采样 候选证据）==');
  onlyShort.forEach(function (k) {
    console.log('    ' + k.replace(/^aclnn/, '').slice(0, 60) + ' ×' + shortOps[k].n + ' (' + Math.round(shortOps[k].us / 1000) + 'ms)');
  });
}

const roots = process.argv.slice(2);
if (!roots.length) { console.log('用法：node phase-probe.js <目录>…'); process.exit(1); }
roots.forEach(function (root) {
  const dirs = findRankDirs(root);
  console.log('\n########## ' + root + '（' + dirs.length + ' rank）##########');
  // 只详查前 2 个 rank（同 run 各卡 chunk 结构同构）
  dirs.slice(0, 2).forEach(probeRank);
});

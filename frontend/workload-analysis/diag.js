/* diag.js — 真实 Profiling 数据结构识别诊断（Node 专用，零依赖，只读不改库）
 *
 * 用法：node diag.js <样本根目录> [更多根目录…]
 *   根目录 = 含若干 rank 目录（或整模型目录）的文件夹；
 *   单个含 ASCEND_PROFILER_OUTPUT 的目录也可直接传入。
 *
 * 输出（每个根目录一段）：
 *   1) 算子标记普查：三套方案标记（Hc / Qwen / GLM）+ MoE/FA 证据出现次数 —— 定性是哪条工具链
 *   2) 引擎逐卡解析：seg.mode / 窗数 / role 分布 / moe 证据 / chunk 切分（复现导入管线）
 *   3) 组装与匹配：whole（单卡）与 run（全部卡）两种形态的层数、形态、模型命中与警告
 * 目的：定位「导入后未识别出模型结构」的具体卡点（无标记 / 层数不符 / 形态校验拒绝 /
 *       MoE 证据表决 / run 对齐失败），不修改任何库文件。 */
'use strict';
const fs = require('fs');
const path = require('path');
const csv = require('./js/csv.js');
const m = require('./js/models.js');
const pw = require('./js/parse.worker.js');
const D = require('./js/dataset.js');

const SEM = m.SEMANTICS;
const MODELS = m.MODELS;

/* ---------------- 目录收集（同 probe.js 逻辑） ---------------- */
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
      const kd = ['kernel_details.csv'].concat(
        fs.existsSync(path.join(sub, 'ASCEND_PROFILER_OUTPUT')) ?
          fs.readdirSync(path.join(sub, 'ASCEND_PROFILER_OUTPUT')).filter(function (f) {
            return f.toLowerCase().indexOf('kernel_detail') >= 0;
          }) : []
      );
      const hit = kd.some(function (f) {
        return fs.existsSync(path.join(sub, 'ASCEND_PROFILER_OUTPUT', f));
      });
      if (hit) { out.push(sub); continue; }
      if (en.name.startsWith('.') || en.name.endsWith('.tar') || en.name.endsWith('.gz')) continue;
      if (depth < 5) queue.push({ d: sub, depth: depth + 1 });
    }
  }
  return out;
}

/* ---------------- 标记普查（Name 子串计数） ---------------- */
const PROBES = [
  ['HcPre', 'Hc 方案·层起（精确）'],
  ['HcPost', 'Hc 方案·层止（精确）'],
  ['GemmaRmsNorm', 'Qwen 链·起点'],
  ['AddRmsNormBias', 'Qwen/GLM 共用·模块边界'],
  ['RmsNorm', 'GLM 链·起点（含 Gemma 子串）'],
  ['QuantBatchMatmulV3', 'GLM 链·DSA 判别（QBM3）'],
  ['MatmulCommon_MatMulV2', 'GLM 链·尾算子（MM2）'],
  ['Contiguous_Slice', 'GLM 链·可选层首'],
  ['FusedInferAttentionScore', 'Qwen·FA 全注意证据'],
  ['MoeGatingTopK', 'MoE 证据·GatingTopK'],
  ['MoeTokenUnpermute', 'MoE 证据·TokenUnpermute'],
  ['DispatchFFNCombine', 'MoE 证据·DispatchFFNCombine'],
  ['MegaMoE', 'MoE 证据·MegaMoE'],
  ['Dispatch', 'MoE 证据·Dispatch（宽）'],
  ['Combine', 'MoE 证据·Combine（宽）'],
  ['SwiGLU', 'FFN 证据·SwiGLU'],
  ['ArgMaxV2', '主模型止/断链'],
  ['GeScalar_CastAiCore_Cast', '主模型起·Cast']
];
function probeNames(krows) {
  const cnt = {};
  PROBES.forEach(function (p) {
    let c = 0;
    for (let i = 0; i < krows.length; i++) if (krows[i].indexOf(p[0]) >= 0) c++;
    cnt[p[0]] = c;
  });
  return cnt;
}

/* ---------------- 单 rank 诊断 ---------------- */
function diagRank(dir, root) {
  const po = path.join(dir, 'ASCEND_PROFILER_OUTPUT');
  const kdName = fs.readdirSync(po).filter(function (f) {
    return f.toLowerCase().indexOf('kernel_detail') >= 0;
  })[0];
  const text = fs.readFileSync(path.join(po, kdName || 'kernel_details.csv'), 'utf8');
  const rows = csv.parseCsvText(text);
  const map = csv.buildHeaderMap(rows[0], SEM.headers.kernel);
  const names = [];
  for (let ri = 1; ri < rows.length; ri++) {
    const n = map.getTrim(rows[ri], 'name');
    if (n) names.push(n);
  }
  const counts = probeNames(names);

  // 引擎解析（与导入管线同一路径）
  const r = pw.parseText(text, path.basename(dir));
  const seg = r.seg;
  const line = { dir: path.relative(root, dir).replace(/\\/g, '/'), rows: names.length, err: r.err || null };
  if (!seg) return { line: line, counts: counts, seg: null };

  // role / moe 分布
  let nAttn = 0, nMoeRole = 0, nSingle = 0, nMoeEv = 0, nFa = 0, nBrk = 0;
  seg.windows.forEach(function (w) {
    if (w.role === 'attn') nAttn++;
    else if (w.role === 'moe') nMoeRole++;
    else if (w.role === 'single') nSingle++;
    if (w.moe) nMoeEv++;
    if (w.fa) nFa++;
    if (w.brk) nBrk++;
  });
  // 每个 chunk 单位数（复现 buildRun 口径：非采样 chunk + 非短窗 → unitsOfWindows）
  const perPass = [];
  seg.passes.forEach(function (p, i) {
    const ws = D.modelWindowsOfPass(seg, p);
    const u = D.unitsOfWindows(ws);
    const ev = u.units.reduce(function (a, un) { return a + (un.w1 ? (un.w1.moe ? 1 : 0) : 0); }, 0);
    const wtot = u.units.reduce(function (a, un) { return a + (un.w1 ? 1 : 0); }, 0);
    perPass.push({ k: i + 1, sampling: p.sampling, phase: p.phase || null, nWin: ws.length, units: u.units.length,
      pairForm: u.pairForm, nPair: u.nPair, moeEv: ev + '/' + wtot });
  });

  // whole 形态单卡匹配
  let whole = null;
  try {
    const rank = { key: 'k', dir: path.basename(dir), seg: seg, dp: 0, pp: 0, tp: 0, dcp: 0, ep: 0, rn: 0 };
    const rec = D.assemble({ form: 'whole', ranks: [rank], models: MODELS, sem: SEM });
    whole = { layers: rec.layers, conf: rec.confidence,
      model: rec.model ? rec.model.id : null, warns: rec.warnings,
      units: (rec.layerRefs || []).length,
      unitText: D.unitFormText((rec.layerRefs || []).map(function (x) { return { kind: x.kind }; })) };
  } catch (e) { whole = { err: String(e && e.message || e) }; }

  return {
    line: line, counts: counts, seg: {
      mode: seg.mode, scheme: seg.scheme || null, probe: seg.probe || null,
      nWin: seg.windows.length, passes: seg.passes.length,
      roles: { attn: nAttn, moe: nMoeRole, single: nSingle }, moeEvWin: nMoeEv, faWin: nFa, brkWin: nBrk,
      warn: (seg.warnings || []).slice(0, 6),
      perPass: perPass
    },
    whole: whole
  };
}

/* ---------------- 根目录诊断 ---------------- */
function diagRoot(root) {
  const dirs = findRankDirs(root);
  console.log('\n########## 根目录：' + root + '（命中 rank 目录 ' + dirs.length + ' 个）##########');
  const parsed = [];
  dirs.forEach(function (d, i) {
    const dg = diagRank(d, root);
    console.log('\n---- [' + (i + 1) + '/' + dirs.length + '] ' + dg.line.dir + '（' + dg.line.rows + ' 行算子）' +
      (dg.line.err ? ' 解析错误：' + dg.line.err : ''));
    if (!dg.seg) return;
    // 标记普查（每根目录只详印第一个 rank，其余仅异常时提示）
    if (i === 0) {
      console.log('  标记普查：' + PROBES.map(function (p) { return p[0] + '=' + (dg.counts[p[0]] || 0); }).join(' '));
    }
    console.log('  seg: mode=' + dg.seg.mode + ' 方案=' + (dg.seg.scheme || '无') +
      ' 窗=' + dg.seg.nWin + ' chunk=' + dg.seg.passes +
      ' role(attn/moe/single)=' + dg.seg.roles.attn + '/' + dg.seg.roles.moe + '/' + dg.seg.roles.single +
      ' moe证据窗=' + dg.seg.moeEvWin + ' fa窗=' + dg.seg.faWin + ' brk窗=' + dg.seg.brkWin);
    if (dg.seg.mode === 'noMarkers' && dg.seg.probe) {
      console.log('  方案标记普查：Hc=' + dg.seg.probe.hc + ' Gemma=' + dg.seg.probe.gemma +
        ' RmsNorm=' + dg.seg.probe.norm + ' Anb=' + dg.seg.probe.anb +
        ' QBM3=' + dg.seg.probe.qbm3 + ' MM2=' + dg.seg.probe.tail +
        ' AnbPair=' + (dg.seg.probe.anbPair || 0));
    }
    if (dg.seg.warn.length) console.log('  seg警告：' + dg.seg.warn.join('；'));
    console.log('  每个 chunk 单位数（前 8 chunk）：' + dg.seg.perPass.slice(0, 8).map(function (p) {
      return '#' + p.k + (p.sampling ? '(采样)' : '') + (p.phase ? '[' + p.phase + ']' : '') +
        ' 窗' + p.nWin + ' 单位' + p.units +
        (p.pairForm ? '(对窗' + p.nPair + ')' : '(单窗形)') + ' moe证据' + p.moeEv;
    }).join('  ') + (dg.seg.perPass.length > 8 ? '  …共' + dg.seg.perPass.length + 'chunk' : ''));
    if (dg.whole) {
      if (dg.whole.err) {
        console.log('  whole 单卡匹配：组装异常 ' + dg.whole.err);
      } else {
        console.log('  whole 单卡匹配：层数=' + dg.whole.layers + ' 形态=' + dg.whole.unitText +
          ' → ' + (dg.whole.model || ('未知(' + dg.whole.conf + ')')));
        if (dg.whole.warns && dg.whole.warns.length) console.log('    警告：' + dg.whole.warns.join('；'));
      }
    }
    parsed.push({ dir: d, seg: dg.seg ? true : false });
  });

  // run 形态组装（全部卡一起，复现导入 run 管线）
  if (dirs.length >= 2) {
    try {
      const ranks = dirs.map(function (d, i) {
        const po = path.join(d, 'ASCEND_PROFILER_OUTPUT');
        const kd = fs.readdirSync(po).filter(function (f) { return f.toLowerCase().indexOf('kernel_detail') >= 0; })[0];
        const text = fs.readFileSync(path.join(po, kd || 'kernel_details.csv'), 'utf8');
        const r = pw.parseText(text, path.basename(d));
        const nm = path.basename(d);
        const mmx = /^dp(\d+)_pp(\d+)_tp(\d+)_dcp(\d+)_ep(\d+)_rank(\d+)_/.exec(nm);
        return {
          key: 'r' + i, dir: nm,
          dp: mmx ? +mmx[1] : 0, pp: mmx ? +mmx[2] : 0, tp: mmx ? +mmx[3] : 0,
          dcp: mmx ? +mmx[4] : 0, ep: mmx ? +mmx[5] : 0, rn: mmx ? +mmx[6] : i,
          seg: r.seg || null, err: r.err || null
        };
      });
      const rec = D.assemble({ form: 'run', ranks: ranks, models: MODELS, sem: SEM, name: path.basename(root) });
      console.log('\n  ==== run 形态组装（' + dirs.length + ' 卡）====');
      console.log('  层数=' + rec.layers + ' 置信=' + rec.confidence +
        ' 模型=' + (rec.model ? rec.model.id : '未命中') + ' stage数=' + rec.stages.length);
      console.log('  各 stage 层数：' + rec.stageCounts.join(' + ') + ' = ' + rec.layers);
      rec.stages.forEach(function (s) {
        console.log('    pp' + s.pp + '：' + s.nRank + ' 卡，代表 ' + s.repDir + '，模态层数 ' + s.modalLayers +
          '，perPass [' + s.perPass.slice(0, 8).join(',') + (s.perPass.length > 8 ? ',…' : '') + ']' +
          (s.commOnly ? '（无分层标记，纯通信卡）' : ''));
      });
      if (rec.warnings.length) console.log('  组装警告：\n    ' + rec.warnings.join('\n    '));
    } catch (e) {
      console.log('\n  ==== run 形态组装异常：' + (e && e.message) + ' ====');
    }
  }
}

/* ---------------- main ---------------- */
const roots = process.argv.slice(2);
if (!roots.length) { console.log('用法：node diag.js <样本根目录> [更多根目录…]'); process.exit(1); }
roots.forEach(function (r) {
  if (!fs.existsSync(r)) { console.log('skip missing: ' + r); return; }
  diagRoot(r);
});

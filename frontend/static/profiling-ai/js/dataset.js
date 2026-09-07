/* dataset.js — 数据集语义组装：形态判定、模型匹配、跨 pp 级层重建（纯函数）
 *
 * 输入：各 rank/整模型的 seg.parse 结果 + 目录信息 + PA_MODELS
 * 输出：DatasetRecord（纯 JSON 结构，无函数、无原始行——可直接序列化入 IndexedDB）
 *
 * 窗→层规则（阶段0 校准，probe-report.md 结论段）：
 *   - 模型层（结构单元）= 注意力半层窗 + MoE 半层窗 = 2 个 HcPre..HcPost 窗（pair 形态）；
 *     兼容整模型单文件里每层仅 1 窗（single 形态，层内同时含 attn+moe 算子）。
 *   - 分卡 run：每 stage 的层遍按序号 k 跨卡对齐（stage 文件内剔除采样遍），
 *     第 k 遍全模型层窗总数 Σ_s == 模型层数 → exact；恒定但不等 → unknown(实测 N)；
 *     随 k 漂移 / 层窗奇偶破坏 → weak（放弃整模型重建，仅逐卡逐遍视图）。
 *   - 层区间按「连续切分假设」分配全局层号：stage0 起 1..n1、stage1 n1+1..n1+n2 …
 *   - 采样/投机遍（seg.passes[].sampling）不贡献模型层；整模型形态下 primary 之后每个
 *     ArgMax = 1 次投机推理。
 */
(function (root, factory) {
  var api = factory();
  root.PA = root.PA || {};
  root.PA.dataset = api;
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; }
})(typeof globalThis !== 'undefined' ? globalThis
  : typeof window !== 'undefined' ? window
  : typeof self !== 'undefined' ? self
  : this,
function () {
  'use strict';

  /** rankKey 与解析结果的紧凑封装（由调用方扫描产出） */
  function normRank(rank) {
    // rank: { key, dir, dp,pp,tp,dcp,ep,rn, seg } 或 { key, dir, seg, err }
    if (!rank.seg) rank.mode = 'error';
    return rank;
  }

  /** 取一遍内「模型窗」（非采样遍、非短窗） */
  function modelWindowsOfPass(seg, pass) {
    var out = [];
    for (var i = pass.winLo; i <= pass.winHi; i++) {
      if (!seg.windows[i].short) out.push(seg.windows[i]);
    }
    return out;
  }

  /** 遍内模型窗 → 层单位。pair 形态：2 窗/层；single 形态：1 窗/层。
   * 返回 { units: [{ kind:'pair', w0, w1 } | { kind:'single', w0 }], nPair, nWin, altOk } */
  function unitsOfWindows(ws) {
    var units = [];
    // 交替校验（pair 形态前提）：相邻窗 kind 应 (attn|moe|?)(moe|attn|?) 相异或未知
    var n = ws.length;
    var allPair = n % 2 === 0;
    var alt = true;
    for (var i = 0; i + 1 < n && allPair; i += 2) {
      var a = ws[i].kind, b = ws[i + 1].kind;
      if (a && b && a === b) { alt = false; break; }
    }
    var pairForm = allPair && (alt || ws.every(function (w) { return !w.kind; }));
    if (pairForm) {
      for (var j = 0; j + 1 < n; j += 2) {
        units.push({ kind: 'pair', w0: ws[j], w1: ws[j + 1] });
      }
    } else {
      for (var k = 0; k < n; k++) units.push({ kind: 'single', w0: ws[k] });
    }
    return { units: units, nPair: pairForm ? units.length : 0, nWin: n, pairForm: pairForm };
  }

  /** 模型匹配（整模型一遍 或 run 的第 k 遍 Σ） */
  function matchModel(unitCount, models) {
    // unitCount: 层单位总数（pair 或 single 的层数）
    for (var i = 0; i < models.length; i++) {
      if (models[i].layers === unitCount) return { model: models[i], layers: unitCount };
    }
    return { model: null, layers: unitCount };
  }

  /** 连续切分假设：stage 层数 [n1,n2,...] → 每 stage 全局层号范围 [[start,end],...] */
  function globalRanges(stageCounts) {
    var acc = 0, out = [];
    for (var i = 0; i < stageCounts.length; i++) {
      out.push([acc + 1, acc + stageCounts[i]]);
      acc += stageCounts[i];
    }
    return { ranges: out, total: acc };
  }

  /** ---------- 整模型单文件组装 ---------- */
  function buildWhole(rank, models, sem) {
    var seg = rank.seg;
    var warnings = (seg.warnings || []).slice();
    var modelPasses = [], samplingPasses = [];
    for (var pi = 0; pi < seg.passes.length; pi++) {
      var p = seg.passes[pi];
      // 携带原 seg.passes 下标：primaryIdx 以 seg.passes 下标为准
      (p.sampling ? samplingPasses : modelPasses).push({ pi: pi, p: p });
    }
    // primary = 首个「层数匹配的层遍」；无匹配则取首个层遍（unknown）
    var primary = null, primaryIdx = 0, best = null;
    var layers = null;
    for (var qi = 0; qi < modelPasses.length; qi++) {
      var ws = modelWindowsOfPass(seg, modelPasses[qi].p);
      var u = unitsOfWindows(ws);
      var mm = matchModel(u.units.length, models);
      if (!layers && mm.model) { // 首个层数匹配的层遍 = primary
        primary = modelPasses[qi].p; primaryIdx = modelPasses[qi].pi; layers = mm.model.layers;
        best = u;
        break;
      }
      if (!best) { best = u; primary = modelPasses[qi].p; primaryIdx = modelPasses[qi].pi; }
    }
    if (!primary) { // 无任何层遍（全采样遍或空）→ 退化
      return {
        form: 'whole', mode: 'degraded',
        model: null, layers: 0, confidence: 'weak',
        warnings: ['无模型层遍（全为采样遍或无层标记）'],
        summary: { nPass: seg.passes.length }, primary: null,
        ranks: [{
          key: rank.key, dir: rank.dir || null, dp: rank.dp || 0, pp: rank.pp || 0,
          tp: rank.tp || 0, dcp: rank.dcp || 0, ep: rank.ep || 0, rn: rank.rn || 0,
          mode: seg.mode, err: null, nKernels: seg.nKernels || 0,
          warnings: seg.warnings || []
        }]
      };
    }
    var conf;
    if (layers) conf = 'exact';
    else {
      layers = best.units.length;
      conf = 'unknown';
      warnings.push('整模型实测层数 ' + layers + '，未命中模型库（可在 models.js 扩展）');
    }
    // 主模型语义（需求 3.1；seg 时间已归零）。实测锚点均落在层窗外：
    //   Cast 每遍 1 个在首窗前（前处理尾部）；ArgMax 采样簇在末窗 HcPost 之后。
    var mk = seg.markers;
    var pLo = primary.winLo, pHi = primary.winHi;
    var firstW = seg.windows[pLo];
    var lastW = seg.windows[pHi];
    // 结束锚点：优先精确 ArgMaxV2 名，回退子串。取「末窗结束后的首个 ArgMax」（主采样）；
    // 若不存在则取主遍窗界内最后一个（罕见）
    var argIn = mk.argMaxExact.length ? mk.argMaxExact : mk.argMaxAll;
    var anchor = null;
    for (var ai = 0; ai < argIn.length; ai++) {
      if (argIn[ai].s >= lastW.e) { anchor = argIn[ai]; break; }
    }
    if (!anchor) {
      for (var aj = argIn.length - 1; aj >= 0; aj--) {
        if (argIn[aj].s <= lastW.e && argIn[aj].s >= firstW.s) { anchor = argIn[aj]; break; }
      }
    }
    // 起始锚点：每 chunk 的 Cast 出现在其层窗起点（整模型首个 Cast 即 primary 的前处理尾）
    var anchorCast = mk.cast.length ? mk.cast[0] : null;
    var mainStart = anchorCast ? anchorCast.s : firstW.s;
    var mainEnd = anchor ? anchor.e : lastW.e;
    if (anchorCast === null) warnings.push('未找到 Cast 主模型起始锚点，以首窗 HcPre 起点代替');
    if (anchor === null) warnings.push('未找到 ArgMax 结束锚点，以末窗 HcPost 结束代替');
    var modelEnd = mainEnd;
    // 投机推理 = 主模型结束锚点之后的每个 ArgMax（每多一个计 1 次）
    var argAfter = argIn.filter(function (a) { return a.s > modelEnd; });
    return {
      form: 'whole',
      mode: 'layered',
      confidence: conf,
      model: conf === 'exact' ? matchModel(layers, models).model : null,
      layers: layers,
      warnings: warnings,
      primaryIdx: primaryIdx,
      summary: {
        nModelPass: modelPasses.length,
        nSamplingPass: samplingPasses.length,
        modelStartUs: mainStart,           // 归零时间
        modelEndUs: mainEnd,
        preUs: mainStart,                  // 前处理 = [0, mainStart)
        postUs: mainEnd - lastW.e,         // 后处理 = (lastW.e, mainEnd]
        specCount: argAfter.length,        // 主遍结束锚点之后的 ArgMax = 投机推理次数
        argMaxTotal: argIn.length
      },
      passes: seg.passes.map(function (p, i) {
        var ws = modelWindowsOfPass(seg, p);
        var u = unitsOfWindows(ws);
        var isPrimary = i === primaryIdx;
        return {
          k: i + 1, sampling: !!p.sampling, isPrimary: isPrimary,
          nWin: p.nWin, nShort: p.nShort, s: p.s, e: p.e, d: p.d,
          layerUnits: u.units.length, pairForm: u.pairForm
        };
      }),
      // UI 树层节点数据源（primary 遍）：层 1..L
      layerRefs: (function () {
        var ws = modelWindowsOfPass(seg, primary);
        var u = unitsOfWindows(ws);
        return u.units.map(function (unit, j) {
          return { j: j + 1, kind: unit.kind, w0: unit.w0.k, w1: unit.w1 ? unit.w1.k : -1 };
        });
      })(),
      markers: {
        castN: mk.cast.length,
        argMaxExactN: mk.argMaxExact.length,
        argMaxAllN: mk.argMaxAll.length
      },
      ranks: [{
        key: rank.key, dir: rank.dir || null, dp: rank.dp || 0, pp: rank.pp || 0,
        tp: rank.tp || 0, dcp: rank.dcp || 0, ep: rank.ep || 0, rn: rank.rn || 0,
        mode: seg.mode, err: null, nKernels: seg.nKernels || 0,
        warnings: seg.warnings || []
      }]
    };
  }

  /** ---------- 分卡 run 组装 ---------- */
  function buildRun(ranks, models, sem) {
    var warnings = [];
    var stageMap = new Map(); // pp -> { pp, ranks:[...], rep }
    for (var i = 0; i < ranks.length; i++) {
      var r = ranks[i];
      if (r.err) {
        warnings.push(r.dir + ': 解析失败（' + r.err + '）');
        continue;
      }
      var s = stageMap.get(r.pp);
      if (!s) { s = { pp: r.pp, ranks: [] }; stageMap.set(r.pp, s); }
      s.ranks.push(r);
    }
    var stages = Array.from(stageMap.values()).sort(function (a, b) { return a.pp - b.pp; });
    // 每 stage 代表卡：mode==='layered' 且层窗最多的 rank 中最小的 rank 号；全 error/noMarkers → 无
    var stageReps = [], stageLayerCounts = [];
    for (var si = 0; si < stages.length; si++) {
      var st = stages[si];
      var reps = st.ranks.filter(function (r) {
        return r.seg && r.seg.mode === 'layered';
      }).sort(function (a, b) { return (b.seg ? b.seg.windows.length : 0) - (a.seg ? a.seg.windows.length : 0) || a.rn - b.rn; });
      var rep = reps[0] || null;
      stageReps.push(rep);
      if (!rep) {
        warnings.push('pp' + st.pp + ' 无分层标记（可能为纯通信卡），不参与层重建');
        stageLayerCounts.push(0);
        continue;
      }
      // 该 stage 各层遍的层单位数（剔除采样遍与短窗）
      var perPass = [];
      var altStages = rep.seg.passes.map(function (p) {
        if (p.sampling) return 0;
        var ws = modelWindowsOfPass(rep.seg, p);
        var u = unitsOfWindows(ws);
        return u.units.length;
      }).filter(function (n) { return n > 0; });
      // 一致性：多数层遍须同单位数
      var tally = Object.create(null);
      for (var t = 0; t < altStages.length; t++) tally[altStages[t]] = (tally[altStages[t]] || 0) + 1;
      var bestN = 0, bestC = 0;
      for (var k2 in tally) {
        if (tally[k2] > bestC) { bestC = tally[k2]; bestN = +k2; }
      }
      if (altStages.length && bestC / altStages.length < 0.8) {
        warnings.push('pp' + st.pp + '（' + rep.dir + '）各遍层数不稳定，整模型重建置信降级');
      }
      perPass = altStages;
      stageLayerCounts.push(bestN);
      st._perPass = perPass;
      st._modalN = bestN;
      st._rep = rep;
    }
    var totalLayers = stageLayerCounts.reduce(function (a, b) { return a + b; }, 0);
    var mm = matchModel(totalLayers, models);
    var conf = mm.model ? 'exact' : 'unknown';
    if (totalLayers === 0) conf = 'weak';
    // 遍间一致性（weak 判定）：Σ_s perPass[k] 对所有 k 恒等？
    var Pmin = Infinity;
    for (var si2 = 0; si2 < stages.length; si2++) {
      var rep2 = stageReps[si2];
      if (!rep2) continue;
      Pmin = Math.min(Pmin, stages[si2]._perPass.length);
    }
    if (!isFinite(Pmin)) Pmin = 0;
    var allConsistent = Pmin > 0;
    if (allConsistent) {
      for (var ck = 0; ck < Pmin && allConsistent; ck++) {
        var sum = 0;
        for (var si3 = 0; si3 < stages.length; si3++) {
          if (!stageReps[si3]) continue;
          sum += stages[si3]._perPass[ck];
        }
        if (sum !== totalLayers) allConsistent = false;
      }
    }
    if (!allConsistent) {
      conf = 'weak';
      warnings.push('各 stage 层遍序号无法对齐到恒定层数（Σ_s≠层数或遍数不齐），放弃整模型重建，仅逐卡视图');
    }
    if (!mm.model && totalLayers > 0) {
      warnings.push('分卡实测总层数 ' + totalLayers + '，未命中模型库（可在 models.js 扩展）');
    }
    var ranges = globalRanges(stageLayerCounts);

    // 组装 stageBlocks 树数据
    var stagesOut = [];
    for (var so = 0; so < stages.length; so++) {
      var s2 = stages[so], rp = stageReps[so];
      stagesOut.push({
        pp: s2.pp,
        nRank: s2.ranks.length,
        repKey: rp ? rp.key : null,
        repDir: rp ? rp.dir : null,
        layerRange: conf === 'weak' ? [0, 0] : ranges.ranges[so],
        modalLayers: s2._modalN || 0,
        perPass: s2._perPass || [],
        commOnly: !rp,
        altKeys: rp ? s2.ranks.filter(function (x) { return x !== rp; })
                          .map(function (x) { return { key: x.key, dir: x.dir, mode: x.seg ? x.seg.mode : 'error' }; })
                    : []
      });
    }
    var sampleInfo = [];
    for (var s2i = 0; s2i < stages.length; s2i++) {
      var rp2 = stageReps[s2i];
      if (!rp2) continue;
      var nSamp = 0, nArg = 0;
      for (var pj = 0; pj < rp2.seg.passes.length; pj++) {
        if (rp2.seg.passes[pj].sampling) nSamp++;
      }
      nArg = rp2.seg.markers.argMaxAll.length;
      sampleInfo.push({ pp: stages[s2i].pp, nSamplingPass: nSamp, argMaxN: nArg });
    }

    return {
      form: 'run',
      mode: totalLayers === 0 ? 'degraded' : 'layered',
      confidence: conf,
      model: mm.model || null,
      layers: totalLayers,
      warnings: warnings,
      summary: {
        nStage: stages.length,
        Pmin: Pmin,
        chunkN: Pmin,
        perStage: sampleInfo
      },
      stages: stagesOut,
      stageCounts: stageLayerCounts,
      ranges: ranges.ranges,
      ranks: ranks.map(function (r) {
        return {
          key: r.key, dir: r.dir, dp: r.dp, pp: r.pp, tp: r.tp, dcp: r.dcp, ep: r.ep, rn: r.rn,
          mode: r.seg ? r.seg.mode : 'error', err: r.err || null,
          nKernels: r.seg ? r.seg.nKernels : 0,
          warnings: r.seg ? (r.seg.warnings || []) : []
        };
      })
    };
  }

  /** ---------- 汇总入口（worker/主线程解析完成后调用一次） ----------
   * opts: { form:'whole'|'run', ranks:[...rank 输入], models, sem }
   * rank 输入: { key, dir, dp,pp,tp,dcp,ep,rn, seg|err }
   */
  function assemble(opts) {
    var ranks = (opts.ranks || []).map(normRank);
    var rec = opts.form === 'run'
      ? buildRun(ranks, opts.models, opts.sem)
      : buildWhole(ranks[0], opts.models, opts.sem);
    if (rec.form === 'run') rec.name = opts.name || null;
    else rec.name = opts.name || (ranks[0] ? ranks[0].dir : null);
    rec.form = opts.form;
    return rec;
  }

  return {
    assemble: assemble,
    buildWhole: buildWhole,
    buildRun: buildRun,
    modelWindowsOfPass: modelWindowsOfPass,
    unitsOfWindows: unitsOfWindows,
    matchModel: matchModel,
    globalRanges: globalRanges
  };
});

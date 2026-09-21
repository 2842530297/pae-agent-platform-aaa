/* profiling.js — Profiling 查询源（热算子 / 模块拆分 / chunk 对比）。
 * 查询层文件。本窗 PA.profiling；无总线时 PA.query 仍是这份 API（file:// 与单测）。
 * 壳上已有 PA.query.register 时不得覆盖总线，只 register('profiling')。
 * 不读磁盘、不上传。bind() 注入当前 vm/sel；也可对 withState(st) 直接调用。
 */
(function (root, factory) {
  var api = factory();
  root.PA = root.PA || {};
  root.PA.profiling = api;
  if (root.PA.query && typeof root.PA.query.register === 'function') {
    root.PA.query.register('profiling', api);
  } else {
    root.PA.query = api;
  }
  if (typeof module !== 'undefined' && module.exports) { module.exports = api; }
  try {
    if (typeof window !== 'undefined' && window.parent && window.parent !== window) {
      var bus = window.parent.PA && window.parent.PA.query;
      // 壳上 host 已经 register 并 bind 了当前数据集；iframe 再注册会换成未打开数据的副本，chunk 查询变空。
      if (bus && typeof bus.register === 'function' && !(typeof bus.has === 'function' && bus.has('profiling'))) {
        bus.register('profiling', api);
      }
    }
  } catch (e) { /* 独立打开或宿主尚未加载 */ }
})(typeof globalThis !== 'undefined' ? globalThis
  : typeof window !== 'undefined' ? window
  : typeof self !== 'undefined' ? self
  : this,
function () {
  'use strict';

  var MAX_BYTES = 24 * 1024;
  var HOT_MAX = 50;
  var bound = null;
  var g = typeof globalThis !== 'undefined' ? globalThis
        : typeof window !== 'undefined' ? window
        : typeof self !== 'undefined' ? self : this;

  var MOD_DEFS = [
    { key: 'SWA', label: 'SWA 注意' },
    { key: 'C4A', label: 'C4A 注意' },
    { key: 'C128A', label: 'C128A 注意' },
    { key: 'Dense', label: 'Dense 层' },
    { key: 'DSA', label: 'DSA 注意' },
    { key: 'SFA', label: 'SFA 注意' },
    { key: 'LA', label: 'LA 线性注意' },
    { key: 'FA', label: 'FA 全注意' },
    { key: 'SA', label: 'SA 稀疏注意' },
    { key: 'attn?', label: '注意(未知)' },
    { key: 'MoE', label: 'MoE 阶段' },
    { key: 'FFN', label: 'FFN 阶段' },
    { key: 'gap', label: '窗间/未归属' },
    { key: 'pre', label: '前处理' },
    { key: 'post', label: '后处理' }
  ];

  function nodeMod(name) {
    if (typeof module === 'undefined' || !module.exports) return null;
    try { return require('../workload-analysis/js/' + name); } catch (e) { return null; }
  }
  function statsApi() {
    return nodeMod('stats.js') || (g.PA && g.PA.stats);
  }
  function csvApi() {
    return nodeMod('csv.js') || (g.PA && g.PA.csv);
  }

  function bind(fnOrObj) { bound = fnOrObj; }

  function stateOf(explicit) {
    if (explicit) return explicit;
    if (!bound) return {};
    if (typeof bound === 'function') return bound() || {};
    if (bound.getState) return bound.getState() || {};
    return bound;
  }

  function needRec(st) {
    if (!st || !st.rec) return { error: '尚未打开数据集，请先导入 Profiling。' };
    return null;
  }

  function clip(obj) {
    var s = JSON.stringify(obj);
    if (s.length <= MAX_BYTES) return obj;
    if (obj.ops && obj.ops.length > 3) {
      var n = obj.ops.length;
      while (s.length > MAX_BYTES && obj.ops.length > 3) {
        obj.ops.pop();
        obj.truncated = true;
        obj.omitted = n - obj.ops.length;
        s = JSON.stringify(obj);
      }
    }
    if (s.length > MAX_BYTES) {
      return { error: '结果过大，请缩小查询范围', bytes: s.length };
    }
    return obj;
  }

  function us(v) {
    if (v == null || !(v >= 0)) return null;
    if (v >= 1e6) return (v / 1e6).toFixed(2) + 's';
    if (v >= 1e3) return (v / 1e3).toFixed(1) + 'ms';
    return Math.round(v) + 'us';
  }

  function modList(mu, mn) {
    var out = [];
    Object.keys(mu || {}).forEach(function (key) {
      if (!(mu[key] > 0)) return;
      var def = null;
      for (var i = 0; i < MOD_DEFS.length; i++) if (MOD_DEFS[i].key === key) { def = MOD_DEFS[i]; break; }
      out.push({ key: key, label: def ? def.label : key, us: mu[key], dur: us(mu[key]), n: (mn && mn[key]) || 0 });
    });
    out.sort(function (a, b) { return b.us - a.us; });
    var total = 0;
    out.forEach(function (m) { total += m.us; });
    out.forEach(function (m) {
      m.pct = total > 0 ? +(m.us / total * 100).toFixed(1) : 0;
    });
    return { totalUs: total, total: us(total), items: out };
  }

  function meanOf(a) {
    if (!a.length) return null;
    var s = 0;
    for (var i = 0; i < a.length; i++) s += a[i];
    return s / a.length;
  }
  function medianOf(a) {
    if (!a.length) return null;
    var b = a.slice().sort(function (x, y) { return x - y; });
    var m = Math.floor(b.length / 2);
    return b.length % 2 ? b[m] : (b[m - 1] + b[m]) / 2;
  }
  function aggPhase(usList) {
    var total = 0;
    for (var i = 0; i < usList.length; i++) total += usList[i];
    return {
      n: usList.length,
      totalUs: usList.length ? Math.round(total) : 0,
      meanUs: usList.length ? Math.round(meanOf(usList)) : null,
      medianUs: usList.length ? Math.round(medianOf(usList)) : null,
      mean: usList.length ? us(meanOf(usList)) : null,
      median: usList.length ? us(medianOf(usList)) : null
    };
  }

  function datasetApi() {
    return nodeMod('dataset.js') || (g.PA && g.PA.dataset);
  }
  function segGet(segs, key) {
    if (!segs || key == null) return null;
    return typeof segs.get === 'function' ? segs.get(key) : segs[key];
  }
  function modelPassIdx(seg) {
    var out = [];
    if (!seg || !seg.passes) return out;
    for (var i = 0; i < seg.passes.length; i++) {
      if (seg.passes[i] && !seg.passes[i].sampling) out.push(i);
    }
    return out;
  }
  function layerType(model, j) {
    if (model && model._expanded && model._expanded[j]) return model._expanded[j].type;
    return null;
  }
  function isFfnHalf(w) {
    return !!(w && w.kind === 'moe' && w.ffn && !w.moe);
  }
  function windowKey(model, gj, w, order) {
    if (w && w.kind === 'moe') return isFfnHalf(w) ? 'FFN' : 'MoE';
    var ty = layerType(model, gj);
    if (w && w.kind === 'attn') return ty || 'attn?';
    if (!w || !model) return 'attn?';
    return ty ? (order === 1 ? 'MoE' : ty) : 'attn?';
  }
  function busyOn(seg, wins) {
    var per = [], i;
    var csv = csvApi();
    for (i = 0; i < wins.length; i++) per.push(0);
    if (!seg || !seg.rows || seg.rows.length < 2 || !wins.length || !seg.map || !csv) return per;
    var map = seg.map, minStart = seg.minStart || 0, n = wins.length, idx = 0;
    for (i = 1; i < seg.rows.length; i++) {
      var row = seg.rows[i];
      if (!row || typeof map.get !== 'function') continue;
      var v = csv.num(map.get(row, 'start'));
      if (v === null) continue;
      var s = v - minStart;
      var dur = csv.num(map.get(row, 'dur'));
      if (dur === null || dur <= 0) continue;
      while (idx > 0 && idx < n && s < wins[idx].s) idx--;
      while (idx < n && s >= wins[idx].e) idx++;
      if (idx < n && s >= wins[idx].s) per[idx] += dur;
    }
    return per;
  }
  function addBucket(mu, mn, key, dur, cnt) {
    if (!(dur > 0)) return;
    if (!(key in mu)) { mu[key] = 0; mn[key] = 0; }
    mu[key] += dur;
    mn[key] += cnt;
  }
  /** 壳上 bind 不带 ui.js 画像时，用已解析 seg 自己汇总各 chunk 模块。 */
  function deriveProfile(st) {
    var D = datasetApi();
    var rec = st && st.rec;
    if (!D || !rec || !st.segs) return null;
    var model = rec.model;
    var modUs = {}, modN = {};
    var chunks = [];
    function scan(seg, passIdx, gBase, cMod, cN) {
      if (!seg || !seg.passes || !seg.passes[passIdx] || !seg.windows) return false;
      var ws = D.modelWindowsOfPass(seg, seg.passes[passIdx]);
      if (!ws.length) return false;
      var packed = D.unitsOfWindows(ws);
      var units = packed.units || [];
      var wl = [], gl = [], ol = [];
      units.forEach(function (u, j) {
        var gj = gBase + j;
        wl.push(u.w0); gl.push(gj); ol.push(0);
        if (u.w1) { wl.push(u.w1); gl.push(gj); ol.push(1); }
      });
      var per = busyOn(seg, wl);
      var any = false;
      for (var i = 0; i < wl.length; i++) {
        if (!(per[i] > 0)) continue;
        any = true;
        var key = windowKey(model, gl[i], wl[i], ol[i]);
        addBucket(modUs, modN, key, per[i], 1);
        if (cMod) addBucket(cMod, cN, key, per[i], 1);
      }
      return any;
    }
    if (rec.form !== 'run') {
      var rk = rec.ranks && rec.ranks[0] && rec.ranks[0].key;
      var seg = segGet(st.segs, rk);
      var mpis = modelPassIdx(seg);
      var gBase = (rec.ppPrefix && rec.ppPrefix.tail && rec.ppPrefix.total && rec.ppPrefix.layers)
        ? (rec.ppPrefix.total - rec.ppPrefix.layers + 1) : 1;
      for (var ci = 0; ci < mpis.length; ci++) {
        var cMod = {}, cN = {};
        if (!scan(seg, mpis[ci], gBase, cMod, cN)) continue;
        var ph = (seg.passes[mpis[ci]] || {}).phase || null;
        chunks.push({ k: ci + 1, phase: ph, modUs: cMod, modN: cN });
      }
    } else {
      var stSets = [];
      (rec.stages || []).forEach(function (stage) {
        if (!stage.repKey || !stage.layerRange || stage.layerRange[0] <= 0) return;
        var sg = segGet(st.segs, stage.repKey);
        var mpis = modelPassIdx(sg);
        if (!sg || !mpis.length) return;
        stSets.push({ stage: stage, sg: sg, mpis: mpis });
      });
      var kMax = 0;
      stSets.forEach(function (sc) { if (sc.mpis.length > kMax) kMax = sc.mpis.length; });
      for (var ck = 1; ck <= kMax; ck++) {
        var cMod = {}, cN = {}, ph1 = null, any = false;
        stSets.forEach(function (sc) {
          if (ck > sc.mpis.length) return;
          if (scan(sc.sg, sc.mpis[ck - 1], sc.stage.layerRange[0], cMod, cN)) any = true;
          if (!ph1) ph1 = (sc.sg.passes[sc.mpis[ck - 1]] || {}).phase || null;
        });
        if (any) chunks.push({ k: ck, phase: ph1, modUs: cMod, modN: cN });
      }
    }
    if (!chunks.length && !Object.keys(modUs).length) return null;
    return { whole: rec.form !== 'run', modUs: modUs, modN: modN, chunks: chunks };
  }
  function profileOf(st) {
    var p = st && st.profile;
    if (p && (p.modUs || (p.chunks && p.chunks.length))) return p;
    return deriveProfile(st) || p || null;
  }
  function timingItemsFromSegs(st) {
    var rec = st && st.rec;
    if (!rec || !st.segs) return [];
    var items = [];
    if (rec.form !== 'run') {
      var rk = rec.ranks && rec.ranks[0] && rec.ranks[0].key;
      var seg = segGet(st.segs, rk);
      modelPassIdx(seg).forEach(function (pi, i) {
        var p = seg.passes[pi];
        items.push({ k: i + 1, phase: p.phase || null, us: p.d > 0 ? p.d : null });
      });
      return items;
    }
    var stage = null;
    (rec.stages || []).some(function (s) {
      if (s && s.repKey) { stage = s; return true; }
      return false;
    });
    if (!stage) return [];
    var seg = segGet(st.segs, stage.repKey);
    var idxs = modelPassIdx(seg);
    var phases = stage.passPhases || [];
    var n = Math.max(idxs.length, phases.length);
    for (var k = 0; k < n; k++) {
      var p = idxs[k] != null && seg ? seg.passes[idxs[k]] : null;
      items.push({
        k: k + 1,
        phase: (p && p.phase) || phases[k] || null,
        us: p && p.d > 0 ? p.d : null
      });
    }
    return items;
  }

  /** Prefill/Decode chunk 耗时（负载分析相位）。混部 Prefill 标签可能含 decode 算子。 */
  function get_phase_timings(args, stIn) {
    var st = stateOf(stIn);
    var miss = needRec(st);
    if (miss) return miss;
    var rec = st.rec;
    var items = timingItemsFromSegs(st);
    if (!items.length && rec.passes && rec.passes.length) {
      rec.passes.forEach(function (p) {
        if (p.sampling) return;
        items.push({ k: p.k, phase: p.phase || null, us: p.d > 0 ? p.d : null });
      });
    } else if (st.profile && st.profile.chunks && st.profile.chunks.length) {
      st.profile.chunks.forEach(function (ck) {
        var tot = 0, has = false;
        Object.keys(ck.modUs || {}).forEach(function (k) {
          if (ck.modUs[k] > 0) { tot += ck.modUs[k]; has = true; }
        });
        items.push({ k: ck.k, phase: ck.phase || null, us: has ? tot : null });
      });
    } else if (rec.form === 'run' && rec.stages && rec.stages[0] && rec.stages[0].passPhases) {
      rec.stages[0].passPhases.forEach(function (ph, i) {
        items.push({ k: i + 1, phase: ph || null, us: null });
      });
    }
    var pre = [], dec = [], nUnlabeled = 0, nNoDur = 0;
    items.forEach(function (it) {
      if (it.phase !== 'prefill' && it.phase !== 'decode') { nUnlabeled++; return; }
      if (!(it.us > 0)) { nNoDur++; return; }
      if (it.phase === 'prefill') pre.push(it.us);
      else dec.push(it.us);
    });
    var nPrefill = 0, nDecode = 0;
    items.forEach(function (it) {
      if (it.phase === 'prefill') nPrefill++;
      else if (it.phase === 'decode') nDecode++;
    });
    return {
      nPrefill: nPrefill,
      nDecode: nDecode,
      nUnlabeled: nUnlabeled,
      nNoDuration: nNoDur,
      prefill: aggPhase(pre),
      decode: aggPhase(dec),
      mixedPrefillMayIncludeDecode: nPrefill > 0,
      note: nPrefill
        ? 'Prefill 相位在混部可能含同行 decode（负载分析 Prefill 优先），不要当成纯 prefill 步时。'
        : (nDecode ? '仅识别到 Decode 相位。' : '未识别 Prefill/Decode 相位。')
    };
  }

  function get_overview(args, stIn) {
    var st = stateOf(stIn);
    var miss = needRec(st);
    if (miss) return miss;
    var rec = st.rec;
    var s = rec.summary || {};
    var phases = get_phase_timings(args, st);
    return clip({
      name: rec.name || null,
      form: rec.form,
      confidence: rec.confidence,
      model: rec.model ? rec.model.id : null,
      layers: rec.layers || 0,
      stages: s.nStage || (rec.stages ? rec.stages.length : 0),
      chunks: s.chunkN || 0,
      phases: phases && !phases.error ? {
        nPrefill: phases.nPrefill,
        nDecode: phases.nDecode,
        prefillMean: phases.prefill && phases.prefill.mean,
        decodeMean: phases.decode && phases.decode.mean,
        mixedPrefillMayIncludeDecode: !!phases.mixedPrefillMayIncludeDecode
      } : null,
      ranges: rec.ranges || [],
      warnings: (rec.warnings || []).slice(0, 8),
      currentScope: st.label || '',
      selection: st.sel ? {
        kind: st.sel.kind, chunkK: st.sel.chunkK || null,
        layerJ: st.sel.layerJ || null, st: st.sel.st
      } : null
    });
  }

  function get_module_breakdown(args, stIn) {
    args = args || {};
    var st = stateOf(stIn);
    var miss = needRec(st);
    if (miss) return miss;
    var p = profileOf(st);
    if (!p) return { error: '模块汇总尚未就绪（算子明细仍在解析或该数据集无分层结构）。' };
    var chunkK = args.chunkK != null ? +args.chunkK : null;
    if (chunkK && p.chunks) {
      var ck = null;
      for (var i = 0; i < p.chunks.length; i++) if (p.chunks[i].k === chunkK) ck = p.chunks[i];
      if (!ck) return { error: '没有 chunk ' + chunkK };
      var one = modList(ck.modUs, ck.modN);
      one.chunkK = chunkK;
      one.scope = 'chunk ' + chunkK;
      return clip(one);
    }
    var all = modList(p.modUs, p.modN);
    if (p.whole) {
      if (p.pre > 0) all.items.push({ key: 'pre', label: '前处理', us: p.pre, dur: us(p.pre), n: 0 });
      if (p.gap > 0) all.items.push({ key: 'gap', label: '窗间/未归属', us: p.gap, dur: us(p.gap), n: 0 });
      if (p.post > 0) all.items.push({ key: 'post', label: '后处理', us: p.post, dur: us(p.post), n: 0 });
      all.items.sort(function (a, b) { return b.us - a.us; });
      var tot = 0;
      all.items.forEach(function (m) { tot += m.us; });
      all.totalUs = tot;
      all.total = us(tot);
      all.items.forEach(function (m) { m.pct = tot > 0 ? +(m.us / tot * 100).toFixed(1) : 0; });
    }
    all.scope = chunkK ? ('chunk ' + chunkK) : (p.whole ? 'whole' : '全部 chunk 合计');
    if (!chunkK && p.chunks && p.chunks.length) {
      all.chunkCount = p.chunks.length;
    }
    return clip(all);
  }

  function resolveRange(st) {
    var rec = st.rec, sel = st.sel || { kind: 'file' };
    var segs = st.segs;
    if (!segs || !sel.rk) return { error: '当前没有可统计的卡数据。' };
    var get = typeof segs.get === 'function' ? function (k) { return segs.get(k); } : function (k) { return segs[k]; };
    var seg = get(sel.rk);
    if (!seg || !seg.rows) return { error: '当前选中卡尚无算子明细。' };
    var t0 = -Infinity, t1 = Infinity;
    if (sel.kind === 'pass' && sel.passIdx != null && seg.passes && seg.passes[sel.passIdx]) {
      t0 = seg.passes[sel.passIdx].s;
      t1 = seg.passes[sel.passIdx].e;
    } else if (sel.kind === 'layer' && sel.w0 != null && seg.windows) {
      var w0 = seg.windows[sel.w0];
      var w1 = sel.w1 != null ? seg.windows[sel.w1] : null;
      if (w0) { t0 = w0.s; t1 = w1 ? w1.e : w0.e; }
    } else if (sel.kind === 'pre' && rec.summary) {
      t0 = 0;
      t1 = rec.summary.modelStartUs != null ? rec.summary.modelStartUs : 0;
    } else if (sel.kind === 'post' && rec.summary) {
      t0 = rec.summary.modelEndUs != null ? rec.summary.modelEndUs : 0;
      t1 = Infinity;
    }
    return { seg: seg, t0: t0, t1: t1 };
  }

  function aggregateScope(st, nameFilt) {
    var ST = statsApi();
    if (!ST) return { error: '统计模块未加载。' };
    var rng = resolveRange(st);
    if (rng.error) return rng;
    var seg = rng.seg, map = seg.map, rows = seg.rows;
    var ft = nameFilt ? String(nameFilt).trim().toLowerCase() : '';
    var sub = [rows[0]];
    var minStart = seg.minStart || 0;
    for (var i = 1; i < rows.length; i++) {
      var row = rows[i];
      if (ft && map.has('name')) {
        var nm = String(map.get(row, 'name') || '').toLowerCase();
        var ok = nm.indexOf(ft) >= 0;
        if (!ok && map.has('shapes')) {
          ok = String(map.get(row, 'shapes') || '').toLowerCase().indexOf(ft) >= 0;
        }
        if (!ok) continue;
      }
      var sRel = null;
      if (map.has('start')) {
        var csv = csvApi();
        var num = csv && csv.num ? csv.num(map.get(row, 'start')) : +map.get(row, 'start');
        if (num === num) sRel = num - minStart;
      }
      if (sRel != null && (sRel < rng.t0 || sRel > rng.t1)) continue;
      sub.push(row);
    }
    var sem = st.sem || (g.PA && g.PA.models && g.PA.models.SEMANTICS) || null;
    if (!sem) {
      var models = nodeMod('models.js');
      if (models) sem = models.SEMANTICS;
    }
    return ST.aggregate({
      rows: sub, map: map, minStart: 0, scope: ST.scopeAll(), sem: sem
    });
  }

  function packOps(agg, topN) {
    var n = Math.min(Math.max(+topN || 20, 1), HOT_MAX);
    var ops = (agg.groups || []).slice(0, n).map(function (gr) {
      return {
        name: gr.name,
        shapes: gr.shapes || '',
        count: gr.count,
        durTotal: us(gr.durTotal),
        durUs: gr.durTotal,
        avg: us(gr.avg && gr.avg.v)
      };
    });
    return {
      nGroups: (agg.groups || []).length,
      nRows: agg.nRows,
      totalDur: us(agg.totals && agg.totals.durTotal),
      ops: ops
    };
  }

  function scopedState(st, args) {
    var scope = args && args.scope;
    if (scope === 'file' || scope === 'whole' || scope === 'all') {
      var rk = st.sel && st.sel.rk;
      return {
        rec: st.rec, segs: st.segs, sem: st.sem, profile: st.profile,
        sel: { rk: rk, kind: 'file' },
        label: '整份文件'
      };
    }
    return st;
  }

  function get_hot_ops(args, stIn) {
    args = args || {};
    var st = scopedState(stateOf(stIn), args);
    var miss = needRec(st);
    if (miss) return miss;
    var agg = aggregateScope(st, '');
    if (agg.error) return agg;
    var out = packOps(agg, args.topN);
    out.scope = st.label || (st.sel && st.sel.kind) || 'current';
    return clip(out);
  }

  function search_ops(args, stIn) {
    args = args || {};
    var st = scopedState(stateOf(stIn), args);
    var miss = needRec(st);
    if (miss) return miss;
    var q = String(args.q || args.name || '').trim();
    if (!q) return { error: '请提供 q（算子名或 shape 子串）。' };
    var agg = aggregateScope(st, q);
    if (agg.error) return agg;
    var out = packOps(agg, args.topN || 20);
    out.q = q;
    out.scope = st.label || 'current';
    return clip(out);
  }

  function compare_chunks(args, stIn) {
    args = args || {};
    var st = stateOf(stIn);
    var miss = needRec(st);
    if (miss) return miss;
    var p = profileOf(st);
    if (!p || !p.chunks || p.chunks.length < 2) {
      return { error: '当前数据集没有可比较的多个 chunk。' };
    }
    var a = +args.a || 1;
    var b = +args.b || 2;
    var ca = null, cb = null;
    p.chunks.forEach(function (ck) {
      if (ck.k === a) ca = ck;
      if (ck.k === b) cb = ck;
    });
    if (!ca || !cb) return { error: 'chunk 编号无效（有 ' + p.chunks.map(function (c) { return c.k; }).join(',') + '）。' };
    var la = modList(ca.modUs, ca.modN);
    var lb = modList(cb.modUs, cb.modN);
    var keys = {};
    la.items.forEach(function (m) { keys[m.key] = true; });
    lb.items.forEach(function (m) { keys[m.key] = true; });
    var delta = [];
    Object.keys(keys).forEach(function (k) {
      var ua = 0, ub = 0, na = 0, nb = 0, lab = k;
      la.items.forEach(function (m) { if (m.key === k) { ua = m.us; na = m.n; lab = m.label; } });
      lb.items.forEach(function (m) { if (m.key === k) { ub = m.us; nb = m.n; lab = m.label; } });
      delta.push({
        key: k, label: lab,
        aUs: ua, bUs: ub, diffUs: ub - ua,
        a: us(ua), b: us(ub), diff: us(Math.abs(ub - ua)),
        sign: ub === ua ? 0 : (ub > ua ? 1 : -1),
        nA: na, nB: nb
      });
    });
    delta.sort(function (x, y) { return Math.abs(y.diffUs) - Math.abs(x.diffUs); });
    return clip({
      a: a, b: b,
      aTotal: la.total, bTotal: lb.total,
      delta: delta
    });
  }

  function withState(st) {
    return {
      get_overview: function (a) { return get_overview(a, st); },
      get_phase_timings: function (a) { return get_phase_timings(a, st); },
      get_module_breakdown: function (a) { return get_module_breakdown(a, st); },
      get_hot_ops: function (a) { return get_hot_ops(a, st); },
      search_ops: function (a) { return search_ops(a, st); },
      compare_chunks: function (a) { return compare_chunks(a, st); }
    };
  }

  return {
    bind: bind,
    withState: withState,
    get_overview: get_overview,
    get_phase_timings: get_phase_timings,
    get_module_breakdown: get_module_breakdown,
    get_hot_ops: get_hot_ops,
    search_ops: search_ops,
    compare_chunks: compare_chunks,
    MAX_BYTES: MAX_BYTES,
    HOT_MAX: HOT_MAX
  };
});

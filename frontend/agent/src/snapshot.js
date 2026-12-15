/**
 * snapshot.js — 按需快照：
 * - 轻量元数据（组 + 概览）按需取；
 * - 重型明细按「提问意图组件」选择（hot/module/chunk/phase/file），窄查询不读无关数据，
 *   纯其他领域（显存/调度/Host/web/用法/社区）问题即使已激活 profiling-query 也不重型；
 * - 缓存键覆盖 组 id + 顶层成员槽（profiling/host/log/plot/stats/logP/logD/pdMode）+ 挂载版本 +
 *   选择版本 + 页面 + 组件，避免「同成员不同组 / 同名重挂载 / 交互范围变化」串快照；
 * - 超限用合法结构裁剪（数组收缩 → 逐字段降级删除 → 最小元数据兜底），绝不产出坏 JSON。
 * DOM 无关；queryApi/groupSnap/revs 以函数注入。
 */
import { SNAPSHOT_MAX_CHARS, SNAPSHOT_LITE_MAX_CHARS } from './context.js';

/** 其他领域意图：这些问题的回答不需要 Profiling 重型快照（哪怕已激活 profiling-query）。 */
const OTHER_DOMAIN = [
  /显存|内存|GiB|\bgib\b|\bkv\b|available_kv/,
  /调度|TTFT|TPOT|mnbt|mns|max[_.-]num[_.-]seqs|max[_.-]num[_.-]batched/,
  /host|ftrace|线程|CPU[ _-]?迁移/,
  /https?:|网址|网页|链接/,
  /怎么用|用法|案例|说明/,
  /社区|日报|\bPR\b|合入/,
];

const MEMBER_SLOTS = ['profiling', 'host', 'log', 'plot', 'stats', 'logP', 'logD', 'pdMode'];

/** 按提问文本选择重型快照的组件（不读不需要的部分）。 */
export function snapshotComponents(text) {
  const t = String(text || '').toLowerCase();
  const comps = new Set();
  if (/(热|top|最耗时|耗时最高|慢卡|瓶颈|排行|慢的算子)/.test(t)) comps.add('hot');
  if (/(模块|拆分|占比|breakdown|moe[ _-]?阶段)/.test(t)) comps.add('module');
  if (/(chunk|分块|第\s*\d+\s*段|第\s*\d+\s*个)/.test(t)) comps.add('chunk');
  if (/(prefill|decode|相位|阶段|快慢卡)/.test(t)) comps.add('phase');
  if (/(整个文件|整段|整体|scope\s*[:=]?\s*file)/.test(t)) comps.add('file');
  return comps;
}

export function needsProfilingDetail(opts) {
  const o = opts || {};
  const page = String(o.page || '');
  const userText = String(o.userText || '');
  const activated = !!o.activated;
  const other = OTHER_DOMAIN.some((re) => re.test(userText));
  let comps = snapshotComponents(userText);
  const why = [];
  let heavy = false;
  if (comps.size) {
    heavy = true;
    why.push('keyword');
  } else if (!other && page === 'workload-analysis' && (activated || !userText.trim())) {
    // 负载分析页无明确意图：保持「简单问题可直接根据快照回答」的快速能力（默认热+模块+相位）。
    comps = new Set(['hot', 'module', 'phase']);
    heavy = true;
    why.push('page-default');
  }
  return { heavy, components: Array.from(comps), why };
}

/** 轻量快照：组元数据 + 概览摘要（≤1 次 API 调用）。 */
export function buildLiteSnapshot(meta, queryApi) {
  const snap = {
    ready: !!meta.group_id,
    group_id: meta.group_id || null,
    group_name: meta.group_name || null,
    members: meta.members || {},
    missing: meta.missing || [],
    precision: meta.precision || null,
    lite: true,
  };
  if (queryApi && meta.members && meta.members.profiling) {
    try {
      const ov = queryApi.get_overview({});
      if (ov && !ov.error) {
        snap.overview = slimOverview(ov);
      }
    } catch (e) { /* 查询失败不阻断对话 */ }
  }
  return snap;
}

function slimOverview(ov) {
  return {
    name: ov.name, form: ov.form, confidence: ov.confidence, model: ov.model,
    layers: ov.layers, stages: ov.stages, chunks: ov.chunks,
    defaultCard: ov.defaultCard || null,
    cardN: Array.isArray(ov.cards) ? ov.cards.length : 0,
    cards: (Array.isArray(ov.cards) ? ov.cards : []).slice(0, 12).map((c) => ({
      key: c.key, label: c.label, pp: c.pp, tp: c.tp, ep: c.ep,
      representative: !!c.representative, commOnly: !!c.commOnly, loaded: !!c.loaded,
    })),
    currentScope: ov.currentScope, selection: ov.selection,
    warnings: (ov.warnings || []).slice(0, 4),
    rangeN: Array.isArray(ov.ranges) ? ov.ranges.length : 0,
    phases: ov.phases || null,
  };
}

/**
 * 合法结构裁剪：优先收缩数组（保留量纲/卡/chunk），再逐字段降级删除，
 * 最后退回「最小元数据」结构。任何路径都产出可 JSON.parse 的对象。
 */
export function truncateSnap(snap, capChars) {
  const s0 = JSON.stringify(snap);
  if (s0.length <= capChars) return { obj: snap, truncated: false };
  const cut = { ...snap };
  const size = () => JSON.stringify(cut).length;
  const shrinkArrays = () => {
    if (cut.hotOps && Array.isArray(cut.hotOps.ops) && cut.hotOps.ops.length > 3) {
      cut.hotOps = { ...cut.hotOps, ops: cut.hotOps.ops.slice(0, 3), truncated: true };
    }
    if (cut.modules && Array.isArray(cut.modules.items) && cut.modules.items.length > 3) {
      cut.modules = { ...cut.modules, items: cut.modules.items.slice(0, 3), truncated: true };
    }
    if (cut.overview && Array.isArray(cut.overview.cards) && cut.overview.cards.length > 4) {
      cut.overview = { ...cut.overview, cards: cut.overview.cards.slice(0, 4), cardN: cut.overview.cardN };
    }
    if (Array.isArray(cut.chunkModules) && cut.chunkModules.length > 2) {
      cut.chunkModules = cut.chunkModules.slice(0, 2);
      cut.chunkModulesOmitted = Math.max(0, (cut.chunkModulesOmitted || 0) + (Array.isArray(snap.chunkModules) ? snap.chunkModules.length : 0) - 2);
    }
  };
  shrinkArrays();
  if (size() <= capChars) return { obj: { ...cut, snapshotTruncated: true }, truncated: true };
  const order = ['hotOpsFile', 'chunkModules', 'devicePhases', 'modules', 'hotOps', 'overview'];
  for (const k of order) {
    if (cut[k] !== undefined && cut[k] !== null) {
      delete cut[k];
      if (size() <= capChars) break;
    }
  }
  if (size() <= capChars) return { obj: { ...cut, snapshotTruncated: true }, truncated: true };
  return {
    obj: {
      ready: !!snap.ready,
      group_id: snap.group_id || null,
      group_name: snap.group_name || null,
      members: snap.members || {},
      missing: snap.missing || [],
      precision: snap.precision || null,
      snapshotTruncated: true,
      note: '快照过大已按最小结构保留；需要细节请用工具查询（可指定 card / chunkK / topN / 更精确 q）。',
    },
    truncated: true,
  };
}

export class SnapshotBuilder {
  constructor(opts) {
    const o = opts || {};
    this.groupSnap = o.groupSnap || (() => null);
    this.queryApi = o.queryApi || (() => null);
    this.metrics = o.metrics || null;
    this.pageFn = o.pageFn || (() => 'home');
    this.activatedFn = o.activatedFn || (() => false);
    this.slim = o.slim || null;
    this.revs = o.revs || (() => ({ rev: 0, selection: 0 }));
    this.cache = new Map();
  }

  keyFor(page, decision) {
    const meta = this.groupSnap() || {};
    const m = (meta && meta.members) || {};
    const slots = MEMBER_SLOTS.map((k) => String(m[k] == null ? '' : m[k]));
    const revs = this.revs();
    return [
      'v3',
      meta.group_id || '',
      page,
      decision.heavy ? 'h' : 'l',
      (decision.components || []).join(','),
      slots.join('|'),
      revs.rev || 0,
      revs.selection || 0,
    ].join('::');
  }

  invalidate() {
    this.cache.clear();
  }

  _record(kind, payload) {
    if (this.metrics && typeof this.metrics.record === 'function') this.metrics.record(kind, payload);
  }

  /**
   * @param {object} opts {userText}
   * @returns {{snap:object, snapJson:string, heavy:boolean, fromCache:boolean, calls:number, caps:object}}
   */
  build(opts) {
    const o = opts || {};
    const meta = this.groupSnap() || {};
    const api = this.queryApi();
    const page = this.pageFn();
    const decision = needsProfilingDetail({
      page,
      userText: o.userText || '',
      activated: this.activatedFn(),
    });
    const key = this.keyFor(page, decision);
    const cached = this.cache.get(key);
    if (cached) {
      this._record('snapshot', { heavy: decision.heavy, components: decision.components, fromCache: true, cacheKey: key });
      return { snap: cached.obj, snapJson: cached.json, heavy: decision.heavy, fromCache: true, calls: 0, caps: this.caps() };
    }
    const hasProfiling = !!(meta.members && meta.members.profiling);
    const wantOverview = hasProfiling && api
      && (page === 'workload-analysis' || page === 'home' || decision.heavy);
    const snap = buildLiteSnapshot(meta, wantOverview ? api : null);
    let calls = wantOverview ? 1 : 0;
    if (decision.heavy && hasProfiling && api) {
      const slim = this.slim || defaultSlim;
      const C = new Set(decision.components || []);
      try {
        if (!snap.overview) {
          const ov = slim.ov(api.get_overview({}));
          if (ov && !ov.error) snap.overview = ov;
          calls += 1;
        }
        if (C.has('phase') && typeof api.get_phase_timings === 'function') {
          const ph = api.get_phase_timings({});
          if (ph && !ph.error) {
            snap.devicePhases = {
              nPrefill: ph.nPrefill, nDecode: ph.nDecode,
              prefillMean: ph.prefill && ph.prefill.mean,
              decodeMean: ph.decode && ph.decode.mean,
              mixedPrefillMayIncludeDecode: !!ph.mixedPrefillMayIncludeDecode,
              note: ph.note,
            };
          }
          calls += 1;
        }
        if (C.has('module')) {
          snap.modules = slim.mod(api.get_module_breakdown({}));
          calls += 1;
        }
        if (C.has('chunk')) {
          const nChunk = snap.overview && snap.overview.chunks ? +snap.overview.chunks : 0;
          if (nChunk > 1) {
            const lim = Math.min(nChunk, 3);
            snap.chunkModules = [];
            for (let k = 1; k <= lim; k++) {
              snap.chunkModules.push(slim.mod(api.get_module_breakdown({ chunkK: k })));
              calls += 1;
            }
            if (nChunk > lim) snap.chunkModulesOmitted = nChunk - lim;
          }
        }
        if (C.has('hot')) {
          snap.hotOps = slim.hot(api.get_hot_ops({ topN: 8 }));
          calls += 1;
          if (C.has('file')) {
            snap.hotOpsFile = slim.hot(api.get_hot_ops({ topN: 8, scope: 'file' }));
            calls += 1;
          }
        }
      } catch (e) { /* 快照失败不阻断 */ }
    }
    const cap = decision.heavy ? SNAPSHOT_MAX_CHARS : SNAPSHOT_LITE_MAX_CHARS;
    const { obj, truncated } = truncateSnap(snap, cap);
    const s = JSON.stringify(obj);
    this.cache.set(key, { obj, json: s });
    this._record('snapshot', { heavy: decision.heavy, components: decision.components, fromCache: false, calls, truncated, cacheKey: key });
    return { snap: obj, snapJson: s, heavy: decision.heavy, fromCache: false, calls, caps: this.caps() };
  }

  caps() {
    return { snap: SNAPSHOT_MAX_CHARS, lite: SNAPSHOT_LITE_MAX_CHARS };
  }
}

/** 与旧 main.js 对齐的瘦身（保留量纲/卡/chunk 字段）。 */
export const defaultSlim = {
  mod(m) {
    if (!m || m.error) return m;
    return {
      scope: m.scope, card: m.card || null, cardKey: m.cardKey || null, chunkK: m.chunkK, total: m.total,
      items: (m.items || []).slice(0, 8).map((x) => ({ key: x.key, label: x.label, dur: x.dur, pct: x.pct, n: x.n })),
    };
  },
  hot(h) {
    if (!h || h.error) return h;
    return {
      scope: h.scope, card: h.card || null, cardKey: h.cardKey || null,
      nGroups: h.nGroups, totalDur: h.totalDur,
      ops: (h.ops || []).map((o) => ({ name: o.name, shapes: o.shapes, count: o.count, dur: o.durTotal })),
    };
  },
  ov(ov) {
    return slimOverview(ov);
  },
};

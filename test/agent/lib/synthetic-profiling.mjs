/**
 * synthetic-profiling.mjs — 合成 Profiling 数据集与查询 API（浏览器 harness 用）。
 * 每个数据集记录每次查询调用（calls），供旧/新 bundle 对照度量。
 * 数字只由本模块产生，mock 网关不得硬编码。
 */

export const DATASETS = {
  dsA: {
    id: 'dsA',
    groupId: 'gA',
    groupName: '合成组 A',
    model: 'DeepSeek-V4.1-Flash-1017',
    form: 'run',
    confidence: 0.92,
    layers: 61,
    stages: 2,
    chunks: 3,
    cards: [
      { key: 'rank0', label: 'rank0', dir: 'dp0_pp0_tp0_rank0', pp: 0, tp: 0, ep: 0, representative: true, loaded: true },
      { key: 'rank1', label: 'rank1', dir: 'dp0_pp0_tp1_rank1', pp: 0, tp: 1, ep: 0, representative: false, loaded: true },
      { key: 'rank2', label: 'rank2', dir: 'dp0_pp0_tp2_rank2', pp: 0, tp: 2, ep: 0, representative: false, loaded: false },
      { key: 'rank3', label: 'rank3', dir: 'dp0_pp0_tp3_rank3', pp: 0, tp: 3, ep: 0, representative: false, loaded: false },
      { key: 'rank4', label: 'rank4', dir: 'dp0_pp0_tp4_rank4', pp: 0, tp: 4, ep: 0, representative: false, loaded: false },
      { key: 'rank5', label: 'rank5', dir: 'dp0_pp0_tp5_rank5', pp: 0, tp: 5, ep: 0, representative: false, loaded: false },
      { key: 'rank6', label: 'rank6', dir: 'dp0_pp0_tp6_rank6', pp: 0, tp: 6, ep: 0, representative: false, loaded: false },
      { key: 'rank7', label: 'rank7', dir: 'dp0_pp0_tp7_rank7', pp: 0, tp: 7, ep: 0, representative: false, loaded: false },
    ],
    hotOps: [
      { name: 'npu_mla_prolog_v3', shapes: '[2048, 7168]', count: 96, durTotal: '1234567us', durUs: 1234567 },
      { name: 'MoeGatingTopKAiCore_MoeGatingTopK', shapes: '[2048]', count: 192, durTotal: '800000us', durUs: 800000 },
      { name: 'alpha_op', shapes: '[1024]', count: 64, durTotal: '111us', durUs: 111 },
      { name: 'uniq_early_op', shapes: '[4096, 1024]', count: 32, durTotal: '987654us', durUs: 987654 },
      { name: 'hcom_allreduce', shapes: '[7168]', count: 8, durTotal: '30000us', durUs: 30000 },
    ],
    /** 只在 search_ops 检索命中的算子（不进热榜/快照），用于「早期唯一事实」类场景。 */
    extraOps: [
      { name: 'secret_recall_op', shapes: '[128]', count: 1, durTotal: '555777us', durUs: 555777 },
      { name: 'persist_op', shapes: '[256]', count: 2, durTotal: '555888us', durUs: 555888 },
    ],
    commOps: [
      { name: 'hcom_allreduce', shapes: '[7168]', count: 8, durTotal: '30000us', durUs: 30000 },
      { name: 'HcclAllGather', shapes: '[2048]', count: 4, durTotal: '12000us', durUs: 12000 },
    ],
    fileHot: [
      { name: 'aclnnMatmul_MatmulCommon_MatMulV2', shapes: '[2048,7168]', count: 512, durTotal: '2300000us', durUs: 2300000 },
      { name: 'npu_mla_prolog_v3', shapes: '[2048, 7168]', count: 96, durTotal: '1234567us', durUs: 1234567 },
    ],
    moduleItems: [
      { key: 'MoE', label: 'MoE 阶段', dur: '5.2ms', n: 61, pct: 52.0 },
      { key: 'Dense', label: 'Dense 层', dur: '2.1ms', n: 10, pct: 21.0 },
      { key: 'gap', label: '窗间/未归属', dur: '1.0ms', n: 200, pct: 10.0 },
    ],
    phase: { nPrefill: 1, nDecode: 2, prefill: { mean: '1.2ms' }, decode: { mean: '0.8ms' }, mixedPrefillMayIncludeDecode: false },
  },
  dsB: {
    id: 'dsB',
    groupId: 'gB',
    groupName: '合成组 B',
    model: 'Qwen3-8B',
    form: 'whole',
    confidence: 0.85,
    layers: 32,
    stages: 1,
    chunks: 2,
    cards: [
      { key: 'rank0', label: 'rank0', dir: 'dp0_pp0_tp0_rank0', pp: 0, tp: 0, ep: 0, representative: true, loaded: true },
      { key: 'rank1', label: 'rank1', dir: 'dp0_pp0_tp1_rank1', pp: 0, tp: 1, ep: 0, representative: false, loaded: true },
    ],
    hotOps: [
      { name: 'beta_op', shapes: '[2048]', count: 32, durTotal: '222us', durUs: 222 },
      { name: 'GeScalar_CastAiCore_Cast', shapes: '[]', count: 10, durTotal: '150us', durUs: 150 },
    ],
    commOps: [],
    fileHot: [{ name: 'beta_op', shapes: '[2048]', count: 32, durTotal: '222us', durUs: 222 }],
    moduleItems: [
      { key: 'Dense', label: 'Dense 层', dur: '1.0ms', n: 32, pct: 80.0 },
      { key: 'post', label: '后处理', dur: '0.2ms', n: 5, pct: 15.0 },
    ],
    phase: { nPrefill: 1, nDecode: 1, prefill: { mean: '0.9ms' }, decode: { mean: '0.6ms' }, mixedPrefillMayIncludeDecode: false },
  },
  dsNew: {
    id: 'dsNew',
    groupId: 'gA',
    groupName: '合成组 A',
    model: 'GLM-5.2',
    form: 'whole',
    confidence: 0.88,
    layers: 78,
    stages: 2,
    chunks: 3,
    cards: [
      { key: 'rank0', label: 'rank0', dir: 'dp0_pp0_tp0_rank0', pp: 0, tp: 0, ep: 0, representative: true, loaded: true },
    ],
    hotOps: [
      { name: 'gamma_op', shapes: '[2048]', count: 64, durTotal: '444us', durUs: 444 },
      { name: 'SparseFlashAttentionAiCore_SparseFlashAttention', shapes: '[4096]', count: 20, durTotal: '666us', durUs: 666 },
    ],
    commOps: [],
    fileHot: [{ name: 'gamma_op', shapes: '[2048]', count: 64, durTotal: '444us', durUs: 444 }],
    moduleItems: [
      { key: 'DSA', label: 'DSA 注意', dur: '3.0ms', n: 78, pct: 60.0 },
      { key: 'FFN', label: 'FFN 阶段', dur: '1.5ms', n: 78, pct: 30.0 },
    ],
    phase: { nPrefill: 2, nDecode: 1, prefill: { mean: '1.0ms' }, decode: { mean: '0.5ms' }, mixedPrefillMayIncludeDecode: false },
  },
};

const CHUNK_MODS = {
  dsA: {
    1: [{ key: 'Dense', label: 'Dense 层', dur: '0.7ms', n: 20, pct: 70 }],
    2: [{ key: 'MoE', label: 'MoE 阶段', dur: '1.8ms', n: 22, pct: 60 }],
    3: [{ key: 'MoE', label: 'MoE 阶段', dur: '2.7ms', n: 19, pct: 55 }],
  },
  dsB: { 1: [{ key: 'Dense', label: 'Dense 层', dur: '0.5ms', n: 16, pct: 80 }], 2: [{ key: 'Dense', label: 'Dense 层', dur: '0.5ms', n: 16, pct: 75 }] },
  dsNew: { 1: [{ key: 'DSA', label: 'DSA 注意', dur: '1.1ms', n: 26, pct: 55 }], 2: [{ key: 'FFN', label: 'FFN 阶段', dur: '0.8ms', n: 26, pct: 60 }], 3: [{ key: 'DSA', label: 'DSA 注意', dur: '1.1ms', n: 26, pct: 58 }] },
};

export function makeQueryApi(datasetId) {
  const ds = DATASETS[datasetId] || DATASETS.dsA;
  const calls = [];
  const ctx = (card) => (card ? { card, cardKey: card } : {});
  const api = {
    calls,
    datasetId,
    get_overview(args) {
      calls.push({ t: Date.now(), name: 'get_overview', args });
      const ranges = [];
      for (let i = 0; i < 12; i++) ranges.push({ k: i + 1, start: i * 4000, end: i * 4000 + 3900 });
      return {
        name: '合成·' + ds.model,
        form: ds.form,
        confidence: ds.confidence,
        model: ds.model,
        layers: ds.layers,
        stages: ds.stages,
        chunks: ds.chunks,
        ranges,
        warnings: [],
        phases: ds.phase,
        cards: ds.cards.map((c) => ({ ...c })),
        defaultCard: { key: ds.cards[0].key, label: ds.cards[0].label },
        currentScope: 'whole',
        selection: null,
      };
    },
    get_phase_timings(args) {
      calls.push({ t: Date.now(), name: 'get_phase_timings', args });
      return { nPrefill: ds.phase.nPrefill, nDecode: ds.phase.nDecode, ...ds.phase };
    },
    get_module_breakdown(args) {
      calls.push({ t: Date.now(), name: 'get_module_breakdown', args });
      const k = args && args.chunkK;
      const items = k ? (CHUNK_MODS[datasetId] && CHUNK_MODS[datasetId][k]) || ds.moduleItems : ds.moduleItems;
      const total = items.reduce((n, x) => n + x.n, 0);
      return {
        totalUs: total * 100,
        total: (total * 0.1).toFixed(1) + 'ms',
        items: items.map((x) => ({ ...x, us: Number(x.dur.replace('ms', '')) * 1000, pct: x.pct })),
        scope: k ? 'chunk ' + k : 'whole',
        chunkK: k || undefined,
        chunkCount: ds.chunks,
        ...ctx(args && args.card),
      };
    },
    get_hot_ops(args) {
      calls.push({ t: Date.now(), name: 'get_hot_ops', args });
      const topN = Math.min(50, Math.max(1, (args && args.topN) || 20));
      const scope = (args && args.scope) || 'current';
      const src = scope === 'file' || scope === 'all' || scope === 'whole' ? ds.fileHot : ds.hotOps;
      return {
        nGroups: src.length,
        nRows: src.length,
        totalDur: src.reduce((n, x) => n + x.durUs, 0) + 'us',
        ops: src.slice(0, topN).map((o) => ({ name: o.name, shapes: o.shapes, count: o.count, durTotal: o.durTotal, durUs: o.durUs })),
        scope,
        ...ctx(args && args.card),
      };
    },
    search_ops(args) {
      calls.push({ t: Date.now(), name: 'search_ops', args });
      const q = String((args && (args.q || args.name)) || '');
      const topN = Math.min(50, Math.max(1, (args && args.topN) || 20));
      const hits = ds.hotOps.concat(ds.fileHot).concat(ds.extraOps || []).filter((o) => o.name.toLowerCase().includes(q.toLowerCase()));
      const seen = new Set();
      const uniq = hits.filter((o) => (seen.has(o.name) ? false : (seen.add(o.name), true)));
      return {
        q,
        nGroups: uniq.length,
        totalDur: uniq.reduce((n, x) => n + x.durUs, 0) + 'us',
        ops: uniq.slice(0, topN).map((o) => ({ name: o.name, shapes: o.shapes, count: o.count, durTotal: o.durTotal, durUs: o.durUs })),
        scope: (args && args.scope) || 'current',
        ...ctx(args && args.card),
      };
    },
    compare_chunks(args) {
      calls.push({ t: Date.now(), name: 'compare_chunks', args });
      const a = (args && args.a) || 1;
      const b = (args && args.b) || 2;
      const itemsA = (CHUNK_MODS[datasetId] && CHUNK_MODS[datasetId][a]) || ds.moduleItems;
      const itemsB = (CHUNK_MODS[datasetId] && CHUNK_MODS[datasetId][b]) || ds.moduleItems;
      const delta = itemsA.map((x, i) => ({
        key: x.key, label: x.label,
        aUs: Number(x.dur.replace('ms', '')) * 1000,
        bUs: Number((itemsB[i] || x).dur.replace('ms', '')) * 1000,
        diffUs: Math.round((Number((itemsB[i] || x).dur.replace('ms', '')) - Number(x.dur.replace('ms', ''))) * 1000),
        a: x.dur, b: (itemsB[i] || x).dur,
        diff: ((Number((itemsB[i] || x).dur.replace('ms', '')) - Number(x.dur.replace('ms', ''))) * 1000).toFixed(0) + 'us',
        sign: Number((itemsB[i] || x).dur.replace('ms', '')) >= Number(x.dur.replace('ms', '')) ? 1 : -1,
        nA: x.n, nB: (itemsB[i] || x).n,
      }));
      return { a, b, aTotal: '3.0ms', bTotal: '3.2ms', delta, ...ctx(args && args.card) };
    },
    list_cards(args) {
      calls.push({ t: Date.now(), name: 'list_cards', args });
      return { defaultCard: { key: ds.cards[0].key, label: ds.cards[0].label }, cards: ds.cards.map((c) => ({ ...c })) };
    },
    get_comm(args) {
      calls.push({ t: Date.now(), name: 'get_comm', args });
      const topN = Math.min(50, Math.max(1, (args && args.topN) || 20));
      return {
        nGroups: ds.commOps.length,
        totalDur: ds.commOps.reduce((n, x) => n + x.durUs, 0) + 'us',
        ops: ds.commOps.slice(0, topN).map((o) => ({ name: o.name, shapes: o.shapes, count: o.count, durTotal: o.durTotal, durUs: o.durUs })),
        scope: '通信',
        ...ctx(args && args.card),
      };
    },
    compare_cards(args) {
      calls.push({ t: Date.now(), name: 'compare_cards', args });
      const cards = ds.cards.slice(0, 8);
      return {
        n: cards.length,
        cards: cards.map((c, i) => ({
          card: c.key, cardKey: c.key, pp: c.pp, tp: c.tp, ep: c.ep, representative: c.representative,
          totalUs: 1000000 + i * 5000,
          nRows: 100,
          commUs: 10000 + i * 300,
          commCount: 4,
          commDur: (10 + i * 0.3).toFixed(1) + 'ms',
          totalDur: (1000 + i * 5).toFixed(0) + 'ms',
          top: ds.hotOps.slice(0, 5).map((o) => ({ name: o.name, shapes: o.shapes, count: o.count, durTotal: o.durTotal, durUs: o.durUs })),
        })),
      };
    },
    compare_card_chunks(args) {
      calls.push({ t: Date.now(), name: 'compare_card_chunks', args });
      const cards = (args && args.cards && args.cards.length) ? args.cards : ds.cards.slice(0, 8).map((c) => c.key);
      const ranks = cards.map((c, i) => ({
        card: c, cardKey: c, pp: 0, tp: i, ep: 0,
        slowN: i === 1 ? 12 : 1, fastN: i === 1 ? 0 : 6, slowPrefillN: i === 1 ? 8 : 0, slowDecodeN: i === 1 ? 4 : 0,
        dragUs: i === 1 ? 42000 : 100, hostGapN: i === 1 ? 9 : 0, computeN: 2, waitN: i === 1 ? 1 : 0,
        comparedN: 24, dragDur: i === 1 ? '42.0ms' : '0.1ms', appeared: i === 1,
      }));
      return {
        metric: 'passDur', closeRatio: 0.02, nCards: cards.length, nCompared: cards.length,
        nImbalanced: 1, nBalanced: cards.length - 1, nSkipped: 0, nTie: 0,
        nHostGap: 1, nComputeKind: 2, nWaitKind: 1, nCommKind: 0, cause: 'hostGap', rotating: false,
        appeared: cards,
        worstDrag: { card: cards[1], cardKey: cards[1], slowN: 12, dragUs: 42000, dragDur: '42.0ms', hostGapN: 9 },
        ranks,
        worst: [{ k: 2, phase: 'prefill', slow: cards[1], fast: cards[0], gapUs: 42000, gapDur: '42.0ms', kind: 'hostGap', dIdleUs: 38000, dComputeUs: 3000, dWaitUs: 1000 }],
        chunks: [{ k: 2, phase: 'prefill', slow: cards[1], fast: cards[0], gapUs: 42000, gapDur: '42.0ms', kind: 'hostGap', dIdleUs: 38000, dComputeUs: 3000, dWaitUs: 1000 }],
        chunksOmitted: 0,
        errors: [],
      };
    },
    get_op_instances(args) {
      calls.push({ t: Date.now(), name: 'get_op_instances', args });
      const q = String((args && args.q) || '');
      const cards = (args && args.cards && args.cards.length) ? args.cards : ds.cards.slice(0, 8).map((c) => c.key);
      const limit = Math.min(30, Math.max(1, (args && args.limit) || 30));
      const longShape = '[2048,7168,1,128]' + Array.from({ length: 10 }, (_, j) => '[s' + j + ':' + (j * 7) + ']').join('');
      return {
        q,
        cards: cards.slice(0, 8).map((c, ci) => ({
          card: c, cardKey: c, pp: 0, tp: ci, ep: 0, minStart: 1000 + ci * 500,
          n: limit,
          instances: Array.from({ length: limit }, (_, i) => ({
            index: i + 1,
            name: q || 'op_generic_' + i,
            shape: longShape + '#' + i,
            startUs: 1000 + ci * 500 + i * 40,
            durUs: 100 + i * 7 + ci * 3,
          })),
        })),
      };
    },
    align_op(args) {
      calls.push({ t: Date.now(), name: 'align_op', args });
      const q = String((args && args.q) || '');
      const cards = (args && args.cards && args.cards.length) ? args.cards : ds.cards.slice(0, 8).map((c) => c.key);
      return {
        q, by: 'index',
        clocks: cards.map((c, ci) => ({ card: c, cardKey: c, pp: 0, minStart: 1000 + ci * 500 })),
        names: [{
          name: q,
          nGroups: 30,
          counts: cards.map((c) => ({ card: c, cardKey: c, n: 30 })),
          groups: Array.from({ length: 30 }, (_, g) => ({
            index: g + 1, n: cards.length,
            cards: cards.map((c, ci) => ({ card: c, cardKey: c, pp: 0, tp: ci, ep: 0, shape: '[' + g + ',' + ci + ']', startUs: 1000 + ci * 500 + g * 40, durUs: 100 + g + ci })),
          })),
          unmatchedN: 0,
          unmatched: [],
        }],
      };
    },
    async ensureRank(spec) {
      calls.push({ t: Date.now(), name: 'ensureRank', args: { spec } });
      const hit = ds.cards.find((c) => c.key === spec || c.label === spec || c.dir === spec);
      if (!hit) return { error: '请指定卡。' };
      return { key: hit.key, label: hit.label, loaded: true };
    },
  };
  return api;
}

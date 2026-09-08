import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { MODEL_INDEX, QUANT_OWNER, kvCacheModelIdOf, type Vendor } from '@imv/model-index';
import { CACHE_PRECISIONS, calculateKvCache, getKvCacheModelInfo, type CachePrecision } from '@imv/kv-cache-model';
import { fetchModelWeightData, getCachedModelWeightData, type ModelWeightData, type WeightLoadProgress } from '@imv/modelscope';
import { calculateWeightFromTensors, type TensorModule } from '@imv/weight-calc';
import {
  DEFAULT_INPUTS, computeOccupancy, formatGiB, formatMiB, bytesToGiB, safe, epSizeOf,
  type OccupancyInputs,
} from './occupancy';

const GIB = 1024 ** 3;
const MIB = 1024 ** 2;
const MODULE_LABEL: Record<TensorModule, string> = {
  routed_expert: '路由专家',
  shared_expert: '共享专家',
  dense_mlp: 'Dense MLP',
  attention: 'Attention',
  embedding: 'Embedding',
  lm_head: 'LM Head',
  router: 'Router',
  norm: 'Norm',
  vision: '视觉塔',
  other: '其他',
};

const MODEL_MAP: Record<string, string> = {
  'DeepSeek-V4-Flash': 'DeepSeek-V4-Flash',
  'DeepSeek-V4-Pro': 'DeepSeek-V4-Pro',
};

type ProfilingHint = {
  modelId?: string;
  layers?: number;
  form?: string;
  dp?: number;
  tp?: number;
  pp?: number;
  ep?: number;
  source?: string;
};

function qs() {
  try { return new URLSearchParams(window.location.search); }
  catch { return new URLSearchParams(); }
}

function modelWeightOptions(vendor: Vendor, modelName: string) {
  const model = vendor.models.find((m) => m.name === modelName);
  if (!model) return [];
  const out: { owner: string; name: string; kind: 'raw' | 'quantized'; rawName: string }[] = [
    { owner: vendor.owner, name: model.name, kind: 'raw', rawName: model.name },
  ];
  for (const q of model.quantized) {
    out.push({ owner: QUANT_OWNER, name: q, kind: 'quantized', rawName: model.name });
  }
  return out;
}

function formatCompact(bytes: number) {
  return bytes >= GIB ? formatGiB(bytes) : `${(bytes / MIB).toLocaleString('zh-CN', { maximumFractionDigits: 1 })} MiB`;
}

type LoadView = {
  pct: number;
  indeterminate: boolean;
  title: string;
  detail: string;
  steps: { key: string; label: string; state: 'done' | 'on' | 'wait' }[];
};

function describeLoad(progress: WeightLoadProgress | null): LoadView {
  const phase = progress?.phase;
  const shardDone = progress?.phase === 'shards' ? progress.done : 0;
  const shardTotal = progress?.phase === 'shards' ? progress.total : 0;
  const shardPct = shardTotal > 0 ? shardDone / shardTotal : 0;
  const steps: LoadView['steps'] = [
    { key: 'config', label: '读取 config.json', state: !phase || phase === 'config' ? 'on' : 'done' },
    { key: 'index', label: '定位 safetensors 分片', state: phase === 'index' ? 'on' : (!phase || phase === 'config' ? 'wait' : 'done') },
    { key: 'shards', label: '拉取各分片 header', state: phase === 'shards' ? 'on' : (phase === 'config' || phase === 'index' || !phase ? 'wait' : 'done') },
    { key: 'sum', label: '汇总单卡显存', state: 'wait' },
  ];
  if (!phase || phase === 'config') {
    return { pct: 8, indeterminate: true, title: '正在读取模型配置', detail: '从 ModelScope 拉取 config.json（只读 header，不下载完整权重）', steps };
  }
  if (phase === 'index') {
    return { pct: 18, indeterminate: true, title: '正在定位权重分片', detail: '解析 index.json，列出需要读取的 safetensors header', steps };
  }
  return {
    pct: Math.min(95, 22 + Math.round(shardPct * 73)),
    indeterminate: shardTotal === 0,
    title: '正在拉取权重 header',
    detail: shardTotal > 0 ? `分片 ${shardDone} / ${shardTotal}` : '准备分片列表…',
    steps,
  };
}

export default function App() {
  const embed = qs().get('embed') === '1';
  const [inputs, setInputs] = useState<OccupancyInputs>({ ...DEFAULT_INPUTS });
  const [dark, setDark] = useState(() => qs().get('theme') === 'dark');
  const [vendorBrand, setVendorBrand] = useState('');
  const [modelName, setModelName] = useState('');
  const [weightKey, setWeightKey] = useState('');
  const [modelData, setModelData] = useState<ModelWeightData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [progress, setProgress] = useState<WeightLoadProgress | null>(null);
  const [hint, setHint] = useState<ProfilingHint | null>(null);
  const latest = useRef<Record<string, unknown>>({});

  const applyTheme = useCallback((theme: string) => {
    const isDark = theme === 'dark';
    setDark(isDark);
    document.documentElement.classList.toggle('dark', isDark);
    document.documentElement.classList.toggle('pae-theme-dark', isDark);
    document.documentElement.classList.toggle('pae-theme-light', !isDark);
  }, []);

  useEffect(() => { applyTheme(dark ? 'dark' : 'light'); }, [dark, applyTheme]);

  const vendor = useMemo(
    () => (vendorBrand ? MODEL_INDEX.find((v) => v.brand === vendorBrand) : undefined),
    [vendorBrand],
  );
  const weightList = useMemo(
    () => (vendor && modelName ? modelWeightOptions(vendor, modelName) : []),
    [vendor, modelName],
  );
  const weight = weightList.find((w) => `${w.owner}/${w.name}` === weightKey);

  const applyInit = useCallback((msg: ProfilingHint) => {
    setHint(msg);
    const mapped = msg.modelId ? MODEL_MAP[msg.modelId] : undefined;
    if (mapped) {
      const v = MODEL_INDEX.find((x) => x.models.some((m) => m.name === mapped));
      if (v) {
        setVendorBrand(v.brand);
        setModelName(mapped);
        setWeightKey(`${v.owner}/${mapped}`);
      }
    }
    setInputs((cur) => ({
      ...cur,
      dpSize: msg.dp && msg.dp > 0 ? msg.dp : cur.dpSize,
      tpSize: msg.tp && msg.tp > 0 ? msg.tp : cur.tpSize,
    }));
  }, []);

  useEffect(() => {
    function onMsg(e: MessageEvent) {
      if (e.origin !== window.location.origin) return;
      const d = e.data;
      if (!d || typeof d !== 'object') return;
      if (d.type === 'pae-theme' && d.theme) applyTheme(d.theme);
      if (d.type === 'pae-memory-init') applyInit(d);
    }
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [applyInit, applyTheme]);

  useEffect(() => {
    if (!weight) {
      setModelData(null);
      setLoading(false);
      setError(undefined);
      setProgress(null);
      return;
    }
    let cancelled = false;
    const cached = getCachedModelWeightData(weight.owner, weight.name);
    if (cached) {
      setModelData(cached);
      setLoading(false);
      setError(undefined);
      setProgress(null);
      return;
    }
    setModelData(null);
    setLoading(true);
    setError(undefined);
    setProgress({ phase: 'config', done: 0, total: 1 });
    fetchModelWeightData(weight.owner, weight.name, 'master', (p) => {
      if (!cancelled) setProgress(p);
    }).then((data) => {
      if (!cancelled) { setModelData(data); setLoading(false); setProgress(null); }
    }).catch((e) => {
      if (!cancelled) {
        setError((e && e.message) || String(e));
        setLoading(false);
        setProgress(null);
      }
    });
    return () => { cancelled = true; };
  }, [weightKey, weight]);

  const struct = modelData?.struct;
  const tp = Math.max(1, Math.floor(safe(inputs.tpSize, 1)));
  const attentionTp = Math.max(1, Math.floor(safe(inputs.attentionTpSize ?? tp, 1)));
  const weightResult = useMemo(() => {
    if (!modelData) return null;
    return calculateWeightFromTensors(modelData.tensors, {
      tp,
      ep: epSizeOf(inputs.tpSize, inputs.dpSize),
      attentionTp,
      oprojTp: Math.max(1, Math.floor(safe(inputs.oprojTpSize ?? tp, 1))),
      embeddingTp: Math.max(1, Math.floor(safe(inputs.embeddingTpSize ?? tp, 1))),
      lmHeadTp: Math.max(1, Math.floor(safe(inputs.lmHeadTpSize ?? tp, 1))),
      sharedExpertTp: Math.max(1, Math.floor(safe(inputs.sharedExpertTpSize, 1))),
    });
  }, [modelData, inputs, tp, attentionTp]);

  const kvCacheModelId = weight ? kvCacheModelIdOf(weight.rawName) : undefined;
  let kvCacheInfo: ReturnType<typeof getKvCacheModelInfo>;
  let kvCacheBreakdown: ReturnType<typeof calculateKvCache> = null;
  try {
    kvCacheInfo = kvCacheModelId ? getKvCacheModelInfo(kvCacheModelId) : undefined;
    kvCacheBreakdown = kvCacheModelId ? calculateKvCache({
      modelId: kvCacheModelId,
      tokens: safe(inputs.kvCacheTokens, DEFAULT_INPUTS.kvCacheTokens),
      sequences: safe(inputs.kvCacheSequences, DEFAULT_INPUTS.kvCacheSequences),
      kvPrecision: (inputs.kvPrecision || DEFAULT_INPUTS.kvPrecision) as CachePrecision,
      indexPrecision: (inputs.indexCachePrecision || DEFAULT_INPUTS.indexCachePrecision) as CachePrecision,
      mtpLayers: Math.floor(safe(inputs.mtpLayers)),
      tpSize: attentionTp,
    }) ?? null : null;
  } catch {
    kvCacheInfo = undefined;
    kvCacheBreakdown = null;
  }

  const result = useMemo(() => computeOccupancy({
    inputs,
    struct: struct || null,
    weightResult,
    kvCacheBreakdown,
    weightReady: !!(weightKey && struct),
  }), [inputs, struct, weightResult, kvCacheBreakdown, weightKey]);

  const snapshot = useCallback((override?: Partial<OccupancyInputs>) => {
    const next = { ...inputs, ...(override || {}) };
    const wRes = modelData ? calculateWeightFromTensors(modelData.tensors, {
      tp: Math.max(1, Math.floor(safe(next.tpSize, 1))),
      ep: epSizeOf(next.tpSize, next.dpSize),
      attentionTp: Math.max(1, Math.floor(safe(next.attentionTpSize ?? next.tpSize, 1))),
      oprojTp: Math.max(1, Math.floor(safe(next.oprojTpSize ?? next.tpSize, 1))),
      embeddingTp: Math.max(1, Math.floor(safe(next.embeddingTpSize ?? next.tpSize, 1))),
      lmHeadTp: Math.max(1, Math.floor(safe(next.lmHeadTpSize ?? next.tpSize, 1))),
      sharedExpertTp: Math.max(1, Math.floor(safe(next.sharedExpertTpSize, 1))),
    }) : null;
    const kvId = weight ? kvCacheModelIdOf(weight.rawName) : undefined;
    let kvB = null;
    try {
      kvB = kvId ? calculateKvCache({
        modelId: kvId,
        tokens: safe(next.kvCacheTokens, DEFAULT_INPUTS.kvCacheTokens),
        sequences: safe(next.kvCacheSequences, DEFAULT_INPUTS.kvCacheSequences),
        kvPrecision: (next.kvPrecision || DEFAULT_INPUTS.kvPrecision) as CachePrecision,
        indexPrecision: (next.indexCachePrecision || DEFAULT_INPUTS.indexCachePrecision) as CachePrecision,
        mtpLayers: Math.floor(safe(next.mtpLayers)),
        tpSize: Math.max(1, Math.floor(safe(next.attentionTpSize ?? next.tpSize, 1))),
      }) : null;
    } catch {
      kvB = null;
    }
    const occ = computeOccupancy({
      inputs: next,
      struct: modelData?.struct || null,
      weightResult: wRes,
      kvCacheBreakdown: kvB,
      weightReady: !!(weight && modelData?.struct),
    });
    if (!weight) return { error: '尚未选择权重。可在显存页手选，或先导入已识别的 Profiling。', phase: 'no-weight' };
    if (error) return { error: 'ModelScope 拉取失败：' + error, phase: 'fetch' };
    if (loading || !modelData) return { error: '权重清单尚未加载完成', phase: 'loading' };
    return {
      ok: true,
      assumptions: {
        weight: `${weight.owner}/${weight.name}`,
        kvTokens: next.kvCacheTokens,
        kvSequences: next.kvCacheSequences,
        kvPrecision: next.kvPrecision,
        indexPrecision: next.indexCachePrecision,
        maxBatchedTokens: next.maxBatchedTokens,
        dp: next.dpSize,
        tp: next.tpSize,
        epFormula: 'TP × DP',
        graphCount: next.graphCount,
        cannGB: next.cannGB,
        deviceOSGiB: 4.25,
      },
      profiling: hint,
      gib: {
        weight: bytesToGiB(occ.weight),
        kvCache: bytesToGiB(occ.kvCache),
        activation: bytesToGiB(occ.activation),
        hccl: bytesToGiB(occ.hccl),
        aclGraph: bytesToGiB(occ.graph),
        cann: bytesToGiB(occ.cann),
        deviceOS: bytesToGiB(occ.deviceOS),
        total: bytesToGiB(occ.total),
      },
    };
  }, [inputs, modelData, weight, error, loading, hint]);

  useEffect(() => {
    latest.current = {
      vendorBrand, modelName, weightKey, loading, error,
      hasWeight: !!modelData, hint, inputs, result,
    };
    const w = window as Window & { PA?: { memory?: unknown } };
    w.PA = w.PA || {};
    w.PA.memory = {
      get_context() {
        return {
          vendor: vendorBrand || null,
          model: modelName || null,
          weight: weightKey || null,
          loading,
          error: error || null,
          hasWeight: !!modelData,
          profiling: hint,
          inputs,
        };
      },
      estimate(args?: Partial<OccupancyInputs>) {
        return snapshot(args);
      },
    };
  }, [vendorBrand, modelName, weightKey, loading, error, modelData, hint, inputs, result, snapshot]);

  const update = (key: keyof OccupancyInputs, value: string) => {
    setInputs((c) => ({ ...c, [key]: Number(value) }));
  };
  const updateOptional = (key: keyof OccupancyInputs, value: string) => {
    setInputs((c) => ({ ...c, [key]: value === '' ? null : Number(value) }));
  };
  const reset = () => {
    setVendorBrand(''); setModelName(''); setWeightKey('');
    setInputs({ ...DEFAULT_INPUTS }); setHint(null);
  };

  const ready = !!(weightResult && struct);
  const pending = !!weight && !error && (loading || !ready);
  const loadView = pending ? describeLoad(progress) : null;

  const categories = [
    ...(weightResult ? [{ label: '权重占用', value: result.weight, color: 'var(--rose)' }] : []),
    ...(kvCacheModelId ? [{ label: 'KV + Index Cache', value: result.kvCache, color: 'var(--cyan)' }] : []),
    { label: '激活占用', value: result.activation, color: 'var(--coral)' },
    { label: 'HCCL buffer', value: result.hccl, color: 'var(--blue)' },
    { label: 'ACLGraph', value: result.graph, color: 'var(--violet)' },
    { label: 'CANN + PTA + 算子', value: result.cann, color: 'var(--green)' },
    { label: 'Device OS', value: result.deviceOS, color: 'var(--amber)' },
  ];

  return (
    <main className={'app' + (dark ? ' dark' : '') + (embed ? ' embed' : '')}>
      <header className="topbar">
        <div>
          <h1>显存计算</h1>
          <p>同源 Memory Planner · 权重从 ModelScope 拉 header，不上传 Profiling</p>
        </div>
        {!embed && (
          <button type="button" className="ghost" onClick={() => applyTheme(dark ? 'light' : 'dark')}>
            {dark ? '浅色' : '深色'}
          </button>
        )}
      </header>

      {hint && (
        <div className="banner">
          已从 Profiling{hint.source ? `（${hint.source}）` : ''} 联动
          {hint.modelId ? ` · 模型 ${hint.modelId}` : ' · 未识别模型，请手选权重'}
          {hint.layers != null ? ` · ${hint.layers} 层` : ''}
          {hint.form ? ` · ${hint.form}` : ''}
          {hint.dp != null ? ` · DP ${hint.dp}` : ''}
          {hint.tp != null ? ` · TP ${hint.tp}` : ''}
          {hint.pp != null ? ` · PP ${hint.pp}（仅提示）` : ''}
          {hint.ep != null ? ` · EP ${hint.ep}（仅提示，计算仍用 TP×DP=${result.epSize}）` : ''}
        </div>
      )}

      <div className="workspace">
        <aside className="panel">
          <div className="row-head">
            <h2>模型与负载</h2>
            <button type="button" className="ghost" onClick={reset}>重置</button>
          </div>
          <label className="field">厂商
            <select value={vendorBrand} onChange={(e) => { setVendorBrand(e.target.value); setModelName(''); setWeightKey(''); }}>
              <option value="">请选择厂商</option>
              {MODEL_INDEX.map((v) => <option key={v.brand} value={v.brand}>{v.brand}（{v.owner}）</option>)}
            </select>
          </label>
          <label className="field">模型
            <select value={modelName} disabled={!vendor} onChange={(e) => { setModelName(e.target.value); setWeightKey(''); }}>
              <option value="">请选择模型</option>
              {(vendor?.models || []).map((m) => <option key={m.name} value={m.name}>{m.name}</option>)}
            </select>
          </label>
          <label className="field">权重
            <select value={weightKey} disabled={!vendor || !modelName} onChange={(e) => setWeightKey(e.target.value)}>
              <option value="">请选择权重</option>
              {weightList.map((w) => <option key={`${w.owner}/${w.name}`} value={`${w.owner}/${w.name}`}>{w.owner}/{w.name}</option>)}
            </select>
          </label>
          <p className="note">权重数据实时从 ModelScope 拉取 header，不下载完整权重。</p>
          {loadView && <LoadBar view={loadView} compact />}
          {error && <p className="err">加载失败：{error}</p>}

          <h3>负载 / 并行 / 运行时</h3>
          <div className="grid">
            <Num label="Max batched tokens" value={inputs.maxBatchedTokens} onChange={(v) => update('maxBatchedTokens', v)} />
            <Num label="DP size" value={inputs.dpSize} onChange={(v) => update('dpSize', v)} />
            <Num label="TP size" value={inputs.tpSize} onChange={(v) => update('tpSize', v)} />
            <Num label="Shared Expert TP" value={inputs.sharedExpertTpSize} onChange={(v) => update('sharedExpertTpSize', v)} />
            <Num label="Max BS" value={inputs.maxBS} onChange={(v) => update('maxBS', v)} />
            <Num label="ACLGraph 个数" value={inputs.graphCount} onChange={(v) => update('graphCount', v)} />
            <Num label="CANN+PTA+算子 GiB" value={inputs.cannGB} step="0.1" onChange={(v) => update('cannGB', v)} />
          </div>
          {kvCacheModelId && struct && (
            <>
              <h3>KV Cache</h3>
              <div className="grid">
                <Num label="Tokens / sequence" value={inputs.kvCacheTokens} onChange={(v) => update('kvCacheTokens', v)} />
                <Num label="Concurrent sequences" value={inputs.kvCacheSequences} onChange={(v) => update('kvCacheSequences', v)} />
                <label className="field">KV precision
                  <select value={inputs.kvPrecision} onChange={(e) => setInputs((c) => ({ ...c, kvPrecision: e.target.value }))}>
                    {Object.entries(CACHE_PRECISIONS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                  </select>
                </label>
                <label className="field">Index precision
                  <select value={inputs.indexCachePrecision} onChange={(e) => setInputs((c) => ({ ...c, indexCachePrecision: e.target.value }))}>
                    {Object.entries(CACHE_PRECISIONS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                  </select>
                </label>
                <Num label="MTP layers" value={inputs.mtpLayers} onChange={(v) => update('mtpLayers', v)} />
              </div>
            </>
          )}
          <details>
            <summary>高级切分（默认跟随 TP）</summary>
            <div className="grid">
              <Num label="QK / Indexer TP" value={attentionTp} onChange={(v) => updateOptional('attentionTpSize', v)} />
              <Num label="O-proj TP" value={Math.max(1, Math.floor(safe(inputs.oprojTpSize ?? inputs.tpSize, 1)))} onChange={(v) => updateOptional('oprojTpSize', v)} />
              <Num label="Embedding TP" value={Math.max(1, Math.floor(safe(inputs.embeddingTpSize ?? inputs.tpSize, 1)))} onChange={(v) => updateOptional('embeddingTpSize', v)} />
              <Num label="LM Head TP" value={Math.max(1, Math.floor(safe(inputs.lmHeadTpSize ?? inputs.tpSize, 1)))} onChange={(v) => updateOptional('lmHeadTpSize', v)} />
            </div>
          </details>
        </aside>

        <section className="panel results">
          <div className={'hero' + (pending ? ' is-pending' : '') + (error ? ' is-err' : '')}>
            <span className="eyebrow">单卡预估</span>
            {pending && loadView ? (
              <>
                <div className="total pending-num">— <small>GiB</small></div>
                <p>数字尚未就绪：正在从 ModelScope 拉权重 header，不是计算结果为 0。</p>
                <LoadBar view={loadView} />
              </>
            ) : error ? (
              <>
                <div className="total pending-num">— <small>GiB</small></div>
                <p className="err">权重加载失败，未计算显存。{error}</p>
              </>
            ) : (
              <>
                <div className="total">{formatGiB(result.total).replace(' GiB', '')} <small>GiB</small></div>
                <p>{ready ? '含权重 / KV / 激活 / HCCL / 运行时' : '请选择厂商与权重，或先导入 Profiling'}</p>
              </>
            )}
          </div>
          {!pending && !error && struct && (
            <div className="facts">
              <span>Hidden {struct.hiddenSize}</span>
              <span>层 {struct.numLayers}</span>
              <span>专家 {struct.expertCount}</span>
              <span>TopK {struct.topK}</span>
              <span>EP {result.epSize}（TP×DP）</span>
            </div>
          )}
          {ready && <>
          <div className="metrics">
            {categories.map((c) => (
              <article key={c.label}>
                <div><i style={{ background: c.color }} />{c.label}</div>
                <strong>{formatGiB(c.value)}</strong>
                <span>{result.total ? `${((c.value / result.total) * 100).toFixed(1)}%` : '0%'}</span>
              </article>
            ))}
          </div>

          <article className="memory-map">
            <div className="map-head">
              <div>
                <span className="eyebrow">MEMORY MAP</span>
                <h2>显存构成</h2>
              </div>
              <span className="unit-pill">GiB</span>
            </div>
            <div className="stack" aria-label="显存构成比例图">
              {categories.map((c) => (
                <div
                  key={c.label}
                  title={`${c.label}: ${formatGiB(c.value)}`}
                  style={{ width: `${result.total ? (c.value / result.total) * 100 : 0}%`, background: c.color }}
                />
              ))}
            </div>
            <div className="legend">
              {categories.map((c) => (
                <span key={c.label}><i style={{ background: c.color }} />{c.label}</span>
              ))}
            </div>

            <div className="detail-sections">
              {weightResult && (
                <DetailSection title="权重占用" value={result.weight} tone="rose">
                  <div className="sub-detail weight-summary">
                    <span>全量模型 {formatGiB(result.fullWeight)}</span>
                    <span>当前单卡 {formatGiB(result.weight)}</span>
                    <span>{weight?.kind === 'quantized' ? `Eco-Tech 量化 · ${weight.name}` : `原始权重 · ${weight?.name}`}</span>
                  </div>
                  {Object.entries(weightResult.breakdown).filter(([, b]) => b.tensors > 0).map(([mod, b]) => (
                    <DetailRow
                      key={mod}
                      label={`${MODULE_LABEL[mod as TensorModule]}（${b.tensors} 张量）`}
                      value={b.perDevice}
                      formula={`全量 ${formatCompact(b.full)}，逐张量 dtype × shape 求和`}
                    />
                  ))}
                </DetailSection>
              )}

              {kvCacheInfo && kvCacheBreakdown && (
                <DetailSection title="KV + Index Cache" value={result.kvCache} tone="cyan">
                  <DetailRow
                    label={`K/V Cache（${CACHE_PRECISIONS[(inputs.kvPrecision || DEFAULT_INPUTS.kvPrecision) as CachePrecision].label}）`}
                    value={kvCacheBreakdown.kvCache}
                    formula={`${inputs.kvCacheTokens} × ${inputs.kvCacheSequences} × ${kvCacheInfo.layers} + MTP ${inputs.mtpLayers} × ${kvCacheBreakdown.kvCopies} × (${kvCacheInfo.kvHeads} ÷ TP ${attentionTp}) × ${kvCacheInfo.headDim} × ${kvCacheBreakdown.kvBytesPerElement} B`}
                  />
                  <DetailRow
                    label={`Index Cache（${CACHE_PRECISIONS[(inputs.indexCachePrecision || DEFAULT_INPUTS.indexCachePrecision) as CachePrecision].label}）`}
                    value={kvCacheBreakdown.indexCache}
                    formula={`${inputs.kvCacheTokens} × ${inputs.kvCacheSequences} × ${kvCacheInfo.sparseLayers} × ${kvCacheInfo.indexHeadDim} × ${kvCacheBreakdown.indexBytesPerElement} B`}
                  />
                </DetailSection>
              )}

              <DetailSection title="激活占用" value={result.activation} tone="coral">
                <DetailRow
                  label="Hidden states + residual"
                  value={result.hiddenResidual}
                  formula={`2 × 2 B × ${inputs.maxBatchedTokens} × ${struct?.hiddenSize ?? 0}`}
                />
                <DetailRow
                  label="4 份 MoE 激活 buffer"
                  value={result.moeBuffers}
                  formula={`4 × 2 B × ${inputs.dpSize} × ${inputs.maxBatchedTokens} × ${struct?.topK ?? 0} ÷ ${result.epSize} × ${struct?.hiddenSize ?? 0}`}
                />
              </DetailSection>

              <DetailSection title="HCCL buffer" value={result.hccl} tone="blue">
                <DetailRow
                  label="DP buffer"
                  value={result.hcclDP}
                  formula={`max(ceil((${inputs.dpSize} + 1) × 4 ÷ 1024²), 50) × 2 MB`}
                />
                <DetailRow label="TP buffer" value={result.hcclTP} formula="200 MB × 2" />
                <DetailRow label="EP buffer" value={result.hcclEP} formula="200 MB × 2" />
                <DetailRow
                  label={`MC2 buffer（本地专家 ${result.localExperts.toLocaleString('zh-CN', { maximumFractionDigits: 2 })}）`}
                  value={result.hcclMC2}
                  formula="2 × (本地专家 × Max BS × EP × 480Align512 + K × Max BS × Align512)"
                />
                <div className="sub-detail">
                  <span>Dispatch {formatMiB(result.epDispatch)}</span>
                  <span>Combine {formatMiB(result.epCombine)}</span>
                  <span>480Align512 = {result.alignedDispatch.toLocaleString('zh-CN')} B</span>
                  <span>Align512 = {result.alignedCombine.toLocaleString('zh-CN')} B</span>
                </div>
              </DetailSection>

              <DetailSection title="其他运行时" value={result.graph + result.cann + result.deviceOS} tone="violet">
                <DetailRow
                  label={`ACLGraph 占用（${inputs.graphCount} 张）`}
                  value={result.graph}
                  formula={`${inputs.graphCount} ÷ 5 × 0.27 GB`}
                />
                <DetailRow
                  label="CANN + PTA + 算子"
                  value={result.cann}
                  formula={`${inputs.cannGB} GiB 预估值`}
                />
                <DetailRow
                  label="Device OS 固定占用"
                  value={result.deviceOS}
                  formula="4.25 × 1024³ bytes（固定值）"
                />
              </DetailSection>
            </div>
          </article>
          </>}

          {ready && kvCacheInfo && kvCacheBreakdown && (
            <p className="note">KV 公式来自 kv-cache-calculator · {kvCacheModelId}</p>
          )}
          <p className="note">口径：权重 header 逐张量精确；单卡切分为近似。EP 自动等于 TP×DP。Profiling 的 PP/EP 只作提示。</p>
        </section>
      </div>
    </main>
  );
}

function LoadBar({ view, compact = false }: { view: LoadView; compact?: boolean }) {
  return (
    <div className={'load-box' + (compact ? ' compact' : '')}>
      <div className="load-copy">
        <strong>{view.title}</strong>
        <span>{view.detail}</span>
      </div>
      <div
        className={'load-track' + (view.indeterminate ? ' is-indeterminate' : '')}
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={view.indeterminate ? undefined : view.pct}
        aria-label={view.title}
      >
        <div className="load-fill" style={view.indeterminate ? undefined : { width: `${view.pct}%` }} />
      </div>
      {!compact && (
        <ol className="load-steps">
          {view.steps.map((s) => (
            <li key={s.key} className={'step-' + s.state}>{s.label}</li>
          ))}
        </ol>
      )}
    </div>
  );
}

function Num({ label, value, onChange, step = '1' }: { label: string; value: number; onChange: (v: string) => void; step?: string }) {
  return (
    <label className="field">{label}
      <input type="number" min="0" step={step} value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

function DetailSection({ title, value, tone, children }: { title: string; value: number; tone: string; children: ReactNode }) {
  return (
    <section className={`detail-section ${tone}`}>
      <div className="detail-title"><span>{title}</span><strong>{formatGiB(value)}</strong></div>
      {children}
    </section>
  );
}

function DetailRow({ label, value, formula }: { label: string; value: number; formula: string }) {
  return (
    <div className="detail-row">
      <div><span>{label}</span><code>{formula}</code></div>
      <strong>{formatCompact(value)}</strong>
    </div>
  );
}

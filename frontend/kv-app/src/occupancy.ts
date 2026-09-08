/** 与上游 app/page.tsx 同一套激活 / HCCL / 运行时 / 合计公式。 */

export const GB = 1_000_000_000;
export const GIB = 1024 ** 3;
export const MIB = 1024 ** 2;
export const MB = 1_000_000;

export type OccupancyInputs = {
  maxBatchedTokens: number;
  dpSize: number;
  tpSize: number;
  attentionTpSize: number | null;
  oprojTpSize: number | null;
  embeddingTpSize: number | null;
  lmHeadTpSize: number | null;
  sharedExpertTpSize: number;
  mtpLayers: number;
  kvCacheTokens: number;
  kvCacheSequences: number;
  kvPrecision: string;
  indexCachePrecision: string;
  maxBS: number;
  graphCount: number;
  cannGB: number;
};

export const DEFAULT_INPUTS: OccupancyInputs = {
  maxBatchedTokens: 4096,
  dpSize: 8,
  tpSize: 4,
  attentionTpSize: null,
  oprojTpSize: null,
  embeddingTpSize: null,
  lmHeadTpSize: null,
  sharedExpertTpSize: 1,
  mtpLayers: 0,
  kvCacheTokens: 131072,
  kvCacheSequences: 8,
  kvPrecision: 'fp8_int8',
  indexCachePrecision: 'fp8_int8',
  maxBS: 128,
  graphCount: 5,
  cannGB: 1,
};

export function safe(value: number, fallback = 0) {
  return Number.isFinite(value) ? Math.max(0, value) : fallback;
}

export function align(value: number, boundary: number) {
  return Math.ceil(value / boundary) * boundary;
}

export function align480To512(value: number) {
  return Math.ceil(value / 480) * 512;
}

export function epSizeOf(tp: number, dp: number) {
  return Math.max(1, Math.floor(safe(tp, 1)) * Math.floor(safe(dp, 1)));
}

type Struct = { hiddenSize?: number; topK?: number; expertCount?: number } | null;
type WeightResult = { perDeviceWeight?: number; fullWeight?: number; breakdown?: Record<string, unknown> } | null;
type KvBreakdown = { total?: number } | null;

export function computeOccupancy(opts: {
  inputs: OccupancyInputs;
  struct: Struct;
  weightResult: WeightResult;
  kvCacheBreakdown: KvBreakdown;
  weightReady: boolean;
}) {
  const { inputs, struct, weightResult, kvCacheBreakdown, weightReady } = opts;
  const active = weightReady && struct ? 1 : 0;
  const H = struct?.hiddenSize ?? 0;
  const T = safe(inputs.maxBatchedTokens);
  const dp = Math.max(1, safe(inputs.dpSize, 1));
  const ep = epSizeOf(inputs.tpSize, inputs.dpSize);
  const K = struct?.topK ?? 0;
  const expertCount = struct?.expertCount ?? 0;
  const localExperts = expertCount > 0 && ep > 0 ? expertCount / ep : 0;
  const maxBS = safe(inputs.maxBS);

  const hiddenResidual = 2 * 2 * T * H;
  const moeBuffers = K > 0 ? (4 * 2 * dp * T * K / ep) * H : 0;
  const activation = hiddenResidual + moeBuffers;

  const hcclDP = Math.max(Math.ceil(((dp + 1) * 4) / 1024 ** 2), 50) * 2 * MB;
  const hcclTP = 200 * 2 * MB;
  const hcclEP = 200 * 2 * MB;
  const alignedDispatch = align480To512(align(2 * H, 32) + 64);
  const alignedCombine = align(2 * H, 512);
  const epDispatch = localExperts * maxBS * ep * alignedDispatch;
  const epCombine = K * maxBS * alignedCombine;
  const hcclMC2 = 2 * (epDispatch + epCombine);
  const hccl = hcclDP + hcclTP + hcclEP + hcclMC2;

  const graph = (safe(inputs.graphCount) / 5) * 0.27 * GB;
  const cann = safe(inputs.cannGB) * GIB;
  const deviceOS = 4.25 * GIB;

  const kvCache = kvCacheBreakdown?.total ?? 0;
  const weight = weightResult?.perDeviceWeight ?? 0;
  const fullWeight = weightResult?.fullWeight ?? 0;
  const total = weight + kvCache + activation + hccl + graph + cann + deviceOS;

  return {
    activation: active * activation,
    hiddenResidual: active * hiddenResidual,
    moeBuffers: active * moeBuffers,
    hccl: active * hccl,
    hcclDP: active * hcclDP,
    hcclTP: active * hcclTP,
    hcclEP: active * hcclEP,
    hcclMC2: active * hcclMC2,
    epDispatch: active * 2 * epDispatch,
    epCombine: active * 2 * epCombine,
    alignedDispatch: active * alignedDispatch,
    alignedCombine: active * alignedCombine,
    graph: active * graph,
    cann: active * cann,
    deviceOS: active * deviceOS,
    weight: active * weight,
    fullWeight: active * fullWeight,
    kvCache: active * kvCache,
    total: active * total,
    localExperts,
    epSize: ep,
  };
}

export function formatGiB(bytes: number) {
  return `${(bytes / GIB).toLocaleString('zh-CN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} GiB`;
}

export function bytesToGiB(bytes: number) {
  return Number((bytes / GIB).toFixed(3));
}

export function formatMiB(bytes: number) {
  return `${(bytes / MIB).toLocaleString('zh-CN', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  })} MiB`;
}

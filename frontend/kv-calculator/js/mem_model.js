/* mem_model.js — infer-memory-visualizer 的运行时显存组成公式(激活 / HCCL / ACLGraph /
 * CANN),供「显存构成」面板与引擎预算链共用,避免两处口径漂移。
 *
 *   激活    = 2 × 2 B × hidden × max_num_batched_tokens
 *           + (MoE 时) 4 × 2 B × DP × mnbts × top_k ÷ EP × hidden
 *   HCCL    = max(⌈(DP+1)×4÷1MiB⌉, 50) × 2 MiB + 800 MiB + MC2
 *   ACLGraph= 0.27 GB × graph_count ÷ 5
 *   CANN+PTA+算子 = 1 GiB
 *   Device OS = 4.25 GiB(仅显存构成展示;引擎预算链仍用名义 OS 预留)
 */
;(function (global) {
  "use strict";
  const KVC = (global.KVC = global.KVC || {});
  const GIB = 1024 * 1024 * 1024;
  const MB = 1024 * 1024;

  function align(v, a) { return Math.ceil(v / a) * a; }

  /** opts: { hidden, topk, nExp, dp, tp, ep, mnbts, maxBS, graphCount } */
  function compute(opts) {
    if (opts === undefined) opts = {};
    const hidden = Number(opts.hidden) || 0;
    const topk = Number(opts.topk) || 0;
    const dp = Math.max(1, Math.trunc(opts.dp || 1));
    const tp = Math.max(1, Math.trunc(opts.tp || 1));
    const ep = Math.max(1, Math.trunc(opts.ep || tp));
    const mnbts = Number(opts.mnbts) || 0;
    const maxBS = Number(opts.maxBS) || 0;
    const nExp = Number(opts.nExp) || 0;
    const localExp = nExp ? nExp / ep : 0;
    const graphCount = Number(opts.graphCount) || 5;

    const activation = (2 * 2 * hidden * mnbts
      + (topk > 0 ? 4 * 2 * dp * mnbts * topk / ep * hidden : 0)) / GIB;
    const hccl = (Math.max(Math.ceil((dp + 1) * 4 / MB), 50) * 2 * MB + 800 * MB
      + 2 * (localExp * maxBS * ep * align(align(2 * hidden, 32) + 64, 512)
        + topk * maxBS * align(2 * hidden, 512))) / GIB;
    const aclgraph = (graphCount / 5 * 0.27 * 1e9) / GIB;
    const cann = 1.0;
    const os = 4.25;
    return {
      activation: activation,
      hccl: hccl,
      aclgraph: aclgraph,
      cann: cann,
      os: os,
      // 引擎预算链里的「non-torch」= HCCL + ACLGraph + CANN(OS 由 os_reserved 单独扣)
      nonTorch: hccl + aclgraph + cann,
    };
  }

  KVC.memModel = { compute: compute };
})(globalThis);

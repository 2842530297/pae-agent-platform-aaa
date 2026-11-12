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
  // 上游 visualizer 经验值:5 张 ACLGraph ≈ 0.27 GB = 0.251 GiB
  const ACLGRAPH_BASE_GIB = 0.27 * 1e9 / GIB;

  function align(v, a) { return Math.ceil(v / a) * a; }

  /** opts: { hidden, topk, nExp, dp, tp, ep, mnbts, maxBS, graphCount, cannGB } */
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
    // ACLGraph 张数 / CANN+PTA+算子预估:来自服务参数表单,空值回退 5 张 / 1 GiB
    const graphCount = (opts.graphCount !== undefined && opts.graphCount !== null
      && Number.isFinite(Number(opts.graphCount)))
      ? Math.max(0, Number(opts.graphCount)) : 5;
    const cannGB = (opts.cannGB !== undefined && opts.cannGB !== null
      && Number.isFinite(Number(opts.cannGB)))
      ? Math.max(0, Number(opts.cannGB)) : 1.0;

    const activation = (2 * 2 * hidden * mnbts
      + (topk > 0 ? 4 * 2 * dp * mnbts * topk / ep * hidden : 0)) / GIB;
    // HCCL 明细:DP buffer + TP buffer + EP buffer + MC2 buffer
    const hcclDP = (Math.max(Math.ceil((dp + 1) * 4 / MB), 50) * 2 * MB) / GIB;
    const hcclTP = (200 * 2 * MB) / GIB;
    const hcclEP = (200 * 2 * MB) / GIB;
    const hcclMC2 = (2 * (localExp * maxBS * ep * align(align(2 * hidden, 32) + 64, 512)
      + topk * maxBS * align(2 * hidden, 512))) / GIB;
    const hccl = hcclDP + hcclTP + hcclEP + hcclMC2;
    const aclgraph = (graphCount / 5) * ACLGRAPH_BASE_GIB;
    const cann = cannGB;
    const os = 4.25;
    return {
      activation: activation,
      hccl: hccl,
      hcclDP: hcclDP,
      hcclTP: hcclTP,
      hcclEP: hcclEP,
      hcclMC2: hcclMC2,
      aclgraph: aclgraph,
      cann: cann,
      os: os,
      // 引擎预算链里的「non-torch」= HCCL + ACLGraph + CANN(OS 由 os_reserved 单独扣)
      nonTorch: hccl + aclgraph + cann,
    };
  }

  KVC.memModel = { compute: compute, ACLGRAPH_BASE_GIB: ACLGRAPH_BASE_GIB };
})(globalThis);

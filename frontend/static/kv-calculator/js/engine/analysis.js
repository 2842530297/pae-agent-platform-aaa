/* analysis.js — 移植自 kv-cache-analyse/scripts/kvcap/analysis.py
   前缀命中率并发扫描 + EP-aware per-rank 权重分片。 */
;(function (global) {
  "use strict";
  const KVC = (global.KVC = global.KVC || {});
  const { roundN, dget, fmtPct } = KVC.util;

  /** 前缀命中率 → 有效并发扫描(per-rank,不与 max_num_seqs 取 min)。 */
  function effectiveConcurrency(kvCacheSize, inputLen, outputLen, maxNumSeqs, hitRates, meta) {
    if (meta === undefined) meta = {};
    const il = Math.trunc(inputLen || 0);
    const ol = Math.trunc(outputLen || 0);
    const ks = Math.trunc(kvCacheSize || 0);
    const sweep = [];
    for (const p of hitRates) {
      const denom = il * (1 - p) + ol;
      // denom==0 仅当 output_len==0 且 p==1.0 → 回退 ks。
      const raw = denom > 0 ? (ks - il * p) / denom : ks;
      sweep.push({
        hit_rate: p,
        raw_concurrency: roundN(raw, 4),
        effective_concurrency: raw >= 0 ? Math.floor(raw) : 0,
      });
    }
    return {
      kv_cache_size: ks,
      kv_cache_size_source: meta.kvCacheSizeSource || "",
      max_num_seqs: Math.trunc(maxNumSeqs || 0),
      max_num_seqs_source: meta.maxNumSeqsSource || "",
      input_len: il,
      output_len: ol,
      hit_rates: hitRates.slice(),
      sweep: sweep,
    };
  }

  /** EP-aware per-rank 权重(GiB)。返回 [per_npu_gb, source, split]。 */
  function epAwareWeightPerNpu(profile, combo) {
    const tp = Math.trunc(dget(combo, "tp", null) || 1);
    const ep = Math.trunc(dget(combo, "ep", null) || tp);
    const bdRaw = dget(profile, "weight_breakdown", null);
    const bd = bdRaw || {};
    const isMoe = Boolean(dget(profile, "is_moe", null));
    const has = (k) => Object.prototype.hasOwnProperty.call(bd, k);

    // V4 marketed口径:无组件字段但有 quant_llm_gb。
    if (!has("full_attn_gb") && has("quant_llm_gb")) {
      const routedFrac = parseFloat(dget(bd, "routed_fraction", null) || 0.98);
      const quantLlm = parseFloat(dget(bd, "quant_llm_gb", null) || 0);
      const embLm = parseFloat(dget(bd, "embedding_lm_head_gb", null) || 0);
      const mtp = parseFloat(dget(bd, "mtp_gb", null) || 0);
      const routedGb = quantLlm * routedFrac;
      const restGb = quantLlm - routedGb;
      const mtpRouted = mtp * routedFrac;
      const mtpRest = mtp - mtpRouted;
      let perNpu = (routedGb / ep + restGb / tp + embLm
        + mtpRouted / ep + mtpRest / tp);
      const split = {
        "routed experts": [routedGb / ep, `÷EP${ep}`],
        "rest（attn/linear/shared）": [restGb / tp, `÷TP${tp}`],
        "embedding + lm_head": [embLm, "复制"],
        "MTP routed": [mtpRouted / ep, `÷EP${ep}`],
        "MTP rest": [mtpRest / tp, `÷TP${tp}`],
      };
      const sb = dget(bd, "w4a8_scale_offset_breakdown", null) || {};
      if (Object.keys(sb).length > 0) {
        const sRouted = parseFloat(dget(sb, "routed_experts_gb", null) || 0);
        const sMtp = parseFloat(dget(sb, "mtp_gb", null) || 0);
        const sRest = (parseFloat(dget(bd, "w4a8_scale_offset_gb", null) || 0)
          - sRouted - sMtp);
        const sVal = (sRouted / ep + Math.max(0.0, sRest) / tp
          + sMtp * routedFrac / ep + sMtp * (1 - routedFrac) / tp);
        perNpu += sVal;
        split["w4a8 scale/offset"] = [sVal, `随组件 ÷EP${ep}/÷TP${tp}`];
      }
      const src = `v4_marketed:routed(${fmtPct(routedFrac, 0)}/EP${ep})+rest(/TP${tp})`
        + `+emb+mtp(ep-split)+w4a8_scale`;
      return [perNpu, src, split];
    }

    // 完全无 breakdown → weight_gb/TP。
    if (!bdRaw || Object.keys(bd).length === 0) {
      const wgb = parseFloat(dget(profile, "weight_gb", null) || 0);
      return [wgb / tp, "weight_gb/TP(no breakdown)", {}];
    }

    // 组件级口径:routed/EP + 其余/TP + emb/vision 规则 + MTP ep-split。
    const quantBytes = parseFloat(dget(bd, "quant_bytes", null) || 1.0);
    const B_TO_GIB = 1e9 / Math.pow(2, 30);
    const routedGb = parseFloat(dget(bd, "routed_experts_params_b", null) || 0) * quantBytes * B_TO_GIB;
    const sharedGb = parseFloat(dget(bd, "shared_expert_params_b", null) || 0) * quantBytes * B_TO_GIB;
    const denseMlpGb = parseFloat(dget(bd, "dense_mlp_params_b", null) || 0) * quantBytes * B_TO_GIB;
    const fullAttnGb = parseFloat(dget(bd, "full_attn_gb", null) || 0);
    const linearAttnGb = parseFloat(dget(bd, "linear_attn_gb", null) || 0);
    const embLm = parseFloat(dget(bd, "embedding_lm_head_gb", null) || 0);
    const vision = parseFloat(dget(bd, "vision_gb", null) || 0);
    const mtp = parseFloat(dget(bd, "mtp_gb", null) || 0);
    const gateGb = parseFloat(dget(bd, "router_gate_gb", null) || 0);
    const sb = dget(bd, "w4a8_scale_offset_breakdown", null) || {};
    const sbNonEmpty = Object.keys(sb).length > 0;
    const sRouted = parseFloat(dget(sb, "routed_experts_gb", null) || 0);
    const sMtp = parseFloat(dget(sb, "mtp_gb", null) || 0);
    const sRest = (parseFloat(dget(bd, "w4a8_scale_offset_gb", null) || 0)
      - sRouted - sMtp);
    const tpBucket = sharedGb + denseMlpGb + fullAttnGb + linearAttnGb + gateGb + Math.max(0.0, sRest);
    const split = {
      "routed experts + scale": [routedGb / ep + sRouted / ep, `÷EP${ep}`],
      "shared/dense_mlp + attn + linear + gate": [tpBucket / tp, `÷TP${tp}`],
    };
    let perNpu = routedGb / ep + sRouted / ep + tpBucket / tp;
    if (isMoe) {
      split["embedding + lm_head"] = [embLm, "复制"];
      perNpu += embLm;
    } else {
      split["embedding + lm_head"] = [embLm / tp, `÷TP${tp}`];
      split["vision tower"] = [vision / tp, `÷TP${tp}`];
      perNpu += (embLm + vision) / tp;
    }
    let mtpVal;
    if (isMoe && mtp > 0) {
      const routedFrac = parseFloat(dget(bd, "routed_fraction", null) || 0.98);
      mtpVal = (mtp * routedFrac / ep + mtp * (1 - routedFrac) / tp
        + sMtp * routedFrac / ep + sMtp * (1 - routedFrac) / tp);
      perNpu += mtpVal;
      split["MTP 头"] = [mtpVal, `ep-split(÷EP${ep}/÷TP${tp})`];
    } else {
      mtpVal = (mtp + sMtp) / tp;
      perNpu += mtpVal;
      split["MTP 头"] = [mtpVal, `÷TP${tp}`];
    }
    const src = `component:routed/EP${ep}+shared+dense_mlp+attn+linear(/TP${tp})`
      + `+emb+vision+mtp(${isMoe ? "ep-split" : "/TP"})`
      + (isMoe ? "" : `+emb/vision(/TP${tp})`)
      + (sbNonEmpty ? "+w4a8_scale" : "");
    return [perNpu, src, split];
  }

  KVC.analysis = { effectiveConcurrency, epAwareWeightPerNpu };
})(globalThis);

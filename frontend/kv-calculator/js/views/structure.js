/* structure.js — 权重分片表(逐模块:模块/计算式/全模型 B/分片/每卡 B)。
   所有模型统一从 ModelScope 读取 checkpoint 的 safetensors header,按模块汇总真实字节
   (see js/checkpoint.js);只有在没有仓库(自定义 config)或读取失败时才显示引擎分片的
   同构模块表。相关约束:engram 记 host(每卡 0),实读结果经 endWeightLoad 回流到预算链,
   保证「KV Cache Memory 预估」与「显存构成」的权重是同源值。 */
;(function (global) {
  "use strict";
  const KVC = (global.KVC = global.KVC || {});
  const F = KVC.format;
  const { dget } = KVC.util;

  const GIB = 1024 * 1024 * 1024;
  let renderSeq = 0;

  function esc(s) { return F.escapeHtml(String(s)); }
  function byteStr(v) {
    if (v === null || v === undefined) return "—";
    return Math.trunc(Number(v || 0)).toLocaleString("en-US");
  }
  function gibStr(v, digits) {
    if (v === null || v === undefined) return "—";
    return F.fmtGiB(Number(v) / GIB, digits === undefined ? 3 : digits);
  }

  function innerConfig() {
    const st = KVC.app && KVC.app.state;
    if (!st) return null;
    let raw = (st.currentModel && st.currentModel.model_config) || null;
    if (!raw && st.currentVariant) raw = st.currentVariant.config;
    if (!raw) return null;
    let inner = KVC.profile.unwrapModelConfig(raw);
    for (const nest of ["text_config", "llm_config", "language_config"]) {
      if (inner && typeof inner[nest] === "object" && inner[nest] !== null) { inner = inner[nest]; break; }
    }
    return (inner && typeof inner === "object") ? inner : null;
  }

  // ---------- 渲染 ----------
  const HEAD =
    `<table class="data"><colgroup><col style="width:22%"><col style="width:32%">` +
    `<col style="width:15%"><col style="width:15%"><col style="width:16%"></colgroup>` +
    `<thead><tr><th style="text-align:left">模块</th>` +
    `<th style="text-align:left">计算公式</th><th>模块权重</th>` +
    `<th style="text-align:left">分片</th><th>每卡权重</th></tr></thead><tbody>`;

  function tableHtml(rows, totalFullBytes, totalPerBytes) {
    const body = rows.map((r) =>
      `<tr><td style="text-align:left">${esc(r.module)}</td>` +
      `<td style="text-align:left"><code>${esc(r.formula || "")}</code></td>` +
      `<td>${byteStr(r.full_bytes)}</td>` +
      `<td style="text-align:left">${esc(String(r.shard || "").replace(/复制/g, "全量"))}</td>` +
      `<td>${byteStr(r.per_bytes)}</td></tr>`).join("");
    const totalW = `<tr class="total-row"><td style="text-align:left">合计</td><td></td>` +
      `<td>${byteStr(totalFullBytes)}（${gibStr(totalFullBytes, 3)}）</td>` +
      `<td></td><td>${byteStr(totalPerBytes)}（${gibStr(totalPerBytes, 4)}）</td></tr>`;
    return HEAD + body + totalW + `</tbody></table>`;
  }

  /** spec/draft 行:checkpoint 读取的行带 category=MTP;引擎兜底行用 MTP/DSpark 前缀。 */
  function isSpecRow(r) {
    if (!r) return false;
    if (r.category === "MTP") return true;
    return /^(MTP|DSpark)\b/i.test(String(r.module || ""));
  }

  function sumRows(rows, key) {
    return rows.reduce((a, r) => a + (Number(r[key]) || 0), 0);
  }

  /** 权重分片分两块(Main weight / Spec weight),均默认折叠、点击展开。 */
  function renderBlocks(host, rows) {
    const mainRows = rows.filter((r) => !isSpecRow(r));
    // spec 关闭时引擎兜底表仍会带全 0 的 MTP 行,这里剔除,走空态提示
    const specRows = rows.filter((r) => isSpecRow(r))
      .filter((r) => (Number(r.full_bytes) || 0) !== 0 || (Number(r.per_bytes) || 0) !== 0);
    const block = (title, rs, empty) => {
      const full = sumRows(rs, "full_bytes");
      const per = sumRows(rs, "per_bytes");
      const fullKnown = rs.some((r) => r.full_bytes !== null && r.full_bytes !== undefined
        && Number.isFinite(Number(r.full_bytes)));
      const body = rs.length
        ? tableHtml(rs, full, per)
        : `<p class="weight-block-empty">${esc(empty)}</p>`;
      const fullText = rs.length ? (fullKnown ? gibStr(full, 3) : "—") : gibStr(0, 3);
      return `<details class="weight-block">` +
        `<summary><span class="wb-title">${esc(title)}</span>` +
        `<span class="wb-meta">每卡 ${gibStr(per, 3)} · 全模型 ${fullText}</span></summary>` +
        `${body}</details>`;
    };
    host.innerHTML =
      block("Main weight", mainRows, "无主干权重") +
      block("Spec weight", specRows, "当前未启用 spec（spec tokens = 0）或权重中不含 draft 张量");
  }

  /** 引擎分片(粗粒度)转成同构模块表,作为 checkpoint 读取前的占位。 */
  function fallbackRows(kv, c) {
    const split = dget(c, "weight_per_rank_split", null);
    if (!split || !Object.keys(split).length) return null;
    const bd = dget(kv, "weight_breakdown", null) || {};
    const ruleMult = (rule) => {
      let m = rule.match(/÷EP(\d+)/);
      if (m) return parseInt(m[1], 10);
      m = rule.match(/÷TP(\d+)/);
      if (m) return parseInt(m[1], 10);
      if (rule === "复制") return 1;
      return null;
    };
    const rows = [];
    let totalFull = 0;
    for (const key of Object.keys(split)) {
      const item = split[key];
      const perGb = Number(item[0]) || 0;
      const rule = String(item[1] || "");
      const mult = ruleMult(rule);
      const fullBytes = mult === null ? null : perGb * mult * GIB;
      if (fullBytes !== null) totalFull += fullBytes;
      rows.push({
        module: key,
        formula: splitFormula(key, bd),
        full_bytes: fullBytes,
        shard: rule,
        per_bytes: perGb * GIB,
      });
    }
    return { rows: rows, totalFullBytes: totalFull };
  }

  function splitFormula(key, bd) {
    const num = (v) => (v === null || v === undefined ? "?" : Number(v));
    const q = bd.quant_llm_gb, rf = bd.routed_fraction;
    if (key === "routed experts" || key === "MTP routed") {
      if (q !== undefined && rf !== undefined) {
        return (key === "MTP routed" ? `mtp_gb(${num(bd.mtp_gb)})` : `quant_llm_gb(${num(q)})`)
          + ` × routed_fraction(${num(rf)})`;
      }
      if (bd.routed_experts_params_b !== undefined) {
        return `routed_experts_params_b(${num(bd.routed_experts_params_b)}) × quant_bytes(${num(bd.quant_bytes)})`;
      }
    }
    if (key === "rest（attn/linear/shared）" || key === "MTP rest") {
      if (q !== undefined && rf !== undefined) {
        return (key === "MTP rest" ? `mtp_gb(${num(bd.mtp_gb)})` : `quant_llm_gb(${num(q)})`)
          + ` × (1 − routed_fraction(${num(rf)}))`;
      }
    }
    if (key === "embedding + lm_head") return `embedding_lm_head_gb(${num(bd.embedding_lm_head_gb)})`;
    if (key === "MTP 头") return `mtp_gb(${num(bd.mtp_gb)})`;
    if (key === "vision tower") return `vision_gb(${num(bd.vision_gb)})`;
    if (key === "w4a8 scale/offset") return `w4a8_scale_offset_gb(${num(bd.w4a8_scale_offset_gb)})`;
    if (key === "routed experts + scale") {
      return `routed_experts_params_b(${num(bd.routed_experts_params_b)}) × quant_bytes(${num(bd.quant_bytes)}) + scale`;
    }
    if (key === "shared/dense_mlp + attn + linear + gate") {
      return `shared(${num(bd.shared_expert_params_b)}) + dense_mlp(${num(bd.dense_mlp_params_b)})`
        + ` + attn(${num(bd.full_attn_params_b)}) + linear + gate(${num(bd.router_gate_params_b)})`;
    }
    return "";
  }

  function renderFallback(host, kv, c) {
    const fb = fallbackRows(kv, c);
    if (!fb) { host.innerHTML = ""; return false; }
    const target = (Number(c.weight_per_npu_gb) || 0) * GIB;
    // 每卡合计与引擎保持一致:粗粒度行的每卡值按比例归一到 weight_per_npu_gb
    const perSum = fb.rows.reduce((a, r) => a + r.per_bytes, 0);
    const k = perSum > 0 && target > 0 ? target / perSum : 1;
    if (Math.abs(k - 1) > 1e-9) for (const r of fb.rows) r.per_bytes *= k;
    renderBlocks(host, fb.rows);
    return true;
  }

  // ---------- checkpoint 读取 ----------
  function isMoeFromConfig(cfg, kv) {
    const bd = dget(kv, "weight_breakdown", null) || {};
    if (Number(bd.routed_experts_params_b) > 0) return true;
    return Boolean(cfg && (cfg.n_routed_experts || cfg.num_experts || cfg.num_local_experts
      || cfg.moe_intermediate_size));
  }

  function checkpointOptions(kv, c) {
    const cfg = innerConfig() || {};
    return {
      tp: Number(c.tp) || 1,
      ep: Number(c.ep) || Number(c.tp) || 1,
      isMoe: isMoeFromConfig(cfg, kv),
      mainLayers: Math.trunc(Number(cfg.num_hidden_layers) || 0),
      enableMtp: Number(kv.num_speculative_tokens) > 0,
    };
  }

  function totalPer(rows) {
    return rows.reduce((a, r) => a + (Number(r.per_bytes) || 0), 0);
  }

  function loadCheckpoint(kv, c, host, opts, owner, repo) {
    const seq = ++renderSeq;
    host.innerHTML = "";
    const app = KVC.app || {};
    if (app.beginWeightLoad) app.beginWeightLoad(owner, repo);
    let lastPaint = 0;
    KVC.checkpoint.moduleRowsFor(owner, repo, opts, (p) => {
      const now = Date.now();
      if (now < lastPaint + 120 && p.done < p.total) return;
      lastPaint = now;
      if (seq === renderSeq && app.weightLoadProgress) app.weightLoadProgress(p.done, p.total);
    }).then((res) => {
      if (seq !== renderSeq) return;
      if (!res || !res.rows.length) {
        if (app.endWeightLoad) app.endWeightLoad({ error: true });
        return;
      }
      renderBlocks(host, res.rows);
      // 权重文件里真实存在的 MTP 张量 → 回填 spec 方式选项
      if (res.caps && app.onWeightCaps) app.onWeightCaps(res.caps);
      if (app.endWeightLoad) {
        app.endWeightLoad({ owner: owner, repo: repo, fullBytes: res.totalFullBytes,
          perBytes: totalPer(res.rows) });
      }
    }).catch(() => {
      if (seq !== renderSeq) return;
      // 读不到 checkpoint 时退回引擎分片(同构模块表),保证仍有数字可看
      renderFallback(host, kv, c);
      if (app.endWeightLoad) app.endWeightLoad({ error: true });
    });
  }

  // ---------- 入口 ----------
  function renderWeightSplit(kv) {
    const host = document.getElementById("weight-split");
    if (!host) return;
    const c = kv.combinations[0];
    if (!c) { host.innerHTML = ""; return; }
    renderSeq += 1;   // 取消上一次的异步渲染
    // 所有模型统一走 checkpoint 实读(engram 记 host、不计显存);没有仓库才用引擎兜底表
    const st = KVC.app && KVC.app.state;
    const variant = st && st.currentVariant;
    const owner = (variant && variant.owner) || "Eco-Tech";
    const repo = variant && variant.repo;
    if (!repo || !KVC.checkpoint) {
      // 无目录仓库(自定义 config):直接用引擎分片的同构表
      renderFallback(host, kv, c);
      if (KVC.app && KVC.app.endWeightLoad) KVC.app.endWeightLoad({ error: true });
      return;
    }
    const opts = checkpointOptions(kv, c);
    const cached = KVC.checkpoint.rowsFromCache(owner, repo, opts);
    if (cached && cached.rows.length) {
      // 已拉过该仓库:同步渲染,参数(TP/EP/spec)变化时不闪烁
      renderBlocks(host, cached.rows);
      if (cached.caps && KVC.app && KVC.app.onWeightCaps) KVC.app.onWeightCaps(cached.caps);
      if (KVC.app && KVC.app.endWeightLoad) {
        KVC.app.endWeightLoad({ owner: owner, repo: repo,
          fullBytes: cached.totalFullBytes, perBytes: totalPer(cached.rows) });
      }
      return;
    }
    loadCheckpoint(kv, c, host, opts, owner, repo);
  }

  KVC.structure = { renderWeightSplit };
})(globalThis);

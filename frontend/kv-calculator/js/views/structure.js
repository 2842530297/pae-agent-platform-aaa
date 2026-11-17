/* structure.js — 权重分片表(逐模块:模块/计算式/全模型 B/分片/每卡 B)。
   所有模型统一从 ModelScope 读取 checkpoint 的 safetensors header,按模块汇总真实字节
   (see js/checkpoint.js)。结构推导已删除(方案 A,2026-11-17):读不到 checkpoint 时
   直接显示失败原因,不再回退到硬编码常量表。engram 记 host(每卡 0),实读结果经
   endWeightLoad 回流到预算链,保证「KV Cache Memory 预估」与「显存构成」同源。 */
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

  /** 权重读取失败时的错误提示（不再回退到结构推导——已删除）。 */
  function renderError(host, reason) {
    const msg = String(reason || "未知原因");
    host.innerHTML = `<div class="weight-block-error">` +
      `<div class="wb-error-title">无法读取权重</div>` +
      `<div class="wb-error-body">${esc(msg)}</div>` +
      `<div class="wb-error-hint">每卡权重只来自 checkpoint 实读（ModelScope safetensors header 求和）。` +
      `请检查网络、模型仓库是否存在，或稍后重试。</div>` +
      `</div>`;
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
    const st = (KVC.app && KVC.app.state) || {};
    return {
      tp: Number(c.tp) || 1,
      ep: Number(c.ep) || Number(c.tp) || 1,
      isMoe: isMoeFromConfig(cfg, kv),
      mainLayers: Math.trunc(Number(cfg.num_hidden_layers) || 0),
      enableMtp: Number(kv.num_speculative_tokens) > 0,
      // attention 分片规则按模型族查表（checkpoint.js ATTENTION_SUBMODULE）
      modelType: String(cfg.model_type || ""),
      // DSA CP：开 = wq_b 复制，关 = ÷TP（deepseek_v41/model.py:407）
      dsaCp: st.enableDsaCp !== false,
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
    }).catch((err) => {
      if (seq !== renderSeq) return;
      // 结构推导已删除：读不到 checkpoint 直接给原因，不再回退到硬编码常量表
      const reason = (err && err.message) ? err.message : String(err);
      renderError(host, reason);
      if (app.endWeightLoad) app.endWeightLoad({ error: true, reason: reason });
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
      // 无仓库(自定义 config)：无法实读，直接报错
      const reason = !repo
        ? `该模型在目录中没有权重仓库（model=${c.model || "?"}），无法实读权重。`
        : "checkpoint 模块未加载。";
      renderError(host, reason);
      if (KVC.app && KVC.app.endWeightLoad) KVC.app.endWeightLoad({ error: true, reason: reason });
      return;
    }
    const opts = checkpointOptions(kv, c);
    // 缓存里已有这个仓库的原始张量列表时，直接同步出表（不重复请求网络）。
    // 参数（TP/EP/spec/DSA CP）变化会改变分片结果，所以每次都要重算 rowsFromTensors，
    // 但原始张量来自缓存，无网络开销。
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

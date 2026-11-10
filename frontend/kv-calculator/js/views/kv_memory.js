/* kv_memory.js — KV Cache Memory 估算面板:显存构成环形图 + 预算链表格(每卡)。
   口径单值:有日志且对齐=日志实测链;参数偏离=混合链(逐行标注 日志/预估/推算);
   无日志=名义预估链。环形图配色按 dataviz 调色板固定槽位(可用 KV=slot1 蓝,
   与全工具语义一致;剩余=表面灰,去强调角色),片间 2px 表面色间隔,扇区带原生
   title 悬停;超预算时按各部分合计归一化并注明超支。
   hover 凸显:悬停扇区上浮(translateY + 投影,其余扇区退隐,CSS :hover/:has);图例行与扇区双向联动。 */
;(function (global) {
  "use strict";
  const KVC = (global.KVC = global.KVC || {});
  const F = KVC.format;
  const { dget } = KVC.util;

  function esc(s) { return F.escapeHtml(String(s)); }

  // 环形扇区 path(角度弧度,-π/2 起 = 12 点方向)
  function arcPath(cx, cy, rO, rI, a0, a1) {
    const p = (r, a) => [cx + r * Math.cos(a), cy + r * Math.sin(a)];
    const large = (a1 - a0) > Math.PI ? 1 : 0;
    const [x0, y0] = p(rO, a0), [x1, y1] = p(rO, a1);
    const [x2, y2] = p(rI, a1), [x3, y3] = p(rI, a0);
    return `M${x0.toFixed(2)},${y0.toFixed(2)} A${rO},${rO} 0 ${large} 1 ${x1.toFixed(2)},${y1.toFixed(2)}` +
      ` L${x2.toFixed(2)},${y2.toFixed(2)} A${rI},${rI} 0 ${large} 0 ${x3.toFixed(2)},${y3.toFixed(2)} Z`;
  }

  /** 扇区/图例 hover 双向联动:src 侧自身高亮由 CSS 承担,这里只点亮对方。 */
  function syncPair(donut, i, src, on) {
    donut.querySelectorAll('[data-i="' + i + '"]').forEach((n) => {
      const isSlice = n.classList.contains("donut-slice");
      if (isSlice && src !== "slice") n.classList.toggle("lifted", on);
      if (!isSlice && src !== "legend") n.classList.toggle("hover", on);
    });
  }

  function donutHtml(kv, c) {
    const parts = [
      { label: "权重(每卡)", value: c.weight_per_npu_gb, color: "var(--pie-weight)" },
      { label: "可用 KV", value: c.available_kv_gb, color: "var(--pie-kv)" },
      { label: "峰值激活", value: c.peak_activation_gb, color: "var(--pie-act)" },
      { label: "non-torch", value: c.non_torch_gb, color: "var(--pie-nontorch)" },
      { label: "OS 预留", value: c.os_reserved_gb, color: "var(--pie-os)" },
    ];
    const sum = parts.reduce((a, p) => a + p.value, 0);
    const rest = (kv.npu_hbm_gb || 0) - sum;
    const over = rest < -0.01;
    if (!over && rest > 0.01) {
      parts.push({ label: "剩余未分配", value: rest, color: "var(--pie-rest)" });
    }
    // 消费者按大小降序;剩余恒排最后
    const restSlice = parts.pop();
    parts.sort((a, b) => b.value - a.value);
    parts.push(restSlice);
    const total = parts.reduce((a, p) => a + p.value, 0);   // 正常 = HBM;超支 = 各部分合计

    const cx = 105, cy = 100, rO = 88, rI = 55;
    let angle = -Math.PI / 2;
    let arcs = "";
    const legendRows = [];
    let idx = 0;
    for (const p of parts) {
      if (p.value <= 0.001) continue;
      const frac = p.value / total;
      const a1 = angle + frac * 2 * Math.PI;
      arcs += `<path d="${arcPath(cx, cy, rO, rI, angle, a1)}" fill="${p.color}"` +
        ` stroke="var(--surface)" stroke-width="2" class="donut-slice" data-i="${idx}">` +
        `<title>${esc(p.label)}:${F.fmtGiB(p.value)}(${F.fmtNum(frac * 100, 1)}%)</title></path>`;
      legendRows.push(
        `<div class="legend-item" data-i="${idx}"><span class="swatch" style="background:${p.color}"></span>` +
        `<span class="lg-name">${esc(p.label)}</span>` +
        `<span class="lg-val">${F.fmtGiB(p.value)}</span>` +
        `<span class="lg-pct">${F.fmtNum(frac * 100, 1)}%</span></div>`);
      angle = a1;
      idx++;
    }
    const overNote = over
      ? `<p class="hint">⚠ 各部分合计 ${F.fmtGiB(total)} 已超出 HBM ${F.fmtGiB(-rest)}(每卡 KV 预算为负,可用 KV 按 0 截断)。</p>`
      : "";
    return `<div class="kv-donut">
      <svg viewBox="0 0 210 200" role="img" aria-label="每卡显存构成环形图" class="donut-svg">
        ${arcs}
        <text x="${cx}" y="${cy - 4}" text-anchor="middle" class="donut-center-val">${F.fmtNum(kv.npu_hbm_gb, 0)}</text>
        <text x="${cx}" y="${cy + 14}" text-anchor="middle" class="donut-center-lbl">GiB · 每卡 HBM</text>
      </svg>
      <div class="donut-legend">${legendRows.join("")}</div>
    </div>${overNote}`;
  }

  /** 混合口径链(偏离后):按依赖分组逐行标注来源——依赖组未偏离的组件为日志
   *  实测锚点(已注入引擎,标"日志"),偏离组件按当前参数预估(标"预估"),
   *  派生行(预算/可用 KV/KV Cache Size)按混合链推算(标"推算")。
   *  值取自 state.logHybrid 的锚点引擎运行结果,单口径展示(不并列纯估算)。 */
  function mixedChainHtml(hybrid) {
    const r = hybrid.result;
    const ch = (r && r.combinations && r.combinations[0]) || null;
    if (!ch) return "";
    const src = hybrid.src || {};
    const tag = (t) => `<span class="m-tag">${t}</span>`;
    const bRow = (name, val, t) =>
      `<tr><td style="text-align:left">${name}${t ? " " + tag(t) : ""}</td><td>${val}</td></tr>`;
    const nominal = r.npu_hbm_gb;
    const os = ch.os_reserved_gb;
    const visible = nominal - os;
    const rows = [
      bRow("NPU HBM(名义)", F.fmtGiB(nominal), src.os ? "日志" : null),
      bRow("− OS 预留", "−" + F.fmtGiB(os), src.os ? "日志" : "预估"),
      bRow("= 设备可见总量", F.fmtGiB(visible), src.os ? "日志" : "预估"),
      bRow("× gpu_memory_utilization", "×" + F.fmtNum(ch.gpu_memory_utilization, 2), src.util ? "日志" : "预估"),
      bRow("= vLLM 预算", F.fmtGiB(ch.vllm_budget_gb), "推算"),
      bRow("− 权重(每卡)", "−" + F.fmtGiB(ch.weight_per_npu_gb), src.weight ? "日志" : "预估"),
      bRow("− 峰值激活", "−" + F.fmtGiB(ch.peak_activation_gb), src.act ? "日志" : "预估"),
      bRow("− non-torch", "−" + F.fmtGiB(ch.non_torch_gb), src.nonTorch ? "日志" : "预估"),
      bRow("= 可用 KV(每卡)", F.fmtGiB(ch.available_kv_gb), "推算"),
      bRow("KV Cache Size", F.fmtTokens(ch.kv_cache_size), "推算"),
    ];
    return donutHtmlMeasured({
      hbm: visible, hbmSrc: src.os ? "日志" : "预估", weight: ch.weight_per_npu_gb,
      avail: ch.available_kv_gb, act: ch.peak_activation_gb, nonTorch: ch.non_torch_gb,
      rest: Math.max(0, visible - ch.weight_per_npu_gb - ch.available_kv_gb
        - ch.peak_activation_gb - ch.non_torch_gb),
    }) +
      `<p class="hint">口径:混合——受影响组件按当前参数预估(标「预估」),其余沿用日志实测(标「日志」),派生行标「推算」。</p>` +
      `<table class="data"><thead><tr><th style="text-align:left">项目</th><th>数值</th></tr></thead>` +
      `<tbody>${rows.join("")}</tbody></table>`;
  }

  function render(kv) {
    const host = document.getElementById("kv-memory");
    if (!host) return;
    const c = kv.combinations[0];

    // ---- 服务化日志实测锚点:存在且口径对齐时预算链/环形图切到 vLLM 记账实测
    //      口径;口径相关参数偏离日志部署后走混合口径(state.logHybrid 锚点引擎
    //      运行):依赖组未偏离的组件沿用日志实测、偏离组件按当前参数预估 ----
    const log = (KVC.app && KVC.app.state && KVC.app.state.servicelog) || null;
    const diverged = !!(KVC.app && KVC.app.state && KVC.app.state.logDiverged);
    const hybrid = (KVC.app && KVC.app.state && KVC.app.state.logHybrid) || null;
    const num = (v) => (v !== null && v !== undefined && Number.isFinite(Number(v))) ? Number(v) : null;
    const memLines = log && Array.isArray(log.mem_lines) ? log.mem_lines : [];
    const wList = log && Array.isArray(log.weights_gb) ? log.weights_gb.map(num).filter((v) => v !== null) : [];
    const avail = log ? num(log.kv_avail_gib) : null;
    const wTake = log ? num(log.weights_take_gib) : null;
    const weightMeas = wTake !== null ? wTake : (wList.length ? Math.max(...wList) : null);
    // 偏离且无可锚定组件时的参考值:日志实测可用 KV(kv_avail_gib 或 mem_lines[0].kv)
    const refAvail = avail !== null ? avail : (memLines.length ? num(memLines[0].kv) : null);
    // 手动指定的 KV Cache Memory:跳过预算链,日志实测口径不再适用
    const kvMemOverride = (KVC.app && KVC.app.state) ? num(KVC.app.state.kvMemOverride) : null;
    let html;

    if (kvMemOverride !== null) {
      // 手动指定 KV Cache Memory:预算链不参与,直接按该值展示
      const bRow = (name, val) =>
        `<tr><td style="text-align:left">${esc(name)}</td><td>${esc(val)}</td></tr>`;
      html = donutHtml(kv, c) +
        `<p class="hint">KV Cache Memory 已手动指定;可用 KV 直接取该值,预算链(HBM − OS)×util − 权重 − 激活 − non-torch 不再参与。</p>` +
        `<table class="data"><thead><tr><th style="text-align:left">项目</th><th>数值</th></tr></thead><tbody>` +
        bRow("KV Cache Memory(每卡)", F.fmtGiB(kvMemOverride)) +
        bRow("= 可用 KV", F.fmtGiB(c.available_kv_gb)) +
        bRow("num_gpu_blocks", F.fmtTokens(c.num_blocks)) +
        `</tbody></table>`;
    } else if (diverged && hybrid) {
      html = mixedChainHtml(hybrid);
    } else if (!diverged && memLines.length) {
      // worker.py:819 全组件实测:OS 预留 = 名义 HBM(设备表) − 设备可见总量(日志);
      // vLLM 预算 = 设备总量×util(日志 Desired);NPU graph 不计(预算外)
      const m = memLines[0];
      const nominal = kv.npu_hbm_gb;                     // 设备表名义(按推断/所选设备)
      const osRes = Math.max(0, nominal - m.hbmTotal);   // 64 − 60.96 = 3.04
      const tokens = log ? num(log.kv_tokens) : null;
      const tag = (t) => `<span class="m-tag">${t}</span>`;
      const bRow = (name, val, t) =>
        `<tr><td style="text-align:left">${name}${t ? " " + tag(t) : ""}</td><td>${val}</td></tr>`;
      const rows = [
        bRow("NPU HBM(名义)", F.fmtGiB(nominal), "日志"),
        bRow("− OS 预留", "−" + F.fmtGiB(osRes), "日志"),
        bRow("= 设备可见总量", F.fmtGiB(m.hbmTotal), "日志"),
        bRow("× gpu_memory_utilization", "×" + F.fmtNum(m.util, 2), "日志"),
        bRow("= vLLM 预算", F.fmtGiB(m.budget), "日志"),
        bRow("− 权重(每卡)", "−" + F.fmtGiB(m.weights), "日志"),
        bRow("− 峰值激活", "−" + F.fmtGiB(m.act), "日志"),
        bRow("− non-torch", "−" + F.fmtGiB(m.nonTorch), "日志"),
        bRow("= 可用 KV(每卡)", F.fmtGiB(m.kv), "日志"),
      ];
      if (tokens !== null) {
        rows.push(bRow("KV Cache Size", F.fmtTokens(tokens), "日志"));
      }
      html = donutHtmlMeasured({
        hbm: m.hbmTotal, hbmSrc: "日志", weight: m.weights, avail: m.kv,
        actNt: null, act: m.act, nonTorch: m.nonTorch,
        rest: Math.max(0, m.hbmTotal - m.weights - m.kv - m.act - m.nonTorch),
      }) +
        `<p class="hint">口径:服务化日志实测(OS 预留=名义 HBM−设备可见总量),链取首个上报 worker。</p>` +
        `<table class="data"><thead><tr><th style="text-align:left">项目</th><th>数值</th></tr></thead>` +
        `<tbody>${rows.join("")}</tbody></table>`;
    } else if (!diverged && avail !== null && weightMeas !== null) {
      const hbmLog = log ? num(log.npu_hbm_gib) : null;
      const nonTorch = log ? num(log.non_torch_gib) : null;
      const hbm = hbmLog !== null ? hbmLog : kv.npu_hbm_gb;
      const util = c.gpu_memory_utilization;
      // 推算链(vLLM 记账口径,自洽):预算=HBM×util;激活(+nt)=预算−权重−可用KV
      const budget = hbm * util;
      const actNt = Math.max(0, budget - weightMeas - avail - (nonTorch !== null ? nonTorch : 0));
      const rest = Math.max(0, hbm - weightMeas - avail - actNt - (nonTorch !== null ? nonTorch : 0));
      const tokens = log ? num(log.kv_tokens) : null;
      const m = { hbm, hbmSrc: "日志", util, weight: weightMeas,
        weightSrc: "日志", nonTorch, avail, actNt, rest, budget };
      const tag = (t) => `<span class="m-tag">${t}</span>`;
      const bRow = (name, val, t) =>
        `<tr><td style="text-align:left">${name}${t ? " " + tag(t) : ""}</td><td>${val}</td></tr>`;
      const rows = [
        bRow("NPU HBM", F.fmtGiB(m.hbm), m.hbmSrc),
        bRow("× gpu_memory_utilization", "×" + F.fmtNum(util, 2), "日志"),
        bRow("= vLLM 预算", F.fmtGiB(budget), "日志"),
        bRow("− 权重(每卡)", "−" + F.fmtGiB(m.weight), m.weightSrc),
      ];
      if (nonTorch !== null) {
        rows.push(bRow("− non-torch", "−" + F.fmtGiB(nonTorch), "日志"));
        rows.push(bRow("− 峰值激活", "−" + F.fmtGiB(actNt), "日志"));
      } else {
        rows.push(bRow("− 峰值激活 + non-torch", "−" + F.fmtGiB(actNt), "日志"));
      }
      rows.push(bRow("= 可用 KV(每卡)", F.fmtGiB(m.avail), "日志"));
      if (tokens !== null) {
        rows.push(bRow("KV Cache Size", F.fmtTokens(tokens), "日志"));
      }
      html = donutHtmlMeasured(m) +
        `<p class="hint">口径:服务化日志实测(vLLM 记账;PP 部署取首个上报 worker,权重取最大 rank)。</p>` +
        `<table class="data"><thead><tr><th style="text-align:left">项目</th><th>数值</th></tr></thead>` +
        `<tbody>${rows.join("")}</tbody></table>`;
    } else {
      const bRow = (name, val) =>
        `<tr><td style="text-align:left">${esc(name)}</td><td>${esc(val)}</td></tr>`;
      const budget = [];
      budget.push(bRow("NPU HBM", F.fmtGiB(kv.npu_hbm_gb)));
      budget.push(bRow("− OS 预留", "−" + F.fmtGiB(c.os_reserved_gb)));
      budget.push(bRow("= free HBM", F.fmtGiB(c.free_hbm_gb)));
      budget.push(bRow("× gpu_memory_utilization", "×" + F.fmtNum(c.gpu_memory_utilization, 2)));
      budget.push(bRow("= vLLM 预算", F.fmtGiB(c.vllm_budget_gb)));
      budget.push(bRow("− 权重(每卡)", "−" + F.fmtGiB(c.weight_per_npu_gb)));
      budget.push(bRow("− 峰值激活", "−" + F.fmtGiB(c.peak_activation_gb)));
      budget.push(bRow("− non-torch", "−" + F.fmtGiB(c.non_torch_gb)));
      budget.push(bRow("= 每卡 KV 预算", F.fmtGiB(c.budget_per_npu_gb)));
      budget.push(bRow("= 可用 KV", F.fmtGiB(c.available_kv_gb)));
      // 无可锚定实测组件(或未挂日志):名义预估口径;偏离时附日志实测参考
      const staleNote = (log && diverged)
        ? `<p class="hint">⚠ 参数已偏离日志部署且无可锚定实测组件,以下为按当前表单参数的预估口径` +
          `${refAvail !== null ? `;日志实测可用 KV ${F.fmtGiB(refAvail)} 仅作参考` : ""}。</p>`
        : "";
      html = donutHtml(kv, c) + staleNote +
        `<table class="data"><thead><tr><th style="text-align:left">项目</th><th>数值</th></tr></thead>` +
        `<tbody>${budget.join("")}</tbody></table>` +
        `<p class="hint">预算为名义链:(HBM − OS 预留) × util − 权重 − 峰值激活 − non-torch。`
        + `与 vLLM profiling 的实测可用 KV 可能相差约 1%,靠近并发边界时表现为 ±1。</p>`;
    }

    host.innerHTML = html;

    // 扇区/图例 hover 联动(每次 render 重建 DOM,重新绑定)
    const donut = host.querySelector(".kv-donut");
    if (donut) {
      donut.addEventListener("mouseover", (e) => {
        const t = e.target.closest("[data-i]");
        if (!t || !donut.contains(t)) return;
        syncPair(donut, t.dataset.i, t.classList.contains("donut-slice") ? "slice" : "legend", true);
      });
      donut.addEventListener("mouseout", (e) => {
        const t = e.target.closest("[data-i]");
        if (!t || !donut.contains(t)) return;
        const rel = e.relatedTarget && e.relatedTarget.closest
          ? e.relatedTarget.closest("[data-i]") : null;
        if (rel && donut.contains(rel) && rel.dataset.i === t.dataset.i) return;
        syncPair(donut, t.dataset.i, t.classList.contains("donut-slice") ? "slice" : "legend", false);
      });
    }
  }

  /** 实测口径环形图:权重/可用 KV 实测,激活(+non-torch)与剩余由自洽链反解。 */
  function donutHtmlMeasured(m) {
    const parts = [
      { label: "权重(每卡)", value: m.weight, color: "var(--pie-weight)" },
      { label: "可用 KV", value: m.avail, color: "var(--pie-kv)" },
    ];
    if (m.actNt != null) {
      parts.push({ label: "峰值激活" + (m.nonTorch != null ? "" : " + non-torch"), value: m.actNt, color: "var(--pie-act)" });
    } else if (m.act != null) {
      parts.push({ label: "峰值激活", value: m.act, color: "var(--pie-act)" });
    }
    if (m.nonTorch != null) parts.push({ label: "non-torch", value: m.nonTorch, color: "var(--pie-nontorch)" });
    if (m.rest > 0.01) parts.push({ label: "剩余未分配", value: m.rest, color: "var(--pie-rest)" });
    const total = Math.max(parts.reduce((a, p) => a + p.value, 0), 0.001);
    const cx = 105, cy = 100, rO = 88, rI = 55;
    let angle = -Math.PI / 2;
    let arcs = "";
    const legendRows = [];
    let idx = 0;
    for (const p of parts) {
      if (p.value <= 0.001) continue;
      const frac = p.value / total;
      const a1 = angle + frac * 2 * Math.PI;
      const mid = (angle + a1) / 2;
      const dx = (6 * Math.cos(mid)).toFixed(2), dy = (6 * Math.sin(mid)).toFixed(2);
      arcs += `<path d="${arcPath(cx, cy, rO, rI, angle, a1)}" fill="${p.color}"` +
        ` stroke="var(--surface)" stroke-width="2" class="donut-slice" data-i="${idx}"` +
        ` style="--dx:${dx}px;--dy:${dy}px">` +
        `<title>${esc(p.label)}:${F.fmtGiB(p.value)}(${F.fmtNum(frac * 100, 1)}%)</title></path>`;
      legendRows.push(
        `<div class="legend-item" data-i="${idx}"><span class="swatch" style="background:${p.color}"></span>` +
        `<span class="lg-name">${esc(p.label)}</span>` +
        `<span class="lg-val">${F.fmtGiB(p.value)}</span>` +
        `<span class="lg-pct">${F.fmtNum(frac * 100, 1)}%</span></div>`);
      angle = a1;
      idx++;
    }
    return `<div class="kv-donut">
      <svg viewBox="0 0 210 200" role="img" aria-label="每卡显存构成环形图(日志实测口径)" class="donut-svg">
        ${arcs}
        <text x="${cx}" y="${cy - 4}" text-anchor="middle" class="donut-center-val">${F.fmtNum(m.hbm, 0)}</text>
        <text x="${cx}" y="${cy + 14}" text-anchor="middle" class="donut-center-lbl">GiB · 每卡 HBM(${m.hbmSrc})</text>
      </svg>
      <div class="donut-legend">${legendRows.join("")}</div>
    </div>`;
  }

  KVC.kvMemory = { render };
})(globalThis);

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

  function render(kv) {
    const host = document.getElementById("kv-memory");
    if (!host) return;
    const c = kv.combinations[0];

    const num = (v) => (v !== null && v !== undefined && Number.isFinite(Number(v))) ? Number(v) : null;
    // 手动指定的 KV Cache Memory:跳过预算链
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
      html = donutHtml(kv, c) +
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

  KVC.kvMemory = { render };
})(globalThis);

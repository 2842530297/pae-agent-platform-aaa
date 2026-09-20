/* kv_memory.js — KV Cache Memory 估算面板:显存构成环形图 + 预算链表格(名义口径,每卡)。
   环形图:权重/激活/non-torch/OS 预留/可用 KV/剩余未分配,中心为 HBM 总量;
   配色按 dataviz 调色板固定槽位(可用 KV=slot1 蓝,与全工具语义一致;剩余=表面灰,去强调角色),
   片间 2px 表面色间隔,扇区带原生 title 悬停;超预算时按各部分合计归一化并注明超支。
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

    // ---- 服务化日志实测锚点:存在时预算链/环形图切到 vLLM 记账实测口径 ----
    const prof = (KVC.app && KVC.app.state && KVC.app.state.profiling) || null;
    const num = (v) => (v !== null && v !== undefined && Number.isFinite(Number(v))) ? Number(v) : null;
    const memLines = prof && Array.isArray(prof.mem_lines) ? prof.mem_lines : [];
    const wList = prof && Array.isArray(prof.weights_gb) ? prof.weights_gb.map(num).filter((v) => v !== null) : [];
    const avail = prof ? num(prof.kv_avail_gib) : null;
    const wTake = prof ? num(prof.weights_take_gib) : null;
    const weightMeas = wTake !== null ? wTake : (wList.length ? Math.max(...wList) : null);
    let html;

    if (memLines.length) {
      // worker.py:819 全组件实测:OS 预留 = 名义 HBM(设备表) − 设备可见总量(日志);
      // vLLM 预算 = 设备总量×util(日志 Desired);NPU graph 不计(预算外)
      const m = memLines[0];
      const nominal = kv.npu_hbm_gb;                     // 设备表名义(按推断/所选设备)
      const osRes = Math.max(0, nominal - m.hbmTotal);   // 64 − 60.96 = 3.04
      const tokens = prof ? num(prof.kv_tokens) : null;
      const tag = (t) => `<span class="m-tag">${t}</span>`;
      const bRow = (name, val, t) =>
        `<tr><td style="text-align:left">${name}${t ? " " + tag(t) : ""}</td><td>${val}</td></tr>`;
      const rows = [
        bRow("NPU HBM(名义)", F.fmtGiB(nominal), "设备表"),
        bRow("− OS 预留", "−" + F.fmtGiB(osRes), "推算(名义−设备总量)"),
        bRow("= 设备可见总量", F.fmtGiB(m.hbmTotal), "实测"),
        bRow("× gpu_memory_utilization", "×" + F.fmtNum(m.util, 2), "日志配置"),
        bRow("= vLLM 预算", F.fmtGiB(m.budget), "实测(日志)"),
        bRow("− 权重(每卡)", "−" + F.fmtGiB(m.weights), "实测"),
        bRow("− 峰值激活", "−" + F.fmtGiB(m.act), "实测"),
        bRow("− non-torch", "−" + F.fmtGiB(m.nonTorch), "实测"),
        bRow("= 可用 KV(每卡)", F.fmtGiB(m.kv) +
          ` <span class="m-calc">(${F.fmtGiB(c.available_kv_gb)} 估算)</span>`, "实测"),
      ];
      if (tokens !== null) {
        rows.push(bRow("KV Cache Size", F.fmtTokens(tokens) +
          ` <span class="m-calc">(${F.fmtTokens(c.kv_cache_size)} 估算)</span>`, "实测"));
      }
      // PP/TP 多 worker:逐 stage 实测表(绑定 = 可用 KV 最小的 rank)
      let stageTable = "";
      const stages = [];
      for (const l of memLines) {
        const st = (l.worker || "").replace(/^Worker_/, "").replace(/_TP\d+(_EP\d+)?$/, "");
        let row = stages.find((s) => s.stage === st);
        if (!row) { row = { stage: st, lines: [] }; stages.push(row); }
        row.lines.push(l);
      }
      const minKv = Math.min(...memLines.map((l) => l.kv));
      if (stages.length > 1 || memLines.length > 1) {
        const trs = stages.map((s) => {
          const l = s.lines[0];
          const binding = l.kv === minKv ? ' <span class="m-tag">绑定</span>' : "";
          return `<tr><td style="text-align:left">${esc(s.stage)} ×${s.lines.length} rank${binding}</td>` +
            `<td>w ${F.fmtNum(l.weights, 2)} · act ${F.fmtNum(l.act, 2)} · nt ${F.fmtNum(l.nonTorch, 2)}` +
            ` · KV ${F.fmtNum(l.kv, 2)} GiB</td></tr>`;
        }).join("");
        stageTable = `<table class="data"><thead><tr><th style="text-align:left">逐 stage 实测(worker.py:819)</th>` +
          `<th>权重 / 激活 / non-torch / 可用 KV(GiB)</th></tr></thead><tbody>${trs}</tbody></table>`;
      }
      html = donutHtmlMeasured({
        hbm: m.hbmTotal, hbmSrc: "实测", weight: m.weights, avail: m.kv,
        actNt: null, act: m.act, nonTorch: m.nonTorch,
        rest: Math.max(0, m.hbmTotal - m.weights - m.kv - m.act - m.nonTorch),
      }) +
        `<p class="hint">口径:服务化日志 worker.py:819 全组件实测(OS 预留=名义−设备可见总量);链取首个上报 worker,PP 逐 stage 见下表,绑定 rank 决定池容量。</p>` +
        `<table class="data"><thead><tr><th style="text-align:left">项目</th><th>数值</th></tr></thead>` +
        `<tbody>${rows.join("")}</tbody></table>` + stageTable;
    } else if (avail !== null && weightMeas !== null) {
      const hbmLog = prof ? num(prof.npu_hbm_gib) : null;
      const nonTorch = prof ? num(prof.non_torch_gib) : null;
      const hbm = hbmLog !== null ? hbmLog : kv.npu_hbm_gb;
      const util = c.gpu_memory_utilization;
      // 推算链(vLLM 记账口径,自洽):预算=HBM×util;激活(+nt)=预算−权重−可用KV
      const budget = hbm * util;
      const actNt = Math.max(0, budget - weightMeas - avail - (nonTorch !== null ? nonTorch : 0));
      const rest = Math.max(0, hbm - weightMeas - avail - actNt - (nonTorch !== null ? nonTorch : 0));
      const tokens = prof ? num(prof.kv_tokens) : null;
      const m = { hbm, hbmSrc: hbmLog !== null ? "实测" : "设备表", util, weight: weightMeas,
        weightSrc: wTake !== null ? "实测" : "实测(绑定 rank)", nonTorch, avail, actNt, rest, budget };
      const tag = (t) => `<span class="m-tag">${t}</span>`;
      const bRow = (name, val, t) =>
        `<tr><td style="text-align:left">${name}${t ? " " + tag(t) : ""}</td><td>${val}</td></tr>`;
      const rows = [
        bRow("NPU HBM", F.fmtGiB(m.hbm), m.hbmSrc),
        bRow("× gpu_memory_utilization", "×" + F.fmtNum(util, 2), "日志配置"),
        bRow("= vLLM 预算", F.fmtGiB(budget), "推算"),
        bRow("− 权重(每卡)", "−" + F.fmtGiB(m.weight), m.weightSrc),
      ];
      if (nonTorch !== null) {
        rows.push(bRow("− non-torch", "−" + F.fmtGiB(nonTorch), "实测"));
        rows.push(bRow("− 峰值激活", "−" + F.fmtGiB(actNt), "推算"));
      } else {
        rows.push(bRow("− 峰值激活 + non-torch", "−" + F.fmtGiB(actNt), "推算"));
      }
      rows.push(bRow("= 可用 KV(每卡)", F.fmtGiB(m.avail) +
        ` <span class="m-calc">(${F.fmtGiB(c.available_kv_gb)} 估算)</span>`, "实测"));
      if (tokens !== null) {
        rows.push(bRow("KV Cache Size", F.fmtTokens(tokens) +
          ` <span class="m-calc">(${F.fmtTokens(c.kv_cache_size)} 估算)</span>`, "实测"));
      }
      html = donutHtmlMeasured(m) +
        `<p class="hint">口径:服务化日志实测(vLLM 记账;PP 部署取首个上报 worker,权重取最大 rank);「推算」行由实测值反解,链路自洽。</p>` +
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
      html = donutHtml(kv, c) +
        `<table class="data"><thead><tr><th style="text-align:left">项目</th><th>数值</th></tr></thead>` +
        `<tbody>${budget.join("")}</tbody></table>`;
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

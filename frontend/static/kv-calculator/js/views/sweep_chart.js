/* sweep_chart.js — C2 前缀命中率 × 有效并发曲线(内联 SVG + crosshair tooltip)。
   规范:单系列无图例(标题即名);2px 线圆角;r≥4 端点带 2px 表面色环;
   hairline 参考线(max_num_seqs);tooltip 用 textContent,值为主、标签为辅。 */
;(function (global) {
  "use strict";
  const KVC = (global.KVC = global.KVC || {});
  const F = KVC.format;
  const { dget } = KVC.util;

  const W = 760, H = 300, PAD = { t: 16, r: 76, b: 34, l: 56 };

  function esc(s) { return F.escapeHtml(String(s)); }

  function render(kv) {
    const ec = dget(kv.combinations[0], "effective_concurrency", null);
    const host = document.getElementById("sweep-chart");
    if (!ec || !ec.sweep || !ec.sweep.length) { host.innerHTML = "<p class='hint'>无并发扫描数据</p>"; return; }
    const sweep = ec.sweep;
    const isV4 = Boolean(kv.v4_structural);
    const plotW = W - PAD.l - PAD.r, plotH = H - PAD.t - PAD.b;

    const yMax = Math.max(...sweep.map((s) => s.effective_concurrency), 1) * 1.12;
    const x = (p) => PAD.l + p * plotW;
    const y = (v) => PAD.t + plotH - (v / yMax) * plotH;

    // 网格 + 轴刻度
    let grid = "";
    const yTicks = 4;
    for (let i = 0; i <= yTicks; i++) {
      const v = (yMax / yTicks) * i;
      const gy = y(v).toFixed(1);
      grid += `<line x1="${PAD.l}" y1="${gy}" x2="${W - PAD.r}" y2="${gy}" stroke="var(--gridline)" stroke-width="1"/>` +
        `<text x="${PAD.l - 8}" y="${(+gy + 4).toFixed(1)}" text-anchor="end" class="tick">${F.fmtNum(v, 0)}</text>`;
    }
    for (let p = 0; p <= 1.001; p += 0.2) {
      const gx = x(Math.min(1, p)).toFixed(1);
      grid += `<line x1="${gx}" y1="${PAD.t}" x2="${gx}" y2="${H - PAD.b}" stroke="var(--gridline)" stroke-width="1"/>` +
        `<text x="${gx}" y="${H - PAD.b + 16}" text-anchor="middle" class="tick">${Math.round(p * 100)}%</text>`;
    }

    // max_num_seqs 参考线
    const mns = ec.max_num_seqs;
    let refLine = "";
    let cappedNote = "";
    if (mns && mns < yMax) {
      const ry = y(mns).toFixed(1);
      refLine = `<line x1="${PAD.l}" y1="${ry}" x2="${W - PAD.r}" y2="${ry}" stroke="var(--text-faint)" stroke-width="1"/>` +
        `<text x="${W - PAD.r + 6}" y="${(+ry + 4).toFixed(1)}" class="tick">max_num_seqs=${mns}</text>`;
      const exceed = sweep.filter((s) => s.effective_concurrency > mns).length;
      if (exceed) cappedNote = `<p class="hint">命中率 ≥ ${sweep.find((s) => s.effective_concurrency > mns).hit_rate} 时静态并发超过 max_num_seqs,实际并发受其限制。</p>`;
    }

    // 折线 + 端点
    const pts = sweep.map((s) => [x(s.hit_rate).toFixed(1), y(s.effective_concurrency).toFixed(1)]);
    const path = "M" + pts.map((p) => p.join(",")).join(" L");
    let marks = "";
    for (const s of sweep) {
      marks += `<circle cx="${x(s.hit_rate).toFixed(1)}" cy="${y(s.effective_concurrency).toFixed(1)}" r="4" fill="var(--seq-1)" stroke="var(--surface)" stroke-width="2"/>`;
    }
    // V4:in-flight 预留注记
    const v4Note = isV4
      ? `<p class="hint">V4 口径:concurrency = (nb − mcb×T − shared(p)) / steady(L'),mcb×T 为在飞预留(${dget(ec, "max_concurrent_batches", "")}×${dget(ec, "transient_blocks_runtime", "")})。</p>`
      : "";

    host.innerHTML =
      `<div class="chart-root" id="sweep-root"><svg id="sweep-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="前缀命中率与有效并发曲线">
        <style>
          .tick { font-size: 10px; fill: var(--text-faint); }
        </style>
        ${grid}${refLine}
        <path d="${path}" fill="none" stroke="var(--seq-1)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
        ${marks}
        <text x="${PAD.l}" y="${PAD.t - 4}" class="tick">有效并发(请求数,×DP 为全系统)</text>
        <text x="${W - PAD.r}" y="${H - PAD.b + 30}" text-anchor="end" class="tick">前缀缓存命中率</text>
      </svg></div>
      <div class="chart-tooltip" id="sweep-tip" hidden></div>
      ${cappedNote}${v4Note}`;

    initHover(sweep, ec, x, y);
  }

  function initHover(sweep, ec, x, y) {
    const svg = document.getElementById("sweep-svg");
    const tip = document.getElementById("sweep-tip");
    const root = document.getElementById("sweep-root");
    if (!svg || !tip) return;
    let crossIdx = -1;
    const ensureCross = () => {
      if (crossIdx < 0) {
        const l = document.createElementNS("http://www.w3.org/2000/svg", "line");
        l.setAttribute("stroke", "var(--text-faint)");
        l.setAttribute("stroke-width", "1");
        l.id = "sweep-cross";
        svg.appendChild(l);
        crossIdx = 1;
      }
      return document.getElementById("sweep-cross");
    };
    const move = (ev) => {
      const rect = svg.getBoundingClientRect();
      const vx = (ev.clientX - rect.left) / rect.width * W;
      const p = Math.max(0, Math.min(1, (vx - PAD.l) / (W - PAD.l - PAD.r)));
      // 就近吸附
      let best = sweep[0], bd = 9;
      for (const s of sweep) {
        const d = Math.abs(s.hit_rate - p);
        if (d < bd) { bd = d; best = s; }
      }
      const cross = ensureCross();
      cross.setAttribute("x1", x(best.hit_rate));
      cross.setAttribute("x2", x(best.hit_rate));
      cross.setAttribute("y1", PAD.t);
      cross.setAttribute("y2", H - PAD.b);
      // tooltip:值为主(textContent 构造)
      tip.textContent = "";
      const title = document.createElement("div");
      title.className = "tt-title";
      title.textContent = `命中率 ${(best.hit_rate * 100).toFixed(0)}%`;
      tip.appendChild(title);
      const addRow = (k, v) => {
        const r = document.createElement("div");
        const kl = document.createElement("span");
        kl.textContent = k + ":";
        kl.style.color = "var(--text-muted)";
        kl.style.marginRight = "6px";
        const vv = document.createElement("strong");
        vv.textContent = v;
        r.appendChild(kl); r.appendChild(vv);
        tip.appendChild(r);
      };
      addRow("有效并发", String(best.effective_concurrency));
      addRow("raw", F.fmtNum(dget(best, "raw_concurrency", null), 2));
      if ("shared_prefix_blocks" in best) addRow("共享前缀 blocks", String(best.shared_prefix_blocks));
      if ("private_len" in best) addRow("私有长度 L'", String(best.private_len));
      if ("steady_blocks" in best) addRow("每请求 blocks", String(best.steady_blocks));
      tip.hidden = false;
      const hostRect = root.getBoundingClientRect();
      let tx = ev.clientX - hostRect.left + 14;
      if (tx + 200 > hostRect.width) tx = ev.clientX - hostRect.left - 210;
      tip.style.left = tx + "px";
      tip.style.top = Math.max(0, ev.clientY - hostRect.top - 20) + "px";
    };
    svg.addEventListener("pointermove", move);
    svg.addEventListener("pointerleave", () => { tip.hidden = true; const c = document.getElementById("sweep-cross"); if (c) c.remove(); crossIdx = -1; });
  }

  KVC.sweepChart = { render };
})(globalThis);

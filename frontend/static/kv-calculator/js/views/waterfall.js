/* waterfall.js — C1 显存预算瀑布图(水平瀑布,内联 SVG)。
   规范:bar ≤24px/4px 圆角数据端/基线平根;扣减=muted 灰(去强调角色,直接标签补位);
   小计/起终点=slot1 蓝;hairline 网格;数值标签用 text token 色。 */
;(function (global) {
  "use strict";
  const KVC = (global.KVC = global.KVC || {});
  const F = KVC.format;
  const { dget } = KVC.util;

  const W = 760, ROW = 30, BAR_H = 18, NAME_W = 148, VAL_W = 88;
  const PAD_T = 8, PAD_B = 22, PAD_L = NAME_W, PAD_R = VAL_W;

  function esc(s) { return F.escapeHtml(String(s)); }

  function render(kv) {
    const c = kv.combinations[0];
    // 步骤链:(名称, 类型, 数值) 类型: start|sub|deduct
    const steps = [
      { name: "NPU HBM", type: "start", v: kv.npu_hbm_gb },
      { name: "− OS 预留", type: "deduct", v: c.os_reserved_gb },
      { name: "free HBM", type: "sub", v: c.free_hbm_gb },
      { name: "× util → vLLM 预算", type: "sub", v: c.vllm_budget_gb },
      { name: "− 权重/每rank", type: "deduct", v: c.weight_per_npu_gb },
      { name: "− 峰值激活", type: "deduct", v: c.peak_activation_gb },
      { name: "− non-torch", type: "deduct", v: c.non_torch_gb },
      { name: "每 rank KV 预算", type: "sub", v: c.budget_per_npu_gb },
      { name: "可用 KV (≥0)", type: "end", v: c.available_kv_gb },
    ];
    const H = PAD_T + steps.length * ROW + PAD_B;
    const plotW = W - PAD_L - PAD_R;
    const xMax = Math.max(kv.npu_hbm_gb || 0, c.vllm_budget_gb || 0) * 1.02;
    const x = (v) => PAD_L + (Math.max(0, v) / xMax) * plotW;

    // 垂直网格 + x 刻度
    const tickStep = xMax > 100 ? 32 : xMax > 48 ? 16 : 8;
    let grid = "";
    for (let t = 0; t <= xMax; t += tickStep) {
      const gx = x(t).toFixed(1);
      grid += `<line x1="${gx}" y1="${PAD_T}" x2="${gx}" y2="${H - PAD_B}" stroke="var(--gridline)" stroke-width="1"/>` +
        `<text x="${gx}" y="${H - PAD_B + 15}" text-anchor="middle" class="tick">${t}</text>`;
    }

    // bars:deduct 从新值画到旧值;sub/start/end 从 0 画到值
    let bars = "";
    let cursor = 0; // 上一小计的绝对位置
    steps.forEach((s, i) => {
      const y = PAD_T + i * ROW + (ROW - BAR_H) / 2;
      let x0, x1, fill, r;
      if (s.type === "deduct") {
        const from = cursor, to = cursor - s.v;
        x0 = Math.min(x(from), x(to)); x1 = Math.max(x(from), x(to));
        fill = "var(--text-faint)";
        r = 3; // 扣减条较细
      } else {
        x0 = x(0); x1 = x(s.v); cursor = s.v;
        fill = (s.type === "sub") ? "var(--seq-2)" : "var(--seq-1)";
        r = 4;
      }
      const w = Math.max(0.5, x1 - x0);
      // 数据端(右端)4px 圆角,基线(左端)平根
      bars += `<path d="M${x0.toFixed(1)},${y} h${w.toFixed(1)} a${r},${r} 0 0 1 -${r},${r} ` +
        `v${(BAR_H - 2 * r).toFixed(1)} a${r},${r} 0 0 1 -${r},${r} h-${w.toFixed(1)} z" fill="${fill}"/>`;
      // 步骤名(左)与值(右,text token 色)
      const strong = s.type === "start" || s.type === "end";
      bars += `<text x="${PAD_L - 8}" y="${y + BAR_H / 2 + 4}" text-anchor="end" class="lbl${strong ? " strong" : ""}">${esc(s.name)}</text>`;
      const valTxt = (s.type === "deduct" ? "−" : "") + F.fmtNum(s.v, 2);
      bars += `<text x="${(x1 + 6).toFixed(1)}" y="${y + BAR_H / 2 + 4}" class="val${strong ? " strong" : ""}">${esc(valTxt)} GiB</text>`;
      // 连接线:到下一行的 hairline
      if (i < steps.length - 1) {
        const next = steps[i + 1];
        const cx = (s.type === "deduct") ? x(cursor) : x1;
        const cyMid = y + BAR_H + (ROW - BAR_H) / 2;
        bars += `<line x1="${cx.toFixed(1)}" y1="${(y + BAR_H).toFixed(1)}" x2="${cx.toFixed(1)}" y2="${(y + ROW).toFixed(1)}" stroke="var(--gridline)" stroke-width="1"/>`;
      }
    });

    document.getElementById("waterfall").innerHTML =
      `<div class="chart-root"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="显存预算瀑布图">
        <style>
          .tick { font-size: 10px; fill: var(--text-faint); }
          .lbl { font-size: 11.5px; fill: var(--text-muted); }
          .lbl.strong { fill: var(--text); font-weight: 600; }
          .val { font-size: 11px; fill: var(--text-muted); font-variant-numeric: tabular-nums; }
          .val.strong { fill: var(--text); font-weight: 600; }
        </style>
        ${grid}${bars}
      </svg></div>` +
      `<div class="legend">
        <span><span class="swatch" style="background:var(--seq-1)"></span>HBM / 可用 KV</span>
        <span><span class="swatch" style="background:var(--seq-2)"></span>小计(free / vLLM 预算 / KV 预算)</span>
        <span><span class="swatch" style="background:var(--text-faint)"></span>扣减项</span>
        <span>单位:GiB / 每 rank(A3 按 die)</span>
      </div>`;
  }

  KVC.waterfall = { render };
})(globalThis);

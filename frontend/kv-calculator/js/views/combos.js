/* combos.js — C3 并行组合对比:TP 候选勾选 → 逐组合全链路评估 → 可排序表。
   micro-bar 为单一 fixed 色(accent)宽度编码,不做值的二次着色。 */
;(function (global) {
  "use strict";
  const KVC = (global.KVC = global.KVC || {});
  const F = KVC.format;
  const { dget } = KVC.util;

  const COLS = [
    { key: "label", label: "组合", fmt: null },
    { key: "weight_per_npu_gb", label: "权重/rank (GiB)", fmt: (v) => F.fmtNum(v, 2) },
    { key: "budget_per_npu_gb", label: "KV 预算 (GiB)", fmt: (v) => F.fmtNum(v, 2) },
    { key: "available_kv_gb", label: "可用 KV (GiB)", fmt: null, bar: true },
    { key: "num_blocks", label: "blocks", fmt: (v) => F.fmtNum(v, 0) },
    { key: "kv_pool_tokens", label: "池 tokens", fmt: (v) => F.fmtTokens(v) },
    { key: "max_concurrency_vllm", label: "并发 vLLM", fmt: (v) => F.fmtNum(v, 2) },
    { key: "max_concurrency_typical", label: "并发 typical", fmt: (v) => v === undefined ? "—" : String(v) },
    { key: "max_concurrency_memory", label: "并发 admission", fmt: (v) => String(v) },
  ];

  const state = { selected: new Set(), sortKey: "label", sortDir: 1, lastResult: null };

  function tpCandidates(kv, input) {
    // world_size 的因子(升序)
    let world = 0;
    try {
      world = KVC.device.resolveWorldSize(Math.trunc(input.num_npus || 0), input.device_type).world_size;
    } catch (e) { return []; }
    const out = [];
    for (let t = 1; t <= world; t++) if (world % t === 0) out.push(t);
    return out;
  }

  function render(kv, input, recomputeWithTp) {
    const host = document.getElementById("combos");
    state.lastResult = { kv, input, recomputeWithTp };
    const candidates = tpCandidates(kv, input);
    const currentTp = kv.combinations[0].tp;
    // 模型/卡数切换后过滤陈旧 TP,只保留仍是因子的选择
    state.selected = new Set([...state.selected].filter((tp) => candidates.includes(tp)));
    if (!state.selected.size) state.selected.add(currentTp);

    // 候选勾选行
    const checks = candidates.map((tp) =>
      `<label class="chip" style="cursor:pointer">
        <input type="checkbox" data-tp="${tp}" ${state.selected.has(tp) ? "checked" : ""}> TP${tp}
      </label>`).join("");
    host.innerHTML =
      `<p class="hint">勾选 TP 候选逐组合评估(其他参数不变;DP=world/TP,MoE 自动 EP=DP×TP)。当前组合 TP${currentTp}。</p>
       <div class="chips" style="padding:0 0 8px" id="combo-checks">${checks}</div>
       <div id="combo-table"></div>`;
    host.querySelectorAll("#combo-checks input").forEach((cb) => {
      cb.addEventListener("change", () => {
        const tp = Math.trunc(cb.dataset.tp);
        if (cb.checked) state.selected.add(tp); else state.selected.delete(tp);
        renderTable();
      });
    });
    renderTable();
  }

  function renderTable() {
    const { kv, input, recomputeWithTp } = state.lastResult;
    const tableHost = document.getElementById("combo-table");
    if (!tableHost) return;
    const currentTp = kv.combinations[0].tp;
    const rows = [];
    for (const tp of [...state.selected].sort((a, b) => a - b)) {
      let r, err = null;
      if (tp === currentTp) r = kv.combinations[0];
      else {
        try { r = recomputeWithTp(tp).combinations[0]; }
        catch (e) { err = String(e.message || e); }
      }
      rows.push({ tp, r, err });
    }
    const maxAvail = Math.max(...rows.map((x) => (x.r ? x.r.available_kv_gb : 0)), 1e-9);
    // 排序
    rows.sort((a, b) => {
      const av = a.r ? a.r[state.sortKey] : undefined, bv = b.r ? b.r[state.sortKey] : undefined;
      if (av === undefined && bv === undefined) return 0;
      if (av === undefined) return 1;
      if (bv === undefined) return -1;
      const cmp = (typeof av === "number" && typeof bv === "number") ? av - bv : String(av).localeCompare(String(bv));
      return cmp * state.sortDir;
    });
    const head = COLS.map((c) =>
      `<th class="sortable-th${state.sortKey === c.key ? (state.sortDir > 0 ? " sort-asc" : " sort-desc") : ""}" data-key="${c.key}">${F.escapeHtml(c.label)}</th>`).join("");
    const body = rows.map((row) => {
      if (row.err) {
        return `<tr><td colspan="${COLS.length}" style="text-align:left;color:var(--danger)">TP${row.tp}:${F.escapeHtml(row.err)}</td></tr>`;
      }
      const r = row.r;
      return "<tr" + (row.tp === currentTp ? ' class="current-combo"' : "") + ">" + COLS.map((c) => {
        const v = r[c.key];
        if (c.bar) {
          const pct = Math.max(0, Math.min(100, (v / maxAvail) * 100));
          return `<td><span class="microbar"><div style="width:${pct.toFixed(1)}%"></div></span> ${F.fmtNum(v, 2)}</td>`;
        }
        if (c.fmt) return `<td>${c.fmt(v)}</td>`;
        return `<td style="text-align:left">${F.escapeHtml(v === null || v === undefined ? "—" : String(v))}</td>`;
      }).join("") + "</tr>";
    }).join("");
    tableHost.innerHTML =
      `<table class="data"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
    tableHost.querySelectorAll("th.sortable-th").forEach((th) => {
      th.addEventListener("click", () => {
        const k = th.dataset.key;
        if (state.sortKey === k) state.sortDir = -state.sortDir;
        else { state.sortKey = k; state.sortDir = 1; }
        renderTable();
      });
    });
  }

  KVC.combos = { render };
})(globalThis);

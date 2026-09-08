/* app.js — UI 编排:模型家族→模型级联选择、表单构建/绑定、重算、错误条、chips、主题、壳 postMessage。 */
;(function (global) {
  "use strict";
  const KVC = (global.KVC = global.KVC || {});
  const F = KVC.format;
  const { dget } = KVC.util;
  const D = KVC.device;

  const QUANT_OPTIONS = ["bf16", "w8a8", "w4a8", "fp8"];

  const state = {
    currentModel: null,   // KVC.MODELS.families[].models[] 条目
    customConfig: null,   // 用户粘贴/上传的 model_config(替换所选模型的)
    result: null,
    error: null,
    profiling: null,      // 壳转发的 Profiling 摘要(不含 CSV)
  };

  // ---------- 表单字段定义 ----------
  const BASIC_FIELDS = [
    { key: "quantization", label: "量化格式", type: "select", options: QUANT_OPTIONS },
    { key: "device_type", label: "设备类型", type: "select", options: ["A2", "A3", "950PR", "950DT"] },
    { key: "num_npus", label: "NPU 卡数", type: "number", min: 1, step: 1 },
    { key: "input_len", label: "输入长度 (tokens)", type: "number", min: 1, step: 1 },
    { key: "output_len", label: "输出长度 (tokens)", type: "number", min: 0, step: 1 },
  ];
  const SERVING_FIELDS = [
    { key: "tp", label: "TP+EP", type: "number", min: 1, step: 1, derived: "derivedWorld" },
    { key: "dp", label: "DP", type: "ro", optional: "= world ÷ TP" },
    { key: "max_model_len", label: "max_model_len", type: "number", step: 1, optional: "空=按 config/seq 回退" },
    { key: "max_num_seqs", label: "max_num_seqs", type: "number", step: 1, optional: "空=defaults(128)" },
    { key: "max_num_batched_tokens", label: "max_num_batched_tokens", type: "number", step: 1, optional: "空=defaults" },
    { key: "gpu_memory_utilization", label: "gpu_memory_utilization", type: "number", min: 0.1, max: 0.99, step: 0.01 },
    { key: "block_size", label: "block_size (V4)", type: "number", step: 1, optional: "空=缺省(V4→32)" },
    { key: "num_speculative_tokens", label: "MTP spec tokens", type: "number", min: 0, step: 1, optional: "0=不启用" },
    { key: "prefix_caching", label: "prefix caching", type: "tri", triLabels: ["默认", "强制开", "强制关"] },
    { key: "async_scheduling", label: "async scheduling", type: "tri", triLabels: ["默认", "强制开", "强制关"] },
    { key: "enable_sparse_sfa_c8", label: "DSA sfa_c8", type: "check" },
    { key: "enable_sparse_li_c8", label: "DSA li_c8", type: "check" },
  ];
  const ADV_FIELDS = [
    { key: "os_reserved_gb", label: "os_reserved_gb", type: "number", step: 0.1, optional: "空=3.5" },
    { key: "peak_activation_gb", label: "peak_activation_gb", type: "number", step: 0.1, optional: "空=1.8" },
    { key: "peak_activation_gb_v4", label: "peak_activation_gb_v4", type: "number", step: 0.1, optional: "空=按 defaults" },
    { key: "non_torch_gb", label: "non_torch_gb", type: "number", step: 0.1, optional: "空=按设备表" },
    { key: "kv_dtype_bytes_default", label: "kv_dtype_bytes", type: "number", step: 1, optional: "空=2(bf16)" },
    { key: "v4_non_torch_gb", label: "v4_non_torch_gb", type: "number", step: 0.01, optional: "空=按 defaults" },
  ];

  // ---------- DOM helpers ----------
  function el(id) { return document.getElementById(id); }
  function fieldHtml(f) {
    const span = f.span2 ? " span2" : "";
    const sub = f.optional ? `<span class="derived">${F.escapeHtml(f.optional)}</span>`
      : (f.derived ? `<span class="derived" id="d-${f.derived}"></span>` : "");
    if (f.type === "check") {
      // 勾选行:框与文字内联、垂直居中;不设顶部 label,整行可点
      return `<div class="field check-field${span}" id="fw-${f.key}">` +
        `<label class="check-row" for="f-${f.key}"><input type="checkbox" id="f-${f.key}">` +
        `<span>${F.escapeHtml(f.label)}</span></label>${sub}</div>`;
    }
    let input;
    if (f.type === "select") {
      input = `<select id="f-${f.key}">` + f.options.map((o) => {
        const v = typeof o === "object" ? o.value : o;
        const l = typeof o === "object" ? o.label : o;
        return `<option value="${F.escapeAttr(v)}">${F.escapeHtml(l)}</option>`;
      }).join("") + `</select>`;
    } else if (f.type === "ro") {
      // 只读派生值(如 DP = world ÷ TP),由 updateDerived 填充
      input = `<input type="number" id="f-${f.key}" disabled title="派生值,由 卡数 ÷ TP 自动计算">`;
    } else if (f.type === "tri") {
      input = `<select id="f-${f.key}">` + f.triLabels.map((l, i) => `<option value="${i}">${F.escapeHtml(l)}</option>`).join("") + `</select>`;
    } else {
      input = `<input type="${f.type === "number" ? "number" : "text"}" id="f-${f.key}"` +
        (f.min !== undefined ? ` min="${f.min}"` : "") +
        (f.max !== undefined ? ` max="${f.max}"` : "") +
        (f.step !== undefined ? ` step="${f.step}"` : "") + `>`;
    }
    return `<div class="field${span}" id="fw-${f.key}"><label for="f-${f.key}">${F.escapeHtml(f.label)}</label>${input}${sub}</div>`;
  }

  function buildForm() {
    el("form-basic").innerHTML = BASIC_FIELDS.map(fieldHtml).join("");
    el("form-serving").innerHTML = SERVING_FIELDS.map(fieldHtml).join("");
    el("form-advanced").innerHTML = ADV_FIELDS.map(fieldHtml).join("");
    const handler = () => scheduleRecompute();
    for (const f of [...BASIC_FIELDS, ...SERVING_FIELDS, ...ADV_FIELDS]) {
      const node = el("f-" + f.key);
      node.addEventListener("change", handler);
      if (f.type === "text" || f.type === "number") node.addEventListener("input", handler);
    }
  }

  // ---------- 模型家族 → 模型 级联 ----------
  function buildModelSelects() {
    const fams = KVC.MODELS.families;
    el("family-select").innerHTML = fams.map((f) =>
      `<option value="${F.escapeAttr(f.name)}">${F.escapeHtml(f.name)}</option>`).join("");
    el("family-select").addEventListener("change", onFamilyChange);
    el("model-select").addEventListener("change", onModelChange);
    if (fams.length) {
      el("family-select").value = fams[0].name;
      fillModelOptions(fams[0]);
    }
  }

  function fillModelOptions(fam) {
    el("model-select").innerHTML = fam.models.map((m) =>
      `<option value="${F.escapeAttr(m.name)}">${F.escapeHtml(m.name)}</option>`).join("");
    if (fam.models.length) el("model-select").value = fam.models[0].name;
  }

  function currentFamily() {
    const name = el("family-select").value;
    return KVC.MODELS.families.find((f) => f.name === name) || null;
  }

  function onFamilyChange() {
    const fam = currentFamily();
    if (fam) fillModelOptions(fam);
    onModelChange();
  }

  function onModelChange() {
    const fam = currentFamily();
    const name = el("model-select").value;
    state.currentModel = (fam && fam.models.find((m) => m.name === name)) || null;
    state.customConfig = null;
    el("custom-config").value = "";
    const m = state.currentModel;
    el("model-note").textContent = m
      ? ((m.note || "") + (m.compute_name && m.compute_name !== m.name
          ? ` · 引擎按 ${m.compute_name} 口径计算(架构相同)` : ""))
      : "";
    fillFormFromModel();
    scheduleRecompute();
  }

  // ---------- 表单 ↔ input ----------
  // 存储的设备串(a2/a5/…)规范化为下拉显示值(A2/A3/950PR/950DT)
  function deviceDisplay(v) {
    const key = (KVC.device.deviceHbmKey(v || "a2") || "a2").toLowerCase();
    return { "a2": "A2", "a3": "A3", "a5": "950PR", "a5-dt": "950DT" }[key] || "A2";
  }

  function fillFormFromModel() {
    const m = state.currentModel;
    if (!m) return;
    const d = m.defaults || {};
    const serving = d.serving || {};
    // 引擎查表名(compute_name)随选择走,不再暴露可编辑的模型名称字段
    el("f-quantization").value = QUANT_OPTIONS.includes(m.quantization_default)
      ? m.quantization_default : QUANT_OPTIONS[0];
    el("f-device_type").value = deviceDisplay(d.device_type);
    el("f-num_npus").value = d.num_npus !== undefined && d.num_npus !== null ? d.num_npus : "";
    el("f-input_len").value = d.input_len !== undefined && d.input_len !== null ? d.input_len : "";
    el("f-output_len").value = d.output_len !== undefined && d.output_len !== null ? d.output_len : "";
    for (const f of SERVING_FIELDS) {
      const node = el("f-" + f.key);
      if (f.type === "tri") { node.value = "0"; continue; }
      if (f.type === "check") {
        node.checked = Boolean(d[f.key]);
        continue;
      }
      const v = serving[f.key];
      node.value = (v !== undefined && v !== null) ? v : "";
    }
    for (const f of ADV_FIELDS) el("f-" + f.key).value = "";
  }

  function numFromForm(key) {
    const raw = el("f-" + key).value;
    if (raw === "" || raw === null) return null;
    const v = Number(raw);
    return Number.isFinite(v) ? v : null;
  }

  function buildEffInput() {
    const m = state.currentModel;
    const base = (m && m.defaults) || {};
    const baseServing = base.serving || {};
    const serving = Object.assign({}, baseServing);
    // 数值字段:非空覆盖,空=删键(走引擎回退链)
    for (const k of ["max_model_len", "max_num_seqs", "max_num_batched_tokens", "gpu_memory_utilization", "block_size"]) {
      const v = numFromForm(k);
      if (v !== null) serving[k] = v;
      else delete serving[k];
    }
    const tp = numFromForm("tp");
    if (tp !== null) serving.tp = Math.trunc(tp);
    const spec = numFromForm("num_speculative_tokens");
    serving.num_speculative_tokens = spec !== null ? Math.trunc(spec) : 0;
    // EP 恒等于 TP(TP+EP 单字段表达),MoE 恒发 --enable-expert-parallel
    serving.ep = Math.trunc(serving.tp || 1);
    serving.enable_expert_parallel = true;   // 仅 Deploy Config 消费,引擎忽略
    // 三态:默认=模型参考默认(保留 base 值)
    const prefixSel = el("f-prefix_caching").value;
    const asyncSel = el("f-async_scheduling").value;
    let enablePrefix = ("enable_prefix_caching" in base) ? base.enable_prefix_caching : null;
    if (prefixSel === "1") enablePrefix = true;
    if (prefixSel === "2") enablePrefix = false;
    if (asyncSel === "1") serving.async_scheduling = true;
    else if (asyncSel === "2") serving.async_scheduling = false;

    return {
      // 模型名来自所选模型的 compute_name(R1→V3 等架构相同者映射到命中参数表/override 的名字)
      model: (m && (m.compute_name || m.name)) || "",
      quantization: el("f-quantization").value,
      device_type: el("f-device_type").value,
      num_npus: numFromForm("num_npus"),
      input_len: numFromForm("input_len"),
      output_len: numFromForm("output_len"),
      serving: serving,
      enable_prefix_caching: enablePrefix,
      enable_sparse_sfa_c8: el("f-enable_sparse_sfa_c8").checked,
      enable_sparse_li_c8: el("f-enable_sparse_li_c8").checked,
      model_config: state.customConfig !== null ? state.customConfig
        : ((m && m.model_config) || null),
    };
  }

  function buildDefaultsOverride() {
    const base = KVC.DATA.memoryDefaults;
    const merged = Object.assign({}, base);
    let touched = false;
    for (const f of ADV_FIELDS) {
      const v = numFromForm(f.key);
      if (v !== null) { merged[f.key] = v; touched = true; }
    }
    return touched ? merged : null;
  }

  // ---------- 重算 ----------
  let rafPending = false;
  function scheduleRecompute() {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => { rafPending = false; recompute(); });
  }

  /** DSA c8 开关仅对 DSA 架构(index_topk 且无 compress_ratios)生效:按 config 判定显隐。 */
  function isDsaConfig() {
    const raw = state.customConfig !== null ? state.customConfig
      : (state.currentModel && state.currentModel.model_config);
    if (!raw) return false;
    let inner = KVC.profile.unwrapModelConfig(raw);
    for (const nest of ["text_config", "llm_config", "language_config"]) {
      if (typeof (inner || {})[nest] === "object" && inner[nest] !== null) { inner = inner[nest]; break; }
    }
    if (!inner || typeof inner !== "object") return false;
    const hasV4 = Array.isArray(inner.compress_ratios) && inner.compress_ratios.length > 0;
    return Boolean(inner.index_topk) && !hasV4;
  }

  /** DSA c8 开关仅对 DSA 架构(index_topk 且无 compress_ratios)生效:
   *  非 DSA 模型保持可见但禁用置灰(不可勾选),并清掉遗留勾选状态。 */
  function updateC8Availability() {
    const dsa = isDsaConfig();
    for (const k of ["enable_sparse_sfa_c8", "enable_sparse_li_c8"]) {
      const node = el("f-" + k);
      const w = el("fw-" + k);
      if (node) {
        node.disabled = !dsa;
        if (!dsa) node.checked = false;
        node.title = dsa ? "" : "仅 DSA 架构(GLM-5.x / DeepSeek-V3.2)生效";
      }
      if (w) w.classList.toggle("is-disabled", !dsa);
    }
  }

  function recompute() {
    updateDerived();
    updateC8Availability();
    const input = buildEffInput();
    const overrides = {};
    const defaultsOv = buildDefaultsOverride();
    if (defaultsOv) overrides.defaults = defaultsOv;
    let result = null, error = null;
    try {
      result = KVC.evaluate.evaluateFromConfig(JSON.parse(JSON.stringify(input)), overrides);
    } catch (e) {
      error = String(e.message || e);
    }
    state.result = result;
    state.error = error;
    KVC.deployConfig.render(input);   // 错误时也展示(记录本次尝试的配置)
    if (error) {
      el("error-bar").hidden = false;
      el("error-bar").textContent = "计算失败:" + error;
      KVC.kpi.renderError();
      for (const v of ["weight-split", "kv-memory", "sweep-chart", "structure"]) el(v).innerHTML = "";
      el("branch-chips").hidden = true;
    } else {
      el("error-bar").hidden = true;
      renderChips(result, input);
      KVC.kpi.render(result);
      KVC.structure.renderWeightSplit(result);
      KVC.kvMemory.render(result);
      KVC.sweepChart.render(result);
      KVC.structure.render(result);
    }
  }

  function updateDerived() {
    const npus = numFromForm("num_npus");
    const device = el("f-device_type").value;
    const tp = numFromForm("tp");
    const node = el("d-derivedWorld");
    const dpNode = el("f-dp");
    let dp = null;
    if (npus !== null && npus > 0) {
      try {
        const topo = D.resolveWorldSize(Math.trunc(npus), device);
        if (node) node.textContent = `world=${topo.world_size}`;
        if (tp && topo.world_size % Math.trunc(tp) === 0) {
          dp = Math.floor(topo.world_size / Math.trunc(tp));
        }
      } catch (e) { if (node) node.textContent = ""; }
    } else if (node) {
      node.textContent = "";
    }
    if (dpNode) dpNode.value = (dp !== null && Number.isFinite(dp)) ? dp : "";
  }

  function renderChips(kv, input) {
    const c = kv.combinations[0];
    const chips = [];
    if (kv.v4_structural) chips.push(`<span class="chip branch">V4 结构口径</span>`);
    else if (kv.glm_dsa_structural) chips.push(`<span class="chip branch">GLM-DSA 结构口径</span>`);
    else chips.push(`<span class="chip branch">GQA 单常数口径</span>`);
    const dm = state.currentModel;
    if (dm) {
      chips.push(`<span class="chip">${F.escapeHtml(dm.name)}</span>`);
    }
    chips.push(`<span class="chip">${F.escapeHtml(kv.quantization || "")}</span>`);
    let worldTxt = "";
    if (input.num_npus && input.num_npus > 0) {
      try { worldTxt = ` · world ${D.resolveWorldSize(Math.trunc(input.num_npus), input.device_type).world_size}`; } catch (e) { worldTxt = ""; }
    }
    chips.push(`<span class="chip">${F.escapeHtml(String(kv.device_type || ""))} × ${F.escapeHtml(String(input.num_npus || "?"))} 卡${worldTxt}</span>`);
    chips.push(`<span class="chip">${F.escapeHtml(c.label || "")}</span>`);
    if (kv.mtp_runtime_enabled) chips.push(`<span class="chip">MTP ${kv.num_speculative_tokens}</span>`);
    chips.push(`<span class="chip kv-src">${F.escapeHtml(KVC.format.sourceZh(kv.kv_bytes_source))}</span>`);
    if (state.customConfig !== null) chips.push(`<span class="chip">自定义 config</span>`);
    el("branch-chips").innerHTML = chips.join("");
    el("branch-chips").hidden = false;
  }

  // ---------- 自定义模型 ----------
  function initCustomConfig() {
    el("custom-config").addEventListener("change", () => {
      const text = el("custom-config").value.trim();
      if (!text) { state.customConfig = null; scheduleRecompute(); return; }
      try {
        const parsed = JSON.parse(text);
        state.customConfig = parsed;
        el("custom-config").style.borderColor = "";
      } catch (e) {
        state.customConfig = null;
        el("custom-config").style.borderColor = "var(--danger)";
      }
      scheduleRecompute();
    });
    el("custom-config-file").addEventListener("change", (ev) => {
      const file = ev.target.files && ev.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => { el("custom-config").value = String(reader.result); el("custom-config").dispatchEvent(new Event("change")); };
      reader.readAsText(file);
    });
    el("btn-custom-clear").addEventListener("click", () => {
      el("custom-config").value = "";
      el("custom-config-file").value = "";
      el("custom-config").dispatchEvent(new Event("change"));
    });
  }

  // ---------- 主题 / 重置 / footer ----------
  function selectByName(name) {
    const want = String(name || "").trim();
    if (!want) return false;
    const fams = KVC.MODELS.families || [];
    for (let i = 0; i < fams.length; i++) {
      const fam = fams[i];
      const m = (fam.models || []).find((x) => x.name === want || x.compute_name === want);
      if (!m) continue;
      el("family-select").value = fam.name;
      fillModelOptions(fam);
      el("model-select").value = m.name;
      onModelChange();
      return true;
    }
    return false;
  }

  /** 壳 postMessage(pae-memory-init)转发:按 Profiling 摘要预填表单。 */
  function applyProfiling(msg) {
    if (!msg || typeof msg !== "object") return;
    state.profiling = {
      modelId: msg.modelId || msg.model || null,
      dp: msg.dp,
      tp: msg.tp,
      pp: msg.pp,
      ep: msg.ep,
      source: msg.source || "profiling",
    };
    if (state.profiling.modelId) selectByName(state.profiling.modelId);
    const tp = Number(msg.tp);
    const dp = Number(msg.dp);
    if (tp > 0) el("f-tp").value = String(Math.trunc(tp));
    if (dp > 0 && tp > 0) el("f-num_npus").value = String(Math.trunc(dp) * Math.trunc(tp));
    scheduleRecompute();
  }

  function initMisc() {
    const qTheme = new URLSearchParams(location.search).get("theme");
    if (qTheme === "light" || qTheme === "dark") document.body.dataset.theme = qTheme;
    else {
      const saved = localStorage.getItem("kvc-theme");
      if (saved === "light" || saved === "dark") document.body.dataset.theme = saved;
    }
    el("btn-theme").addEventListener("click", () => {
      const cur = document.body.dataset.theme === "dark" ? "dark" : "light";
      const next = cur === "dark" ? "light" : "dark";
      document.body.dataset.theme = next;
      localStorage.setItem("kvc-theme", next);
    });
    el("btn-reset").addEventListener("click", () => { fillFormFromModel(); scheduleRecompute(); });
    window.addEventListener("message", (e) => {
      if (e.origin !== location.origin) return;
      const d = e.data;
      if (!d || typeof d !== "object") return;
      if (d.type === "pae-theme" && d.theme) {
        document.body.dataset.theme = d.theme === "dark" ? "dark" : "light";
      }
      if (d.type === "pae-memory-init") applyProfiling(d);
    });
    // footer
    const notes = dget(KVC.DATA.memoryDefaults, "_notes", null);
    const notesTxt = typeof notes === "string" ? notes : (notes ? JSON.stringify(notes).slice(0, 400) : "");
    el("footer-notes").textContent =
      `数据源:kv-cache-analyse(${KVC.DATA.sourceCommit}) · contentHash ${String(KVC.DATA.contentHash).slice(0, 12)}… · ` +
      (notesTxt ? `口径备注:${notesTxt.slice(0, 200)}` : "");
  }

  function init() {
    buildForm();
    buildModelSelects();
    initCustomConfig();
    initMisc();
    onModelChange();
  }

  KVC.app = { state, init, recompute, buildEffInput, selectModel: onModelChange, selectByName, applyProfiling };
})(globalThis);

document.addEventListener("DOMContentLoaded", () => KVC.app.init());

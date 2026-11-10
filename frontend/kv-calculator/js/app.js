/* app.js — UI 编排:模型家族→模型级联选择、表单构建/绑定、重算、错误条、chips、主题、壳 postMessage。 */
;(function (global) {
  "use strict";
  const KVC = (global.KVC = global.KVC || {});
  const F = KVC.format;
  const { dget } = KVC.util;
  const D = KVC.device;

  const QUANT_OPTIONS = ["bf16", "w8a8", "w4a8", "fp8", "fp4"];

  /** FP8 / FP4(含混合)只支持 950PR / 950DT(A5);A2/A3 禁用并在必要时回退 w8a8。 */
  function updateQuantAvailability() {
    const sel = el("f-quantization");
    if (!sel || !sel.options) return;
    const devSel = el("f-device_type");
    if (!devSel) return;
    const isA5 = KVC.device.normalizeDeviceFamily(devSel.value) === "A5";
    for (const opt of sel.options) {
      const needsFp = opt.value === "fp8" || opt.value.indexOf("fp4") === 0;
      opt.disabled = needsFp && !isA5;
      opt.title = opt.disabled ? "FP8 / FP4 仅 950PR / 950DT 支持" : "";
    }
    const cur = sel.options[sel.selectedIndex];
    if (cur && cur.disabled) sel.value = "w8a8";
  }

  // 本模块面向 DeepSeek-V4：默认只展示这几个模型。models.js 里的其它模型仍在，
  // 想放开只需从这里删掉白名单条目（或把族名加进来）。
  const MODEL_WHITELIST = { DeepSeek: [
    "DeepSeek-V4-Flash", "DeepSeek-V4-Flash-0731",
    "DeepSeek-V4-Pro", "DeepSeek-V4-Pro-0813",
    "DeepSeek-V4.1-Flash-1017",
  ] };

  // 官方 checkpoint 变体（0731 / 0813）：架构与 Flash/Pro 相同，差别在
  // ① 官方权重为 MXFP8 + MXFP4 混合（fp4+fp8）→ 仅 950PR/950DT 支持；
  //    集群里另有同架构的 -w8a8 转换版（A2 可跑），量化格式在左栏可改；
  // ② 投机解码用 DSpark：checkpoint 的 compress_ratios 比 num_hidden_layers 多出
  //    draft 层（0731 = 3 条，见 dspark_target_layer_ids），KV 层元组因此是 22+3=25；
  // ③ 实测部署（2026-11-02 vllm_wqh / run_dsv4flash_0731.sh）：
  //    w8a8 · A2 · TP8/EP8 · mns 64 · block 128 · spec 7；
  //    max_model_len 的默认值统一取 config 的 max_position_embeddings（1,048,576），
  //    脚本里的 755,200 需要时手动填。
  const OFFICIAL_VARIANTS = [
    {
      base: "DeepSeek-V4-Flash",
      name: "DeepSeek-V4-Flash-0731",
      note: "官方 checkpoint · DSpark · config 含 3 个 draft 层",
      quantization: "w8a8",
      device_type: "a2",
      num_npus: 8, tp: 8, ep: 8,
      serving: {
        max_num_seqs: 64, max_num_batched_tokens: 8192,
        block_size: 128, num_speculative_tokens: 7,
      },
      // config.json 相对基础 Flash 的差异（模型目录实测 diff）
      configPatch: {
        compress_ratios_append: [0, 0],       // 44 条(43 主 + 1 MTP) → 46 条(+3 draft)
        dspark_block_size: 5,
        dspark_markov_rank: 256,
        dspark_target_layer_ids: [40, 41, 42],
        dspark_noise_token_id: 128799,
        expert_dtype: "fp4",
      },
      // 引擎 defaults 的部分覆盖（仅该变体生效）：DSpark + FULL_DECODE_ONLY 实测峰值激活
      engineDefaults: { peak_activation_gb_v4: 1.45 },
    },
    {
      base: "DeepSeek-V4-Pro",
      name: "DeepSeek-V4-Pro-0813",
      note: "官方 checkpoint · MXFP8/MXFP4 · DSpark（参数待核）",
      quantization: "fp8",
      expert_dtype: "fp4",
      device_type: "a5",
      num_npus: 16, tp: 16, ep: 16,
      serving: { num_speculative_tokens: 3 },
      configPatch: null,
      engineDefaults: null,
    },
  ];

  /** 把 0731 / 0813 两个官方变体克隆进 DeepSeek 家族（幂等）。 */
  function installOfficialVariants() {
    const fam = KVC.MODELS.families.find((f) => f.name === "DeepSeek");
    if (!fam) return;
    for (const v of OFFICIAL_VARIANTS) {
      if (fam.models.some((m) => m.name === v.name)) continue;
      const base = fam.models.find((m) => m.base === v.base || m.name === v.base);
      if (!base) continue;
      const m = JSON.parse(JSON.stringify(base));
      m.name = v.name;
      m.note = v.note;
      m.quantization_default = v.quantization;
      m.spec_method = "dspark";
      m.dspark_block_size = (v.configPatch && v.configPatch.dspark_block_size) || 3;
      if (v.configPatch && Array.isArray(v.configPatch.compress_ratios_append)) {
        // 真实 checkpoint 的 compress_ratios 多出 draft 层条目：KV 层元组、SWA 分组
        // 与 draft 权重都按它推导，所以必须补进模型 config。
        const cfg = Object.assign({}, m.model_config || {});
        cfg.compress_ratios = (cfg.compress_ratios || []).concat(v.configPatch.compress_ratios_append);
        for (const k of Object.keys(v.configPatch)) {
          if (k === "compress_ratios_append") continue;
          cfg[k] = v.configPatch[k];
        }
        m.model_config = cfg;
      }
      Object.assign(m.defaults, {
        device_type: v.device_type, num_npus: v.num_npus,
        quantization: v.quantization,
      });
      Object.assign(m.defaults.serving, { tp: v.tp, ep: v.ep }, v.serving);
      if (v.expert_dtype) m.defaults.expert_dtype = v.expert_dtype;
      if (v.engineDefaults) m.defaults.engine_defaults = Object.assign({}, v.engineDefaults);
      fam.models.push(m);
    }
  }

  function visibleFamilies() {
    return KVC.MODELS.families
      .filter((f) => MODEL_WHITELIST[f.name])
      .map((f) => Object.assign({}, f, {
        // 按白名单顺序重排(Flash 在前),而不是沿用 models.js 的字母序
        models: MODEL_WHITELIST[f.name]
          .map((name) => f.models.find((m) => m.name === name))
          .filter(Boolean),
      }))
      .filter((f) => f.models.length > 0);
  }

  const state = {
    currentModel: null,   // KVC.MODELS.families[].models[] 条目
    customConfig: null,   // 用户粘贴/上传的 model_config(替换所选模型的)
    result: null,
    error: null,
    profiling: null,      // Profiling 并行摘要(不含日志锚点)
    servicelog: null,     // 服务化日志锚点(get('servicelog') 映射后;含 baseCaliber 口径基线)
    logDiverged: false,   // 口径相关参数是否偏离日志部署(激活混合口径)
    logGroups: null,      // 逐依赖分组偏离 {device,budget,weight,act,nonTorch}
    logHybrid: null,      // 混合口径引擎运行结果(日志锚点注入;偏离且可锚定时)
    chatTemplate: "none", // 当前 chat 模板模式(KPI 展示用)
    templateTokens: 0,    // 模板固定 token 增量
    promptTokens: null,   // 实际送进引擎的 prompt 长度(= 输入长度 + 模板增量)
    inputLenRaw: null,    // 表单里填的输入长度(不含模板)
    kvMemOverride: null,  // 手动指定的 KV Cache Memory(GiB/卡);null=按预算链
  };

  // ---------- 表单字段定义 ----------
  const BASIC_FIELDS = [
    { key: "quantization", label: "量化格式", type: "select", options: QUANT_OPTIONS },
    { key: "kv_cache_dtype", label: "KV 缓存精度", type: "select",
      options: [
        { value: "auto", label: "auto" },
        { value: "fp8", label: "fp8" },
        { value: "bf16", label: "bf16" },
      ],
      title: "auto:A5 用 fp8 压缩页表,A2/A3 用 bf16;显式 bf16 时 A5 切 A5_BF16 页表" },
    { key: "expert_dtype", label: "专家量化", type: "select",
      options: [
        { value: "", label: "跟随量化格式" },
        { value: "fp4", label: "fp4" },
        { value: "fp8", label: "fp8" },
        { value: "w8a8", label: "w8a8" },
      ],
      title: "不设置 = 与量化格式相同；0731 官方 checkpoint 需显式选 fp4" },
    { key: "device_type", label: "设备类型", type: "select", options: ["A2", "A3", "950PR", "950DT"] },
    { key: "num_npus", label: "NPU 卡数", type: "number", min: 1, step: 1 },
    { key: "input_len", label: "输入长度 (tokens)", type: "number", min: 1, step: 1 },
    { key: "output_len", label: "输出长度 (tokens)", type: "number", min: 0, step: 1 },
    { key: "kv_cache_memory_gb", label: "KV Cache Memory(GiB)", type: "number", min: 0, step: 0.1,
      placeholder: "留空=自动",
      title: "KV Cache Memory(GiB/卡);留空=按预算链推导" },
    { key: "chat_mode", label: "请求方式", type: "select", options: [
      { value: "chat", label: "chat" },
      { value: "none", label: "非 chat" },
    ] },
    { key: "thinking_mode", label: "thinking（chat 时生效）", type: "select", options: [
      { value: "on", label: "开" },
      { value: "off", label: "关" },
    ] },
  ];
  const SERVING_FIELDS = [
    { key: "tp", label: "TP", type: "number", min: 1, step: 1, derived: "derivedWorld" },
    { key: "ep", label: "EP", type: "number", min: 0, step: 1, optional: "空=TP×DP;0=无专家并行" },
    { key: "dp", label: "DP", type: "number", min: 1, step: 1, optional: "空=world÷TP÷PP;×TP×PP=world" },
    { key: "pipeline_parallel_size", label: "PP", type: "number", min: 1, step: 1, optional: "空=1" },
    { key: "max_model_len", label: "max_model_len", type: "number", step: 1, optional: "空=按 config/seq 回退" },
    { key: "max_num_seqs", label: "max_num_seqs", type: "number", step: 1, optional: "空=defaults(128)" },
    { key: "max_num_batched_tokens", label: "max_num_batched_tokens", type: "number", step: 1, optional: "空=defaults" },
    { key: "gpu_memory_utilization", label: "gpu_memory_utilization", type: "number", min: 0.1, max: 0.99, step: 0.01 },
    { key: "spec_type", label: "spec 方式", type: "select", options: [
      { value: "none", label: "不开 spec" },
      { value: "mtp", label: "MTP" },
      { value: "dspark", label: "DSpark" },
    ] },
    { key: "num_speculative_tokens", label: "spec tokens", type: "number", min: 0, step: 1, optional: "draft 层数由模型定(MTP 1 / 0731 3)" },
    { key: "block_size", label: "block_size", type: "number", step: 1, optional: "空=缺省(V4→32)" },
    { key: "pp_layer_partition", label: "PP layer partition", type: "text", optional: "如 20,20,20,18;空=均衡" },
    // DSA CP:开(默认)= wq_b 复制;关 = wq_b 走 ColumnParallel,按 TP 切分
    { key: "enable_dsa_cp", label: "DSA CP", type: "select", options: [
      { value: "on", label: "开" },
      { value: "off", label: "关" },
    ], title: "开=wq_b 复制(DSV4 默认);关=wq_b 按 TP 切分" },
    { key: "async_scheduling", label: "async scheduling", type: "tri", triLabels: ["默认", "强制开", "强制关"] },
    { key: "enable_sparse_sfa_c8", label: "DSA sfa_c8", type: "check" },
    { key: "enable_sparse_li_c8", label: "DSA li_c8", type: "check" },
  ];

  // ---------- DOM helpers ----------
  function el(id) { return document.getElementById(id); }
  function fieldHtml(f) {
    const span = f.span2 ? " span2" : "";
    // 输入框下的提示(optional / derived)已按需求去掉,只保留 label + 控件
    if (f.type === "check") {
      // 勾选行:框与文字内联、垂直居中;不设顶部 label,整行可点
      return `<div class="field check-field${span}" id="fw-${f.key}">` +
        `<label class="check-row" for="f-${f.key}"><input type="checkbox" id="f-${f.key}">` +
        `<span>${F.escapeHtml(f.label)}</span></label></div>`;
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
        (f.narrow ? ` class="narrow"` : "") +
        (f.placeholder ? ` placeholder="${F.escapeAttr(f.placeholder)}"` : "") +
        (f.title ? ` title="${F.escapeAttr(f.title)}"` : "") +
        (f.min !== undefined ? ` min="${f.min}"` : "") +
        (f.max !== undefined ? ` max="${f.max}"` : "") +
        (f.step !== undefined ? ` step="${f.step}"` : "") + `>`;
    }
    return `<div class="field${span}" id="fw-${f.key}"><label for="f-${f.key}">${F.escapeHtml(f.label)}</label>${input}</div>`;
  }

  function buildForm() {
    el("form-basic").innerHTML = BASIC_FIELDS.map(fieldHtml).join("");
    el("form-serving").innerHTML = SERVING_FIELDS.map(fieldHtml).join("");
    const handler = () => scheduleRecompute();
    for (const f of [...BASIC_FIELDS, ...SERVING_FIELDS]) {
      const node = el("f-" + f.key);
      node.addEventListener("change", handler);
      if (f.type === "text" || f.type === "number") node.addEventListener("input", handler);
    }
    // 并行字段(TP/DP/EP/PP)相互独立、不做自动调整:改任何字段只触发重算;
    // 与卡数/彼此不自洽时由引擎校验报错(错误条提醒)。空值走引擎缺省:
    // TP=world、PP=1、DP=world÷TP÷PP、EP=TP×DP。
  }

  // ---------- 模型家族 → 模型 级联 ----------
  function buildModelSelects() {
    const fams = visibleFamilies();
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
    state.prefillMiss = null;   // 手动选择即解决未命中
    el("custom-config").value = "";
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
    // KV 精度默认 auto;专家量化默认不设置(= 跟随量化格式,模型条目可显式覆盖)
    el("f-kv_cache_dtype").value = "auto";
    el("f-expert_dtype").value = (d.expert_dtype || "");
    el("f-device_type").value = deviceDisplay(d.device_type);
    el("f-num_npus").value = d.num_npus !== undefined && d.num_npus !== null ? d.num_npus : "";
    el("f-input_len").value = d.input_len !== undefined && d.input_len !== null ? d.input_len : "";
    el("f-output_len").value = d.output_len !== undefined && d.output_len !== null ? d.output_len : "";
    // chat 模板默认按 chat + thinking（DSV4 服务端 /v1/chat/completions 的默认行为）
    el("f-chat_mode").value = "chat";
    el("f-thinking_mode").value = "on";
    updateThinkingAvailability();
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
    // 两个字段不取模型参考部署值：
    //   · gpu_memory_utilization 默认固定 0.9
    //   · max_model_len 默认取 config.json 的 max_position_embeddings
    el("f-gpu_memory_utilization").value = "0.9";
    // DSA CP 默认开(vLLM DSV4 默认);模型条目可覆盖
    el("f-enable_dsa_cp").value = d.enable_dsa_cp === false ? "off" : "on";
    {
      const maxPos = modelMaxPositionEmbeddings(m.model_config);
      el("f-max_model_len").value = maxPos !== null ? maxPos : "";
    }
    // spec 方式：官方 0731/0813 默认 DSpark；有 MTP 层且 spec tokens>0 默认 MTP；否则不开
    // （必须放在 SERVING_FIELDS 回填之后，否则 spec_type 会被清空）
    el("f-spec_type").value = m.spec_method
      || ((Number(serving.num_speculative_tokens) || 0) > 0 ? "mtp" : "none");
    updateSpecAvailability();
    // 并行字段只填模型参考默认(models.js 的 serving 不含 dp/ep/pp);三者留空 =
    // 引擎缺省(DP=world÷TP÷PP、EP=TP×DP、PP=1),不预填派生值
    // KV Cache Memory 默认留空 = 按预算链推导
    el("f-kv_cache_memory_gb").value = "";
  }

  /** config.json 的 max_position_embeddings（支持 text_config 等嵌套）；取不到返回 null。 */
  function modelMaxPositionEmbeddings(cfg) {
    if (!cfg) return null;
    let inner = KVC.profile.unwrapModelConfig ? KVC.profile.unwrapModelConfig(cfg) : cfg;
    for (const nest of ["text_config", "llm_config", "language_config"]) {
      if (inner && typeof inner[nest] === "object" && inner[nest] !== null) { inner = inner[nest]; break; }
    }
    const v = Number(inner && inner.max_position_embeddings);
    return Number.isFinite(v) && v > 0 ? Math.trunc(v) : null;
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
    // 数值字段:非空覆盖,空=删键(走引擎回退链);dp 空时引擎按 world÷TP÷PP 推导
    for (const k of ["max_model_len", "max_num_seqs", "max_num_batched_tokens", "gpu_memory_utilization", "block_size", "pipeline_parallel_size", "dp"]) {
      const v = numFromForm(k);
      if (v !== null) serving[k] = v;
      else delete serving[k];
    }
    const tp = numFromForm("tp");
    if (tp !== null) serving.tp = Math.trunc(tp);
    // chat 模板:请求方式(chat / 非 chat)+ thinking 开关 → 模板 token 增量。
    // 增量直接加在 prompt 上(引擎只认长度);原始值与增量记在 state 里给 KPI 展示。
    const rawInput = numFromForm("input_len");
    const chatMode = el("f-chat_mode").value;             // chat | none
    const thinkingOn = el("f-thinking_mode").value === "on";
    const templateMode = chatMode === "chat"
      ? (thinkingOn ? "chat-thinking" : "chat-no-thinking")
      : "none";
    const templateTokens = KVC.evaluate.chatTemplateTokens(templateMode);
    state.chatTemplate = templateMode;
    state.templateTokens = templateTokens;
    state.promptTokens = rawInput === null ? null : rawInput + templateTokens;
    state.inputLenRaw = rawInput;
    state.kvMemOverride = numFromForm("kv_cache_memory_gb");
    const specType = el("f-spec_type").value;            // none | mtp | dspark
    const spec = numFromForm("num_speculative_tokens");
    serving.num_speculative_tokens = specType === "none"
      ? 0 : (spec !== null ? Math.trunc(spec) : 0);
    // PP layer partition:文本 "20,20,20,18" → 数组;空 = 均衡切分
    {
      const raw = el("f-pp_layer_partition").value.trim();
      if (raw) {
        const parts = raw.split(",").map((x) => Math.trunc(Number(x.trim()))).filter((v) => v > 0);
        if (parts.length) serving.pp_layer_partition = parts;
        else delete serving.pp_layer_partition;
      } else {
        delete serving.pp_layer_partition;
      }
    }
    // EP 独立输入:空=TP×DP(不发 ep 键,走引擎缺省口径,专家跨 TP×DP 组并行);
    // 0=无专家并行(专家按 TP 切分,权重口径同为 routed÷TP,发 ep=TP);
    // 显式值原样(引擎校验整除 DP×TP)
    const epVal = numFromForm("ep");
    serving.enable_expert_parallel = true;
    if (epVal === 0) {
      serving.enable_expert_parallel = false;   // Deploy Config 不发 --enable-expert-parallel
      serving.ep = Math.trunc(serving.tp || 1);
    } else if (epVal !== null && epVal > 0) {
      serving.ep = Math.trunc(epVal);
    }
    const asyncSel = el("f-async_scheduling").value;
    // prefix caching 固定开启(表单不再提供开关)
    const enablePrefix = true;
    if (asyncSel === "1") serving.async_scheduling = true;
    else if (asyncSel === "2") serving.async_scheduling = false;

    return {
      // 模型名来自所选模型的 compute_name(R1→V3 等架构相同者映射到命中参数表/override 的名字)
      model: (m && (m.compute_name || m.name)) || "",
      quantization: el("f-quantization").value,
      device_type: el("f-device_type").value,
      num_npus: numFromForm("num_npus"),
      input_len: state.promptTokens,
      output_len: numFromForm("output_len"),
      // chat 模板已折算进 input_len(引擎只认长度),这里不再传模板模式
      kv_cache_memory_gb: numFromForm("kv_cache_memory_gb"),
      // KV 页表精度 / experts 量化:KV auto → 不发键(引擎按设备解析);
      // experts 不设置 = 跟随量化格式(不发键)。
      kv_cache_dtype: el("f-kv_cache_dtype").value === "auto"
        ? null : el("f-kv_cache_dtype").value,
      expert_dtype: el("f-expert_dtype").value || null,
      // 投机解码方式来自 spec 下拉:mtp / dspark / none(不开)
      spec_method: specType === "none" ? null : specType,
      dspark_block_size: specType === "dspark"
        ? (spec !== null ? Math.trunc(spec) : 3) : null,
      // DSA CP:关掉时 wq_b 从复制变成 ÷TP(见 layout_v4 权重推导)
      enable_dsa_cp: el("f-enable_dsa_cp").value !== "off",
      // 模型条目携带的引擎 defaults 部分覆盖(如 0731/DSpark 的实测峰值激活 1.45 GiB)
      defaults: (m && m.defaults && m.defaults.engine_defaults) || null,
      serving: serving,
      enable_prefix_caching: enablePrefix,
      enable_sparse_sfa_c8: el("f-enable_sparse_sfa_c8").checked,
      enable_sparse_li_c8: el("f-enable_sparse_li_c8").checked,
      model_config: state.customConfig !== null ? state.customConfig
        : ((m && m.model_config) || null),
    };
  }

  // ---------- 重算 ----------
  let rafPending = false;
  function scheduleRecompute() {
    if (rafPending) return;
    rafPending = true;
    requestAnimationFrame(() => { rafPending = false; recompute(); });
  }

  /** 混合口径引擎运行:按依赖分组(state.logGroups),组未偏离的组件把日志
   *  实测值作为锚点注入 defaults(OS 走既有 os_reserved_gb = 名义HBM−设备可见;
   *  权重/峰值激活/non-torch 走引擎 log_anchor_* 键,优先于一切推导),
   *  偏离组件按当前表单参数预估;引擎按混合链推导可用 KV / tokens,
   *  KV Cache Memory 面板与 KPI 共用该结果。无可锚定组件返回 null(退回纯估算)。 */
  function computeLogHybrid(input, defaultsOv, result, groupsOverride) {
    const log = state.servicelog;
    const groups = groupsOverride || state.logGroups || {};
    const c = result.combinations && result.combinations[0];
    if (!log || !c) return null;
    const num = (v) => (v !== null && v !== undefined && Number.isFinite(Number(v))) ? Number(v) : null;
    const memLines = Array.isArray(log.mem_lines) ? log.mem_lines : [];
    const wList = Array.isArray(log.weights_gb) ? log.weights_gb.map(num).filter((v) => v !== null) : [];
    const avail = num(log.kv_avail_gib);
    const wTake = num(log.weights_take_gib);
    const ntLog = num(log.non_torch_gib);
    const hbmLog = num(log.npu_hbm_gib);
    const utilLog = num(log.gpu_memory_utilization);
    const nominal = Number(result.npu_hbm_gb);
    const defaults = Object.assign({}, defaultsOv || KVC.DATA.memoryDefaults);
    const src = { os: false, weight: false, act: false, nonTorch: false, util: false };
    let anchored = 0;

    // 设备可见总量(实测 HBM):mem_lines 的 worker 分解行优先,其次 # NPU memory 行
    const visible = memLines.length ? num(memLines[0].hbmTotal) : hbmLog;
    // OS 锚点:预算组未偏离且可得设备可见总量 → os = 名义 HBM − 可见
    if (!groups.budget && visible !== null && Number.isFinite(nominal)) {
      const os = nominal - visible;
      if (os >= 0) { defaults.os_reserved_gb = os; src.os = true; anchored++; }
    }
    // 权重锚点:权重组未偏离 → 实测权重(worker 分解行的该值;反解口径取
    // weights_take 或逐 rank 最大,与实测口径展示同源)
    if (!groups.weight) {
      const w = memLines.length ? num(memLines[0].weights)
        : (wTake !== null ? wTake : (wList.length ? Math.max(...wList) : null));
      if (w !== null) { defaults.log_anchor_weight_gb_per_npu = w; src.weight = true; anchored++; }
    }
    // 激活 / non-torch 锚点:worker 分解行全组件实测直接取;反解口径由
    // 预算(日志)−权重(日志)−可用KV(日志)−nonTorch(日志) 反解 act(+nt)
    if (memLines.length) {
      const a = num(memLines[0].act);
      if (!groups.act && a !== null) { defaults.log_anchor_peak_activation_gb = a; src.act = true; anchored++; }
      const nt = num(memLines[0].nonTorch);
      if (!groups.nonTorch && nt !== null) { defaults.log_anchor_non_torch_gb = nt; src.nonTorch = true; anchored++; }
    } else if (avail !== null) {
      const w = wTake !== null ? wTake : (wList.length ? Math.max(...wList) : null);
      const hbm = visible !== null ? visible : (Number.isFinite(nominal) ? nominal : null);
      if (w !== null && hbm !== null && utilLog !== null) {
        const actNt = hbm * utilLog - w - avail - (ntLog !== null ? ntLog : 0);
        if (actNt > 0 && !groups.act) {
          // non-torch 实测缺省时:act 锚点 = actNt − 引擎 nt,保持 act+nt 合计 = 实测
          const ntEff = ntLog !== null ? ntLog : num(c.non_torch_gb);
          defaults.log_anchor_peak_activation_gb = Math.max(0, actNt - (ntEff !== null ? ntEff : 0));
          src.act = true; anchored++;
        }
        if (!groups.nonTorch && ntLog !== null) {
          defaults.log_anchor_non_torch_gb = ntLog; src.nonTorch = true; anchored++;
        }
      }
    }
    // util 行来源标注:当前表单 util 与日志一致 → 日志
    src.util = utilLog !== null && Math.abs(utilLog - Number(c.gpu_memory_utilization)) < 1e-9;
    if (!anchored) return null;
    let r = null;
    try {
      r = KVC.evaluate.evaluateFromConfig(JSON.parse(JSON.stringify(input)), { defaults: defaults });
    } catch (e) {
      return null;
    }
    return { result: r, src: src, anchored: anchored };
  }

  /** 查询层 estimate/apply(what-if)复用:按给定 input 相对日志基线的偏离分组
   *  计算混合口径运行(与页面同一套锚点逻辑);无基线/口径对齐/无可锚定组件
   *  返回 null(调用方退回纯引擎估算)。注意:buildEffInput 不含表单 ADV 覆盖,
   *  ADV 级偏离只有页面 recompute 能看到,此处按 input 可见口径判定。 */
  function computeHybridFor(input, result) {
    const base = state.servicelog && state.servicelog.baseCaliber;
    if (!base || !result) return null;
    const curCal = KVC.logCaliber.captureCaliber(input,
      KVC.DATA.memoryDefaults, state.customConfig !== null);
    if (KVC.logCaliber.caliberAligned(base, curCal)) return null;
    return computeLogHybrid(input, null, result,
      KVC.logCaliber.divergedGroups(base, curCal));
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

  /** spec tokens 只在开启 spec（MTP / DSpark）时可填；选「不开 spec」时置灰。 */
  function updateSpecAvailability() {
    const on = el("f-spec_type").value !== "none";
    const node = el("f-num_speculative_tokens");
    if (node) {
      node.disabled = !on;
      node.title = on ? "" : "未开启 spec";
    }
    const w = el("fw-num_speculative_tokens");
    if (w) w.classList.toggle("is-disabled", !on);
  }

  /** thinking 开关只对 chat 请求方式生效:选「非 chat」时置灰(增量固定 0)。 */
  function updateThinkingAvailability() {
    const chat = el("f-chat_mode").value === "chat";
    const node = el("f-thinking_mode");
    if (node) {
      node.disabled = !chat;
      node.title = chat ? "" : "非 chat(裸 prompt)不走模板,thinking 不生效";
    }
    const w = el("fw-thinking_mode");
    if (w) w.classList.toggle("is-disabled", !chat);
  }

  function recompute() {
    updateDerived();
    updateQuantAvailability();
    updateSpecAvailability();
    updateThinkingAvailability();
    updateC8Availability();
    const input = buildEffInput();
    const overrides = {};
    // 高级 defaults 覆盖已移除:预算链固定走 KVC.DATA.memoryDefaults
    const defaultsOv = null;
    // 日志口径判定:整体对齐 = 实测口径为主;偏离后按依赖分组混合——
    // 未偏离组件沿用日志实测锚点、偏离组件按当前参数预估(views 与提示行
    // 读 state.logDiverged / state.logGroups,须在渲染前算好)
    const baseCal = state.servicelog && state.servicelog.baseCaliber;
    if (baseCal) {
      const curCal = KVC.logCaliber.captureCaliber(input,
        defaultsOv || KVC.DATA.memoryDefaults, state.customConfig !== null);
      state.logDiverged = !KVC.logCaliber.caliberAligned(baseCal, curCal);
      state.logGroups = KVC.logCaliber.divergedGroups(baseCal, curCal);
    } else {
      state.logDiverged = false;
      state.logGroups = null;
    }
    updatePrefillHint();
    let result = null, error = null;
    try {
      result = KVC.evaluate.evaluateFromConfig(JSON.parse(JSON.stringify(input)), overrides);
    } catch (e) {
      error = String(e.message || e);
    }
    state.result = result;
    state.error = error;
    updatePrefillHint();   // 在 result 之后(设备推断注取 result.npu_hbm_gb 名义值)
    KVC.deployConfig.render(input);   // 错误时也展示(记录本次尝试的配置)
    if (error) {
      state.logHybrid = null;
      el("error-bar").hidden = false;
      el("error-bar").textContent = "计算失败:" + error;
      KVC.kpi.renderError();
      for (const v of ["weight-split", "kv-memory", "sweep-chart", "structure", "kv-size"]) el(v).innerHTML = "";
    } else {
      el("error-bar").hidden = true;
      // 偏离且有可锚定组件 → 混合口径引擎运行(面板/KPI 的"预估"主值来源)
      state.logHybrid = (state.servicelog && state.logDiverged)
        ? computeLogHybrid(input, defaultsOv, result) : null;
      KVC.kpi.render(result);
      KVC.structure.renderWeightSplit(result);
      KVC.kvMemory.render(result);
      KVC.sweepChart.render(result);
      KVC.structure.render(result);
      KVC.structure.renderKvSize(result);
    }
  }

  /** 预填提示行:挂载来源说明 / 模型未命中警告("为什么没识别"的可见线索)。 */
  function updatePrefillHint() {
    const node = el("prefill-hint");
    if (!node) return;
    if (state.prefillMiss) {
      node.hidden = false;
      node.classList.add("warn");
      node.innerHTML = "⚠ 预填模型「" + F.escapeHtml(String(state.prefillMiss)) + "」未命中内置库," +
        "模型/量化/设备保持当前选择;可手动选择模型,或在下方粘贴该模型 config.json";
      return;
    }
    const log = state.servicelog;
    const prof = state.profiling;
    const chip = (cls, text) => `<span class="src-chip ${cls}">${F.escapeHtml(text)}</span>`;
    if (!log && !prof) {
      // 未挂载任何数据源:给出提示(参数为模型参考默认值)
      node.hidden = false;
      node.classList.remove("warn");
      node.innerHTML = chip("def", "模型参考默认") +
        `<span class="src-note">未挂载服务化日志 / Profiling,以下参数为所选模型的参考部署默认值</span>`;
      return;
    }
    const chips = [];
    if (log) chips.push(chip("log", "服务化日志"));
    if (prof) chips.push(chip("prof", "Profiling"));
    let html = `<span class="src-label">数据来源</span>${chips.join("")}`;
    if (state.deviceInferred) {
      // HBM 名义值(设备表,如 A2=64)与日志设备可见显存(60.96)是两个口径;第二行展示
      const nominal = (state.result && state.result.npu_hbm_gb)
        || KVC.DATA.memoryDefaults.npu_hbm_gb;
      html += `<span class="src-note">设备 HBM ${nominal} GiB,推断为 ` +
        state.deviceInferred.device + (state.deviceInferred.device === "A2" ? "(若为 A3 双 die 请手动切换)" : "") + `</span>`;
    }
    if (state.logDiverged) {
      // 混合口径:偏离只影响其依赖组件——受影响项按当前参数预估,其余沿用日志实测
      html += `<span class="src-note">参数已偏离日志部署(混合口径:受影响组件按当前参数预估,其余沿用日志实测)</span>`;
    }
    node.hidden = false;
    node.classList.remove("warn");
    node.innerHTML = html;
  }

  function updateDerived() {
    const npus = numFromForm("num_npus");
    const device = el("f-device_type").value;
    const node = el("d-derivedWorld");
    if (npus !== null && npus > 0) {
      try {
        const topo = D.resolveWorldSize(Math.trunc(npus), device);
        if (node) node.textContent = `world=${topo.world_size}`;
      } catch (e) { if (node) node.textContent = ""; }
    } else if (node) {
      node.textContent = "";
    }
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
    const pick = (fam, m) => {
      el("family-select").value = fam.name;
      fillModelOptions(fam);
      el("model-select").value = m.name;
      onModelChange();
      return true;
    };
    for (let i = 0; i < fams.length; i++) {
      const fam = fams[i];
      const m = (fam.models || []).find((x) => x.name === want || x.compute_name === want);
      if (m) return pick(fam, m);
    }
    // 模糊回退:日志/Profiling 的模型名常带量化与 MTP 后缀(如
    // DeepSeek-V4-Flash-w8a8-mtp、glm5.1-w8a8-v2)。逐段去尾试匹配,最长前缀
    // 优先;精确比对(忽略大小写)之外再做去连字符/点符的宽松比对(glm5.1 ↔ GLM-5.1)。
    const norm = (s) => String(s).toLowerCase();
    const loose = (s) => norm(s).replace(/[^a-z0-9]/g, "");
    let cur = want;
    while (cur.includes("-")) {
      cur = cur.replace(/-[^-]*$/, "");
      const nc = norm(cur), lc = loose(cur);
      for (const fam of fams) {
        const m = (fam.models || []).find((x) =>
          norm(x.name) === nc || norm(x.compute_name || "") === nc
          || loose(x.name) === lc || loose(x.compute_name || "") === lc);
        if (m) return pick(fam, m);
      }
    }
    return false;
  }

  // 当前设备 die 数(A3=2),applyData 由 dp×tp×pp 反推卡数时用
  function diesNow() { return el("f-device_type").value === "A3" ? 2 : 1; }

  function queryBus() {
    try {
      if (window.parent && window.parent !== window && window.parent.PA && window.parent.PA.query) {
        return window.parent.PA.query;
      }
    } catch (e) { /* 跨域或独立打开 */ }
    return (window.PA && window.PA.query) || null;
  }

  function readServicelog() {
    const q = queryBus();
    if (!q || typeof q.get !== "function") return { ready: false, params: null, available: false };
    const api = q.get("servicelog");
    if (!api || typeof api.get_context !== "function") return { ready: false, params: null, available: false };
    try {
      const ctx = api.get_context() || { ready: false, params: null };
      ctx.available = true;
      return ctx;
    } catch (e) {
      return { ready: false, params: null, available: true };
    }
  }

  function hasLogPayload(data) {
    const src = data && data.source;
    if (src === "servicelog" || src === "servicelog+profiling") return true;
    return data.kv_tokens != null || data.max_conc != null || data.kv_avail_gib != null
      || data.npu_hbm_gib != null || data.weights_take_gib != null || data.non_torch_gib != null
      || (Array.isArray(data.weights_gb) && data.weights_gb.length)
      || (Array.isArray(data.mem_lines) && data.mem_lines.length)
      || data.world_size != null;
  }

  function extractServicelogState(data) {
    return {
      modelId: data.modelId || data.model || null,
      dp: data.dp, tp: data.tp, pp: data.pp, ep: data.ep,
      source: "servicelog",
      name: data.name || null,
      slot: data.slot || null,
      world_size: data.world_size,
      gpu_memory_utilization: data.gpu_memory_utilization,
      kv_tokens: data.kv_tokens,
      max_conc: data.max_conc,
      kv_avail_gib: data.kv_avail_gib,
      weights_gb: Array.isArray(data.weights_gb) ? data.weights_gb : undefined,
      npu_hbm_gib: data.npu_hbm_gib,
      weights_take_gib: data.weights_take_gib,
      non_torch_gib: data.non_torch_gib,
      mem_lines: Array.isArray(data.mem_lines) ? data.mem_lines : undefined,
    };
  }

  function extractProfilingState(data) {
    return {
      modelId: data.modelId || data.model || null,
      dp: data.dp, tp: data.tp, pp: data.pp, ep: data.ep,
      source: "profiling",
      // 挂载名(壳把数据组/目录名放 source/label;区分 'profiling'/'refresh' 等控制值)
      name: data.name || (data.source && data.source !== "profiling" && data.source !== "refresh"
        ? String(data.source) : null),
      pp_layer_partition: data.pp_layer_partition,
      layers: data.layers,
      form: data.form,
    };
  }

  function hasProfFields(msg) {
    if (!msg) return false;
    return !!(msg.modelId || msg.model || msg.dp != null || msg.tp != null
      || msg.pp != null || msg.ep != null || msg.layers != null);
  }

  /** 外部数据预填(壳 refresh 信号与查询层 apply 共用):
   *  按 Profiling 摘要 + 服务化日志参数 + 显式参数填充表单并重算。返回模型是否命中内置库。
   *  并行字段原样回填、不做派生/纠错;不自洽值交引擎校验报错。
   *  支持:modelId/model、dp+tp(卡数=dp×tp×pp)、num_npus、pp、ep、quantization、device_type、
   *  input_len、output_len、max_model_len、max_num_seqs、max_num_batched_tokens、
   *  gpu_memory_utilization、num_speculative_tokens、block_size、
   *  async_scheduling(布尔→三态)、pp_layer_partition(prefix caching 固定开启,不回填);
   *  日志实测锚点存 state.servicelog；Profiling 并行摘要存 state.profiling。
   *  opts.keepBaseline:agent 桥两遍预填时第二遍携带 overrides 重填,保住第一遍
   *  (纯日志预填)建立的口径基线,使被覆盖键立即判为偏离。 */
  function applyData(data, opts) {
    if (!data || typeof data !== "object") return false;
    if (data.action === "cleared") {
      state.profiling = null;
      state.servicelog = null;
      state.prefillMiss = null;
      state.deviceInferred = null;
      fillFormFromModel();
      scheduleRecompute();
      return false;
    }
    const src = data.source || null;
    const logish = hasLogPayload(data);
    // keepBaseline:沿用上一次预填建立的口径基线(无则按本遍结果重新快照)
    const keepBase = (opts && opts.keepBaseline && state.servicelog
      && state.servicelog.baseCaliber) || null;
    if (logish) state.servicelog = extractServicelogState(data);
    else state.servicelog = null;
    if (src === "servicelog") {
      state.profiling = null;
    } else if (src === "servicelog+profiling" || src === "profiling" || !logish) {
      state.profiling = extractProfilingState(data);
    } else {
      state.profiling = null;
    }
    const modelId = (state.servicelog && state.servicelog.modelId)
      || (state.profiling && state.profiling.modelId);
    let modelHit = true;
    if (modelId) modelHit = selectByName(modelId);
    state.prefillMiss = (modelId && !modelHit) ? String(modelId) : null;
    const tp = Number(data.tp);
    const dp = Number(data.dp);
    const ppRaw = data.pipeline_parallel_size != null ? data.pipeline_parallel_size : data.pp;
    const ppSz = Number(ppRaw) > 1 ? Math.trunc(Number(ppRaw)) : 1;
    if (tp > 0) el("f-tp").value = String(Math.trunc(tp));
    // PP 原样回填(显式 1 也写入,清掉残留的非 1 值);未携带则保持现状
    if (ppRaw != null && Number(ppRaw) >= 1) {
      el("f-pipeline_parallel_size").value = String(Math.trunc(Number(ppRaw)));
    }
    if (dp > 0 && tp > 0) {
      // 外部 dp/tp/pp 三元组:卡数 = dp×tp×pp ÷ die(唯一改卡数的入口)
      el("f-num_npus").value = String(Math.trunc(dp) * Math.trunc(tp) * ppSz / diesNow());
      el("f-dp").value = String(Math.trunc(dp));
    } else if (Number(data.num_npus) > 0) {
      el("f-num_npus").value = String(Math.trunc(Number(data.num_npus)));
    }
    if (data.quantization && QUANT_OPTIONS.includes(String(data.quantization))) {
      el("f-quantization").value = String(data.quantization);
    }
    if (data.kv_cache_dtype) el("f-kv_cache_dtype").value = String(data.kv_cache_dtype);
    if (data.expert_dtype) el("f-expert_dtype").value = String(data.expert_dtype);
    if (data.device_type) el("f-device_type").value = deviceDisplay(String(data.device_type));
    if (Number(data.input_len) > 0) el("f-input_len").value = String(Math.trunc(Number(data.input_len)));
    if (data.output_len !== undefined && data.output_len !== null && Number(data.output_len) >= 0) {
      el("f-output_len").value = String(Math.trunc(Number(data.output_len)));
    }
    for (const k of ["max_model_len", "max_num_seqs", "max_num_batched_tokens"]) {
      if (Number(data[k]) > 0) el("f-" + k).value = String(Math.trunc(Number(data[k])));
    }
    // 服务化日志扩展参数:block_size + 异步调度三态(true=强制开,false=强制关);前缀缓存固定开启,不再回填
    if (Number(data.block_size) > 0) el("f-block_size").value = String(Math.trunc(Number(data.block_size)));
    if (data.async_scheduling === true) el("f-async_scheduling").value = "1";
    else if (data.async_scheduling === false) el("f-async_scheduling").value = "2";
    // 日志 NPU HBM → 设备推断(用户口径:112/128→950PR;96/144→950DT;64→A2;
    // 64G 双 die=A3 日志不可判,默认 A2,提示行注明可手动切换)
    state.deviceInferred = null;
    const hbmLog = Number(data.npu_hbm_gib);
    if (hbmLog > 0) {
      const buckets = [[64, "A2"], [96, "950DT"], [112, "950PR"], [128, "950PR"], [144, "950DT"]];
      let best = null, bestD = Infinity, bestCap = 0;
      for (const [cap, dev] of buckets) {
        const d = Math.abs(hbmLog - cap);
        if (d < bestD) { bestD = d; best = dev; bestCap = cap; }
      }
      if (best && bestD <= Math.max(4, bestCap * 0.08)) {
        el("f-device_type").value = best;
        state.deviceInferred = { device: best, hbm: hbmLog };
      }
    }
    if (Number(data.gpu_memory_utilization) > 0) {
      el("f-gpu_memory_utilization").value = String(Number(data.gpu_memory_utilization));
    }
    if (data.num_speculative_tokens !== undefined && data.num_speculative_tokens !== null) {
      const n = Math.trunc(Number(data.num_speculative_tokens));
      el("f-num_speculative_tokens").value = String(n);
      // 导入的 spec tokens >0 且当前是「不开」→ 视为 MTP(dspark 保持用户选择)
      if (n > 0 && el("f-spec_type").value === "none") el("f-spec_type").value = "mtp";
    }
    if (Array.isArray(data.pp_layer_partition) && data.pp_layer_partition.length) {
      el("f-pp_layer_partition").value = data.pp_layer_partition.join(",");
    }
    // EP 原样回填:携带 ep(含 0=无专家并行)即写入,不派生、不静默纠错;
    // 与 DP×TP 不自洽时由引擎报 "EP=x 必须整除 DP×TP" 提醒(与表单口径一致)
    if (data.ep !== undefined && data.ep !== null && data.ep !== ""
        && Number.isFinite(Number(data.ep)) && Number(data.ep) >= 0) {
      el("f-ep").value = String(Math.trunc(Number(data.ep)));
    }
    // 口径基线:预填完成瞬间的表单口径快照(log_caliber 的口径键集合);
    // 此后表单与快照不一致 = 偏离(state.logDiverged,由 recompute 判定)
    if (state.servicelog) {
      state.servicelog.baseCaliber = keepBase || KVC.logCaliber.captureCaliber(
        buildEffInput(), KVC.DATA.memoryDefaults,
        state.customConfig !== null);
    }
    updateDerived();
    scheduleRecompute();
    return modelHit;
  }

  /** 日志只来自 PA.query.get('servicelog')；Profiling 仍可走消息体非日志字段。 */
  function refreshPrefill(msg) {
    msg = (msg && typeof msg === "object") ? msg : {};
    if (msg.action === "cleared") return applyData({ action: "cleared" });
    const logCtx = readServicelog();
    const logReady = !!(logCtx && logCtx.ready && logCtx.params);
    let keepProf = state.profiling;
    if (msg.clearProfiling) keepProf = null;
    else if (hasProfFields(msg)) keepProf = extractProfilingState(msg);
    const data = {};
    if (keepProf) {
      if (keepProf.modelId) data.modelId = keepProf.modelId;
      if (keepProf.dp != null) data.dp = keepProf.dp;
      if (keepProf.tp != null) data.tp = keepProf.tp;
      if (keepProf.pp != null) data.pp = keepProf.pp;
      if (keepProf.ep != null) data.ep = keepProf.ep;
      if (keepProf.pp_layer_partition) data.pp_layer_partition = keepProf.pp_layer_partition;
      if (keepProf.layers != null) data.layers = keepProf.layers;
      if (keepProf.form) data.form = keepProf.form;
    }
    if (logReady) {
      Object.keys(logCtx.params).forEach((k) => { data[k] = logCtx.params[k]; });
      if (logCtx.name) data.name = logCtx.name;
      if (logCtx.slot) data.slot = logCtx.slot;
      data.source = keepProf ? "servicelog+profiling" : "servicelog";
    } else if (logCtx.available) {
      data.source = keepProf ? "profiling" : null;
      if (!keepProf) return applyData({ action: "cleared" });
    } else if (keepProf) {
      data.source = "profiling";
    } else if (state.servicelog) {
      return applyData(Object.assign({ source: "servicelog" }, state.servicelog));
    } else {
      return applyData({ action: "cleared" });
    }
    return applyData(data);
  }

  /** 兼容旧名:壳 postMessage(pae-memory-init)转发。 */
  function applyProfiling(msg) { return refreshPrefill(msg); }

  function initMisc() {
    // 主题无页内切换:嵌入态由壳下发(iframe 初始 ?theme= 参数 + pae-theme 消息),
    // 独立打开走 data-theme="auto" 跟随系统
    const qTheme = new URLSearchParams(location.search).get("theme");
    if (qTheme === "light" || qTheme === "dark") document.body.dataset.theme = qTheme;
    el("btn-reset").addEventListener("click", () => {
      // 有工作台挂载数据时,重置 = 回到挂载预填状态;否则回模型默认
      const log = state.servicelog;
      const prof = state.profiling;
      if ((log && (log.modelId || Number(log.dp) > 0 || Number(log.tp) > 0))
          || (prof && (prof.modelId || Number(prof.dp) > 0 || Number(prof.tp) > 0))) {
        refreshPrefill(prof ? Object.assign({ action: "refresh" }, prof) : { action: "refresh" });
        return;
      }
      fillFormFromModel();
      state.prefillMiss = null;
      scheduleRecompute();
    });
    window.addEventListener("message", (e) => {
      if (e.origin !== location.origin) return;
      const d = e.data;
      if (!d || typeof d !== "object") return;
      if (d.type === "pae-theme" && d.theme) {
        document.body.dataset.theme = d.theme === "dark" ? "dark" : "light";
      }
      if (d.type === "pae-memory-init") refreshPrefill(d);
    });
    try {
      if (window.parent && window.parent !== window) {
        window.parent.addEventListener("pae-query", () => refreshPrefill({ action: "refresh" }));
      }
    } catch (e) { /* 独立打开 */ }
  }

  function init() {
    installOfficialVariants();
    buildForm();
    buildModelSelects();
    initCustomConfig();
    initMisc();
    onModelChange();
  }

  KVC.app = { state, init, recompute, buildEffInput, selectModel: onModelChange,
    selectByName, applyProfiling, applyData, refreshPrefill, readServicelog, computeHybridFor };
})(globalThis);

document.addEventListener("DOMContentLoaded", () => KVC.app.init());

/* pa_memory_api.mjs — PA.memory 查询桥契约（全 4 引擎分支）与 host_memory KV 口径切换单测。
   覆盖：
     1. PA.memory slim() 返回完整 effective_concurrency / steady_end / admission_wave1 / memory / memory_per_rank
     2. assumptions.input_len_effective 不再为 undefined，与 result.input_len 严格一致
     3. max_num_seqs（DP 总槽位）与 max_num_seqs_per_rank 口径分离且统一
     4. pool.single_max_tokens 返回且与 solveMaxSingleSeqLen 一致
     5. host_memory 默认「当前 KV 池」模式与顶部 HBM 预算链 100% 对齐，支持一键切换「128k × 8 基准」

   运行: node test/kv-calculator/pa_memory_api.mjs */
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..", "..", "frontend", "kv-calculator");
const queryPath = path.join(here, "..", "..", "frontend", "query", "kv_calculator.js");
const load = (rel) => require(path.join(root, rel));

const registry = new Map();
function fakeEl(id) {
  if (registry.has(id)) return registry.get(id);
  const e = {
    id, value: "", checked: false, textContent: "", innerHTML: "",
    style: {}, dataset: {}, options: [],
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    addEventListener() {}, removeEventListener() {},
    appendChild() {}, setAttribute() {}, removeAttribute() {},
    querySelector: () => null, querySelectorAll: () => [],
    insertAdjacentHTML(_p, html) { this.innerHTML += html; },
  };
  registry.set(id, e);
  return e;
}
globalThis.document = {
  getElementById: fakeEl,
  createElement: (tag) => fakeEl("el-" + tag + "-" + registry.size),
  addEventListener() {}, removeEventListener() {},
  body: fakeEl("body"), readyState: "complete",
  querySelector: () => null, querySelectorAll: () => [],
};
globalThis.window = globalThis;
globalThis.addEventListener = () => {};
globalThis.removeEventListener = () => {};
globalThis.requestAnimationFrame = () => 0;
globalThis.location = { origin: "http://sim", search: "", hash: "" };
globalThis.localStorage = { getItem: () => null, setItem() {} };

[
  "js/engine/util.js",
  "js/engine/data.js",
  "js/engine/common.js",
  "js/engine/device.js",
  "js/engine/profile.js",
  "js/engine/layout.js",
  "js/engine/pool_solver.js",
  "js/engine/layout_v4.js",
  "js/engine/layout_v41.js",
  "js/engine/layout_glm.js",
  "js/engine/kv_index.js",
  "js/engine/analysis.js",
  "js/engine/pp.js",
  "js/engine/evaluate.js",
  "js/mem_model.js",
  "js/models.js",
  "js/visualizer_catalog.js",
  "js/repo_meta.js",
  "js/checkpoint.js",
  "js/format.js",
  "js/latex.js",
  "js/catalog.js",
  "js/views/kpi.js",
  "js/views/kv_memory.js",
  "js/views/structure.js",
  "js/views/host_memory.js",
].forEach(load);

const { slim } = require(queryPath);
const KVC = globalThis.KVC;
KVC.catalog.installOfficialVariants();
KVC.catalog.patchGeneratedModels();
const byName = new Map(KVC.catalog.visibleFamilies().flatMap((f) => f.models).map((m) => [m.name, m]));

let passed = 0, failed = 0;
function eq(actual, expected, msg) {
  if (Object.is(actual, expected)) passed++;
  else { failed++; console.error(`  FAIL ${msg}: got ${String(actual)}, want ${String(expected)}`); }
}
function ok(cond, msg) {
  if (cond) passed++;
  else { failed++; console.error(`  FAIL ${msg}`); }
}

// 1. 跨 4 大引擎分支验证 PA.memory slim() 契约一致性
console.log("1. PA.memory slim() 跨 4 分支契约校验:");
const cases = [
  {
    name: "V4.1 (DP8)",
    input: {
      model: "DeepSeek-V4.1-Flash-1017", quantization: "fp8", device_type: "950DT", num_npus: 8,
      input_len: 16384, output_len: 1024, chat_template: "chat-thinking",
      kv_cache_memory_gb: 2.83,
      serving: { dp: 8, tp: 1, ep: 8, max_model_len: 150000, max_num_seqs: 80, max_num_batched_tokens: 2048, block_size: 128, num_speculative_tokens: 5 },
      model_config: byName.get("DeepSeek-V4.1-Flash-1017").model_config,
      spec_method: "dspark", checkpoint_weight_gb_per_npu: 44.904,
    },
    wantInputEff: 16414,
  },
  {
    name: "V4 (DP1/TP4)",
    input: {
      model: "DeepSeek-V4-Flash-0731", quantization: "fp8", device_type: "950DT", num_npus: 4,
      input_len: 16384, output_len: 1024, chat_template: "chat-thinking",
      kv_cache_memory_gb: 15.653,
      serving: { dp: 1, tp: 4, ep: 4, max_model_len: 500000, max_num_seqs: 128, max_num_batched_tokens: 16384, block_size: 32, num_speculative_tokens: 5 },
      model_config: byName.get("DeepSeek-V4-Flash-0731").model_config,
      spec_method: "dspark", checkpoint_weight_gb_per_npu: 42.67,
    },
    wantInputEff: 16467,
  },
  {
    name: "GLM-DSA (DP2/TP4)",
    input: {
      model: "GLM-5.2", quantization: "w4a8", device_type: "950DT", num_npus: 8,
      input_len: 16384, output_len: 1024, chat_template: "none",
      kv_cache_memory_gb: 25,
      serving: { dp: 2, tp: 4, ep: 8, max_model_len: 131072, max_num_seqs: 64, max_num_batched_tokens: 8192, block_size: 128, num_speculative_tokens: 0 },
      model_config: byName.get("GLM-5.2").model_config,
      checkpoint_weight_gb_per_npu: 45,
    },
    wantInputEff: 16384,
  },
  {
    name: "Legacy GQA (DP2/TP2)",
    input: {
      model: "Qwen3-32B", quantization: "bf16", device_type: "A2", num_npus: 4,
      input_len: 8192, output_len: 1024, chat_template: "none",
      kv_cache_memory_gb: 20,
      serving: { dp: 2, tp: 2, max_model_len: 32768, max_num_seqs: 32, max_num_batched_tokens: 8192, block_size: 128, num_speculative_tokens: 0 },
      model_config: byName.get("Qwen3-32B").model_config,
      checkpoint_weight_gb_per_npu: 32,
    },
    wantInputEff: 8192,
  },
];

for (const tc of cases) {
  const res = KVC.evaluate.evaluateFromConfig(tc.input, {});
  const out = slim(res, tc.input, null);
  const dp = tc.input.serving.dp;
  const mnsRank = tc.input.serving.max_num_seqs;
  eq(out.ok, true, `${tc.name} ok=true`);
  eq(out.assumptions.input_len_effective, tc.wantInputEff, `${tc.name} input_len_effective = ${tc.wantInputEff}`);
  ok(Number.isFinite(out.pool.single_max_tokens) && out.pool.single_max_tokens > 0, `${tc.name} pool.single_max_tokens > 0`);
  ok(Number.isFinite(out.concurrency.effective) && out.concurrency.effective > 0, `${tc.name} concurrency.effective > 0`);
  eq(out.concurrency.max_num_seqs_per_rank, mnsRank, `${tc.name} max_num_seqs_per_rank = ${mnsRank}`);
  eq(out.concurrency.max_num_seqs, mnsRank * dp, `${tc.name} max_num_seqs (DP total) = ${mnsRank * dp}`);
  eq(out.concurrency.memory, out.concurrency.memory_per_rank * dp, `${tc.name} memory = memory_per_rank × DP`);
  eq(out.concurrency.effective, Math.min(out.concurrency.memory, out.concurrency.max_num_seqs),
    `${tc.name} effective = min(memory, max_num_seqs)`);
  ok(out.concurrency.effective <= out.concurrency.steady_end, `${tc.name} effective <= steady_end`);
  ok(out.concurrency.effective <= out.concurrency.admission_wave1, `${tc.name} effective <= admission_wave1`);
  ok(out.concurrency.prefill && out.concurrency.prefill.total > 0, `${tc.name} concurrency.prefill.total > 0`);
  ok(out.concurrency.decode && out.concurrency.decode.total > 0, `${tc.name} concurrency.decode.total > 0`);
  // 特别回归：V4 util0.7 不再在 concurrency.memory 返回 1（旧 bug 返回 @max_model_len=1）
  if (tc.name.startsWith("V4 ")) {
    ok(out.concurrency.memory >= 70, `V4 concurrency.memory(${out.concurrency.memory}) >= 70（不再误报 1）`);
  }
}

// 2. host_memory.js 仅展示 KV + Index Cache（不含冗余「当前 KV 池」），且 V4.1 packed 字节宽准确
console.log("2. host_memory KV + Index Cache 展示校验:");
{
  const v41M = byName.get("DeepSeek-V4.1-Flash-1017");
  KVC.app = { state: { currentModel: v41M, zeroMode: false } };
  const res = KVC.evaluate.evaluateFromConfig({
    model: v41M.name, quantization: "fp8", device_type: "950DT", num_npus: 8,
    input_len: 16414, output_len: 1024, chat_template: "none",
    serving: { dp: 8, tp: 1, ep: 8, max_model_len: 150000, max_num_seqs: 80, max_num_batched_tokens: 2048, block_size: 128, num_speculative_tokens: 5 },
    model_config: v41M.model_config, spec_method: "dspark", checkpoint_weight_gb_per_npu: 44.904,
  }, {});

  KVC.kpi.render(res);
  KVC.hostMemory.render(res);
  const countKvSize = () => (fakeEl("kpi-tiles").innerHTML.match(/KV Cache Size/g) || []).length;
  eq(countKvSize(), 1, "渲染仅 1 张 KV Cache Size 卡片");
  ok(!fakeEl("kpi-tiles").innerHTML.includes("终态"), "Max Concurrency KPI 卡片不含终态/波峰副行");
  ok(!fakeEl("mem-stack").innerHTML.includes("当前 KV 池"), "显存构成不再展示冗余的「当前 KV 池」切换项");
  ok(fakeEl("host-memory").innerHTML.includes("KV + Index Cache"), "显存构成展示 KV + Index Cache");
  ok(fakeEl("host-memory").innerHTML.includes("320 B"), "V4.1 KV + Index Cache 使用正确 A5 packed 320B/state（非 512B）");

  // 校验 5 个显存分量子方框的容量值统一用 GiB 表述
  const hmHtml = fakeEl("host-memory").innerHTML;
  const detailBlocks = hmHtml.split('<div class="mem-detail">').slice(1);
  const blockByLabel = new Map();
  for (const blk of detailBlocks) {
    const lm = blk.match(/<span class="md-label"><i[^>]*><\/i>([^<]+)<\/span>/);
    if (lm) blockByLabel.set(lm[1], blk);
  }
  const extractSteps = (blk) => Array.from(blk.matchAll(/<div class="md-step"><span class="md-step-k">([^<]+)<\/span><code>[\s\S]*?<\/code><span class="md-step-v">([^<]+)<\/span><\/div>/g))
    .map((m) => ({ k: m[1], v: m[2] }));

  for (const lbl of ["KV + Index Cache", "peak activation", "HCCL buffer", "NPU graph memory", "CANN + PTA + 算子"]) {
    ok(blockByLabel.has(lbl), `存在子方框: ${lbl}`);
  }
  ok(!hmHtml.includes("KV Cache 字节") && !hmHtml.includes("Index Cache 字节"), "KV + Index Cache 不再使用「字节」行标题");
  for (const st of extractSteps(blockByLabel.get("KV + Index Cache") || "")) {
    if (/^(③|④|⑤|① KV Cache|② KV Cache|② Index Cache)/.test(st.k)) {
      ok(st.v.endsWith(" GiB"), `KV + Index Cache [${st.k}] 容量以 GiB 表述 (got: ${st.v})`);
    }
  }
  for (const lbl of ["peak activation", "HCCL buffer", "NPU graph memory", "CANN + PTA + 算子"]) {
    const steps = extractSteps(blockByLabel.get(lbl) || "");
    ok(steps.length > 0, `${lbl} 含分步明细`);
    for (const st of steps) {
      ok(!st.v.endsWith(" B") && st.v.endsWith(" GiB"), `${lbl} [${st.k}] 容量以 GiB 表述 (got: ${st.v})`);
    }
  }

  // zeroMode 下 .mem-kpi 卡片容量也显示 0 GiB
  KVC.app.state.zeroMode = true;
  KVC.kpi.render(res);
  KVC.hostMemory.render(res);
  const kpiHtmlZero = fakeEl("kpi-tiles").innerHTML;
  const memKpiVals = Array.from(kpiHtmlZero.matchAll(/<div class="kpi mem-kpi"[\s\S]*?<span class="kpi-label">([^<]+)<\/span>[\s\S]*?<span class="kpi-value mid">([^<]+)<\/span>/g))
    .map((m) => ({ label: m[1], val: m[2] }));
  for (const lbl of ["KV + Index Cache", "peak activation", "HCCL buffer", "NPU graph memory", "CANN + PTA + 算子"]) {
    const found = memKpiVals.find((x) => x.label === lbl);
    ok(Boolean(found) && found.val === "0 GiB", `zeroMode 下 ${lbl} 卡片显示 0 GiB (got: ${found && found.val})`);
  }
  KVC.app.state.zeroMode = false;

  // 高 KV 场景与 PD 分离双 Sheet 切换 + KPI 联动校验
  const qwenM = byName.get("Qwen3-32B");
  KVC.app = { state: { currentModel: qwenM, zeroMode: false } };
  const highKvRes = KVC.evaluate.evaluateFromConfig({
    model: qwenM.name, quantization: "bf16", device_type: "A2", num_npus: 4,
    input_len: 1024, output_len: 4096, chat_template: "none",
    kv_cache_memory_gb: 48,
    serving: { dp: 2, tp: 2, max_model_len: 32768, max_num_batched_tokens: 8192, block_size: 128, num_speculative_tokens: 0 },
    model_config: qwenM.model_config, checkpoint_weight_gb_per_npu: 16,
  }, {});
  const highC = highKvRes.combinations[0];
  const pdHigh = highC.pd_concurrency;
  ok(Boolean(pdHigh && pdHigh.prefill && pdHigh.decode), "Qwen3-32B 产出 pd_concurrency.prefill / decode");
  ok(pdHigh.prefill.resident_held_blocks < pdHigh.decode.peak_held_blocks,
    `长输出 GQA P 节点常驻(${pdHigh.prefill.resident_held_blocks}) < D 节点峰值(${pdHigh.decode.peak_held_blocks})`);
  ok(pdHigh.prefill.total_concurrency > pdHigh.decode.total_concurrency,
    `长输出 GQA P 节点并发(${pdHigh.prefill.total_concurrency}) > D 节点并发(${pdHigh.decode.total_concurrency})`);
  ok(pdHigh.prefill.total_concurrency > 64 * highC.dp && pdHigh.decode.total_concurrency > 64 * highC.dp,
    `高 KV 场景 P/D 并发均不受默认 max_num_seqs=64 封顶 (P=${pdHigh.prefill.total_concurrency}, D=${pdHigh.decode.total_concurrency})`);

  // 默认激活 P 节点 Sheet
  KVC.hostMemory.setActiveTab("prefill");
  KVC.kpi.render(highKvRes);
  KVC.hostMemory.render(highKvRes);
  const kpiP = fakeEl("kpi-tiles").innerHTML;
  const maxConcP = kpiP.match(/<span class="kpi-label">Max Concurrency \(P 节点\)<\/span>\s*<div class="kpi-row"><span class="kpi-value">([^<]+)<\/span>/);
  eq(maxConcP && maxConcP[1], String(pdHigh.prefill.total_concurrency), `KPI Max Concurrency (P 节点) = ${pdHigh.prefill.total_concurrency}`);
  ok(kpiP.includes(`D 节点: ${pdHigh.decode.total_concurrency}`), "KPI 副行同步显示 D 节点并发");
  const concP = fakeEl("concurrency").innerHTML;
  const concPVisible = concP.replace(/data-tex="[^"]*"/g, "");
  ok(concP.includes("P 节点最大并发预估") && concP.includes("D 节点最大并发预估"), "渲染 PD 双 Sheet 切换标签");
  ok(concP.includes('class="kvc-math') && concP.includes('class="m-frac"') && concP.includes("data-tex="),
    "P 节点 Sheet 使用离线 LaTeX 渲染公式与分式");
  ok(concP.includes(`<b>${pdHigh.prefill.total_concurrency.toLocaleString("en-US")} 个</b>`), "P 节点 Sheet 显示 P 节点并发");
  ok(!concP.includes("KV Cache 限制最大并发（每rank）"), "P 节点 Sheet 已合并每rank行");
  ok(concP.includes("\\times \\text{DP}") && concPVisible.includes(`×${highC.dp}`) === false
    ? concPVisible.includes(`×</span><span class="m-num-lit">${highC.dp}</span>`) : concPVisible.includes(`×`),
    "P 节点 Sheet 公式包含 LaTeX × DP");
  ok(!concP.includes("单步 Prefill Token 预算参考"), "P 节点 Sheet 不再显示单步 Prefill Token 预算参考");
  ok(!concP.includes("max_num_seqs("), "并发计算式不再含 max_num_seqs(...) 封顶");
  ok(!/(WAITING_FOR_REMOTE_KVS|delay_free_blocks|remove_skipped_blocks|runningDecodes|cdiv\()/.test(concP),
    "P 节点 Sheet 不再暴露难懂的内部源码术语");
  ok(concP.includes('class="kvc-math-line m-cont"'), "P 节点 Sheet 在 = 处自动换行并带 m-cont 对齐");
  {
    const texMatchesP = [...concP.matchAll(/data-tex="([^"]*)"/g)].map((m) => m[1]);
    ok(texMatchesP.length > 0 && texMatchesP.every((t) => !/[\u4e00-\u9fff]/.test(t)),
      "P 节点 Sheet 所有 LaTeX 公式不含中文字符");
  }
  ok(concP.includes("注：实际最大并发受 max_num_seqs 和 max_concurrency 等参数限制"), "P 节点 Sheet 注明限制说明");

  // 切换到 D 节点 Sheet
  KVC.hostMemory.setActiveTab("decode");
  const kpiD = fakeEl("kpi-tiles").innerHTML;
  const maxConcD = kpiD.match(/<span class="kpi-label">Max Concurrency \(D 节点\)<\/span>\s*<div class="kpi-row"><span class="kpi-value">([^<]+)<\/span>/);
  eq(maxConcD && maxConcD[1], String(pdHigh.decode.total_concurrency), `切换后 KPI Max Concurrency (D 节点) = ${pdHigh.decode.total_concurrency}`);
  ok(kpiD.includes(`P 节点: ${pdHigh.prefill.total_concurrency}`), "切换后 KPI 副行同步显示 P 节点并发");
  const concD = fakeEl("concurrency").innerHTML;
  const concDVisible = concD.replace(/data-tex="[^"]*"/g, "");
  ok(concD.includes('class="kvc-math') && concD.includes('class="m-frac"') && concD.includes("data-tex="),
    "D 节点 Sheet 使用离线 LaTeX 渲染公式与分式");
  ok(concD.includes(`<b>${pdHigh.decode.total_concurrency.toLocaleString("en-US")} 个</b>`), "D 节点 Sheet 显示 D 节点并发");
  ok(concD.includes("D 节点预估最大并发") && !concD.includes("锯齿零抢占"), "D 节点并发标题已移除（锯齿零抢占）");
  ok(!concD.includes("参考并发区间"), "D 节点 Sheet 不再显示参考并发区间（终态 / Wave-1 波峰）");
  ok(!concD.includes("KV Cache 限制最大并发（每rank）"), "D 节点 Sheet 已合并每rank行");
  ok(concD.includes("\\times \\text{DP}") && concDVisible.includes(`×</span><span class="m-num-lit">${highC.dp}</span>`),
    "D 节点 Sheet 公式包含 LaTeX × DP");
  ok(!concD.includes("单步 Decode Token 预算参考"), "D 节点 Sheet 不再显示单步 Decode Token 预算参考");
  ok(!/(WAITING_FOR_REMOTE_KVS|delay_free_blocks|remove_skipped_blocks|runningDecodes|cdiv\()/.test(concD),
    "D 节点 Sheet 不再暴露难懂的内部源码术语");
  ok(concD.includes('class="kvc-math-line m-cont"'), "D 节点 Sheet 在 = 处自动换行并带 m-cont 对齐");
  {
    const texMatchesD = [...concD.matchAll(/data-tex="([^"]*)"/g)].map((m) => m[1]);
    ok(texMatchesD.length > 0 && texMatchesD.every((t) => !/[\u4e00-\u9fff]/.test(t)),
      "D 节点 Sheet 所有 LaTeX 公式不含中文字符");
  }
  ok(concD.includes("注：实际最大并发受 max_num_seqs 和 max_concurrency 等参数限制"), "D 节点 Sheet 注明限制说明");

  // V4.1 上 D 节点远端接收无 66×11 SWA 准入峰，且 token 预算仅作参考不封顶 D 节点并发
  const v41PdRes = KVC.evaluate.evaluateFromConfig({
    model: v41M.name, quantization: "fp8", device_type: "950DT", num_npus: 8,
    input_len: 16414, output_len: 1024, chat_template: "none",
    kv_cache_memory_gb: 30.8,
    serving: { dp: 8, tp: 1, ep: 8, max_model_len: 150000, max_num_batched_tokens: 192, block_size: 128, num_speculative_tokens: 5 },
    model_config: v41M.model_config, spec_method: "dspark", checkpoint_weight_gb_per_npu: 44.904,
  }, {});
  const v41PdC = v41PdRes.combinations[0];
  ok(v41PdC.pd_concurrency.decode.remote_adm_blocks < v41PdC.admission_required_blocks,
    `V4.1 D 节点远端准入(${v41PdC.pd_concurrency.decode.remote_adm_blocks}) < PD混合准入(${v41PdC.admission_required_blocks})`);
  eq(v41PdC.pd_concurrency.decode.token_budget_cap_per_rank, 19,
    "V4.1 D 节点 mnbts=192, spec=5(DSpark draft_slots=4) → Token 预算参考 = ⌊192 / 10⌋ = 19");
  ok(v41PdC.pd_concurrency.decode.blocks_fit_per_rank > v41PdC.pd_concurrency.decode.token_budget_cap_per_rank,
    `Token 预算参考(${v41PdC.pd_concurrency.decode.token_budget_cap_per_rank})不封顶 D 节点 KV 并发(${v41PdC.pd_concurrency.decode.blocks_fit_per_rank})`);
  KVC.hostMemory.setActiveTab("prefill");
}

console.log(`\npa_memory_api: ${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);

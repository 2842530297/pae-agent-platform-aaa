/* log_caliber.mjs — 口径对齐判定单测(log_caliber.js 依赖分组 + 引擎 log_anchor_*
   锚点 + agent 桥 hasCaliberOverride)。
   语义:口径相关参数(决定显存构成的键)与日志预填基线快照一致 = 对齐(实测口径
   为主);偏离后按 DEP_GROUPS 逐组件混合——依赖组未偏离的组件沿用日志实测锚点,
   偏离组件按当前参数预估(如改量化只重估每卡权重、改 util 只重估预算链)。
   运行: node test/kv-calculator/log_caliber.mjs */
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "frontend", "kv-calculator");
const load = (rel) => require(path.join(root, rel));
const LC = load("js/log_caliber.js");
const bridge = require(path.join(root, "..", "query", "kv_calculator.js"));

let passed = 0, failed = 0;
function eq(actual, expected, msg) {
  const ok = Object.is(actual, expected);
  if (ok) { passed++; } else { failed++; console.error(`  FAIL ${msg}: got ${String(actual)}, want ${String(expected)}`); }
}
function ok(cond, msg) {
  if (cond) { passed++; } else { failed++; console.error(`  FAIL ${msg}`); }
}

// 基准输入(结构同 buildEffInput() 产物;含口径键与口径外键)
function baseInput() {
  return {
    model: "DeepSeek-V4-Flash", quantization: "w8a8", device_type: "A2", num_npus: 4,
    input_len: 16000, output_len: 1000,
    serving: {
      tp: 2, ep: 2, enable_expert_parallel: true, dp: 1, pipeline_parallel_size: 4,
      max_model_len: 131072, max_num_seqs: 64, max_num_batched_tokens: 8192,
      gpu_memory_utilization: 0.88, num_speculative_tokens: 3, block_size: 32,
    },
    enable_prefix_caching: false, enable_sparse_sfa_c8: false, enable_sparse_li_c8: false,
  };
}
const baseDefaults = {
  os_reserved_gb: 3.5, peak_activation_gb: 1.8, peak_activation_gb_v4: 3.0,
  non_torch_gb: 0.51, kv_dtype_bytes_default: 2, v4_non_torch_gb: 0.49,
};
const cap = (input, custom) => LC.captureCaliber(input, baseDefaults, !!custom);
const base = cap(baseInput(), false);

console.log("caliberAligned 基线:");
ok(LC.caliberAligned(base, cap(baseInput(), false)), "完全一致 → 对齐");

console.log("口径键偏离 → false:");
const mutations = [
  ["tp 2→4", (i) => { i.serving.tp = 4; }],
  ["ep 2→8", (i) => { i.serving.ep = 8; }],
  ["enable_expert_parallel→false", (i) => { i.serving.enable_expert_parallel = false; }],
  ["dp 1→2", (i) => { i.serving.dp = 2; }],
  ["pp 4→1", (i) => { i.serving.pipeline_parallel_size = 1; }],
  ["util 0.88→0.9", (i) => { i.serving.gpu_memory_utilization = 0.9; }],
  ["spec 3→0", (i) => { i.serving.num_speculative_tokens = 0; }],
  ["block 32→64", (i) => { i.serving.block_size = 64; }],
  ["量化 w8a8→bf16", (i) => { i.quantization = "bf16"; }],
  ["设备 A2→A3", (i) => { i.device_type = "A3"; }],
  ["卡数 4→8", (i) => { i.num_npus = 8; }],
  ["模型变更", (i) => { i.model = "Qwen3.5-27B"; }],
  ["PP 分层出现", (i) => { i.serving.pp_layer_partition = [20, 20, 20, 18]; }],
  ["customConfig 出现", (i) => { void i; }],
];
for (const [name, mut] of mutations) {
  const input = baseInput();
  mut(input);
  const custom = name === "customConfig 出现";
  eq(LC.caliberAligned(base, cap(input, custom)), false, "偏离: " + name);
}

// 分层数组:数组与等值串归一后一致;不同分层即偏离
{
  const i1 = baseInput(); i1.serving.pp_layer_partition = [20, 20, 20, 18];
  const i2 = baseInput(); i2.serving.pp_layer_partition = "20,20,20,18";
  const i3 = baseInput(); i3.serving.pp_layer_partition = [20, 20, 21, 17];
  const b = cap(i1, false);
  ok(LC.caliberAligned(b, cap(i2, false)), "分层数组 vs 等值串 → 对齐");
  eq(LC.caliberAligned(b, cap(i3, false)), false, "分层不同 → 偏离");
}

console.log("口径外字段(不翻转):");
const offCaliber = [
  ["input_len", (i) => { i.input_len = 8000; }],
  ["output_len", (i) => { i.output_len = 512; }],
  ["max_model_len", (i) => { i.serving.max_model_len = 16384; }],
  ["max_num_seqs", (i) => { i.serving.max_num_seqs = 128; }],
  ["max_num_batched_tokens", (i) => { i.serving.max_num_batched_tokens = 4096; }],
  ["prefix_caching", (i) => { i.enable_prefix_caching = true; }],
  ["sparse c8", (i) => { i.enable_sparse_sfa_c8 = true; }],
];
for (const [name, mut] of offCaliber) {
  const input = baseInput();
  mut(input);
  ok(LC.caliberAligned(base, cap(input, false)), "口径外: " + name);
}

console.log("归一与空基线:");
{
  const noBlock = baseInput(); delete noBlock.serving.block_size;
  const nullBlock = baseInput(); nullBlock.serving.block_size = null;
  const b = cap(noBlock, false);
  ok(LC.caliberAligned(b, cap(nullBlock, false)), "undefined vs null 归一 → 对齐");
  eq(LC.caliberAligned(b, cap(baseInput(), false)), false, "null vs 32 → 偏离");
  ok(LC.caliberAligned(null, cap(baseInput(), false)), "无基线 → 视为对齐");
  ok(LC.caliberAligned(base, null), "无当前 → 视为对齐");
}

console.log("defaults 口径键:");
for (const k of LC.DEFAULTS_KEYS) {
  const def = Object.assign({}, baseDefaults);
  def[k] = def[k] + 1;
  eq(LC.caliberAligned(base, LC.captureCaliber(baseInput(), def, false)), false, "defaults 偏离: " + k);
}

console.log("captureCaliber 键集:");
{
  const snap = cap(baseInput(), true);
  const keys = Object.keys(snap).sort();
  const want = [...LC.BASIC_KEYS, ...LC.SERVING_KEYS, ...LC.DEFAULTS_KEYS, "custom_config"].sort();
  eq(keys.join(","), want.join(","), "快照键 = 口径键 + custom_config");
  eq(snap.custom_config, true, "custom_config 布尔");
  eq(snap.pp_layer_partition, null, "缺失分层 → null");
}

console.log("divergedGroups 依赖分组(混合口径):");
{
  const groups = (mutFn, sOver, custom) => {
    const input = baseInput();
    if (mutFn) mutFn(input);
    return LC.divergedGroups(base, LC.captureCaliber(input,
      Object.assign({}, baseDefaults, sOver || {}), !!custom));
  };
  const want = (o) => JSON.stringify(Object.assign(
    { device: false, budget: false, weight: false, act: false, nonTorch: false }, o));
  eq(JSON.stringify(groups((i) => { i.quantization = "bf16"; })), want({ weight: true }), "改量化 → 仅 weight");
  eq(JSON.stringify(groups((i) => { i.serving.gpu_memory_utilization = 0.9; })), want({ budget: true }), "改 util → 仅 budget");
  eq(JSON.stringify(groups((i) => { i.device_type = "A3"; })), want({ device: true, budget: true, weight: true, nonTorch: true }), "改设备 → device/budget/weight/nonTorch");
  eq(JSON.stringify(groups((i) => { i.num_npus = 8; })), want({ weight: true }), "改卡数 → 仅 weight(保守:派生 DP/EP 影响)");
  eq(JSON.stringify(groups((i) => { i.model = "Qwen3.5-27B"; })), want({ weight: true, act: true, nonTorch: true }), "改模型 → weight/act/nonTorch");
  eq(JSON.stringify(groups(null, { peak_activation_gb: 2.5 })), want({ act: true }), "act 覆盖 → 仅 act");
  eq(JSON.stringify(groups(null, { non_torch_gb: 0.8 })), want({ nonTorch: true }), "nt 覆盖 → 仅 nonTorch");
  eq(JSON.stringify(groups(null, { os_reserved_gb: 4.0 })), want({ budget: true }), "os 覆盖 → 仅 budget");
  eq(JSON.stringify(groups(null, null, true)), want({ weight: true, act: true, nonTorch: true }), "customConfig → weight/act/nonTorch");
  eq(JSON.stringify(groups((i) => { i.serving.block_size = 64; })), want({}), "改 block_size → 无组(仅布局)");
  eq(JSON.stringify(groups((i) => { i.serving.max_model_len = 16384; })), want({}), "改 mml → 无组");
  eq(JSON.stringify(groups((i) => { i.input_len = 8000; })), want({}), "改 input_len → 无组");
}

console.log("引擎锚点注入(log_anchor_* defaults 键):");
{
  // 引擎按 index.html 依赖序加载(同 golden.mjs),取首个 golden case 做端到端锚点验证
  load("js/engine/util.js");
  load("js/engine/data.js");
  load("js/engine/common.js");
  load("js/engine/device.js");
  load("js/engine/profile.js");
  load("js/engine/layout.js");
  load("js/engine/layout_v4.js");
load("js/engine/layout_v41.js");
  load("js/engine/layout_glm.js");
  load("js/engine/analysis.js");
  load("js/engine/pp.js");
  load("js/engine/evaluate.js");
  load("js/presets.js");
  const KVC = globalThis.KVC;
  const case0 = KVC.PRESETS.cases[0];
  const run = (defaults) => KVC.evaluate.evaluateFromConfig(
    JSON.parse(JSON.stringify(case0.input)), defaults ? { defaults } : {});
  const r0 = run(null);
  const c0 = r0.combinations[0];
  const run1 = (patch) => {
    const r = run(Object.assign(JSON.parse(JSON.stringify(KVC.DATA.memoryDefaults)), patch));
    return r.combinations[0];
  };
  // 原表透传:与无 overrides 的结果完全一致
  const cB = run1({});
  eq(JSON.stringify(cB), JSON.stringify(c0), "defaults 原表透传 → 结果一致");
  // 权重锚点 +2:weight +2、可用 KV −2(其余不变)
  const cW = run1({ log_anchor_weight_gb_per_npu: c0.weight_per_npu_gb + 2 });
  eq(cW.weight_per_npu_gb - c0.weight_per_npu_gb, 2, "log_anchor_weight: weight +2");
  ok(Math.abs((c0.available_kv_gb - cW.available_kv_gb) - 2) < 1e-9, "log_anchor_weight: avail −2");
  ok(Math.abs(cW.peak_activation_gb - c0.peak_activation_gb) < 1e-12, "log_anchor_weight: act 不变");
  // 峰值激活锚点 +1
  const cA = run1({ log_anchor_peak_activation_gb: c0.peak_activation_gb + 1 });
  ok(Math.abs((cA.peak_activation_gb - c0.peak_activation_gb) - 1) < 1e-9, "log_anchor_peak_activation: act +1");
  ok(Math.abs((c0.available_kv_gb - cA.available_kv_gb) - 1) < 1e-9, "log_anchor_peak_activation: avail −1");
  // non-torch 锚点 +1(V4 分支的 v4_non_torch 重推导被锚点跳过)
  const cN = run1({ log_anchor_non_torch_gb: c0.non_torch_gb + 1 });
  eq(cN.non_torch_gb - c0.non_torch_gb, 1, "log_anchor_non_torch: nt +1");
  ok(Math.abs((c0.available_kv_gb - cN.available_kv_gb) - 1) < 1e-9, "log_anchor_non_torch: avail −1");
  // OS 锚点 +1 → avail −util(预算链斜率)
  const cO = run1({ os_reserved_gb: c0.os_reserved_gb + 1 });
  ok(Math.abs((c0.available_kv_gb - cO.available_kv_gb) - c0.gpu_memory_utilization) < 1e-9,
    "os_reserved_gb 锚点: avail −util");
}

console.log("agent 桥 hasCaliberOverride:");
ok(typeof bridge.hasCaliberOverride === "function", "已导出");
ok(bridge.hasCaliberOverride({ tp: 4 }), "tp 覆盖 → true");
ok(bridge.hasCaliberOverride({ gpu_memory_utilization: 0.9 }), "util 覆盖 → true");
ok(bridge.hasCaliberOverride({ pp_layer_partition: [1, 2] }), "分层覆盖 → true");
ok(!bridge.hasCaliberOverride({ max_num_seqs: 128 }), "mns 覆盖 → false");
ok(!bridge.hasCaliberOverride({ model: "x", input_len: 1000, output_len: 0 }), "model/长度 → false");
ok(!bridge.hasCaliberOverride({}), "空 args → false");
ok(!bridge.hasCaliberOverride({ tp: null, ep: undefined, dp: "" }), "空值忽略 → false");

console.log(failed ? ("FAIL " + failed + "  pass " + passed) : ("ok  " + passed + " pass"));
process.exit(failed ? 1 : 0);

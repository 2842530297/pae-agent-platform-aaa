/* ep_sync_sim.mjs — 并行字段口径仿真(一次性验证脚本,不入测试套件)
   2026-09-16 起口径:TP/DP/EP/PP 相互独立,删除一切自动调整(联动反推/EP 跟随/
   导入纠错);表单值与卡数/彼此不自洽时由引擎校验报错提醒:
     TP 整除 world_size、PP 整除 world÷TP、DP×TP×PP = world、EP 整除 DP×TP。
   空值走引擎缺省:TP=world、PP=1、DP=world÷TP÷PP、EP=TP×DP。
   EP 语义不变:0=无专家并行(发 ep=TP、不发 --enable-expert-parallel);
   正数原样(须整除 DP×TP);空=缺省 dp×tp(不发 ep 键)。 */
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "frontend", "kv-calculator");
const load = (rel) => require(path.join(root, rel));

// ---- 最小 fake DOM:任意 id 返回持久 stub(value/checked/文本/监听) ----
const registry = new Map();
function fakeEl(id) {
  if (registry.has(id)) return registry.get(id);
  const listeners = {};
  const classes = new Set();
  const e = {
    id, value: "", checked: false, textContent: "", innerHTML: "",
    style: {}, dataset: {},
    classList: {
      add: (...cs) => cs.forEach((c) => classes.add(c)),
      remove: (...cs) => cs.forEach((c) => classes.delete(c)),
      toggle: (c, on) => { if (on === undefined) { classes.has(c) ? classes.delete(c) : classes.add(c); } else if (on) classes.add(c); else classes.delete(c); },
      contains: (c) => classes.has(c),
    },
    addEventListener: (t, fn) => { (listeners[t] = listeners[t] || []).push(fn); },
    removeEventListener() {},
    dispatch: (t) => { (listeners[t] || []).forEach((fn) => fn({ target: e })); },
    appendChild() {}, setAttribute() {}, removeAttribute() {},
    querySelector: () => null, querySelectorAll: () => [],
  };
  registry.set(id, e);
  return e;
}
globalThis.document = {
  getElementById: fakeEl,
  createElement: (tag) => fakeEl("anon-" + tag + "-" + registry.size),
  addEventListener() {}, removeEventListener() {},
  body: fakeEl("body"), readyState: "complete",
};
globalThis.window = globalThis;
globalThis.addEventListener = () => {};   // initMisc 绑 message 监听(fake DOM 下无需真实分发)
globalThis.removeEventListener = () => {};
globalThis.requestAnimationFrame = (fn) => 0; // 不实际重算(DOM 视图不在仿真范围)
globalThis.location = { origin: "http://sim", search: "", hash: "" };
globalThis.localStorage = { getItem: () => null, setItem() {} };

// ---- 按依赖序加载(与 index.html 一致,engine 略去与 app 无关的视图) ----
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
load("js/models.js");
load("js/format.js");
load("js/app.js");
load("js/views/kpi.js");
load("js/views/kv_memory.js");
load("js/views/deploy_config.js");
load("js/views/structure.js");
load("js/views/sweep_chart.js");

const KVC = globalThis.KVC;
const app = KVC.app;
let failed = 0;
function check(got, want, msg) {
  const ok = String(got) === String(want);
  if (!ok) { failed++; console.error(`  FAIL ${msg}: got ${got}, want ${want}`); }
  else console.log(`  ok   ${msg}: ${got}`);
}
function evalOk(desc) {
  const input = app.buildEffInput();
  try {
    const r = KVC.evaluate.evaluateFromConfig(input, {});
    const c = r.combinations[0];
    console.log(`  ok   ${desc}: 计算成功 ${c.label} avail_kv=${c.available_kv_gb}GiB`);
    return c;
  } catch (e) {
    failed++; console.error(`  FAIL ${desc}: ${e.message}`);
    return null;
  }
}
function evalError(desc, wantIncludes) {
  const input = app.buildEffInput();
  try {
    KVC.evaluate.evaluateFromConfig(input, {});
    failed++; console.error(`  FAIL ${desc}: 预期报错但未抛出`);
  } catch (e) {
    if (String(e.message).includes(wantIncludes)) {
      console.log(`  ok   ${desc}: 报错提醒 → ${e.message}`);
    } else {
      failed++; console.error(`  FAIL ${desc}: 文案不符: ${e.message}`);
    }
  }
}

// ---- 场景 1:导入全四元组 → 原样回填,引擎通过 ----
console.log("场景 1:DeepSeek-V4-Flash(MoE)+ 导入 dp1/tp2/pp4/ep2(8 卡)");
app.selectByName("DeepSeek-V4-Flash");
app.applyData({ dp: 1, tp: 2, pp: 4, ep: 2, source: "profiling" });
check(fakeEl("f-tp").value, 2, "导入后 TP(原样)");
check(fakeEl("f-dp").value, 1, "导入后 DP(原样)");
check(fakeEl("f-ep").value, 2, "导入后 EP(原样)");
check(fakeEl("f-pipeline_parallel_size").value, 4, "导入后 PP(原样)");
check(fakeEl("f-num_npus").value, 8, "导入后卡数(=dp×tp×pp)");
const c1 = evalOk("导入后引擎计算");
check(c1 && c1.ep, 2, "引擎 combo.ep");
check(c1 && c1.label.includes("DP1TP2PP4EP2"), true, "引擎 label");

// ---- 场景 2:模型默认(EP/DP/PP 空)+ 导入 dp/tp/pp 无 ep → 缺省 EP=TP×DP ----
console.log("场景 2:重新选模型(EP 空)+ 导入 dp2/tp2/pp4(16 卡)无 ep");
app.selectByName("DeepSeek-V4-Flash");
check(fakeEl("f-ep").value, "", "模型默认后 EP 为空(不预填派生值)");
check(fakeEl("f-dp").value, "", "模型默认后 DP 为空");
check(fakeEl("f-pipeline_parallel_size").value, "", "模型默认后 PP 为空");
app.applyData({ dp: 2, tp: 2, pp: 4 });
check(fakeEl("f-ep").value, "", "导入无 ep → EP 保持空(不派生)");
const eff2 = app.buildEffInput();
check(eff2.serving.ep, undefined, "buildEffInput 不发 serving.ep(空=缺省)");
const c2 = evalOk("场景 2 引擎计算(缺省 ep=dp×tp=4)");
check(c2 && c2.ep, 4, "引擎缺省 combo.ep = dp×tp");
check(c2 && c2.label.includes("DP2TP2PP4EP4"), true, "引擎 label");

// ---- 场景 3:导入脏 ep(不整除 dp×tp)→ 原样保留,引擎报错提醒(不静默回退) ----
console.log("场景 3:导入携带脏 ep=8(dp2/tp2,dp×tp=4)→ 原样保留交引擎报错");
app.applyData({ dp: 2, tp: 2, pp: 4, ep: 8 });
check(fakeEl("f-ep").value, 8, "导入后 EP(原样,不纠错)");
evalError("脏 ep 引擎计算", "EP=8 必须整除 DP×TP=4");

// ---- 场景 4:无联动(核心行为)——改 TP/DP/PP/卡数/设备,其它字段不动 ----
console.log("场景 4:改 TP/DP/PP/卡数/设备 → 无任何联动");
app.init();   // 绑定 buildForm 监听(验证新代码只挂重算 handler,不挂联动)
app.selectByName("DeepSeek-V4-Flash");   // init 会回到家族首模型,重新锚定白名单模型
app.applyData({ dp: 1, tp: 2, pp: 4 });
check(fakeEl("f-num_npus").value, 8, "挂载后卡数");
// 改 TP→1:DP/EP 保持不动
fakeEl("f-tp").value = "1"; fakeEl("f-tp").dispatch("input");
check(fakeEl("f-dp").value, 1, "TP→1 后 DP 不动(不反推)");
check(fakeEl("f-ep").value, "", "TP→1 后 EP 不动(仍为空)");
fakeEl("f-tp").value = "2"; fakeEl("f-tp").dispatch("input");
// 改卡数→16:DP/EP/TP 保持不动
fakeEl("f-num_npus").value = "16"; fakeEl("f-num_npus").dispatch("input");
check(fakeEl("f-tp").value, 2, "卡数→16 后 TP 不动");
check(fakeEl("f-dp").value, 1, "卡数→16 后 DP 不动(不反推)");
check(fakeEl("f-ep").value, "", "卡数→16 后 EP 不动");
// 改设备→A3(world×2):全部保持不动
fakeEl("f-device_type").value = "A3"; fakeEl("f-device_type").dispatch("change");
check(fakeEl("f-tp").value, 2, "设备→A3 后 TP 不动");
check(fakeEl("f-dp").value, 1, "设备→A3 后 DP 不动");
// 恢复 8 卡/a2,DP=1 与 world=8÷2÷4=1 一致 → 引擎通过
fakeEl("f-num_npus").value = "8"; fakeEl("f-num_npus").dispatch("input");
fakeEl("f-device_type").value = "A2"; fakeEl("f-device_type").dispatch("change");
evalOk("场景 4 收尾(DP1×TP2×PP4=8=world)");

// ---- 场景 5:DP 显式且与卡数一致 → serving.dp 透传,引擎通过 ----
console.log("场景 5:DP 显式=world÷TP÷PP → 透传通过");
const eff5 = app.buildEffInput();
check(eff5.serving.dp, 1, "buildEffInput 发 serving.dp=1");
evalOk("DP 一致时引擎计算");

// ---- 场景 6:DP 显式但不一致 → 引擎报错提醒 ----
console.log("场景 6:8 卡 TP8 PP1 下设 DP=2(应 1)→ 报错提醒");
fakeEl("f-num_npus").value = "8"; fakeEl("f-num_npus").dispatch("input");
fakeEl("f-tp").value = "8"; fakeEl("f-tp").dispatch("input");
fakeEl("f-pipeline_parallel_size").value = "1"; fakeEl("f-pipeline_parallel_size").dispatch("input");
fakeEl("f-dp").value = "2"; fakeEl("f-dp").dispatch("input");
evalError("DP 不一致引擎计算", "DP=2 与卡数不匹配");
// 清空 DP → 回缺省推导,通过
fakeEl("f-dp").value = ""; fakeEl("f-dp").dispatch("input");
const eff6 = app.buildEffInput();
check(eff6.serving.dp, undefined, "清空 DP → 不发 serving.dp");
evalOk("清空 DP 后引擎计算(缺省 dp=world÷TP=1)");

// ---- 场景 7:TP 不整除 world → 报错(原有校验,回归确认) ----
console.log("场景 7:8 卡设 TP=3 → 报错(原有校验)");
fakeEl("f-tp").value = "3"; fakeEl("f-tp").dispatch("input");
evalError("TP 不整除引擎计算", "TP=3 does not divide world_size=8");
fakeEl("f-tp").value = "8"; fakeEl("f-tp").dispatch("input");

// ---- 场景 8:EP=0 → 无专家并行(按 TP 切分,发 ep=TP) ----
console.log("场景 8:EP=0 → 无专家并行");
fakeEl("f-ep").value = "0"; fakeEl("f-ep").dispatch("input");
const eff8 = app.buildEffInput();
check(eff8.serving.ep, 8, "EP=0 时 serving.ep=TP(按 TP 切分)");
check(eff8.serving.enable_expert_parallel, false, "enable_expert_parallel=false(不发旗标)");
evalOk("EP=0 引擎计算");

// ---- 场景 9:导入显式 pp=1 → PP 字段写入 1(清残留),引擎通过 ----
console.log("场景 9:残留 PP=4 后导入 pp:1 → PP 字段清为 1");
fakeEl("f-pipeline_parallel_size").value = "4";
app.applyData({ dp: 1, tp: 8, pp: 1, num_npus: 8 });
check(fakeEl("f-pipeline_parallel_size").value, 1, "导入 pp:1 后 PP=1(原样回填)");
evalOk("场景 9 引擎计算");

// ---- 场景 10:仅导入 num_npus → 不反推 DP(字段保持) ----
console.log("场景 10:仅导入 num_npus=8 → DP/TP 保持不动");
const tpBefore = fakeEl("f-tp").value, dpBefore = fakeEl("f-dp").value;
app.applyData({ num_npus: 8 });
check(fakeEl("f-tp").value, tpBefore, "仅改卡数 → TP 不动");
check(fakeEl("f-dp").value, dpBefore, "仅改卡数 → DP 不动(不反推)");

// ---- 场景 11:服务化日志挂载 → 只把日志参数预填成表单默认值 ----
console.log("场景 11:服务化日志参数预填(模型/并行/mml/mns/mnbt/util/block/MTP/async)");
const VPP = require(path.join(root, "..", "vllm-scheduler", "js", "parser.js"));
const servicelogMap = require(path.join(root, "..", "query", "servicelog_map.js"));
const dsv4Log = [
  "(APIServer pid=1) INFO 09-18 15:46:46 [api_utils.py:273] non-default args: {'model_tag': '/home/weights/DeepSeek-V4-Flash-w8a8-mtp', 'model': '/home/weights/DeepSeek-V4-Flash-w8a8-mtp', 'max_model_len': 133120, 'quantization': 'ascend', 'pipeline_parallel_size': 4, 'tensor_parallel_size': 2, 'enable_expert_parallel': True, 'gpu_memory_utilization': 0.88, 'enable_prefix_caching': False, 'max_num_batched_tokens': 8192, 'max_num_seqs': 64, 'async_scheduling': True, 'speculative_config': {'num_speculative_tokens': 3, 'method': 'mtp'}}",
  "(APIServer pid=1) WARNING 09-18 15:46:48 [utils.py:1261] For deepseek_v4 model, block size should be 32, 64 or 128. Setting block size to 32 for better performance.",
  "(EngineCore pid=2) INFO 09-18 15:47:09 [core.py:116] Initializing a V1 LLM engine with config: model='/home/weights/DeepSeek-V4-Flash-w8a8-mtp', speculative_config=SpeculativeConfig(method='mtp', model='x', num_spec_tokens=3), tensor_parallel_size=2, pipeline_parallel_size=4, data_parallel_size=1",
  "(EngineCore pid=2) INFO 09-18 15:47:09 [multiproc_executor.py:140] DP group leader: world_size=8, local_world_size=8",
  "(Worker_PP0_TP0_EP0 pid=3) INFO 09-18 15:50:56 [model_runner_v1.py:3710] Loading model weights took 36.3475 GB",
  "(Worker_PP3_TP1_EP1 pid=8) INFO 09-18 15:51:16 [model_runner_v1.py:3710] Loading model weights took 37.4116 GB",
  "(Worker_PP0_TP0_EP0 pid=3) INFO 09-18 15:51:30 [worker.py:598] Available KV cache memory: 15.88 GiB",
  "(EngineCore pid=2) INFO 09-18 15:51:31 [kv_cache_utils.py:2219] GPU KV cache size: 5,434,307 tokens",
  "(EngineCore pid=2) INFO 09-18 15:51:31 [kv_cache_utils.py:2220] Maximum concurrency for 133,120 tokens per request: 40.82x",
].join("\n");
const f = VPP.parseServiceLog(dsv4Log).found;
const payload = Object.assign({}, servicelogMap.mapFoundToParams(f), { source: "servicelog" });
const hit = app.applyData(payload);
check(hit, true, "日志 modelId 命中内置库(DeepSeek-V4-Flash-w8a8-mtp)");
check(fakeEl("model-select").value, "DeepSeek-V4-Flash", "模型选择(去后缀模糊命中)");
check(fakeEl("f-tp").value, 2, "TP=2");
check(fakeEl("f-dp").value, 1, "DP=1");
check(fakeEl("f-pipeline_parallel_size").value, 4, "PP=4");
check(fakeEl("f-ep").value, 2, "EP=2(enableEP→DP×TP)");
check(fakeEl("f-num_npus").value, 8, "卡数=dp×tp×pp=8");
check(fakeEl("f-max_model_len").value, 133120, "mml=133120");
check(fakeEl("f-max_num_seqs").value, 64, "mns=64");
check(fakeEl("f-max_num_batched_tokens").value, 8192, "mnbt=8192");
check(fakeEl("f-gpu_memory_utilization").value, "0.88", "util=0.88");
check(fakeEl("f-block_size").value, 32, "block_size=32");
check(fakeEl("f-num_speculative_tokens").value, 3, "MTP spec=3");
check(fakeEl("f-async_scheduling").value, "1", "async 三态=强制开");
check(app.state.prefillSource, "servicelog", "预填来源=服务化日志(仅提示用)");
const c11 = evalOk("日志预填后引擎计算");
check(c11 && c11.label.includes("DP1TP2PP4EP2"), true, "引擎 label=DP1TP2PP4EP2");
// 关键:日志里的实测字段不参与计算,页面口径与不挂日志完全一致
fakeEl("deploy-config").firstChild = { textContent: "" };
app.recompute();
const kpi11 = fakeEl("kpi-tiles").innerHTML;
check(kpi11.includes("日志"), false, "KPI 不再出现「日志」口径标签");
check(kpi11.includes("预估"), true, "KPI 全部为引擎预估口径");
check(String(app.state.result.combinations[0].available_kv_gb) !== "15.88", true,
  "可用 KV 仍按预算链估算(不取日志 15.88)");

// ---- 场景 12:模型名只在白名单内匹配,白名单外模型不切换 ----
console.log("场景 12:模型名匹配(白名单内模糊命中 / 白名单外保持当前模型)");
app.applyData({ modelId: "DeepSeek-V4-Flash-w8a8-mtp", tp: 8, dp: 1 });
check(fakeEl("model-select").value, "DeepSeek-V4-Flash", "去后缀模糊命中 → DeepSeek-V4-Flash");
check(app.state.prefillMiss, null, "命中 → 无警告");
app.applyData({ modelId: "DeepSeek-V3.2-w8a8", tp: 4, source: "servicelog" });
check(fakeEl("model-select").value, "DeepSeek-V4-Flash", "白名单外(V3.2)→ 模型保持当前选择");
check(app.state.prefillMiss, "DeepSeek-V3.2-w8a8", "未命中 → prefillMiss 记录");
fakeEl("model-select").value = "DeepSeek-V4-Flash";
app.selectModel();
check(app.state.prefillMiss, null, "手动选择 → 警告清除");

// ---- 场景 13:数据来源 chips(只说明参数来源,不参与计算) ----
console.log("场景 13:数据来源标注");
app.applyData({ action: "cleared" });
app.recompute();
check(fakeEl("prefill-hint").innerHTML.includes("模型参考默认"), true, "未挂载 → 模型参考默认 chip");
app.applyData({ modelId: "DeepSeek-V4-Flash", dp: 1, tp: 8, source: "servicelog" });
app.recompute();
const hint13 = fakeEl("prefill-hint").innerHTML;
check(hint13.includes("服务化日志"), true, "日志 chip");
check(hint13.includes("仅作为默认值"), true, "提示:参数仅作为默认值");
app.applyData({ modelId: "DeepSeek-V4-Flash", dp: 1, tp: 8, source: "profiling" });
app.recompute();
check(fakeEl("prefill-hint").innerHTML.includes("Profiling"), true, "Profiling chip");

console.log(failed ? `\n${failed} FAILED` : "\nALL PASS");
process.exit(failed ? 1 : 0);

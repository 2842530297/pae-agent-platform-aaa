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
  const e = {
    id, value: "", checked: false, textContent: "", innerHTML: "",
    style: {}, dataset: {},
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    addEventListener: (t, fn) => { (listeners[t] = listeners[t] || []).push(fn); },
    removeEventListener() {},
    dispatch: (t) => { (listeners[t] || []).forEach((fn) => fn({ target: e })); },
    appendChild() {}, setAttribute() {}, removeAttribute() {},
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
load("js/engine/layout_glm.js");
load("js/engine/analysis.js");
load("js/engine/pp.js");
load("js/engine/evaluate.js");
load("js/models.js");
load("js/format.js");
load("js/app.js");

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
console.log("场景 1:397B(MoE)+ 导入 dp1/tp2/pp4/ep2(8 卡)");
app.selectByName("Qwen3.5-397B-A17B");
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
app.selectByName("Qwen3.5-397B-A17B");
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
app.selectByName("Qwen3.5-397B-A17B");   // init 会回到家族首模型,重新锚定 397B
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

console.log(failed ? `\n${failed} FAILED` : "\nALL PASS");
process.exit(failed ? 1 : 0);

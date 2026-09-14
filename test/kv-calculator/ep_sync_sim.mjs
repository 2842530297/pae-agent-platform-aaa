/* ep_sync_sim.mjs — applyData/buildEffInput EP 口径仿真(一次性验证脚本,不入测试套件)
   复现用户路径:MoE 模型(默认 TP=8/EP=8)+ 导入 pp4dp1tp2 profiling
   → 修复前 EP 停留 8,引擎抛 "EP=8 必须整除 DP×TP=2 (world_size=8)";
   → 修复后 EP=2,引擎正常计算。
   EP 缺省口径(2026-09-14 起):空 = TP×DP(专家跨 TP×DP 组并行;表单不发 ep 键,
   走引擎缺省 dp×tp);0 = 无专家并行(按 TP 切分);显式值原样(须整除 DP×TP)。 */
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

function evalCurrent(desc) {
  // 走与 recompute() 相同的入口:buildEffInput → evaluateFromConfig(views 未加载,跳过)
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

// ---- 场景 1:MoE 模型(默认 TP8/EP8)+ 导入 P-3.5K profiling(无 modelId,复现用户路径) ----
console.log("场景 1:397B(MoE,TP8/EP8)+ pae-memory-init(dp1/tp2/pp4/ep2)");
app.selectByName("Qwen3.5-397B-A17B");
fakeEl("f-tp").value = "8"; fakeEl("f-ep").value = "8"; // 确保陈旧态(真实 DOM 会 string 化)
console.log(`  前置: TP=${fakeEl("f-tp").value} EP=${fakeEl("f-ep").value}`);
app.applyData({ dp: 1, tp: 2, pp: 4, ep: 2, source: "profiling" });
check(fakeEl("f-tp").value, 2, "导入后 TP");
check(fakeEl("f-ep").value, 2, "导入后 EP(携带 ep=2)");
check(fakeEl("f-dp").value, 1, "导入后 DP");
check(fakeEl("f-pipeline_parallel_size").value, 4, "导入后 PP");
const c1 = evalCurrent("导入后引擎计算(修复前此处抛 EP=8 必须整除 DP×TP=2)");
check(c1 && c1.ep, 2, "引擎 combo.ep");
check(c1 && c1.label.includes("DP1TP2PP4EP2"), true, "引擎 label");

// ---- 场景 2:无 ep 字段 → 跟随 TP×DP(dp=1 时与旧口径 TP 同值) ----
console.log("场景 2:导入无 ep 字段的数据(apply API 显式参数)");
fakeEl("f-tp").value = "8"; fakeEl("f-ep").value = "8"; // 重新构造陈旧态
app.applyData({ dp: 1, tp: 2, pp: 4 });
check(fakeEl("f-ep").value, 2, "导入后 EP(无 ep → 跟随 TP×DP,dp1 时=TP)");
check(app.state.epCustomized, false, "epCustomized(无显式 ep)");
evalCurrent("场景 2 引擎计算");

// ---- 场景 2b:dp>1 时新口径生效(旧口径给 TP=2,新口径 TP×DP=4) ----
console.log("场景 2b:导入 dp2/tp2/pp4(16 卡)无 ep → EP=TP×DP=4");
app.applyData({ dp: 2, tp: 2, pp: 4 });
check(fakeEl("f-ep").value, 4, "导入后 EP(无 ep → 跟随 TP×DP)");
const c2b = evalCurrent("场景 2b 引擎计算");
check(c2b && c2b.ep, 4, "引擎 combo.ep");
check(c2b && c2b.label.includes("DP2TP2PP4EP4"), true, "引擎 label");

// ---- 场景 2c:清空 EP → buildEffInput 不发 ep 键 → 引擎缺省 dp×tp ----
console.log("场景 2c:手动清空 EP → 引擎缺省口径 dp×tp");
fakeEl("f-ep").value = "";
const eff = app.buildEffInput();
check(eff.serving.ep, undefined, "buildEffInput 不发 serving.ep(空=缺省)");
check(eff.serving.enable_expert_parallel, true, "enable_expert_parallel 仍为 true");
const c2c = evalCurrent("场景 2c 引擎计算");
check(c2c && c2c.ep, 4, "引擎缺省 combo.ep = dp×tp");

// ---- 场景 3:脏 ep(ep=8 不整除 dp×tp=4)→ 回退 TP×DP,不进引擎 ----
console.log("场景 3:导入携带脏 ep=8(dp2/tp2)→ 回退 TP×DP=4");
app.applyData({ dp: 2, tp: 2, pp: 4, ep: 8 });
check(fakeEl("f-ep").value, 4, "导入后 EP(脏 ep → 回退 TP×DP)");
evalCurrent("场景 3 引擎计算");

// ---- 场景 4:单独显式 ep(无 dp/tp 佐证)→ 尊重显式值 ----
console.log("场景 4:单独显式 ep=2(不带 tp)→ 尊重显式值");
app.applyData({ ep: 2 });
check(fakeEl("f-ep").value, 2, "导入后 EP(单独显式 ep)");
check(app.state.epCustomized, true, "epCustomized(单独显式 ep)");

// ---- 场景 5:EP=0 → 无专家并行(按 TP 切分,发 ep=TP) ----
console.log("场景 5:EP=0 → 无专家并行(权重口径 routed÷TP)");
fakeEl("f-ep").value = "0";
const eff5 = app.buildEffInput();
check(eff5.serving.ep, Number(fakeEl("f-tp").value), "EP=0 时 serving.ep=TP(按 TP 切分)");
check(eff5.serving.enable_expert_parallel, false, "enable_expert_parallel=false(不发旗标)");

console.log(failed ? `\n${failed} FAILED` : "\nALL PASS");
process.exit(failed ? 1 : 0);

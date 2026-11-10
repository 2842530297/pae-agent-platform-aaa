/* unit.mjs — 纯函数边界单测(不依赖源仓库与生成物)。
   运行: node test/kv-calculator/unit.mjs */
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "frontend", "kv-calculator");
const load = (rel) => require(path.join(root, rel));

load("js/engine/util.js");
load("js/engine/common.js");
load("js/engine/device.js");
const { cdiv, roundN, dget, fmtPct } = globalThis.KVC.util;
const KVC = globalThis.KVC;

let passed = 0, failed = 0;
function eq(actual, expected, msg) {
  const ok = Object.is(actual, expected);
  if (ok) { passed++; } else { failed++; console.error(`  FAIL ${msg}: got ${String(actual)}, want ${String(expected)}`); }
}
function ok(cond, msg) {
  if (cond) { passed++; } else { failed++; console.error(`  FAIL ${msg}`); }
}
function throwsMsg(fn, msg, wantIncludes) {
  try { fn(); failed++; console.error(`  FAIL ${msg}: 未抛出异常`); }
  catch (e) { if (String(e.message).includes(wantIncludes)) { passed++; } else { failed++; console.error(`  FAIL ${msg}: 异常文案不符: ${e.message}`); } }
}

// ---------- roundN:Python round(x,d) 半偶对译 ----------
console.log("roundN:");
eq(roundN(0.15625, 4), 0.1562, "round(0.15625,4) 精确 tie 半偶→偶");
eq(roundN(-0.15625, 4), -0.1562, "round(-0.15625,4)");
eq(roundN(0.15635, 4), 0.1563, "round(0.15635,4) double 实际 0.15634…→1563");
eq(roundN(2.675, 2), 2.67, "round(2.675,2) 经典陷阱(double 实际 2.6749…)");
eq(roundN(0.225, 2), 0.23, "round(0.225,2) double 实际高于 tie→进位");
eq(roundN(0.125, 2), 0.12, "round(0.125,2) 精确 tie→偶 12");
eq(roundN(0.135, 2), 0.14, "round(0.135,2) double 实际 0.1349…→13?"); // 0.135 double = 0.134999…→ 0.13!
eq(roundN(1.00005, 4), 1.0001, "round(1.00005,4) double 高于 tie→进位");
eq(roundN(1.00015, 4), 1.0002, "round(1.00015,4) double 高于 tie→进位");
eq(roundN(60.96005, 4), 60.9601, "round(60.96005,4) double 高于 tie→进位");
eq(roundN(123.456, 6), 123.456, "round(123.456,6) 位数超出→原值");
eq(roundN(2.5, 0), 2, "round(2.5,0) tie→偶");
eq(roundN(3.5, 0), 4, "round(3.5,0) tie→偶");
eq(roundN(-2.5, 0), -2, "round(-2.5,0) tie→偶");
eq(roundN(0, 4), 0, "round(0,4)");
eq(roundN(-0.000001, 4), -0, "round(-1e-6,4) → -0.0");

// ---------- cdiv ----------
console.log("cdiv:");
eq(cdiv(10, 3), 4, "cdiv(10,3)=4");
eq(cdiv(9, 3), 3, "cdiv(9,3)=3");
eq(cdiv(-10, 3), -3, "cdiv(-10,3)=-3(Python -(-(-10)//3))");
eq(cdiv(15769.6, 128), 124, "cdiv(15769.6,128)=124 浮点安全");
eq(cdiv(0, 5), 0, "cdiv(0,5)=0");
eq(cdiv(7, 0), 0, "cdiv(7,0)=0 守卫");

// ---------- dget ----------
console.log("dget:");
eq(dget({ a: 1 }, "a", 9), 1, "dget 存在键");
eq(dget({ a: null }, "a", 9), null, "dget 显式 null 原样返回(≠??)");
eq(dget({}, "a", 9), 9, "dget 缺失键用 fallback");
eq(dget(null, "a", 9), 9, "dget null 对象用 fallback");

// ---------- fmtPct ----------
console.log("fmtPct:");
eq(fmtPct(0.9), "90%", 'f"{0.9:.0%}"');
eq(fmtPct(0.125), "12%", 'f"{0.125:.0%}" tie→偶');
eq(fmtPct(0.145), "14%", 'f"{0.145:.0%}"(double 14.4999…)');
eq(fmtPct(0.8765, 1), "87.6%", 'f"{0.8765:.1%}"(double 87.6499…)'  );

// ---------- common.normalizeModelKey / kvBytesPerToken ----------
console.log("common:");
const C = KVC.common;
eq(C.normalizeModelKey("Eco-Tech/Qwen3.5-27B_w8a8"), "qwen3.5-27b-w8a8", "normalizeModelKey 去org前缀+下划线");
eq(C.normalizeModelKey("  DeepSeek-V4-Flash "), "deepseek-v4-flash", "normalizeModelKey strip");
eq(C.GIB, 1073741824, "GIB=2^30");
eq(C.DEVICE_HBM_GB["a5-dt"], 96, "DEVICE_HBM_GB a5-dt");

// override 表:先到先得(顺序敏感)
const defaults = {
  mla_kv_bytes_per_token_overrides: { "qwen3.5-397b": 140000, "qwen3.5": 131000 },
  kv_dtype_bytes_default: 2,
  kv_page_alignment_factor: 1.0,
};
let r = C.kvBytesPerToken({}, "Qwen3.5-397B-A17B", defaults, 0);
eq(r.bpt, 140000, "override 命中 397b(顺序在前)");
eq(r.source, "mla_override:qwen3.5-397b", "override source");
r = C.kvBytesPerToken({}, "Qwen3.5-27B", defaults, 0);
eq(r.bpt, 131000, "override 命中 qwen3.5");

// 公式路径
const prof = { num_kv_layers: 38, num_hidden_layers: 40, num_key_value_heads: 8, head_dim: 128, mtp_num_layers: 1, has_linear_attention: false };
r = C.kvBytesPerToken(prof, "some-model", defaults, 0);
eq(r.bpt, 2 * 38 * 8 * 128 * 2 * 1.0, "mha_formula 数值");
eq(r.source, "mha_formula", "mha_formula source(spec=0)");
r = C.kvBytesPerToken(prof, "some-model", defaults, 3);
eq(r.bpt, 2 * 39 * 8 * 128 * 2 * 1.0, "spec>0 计入 MTP 层");
eq(r.source, "mha_formula_full_attn+mtp", "mtp source");
// hybrid 路径 source
const profHy = Object.assign({}, prof, { has_linear_attention: true });
r = C.kvBytesPerToken(profHy, "some-model", defaults, 0);
eq(r.source, "mha_formula(raw,page_align_per_combo)", "hybrid source");
// fallback
r = C.kvBytesPerToken({ num_hidden_layers: 4 }, "x", {}, 0);
eq(r.bpt, 131072.0, "fallback 128KiB");
eq(r.source, "fallback_default_128KiB", "fallback source");

// ---------- device ----------
console.log("device:");
const D = KVC.device;
eq(D.normalizeDeviceFamily("A2"), "A2", "family A2");
eq(D.normalizeDeviceFamily("Atlas 800I A3"), "A3", "family Atlas 800I A3");
eq(D.normalizeDeviceFamily("a5"), "A5", "family a5→A5");
eq(D.normalizeDeviceFamily("950PR"), "A5", "family 950PR→A5");
eq(D.normalizeDeviceFamily("A5-DT"), "A5", "family A5-DT→A5");
eq(D.normalizeDeviceFamily("npu"), null, "family 未识别→null");
eq(D.deviceHbmKey("A2"), "a2", "hbmKey a2");
eq(D.deviceHbmKey("a3"), "a3", "hbmKey a3");
eq(D.deviceHbmKey("950PR"), "a5", "hbmKey 950PR→a5");
eq(D.deviceHbmKey("950DT"), "a5-dt", "hbmKey 950DT→a5-dt");
eq(D.deviceHbmKey("A5 DT"), "a5-dt", "hbmKey 'A5 DT' 空格剥离");
eq(D.diesPerCard("A3"), 2, "A3 双 die");
eq(D.diesPerCard("A2"), 1, "A2 单 die");
eq(D.diesPerCard(null), 1, "未知设备单 die");
let w = D.resolveWorldSize(8, "Atlas 800I A3");
eq(w.world_size, 16, "A3×8卡→world 16");
eq(w.dies_per_card, 2, "A3 dies=2");
w = D.resolveWorldSize(8, "a2");
eq(w.world_size, 8, "A2×8卡→world 8");
throwsMsg(() => D.resolveWorldSize(0, "a2"), "卡数≤0 抛错", "num_cards must be positive");

// ---------- chat 模板 token 增量 ----------
// DSV4 模板实测：thinking 开 83（1 BOS + 79 提示词 + 3 特殊 token）、
// 关 thinking 4、裸 prompt 0；未知模式按 0 处理。
eq(C.chatTemplateTokens("none"), 0, "模板 none → 0");
eq(C.chatTemplateTokens("chat-thinking"), 83, "模板 chat-thinking → 83");
eq(C.chatTemplateTokens("chat-no-thinking"), 4, "模板 chat-no-thinking → 4");
eq(C.chatTemplateTokens(""), 0, "模板空串 → 0");
eq(C.chatTemplateTokens(undefined), 0, "模板 undefined → 0");
eq(C.chatTemplateTokens("unknown-mode"), 0, "模板未知模式 → 0");
eq(C.CHAT_TEMPLATE_TOKENS["chat-thinking"], 83, "常量表 thinking=83");

console.log(`\nunit: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

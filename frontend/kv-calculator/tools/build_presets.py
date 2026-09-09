#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""build_presets.py — 从 kv-cache-analyse 源仓库(只读)生成静态工具的内置数据。

产物:
  js/presets.js            KVC.PRESETS:golden 11 case 的 preset(input 为 deploy-config.md
                           解析后的参数 + model_config.json 原样)
  js/engine/data.js        KVC.DATA:memory_defaults / model_params_b 内嵌 + contentHash
  test/kv-calculator/fixtures/profiles/<case>.json     build_model_profile 中间层对拍 fixture
  test/kv-calculator/fixtures/synthetic/<name>/        合成边界 case(input.json + expected.json)

用法:
  D:/anaconda3/python tools/build_presets.py [--src D:/work/auto_tune/kv-cache-analyse]
                                             [--only presets|data|fixtures|all]

源仓库只读:仅 import 其解析器/引擎并读文件,不写任何内容。
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
import sys
import tempfile
from dataclasses import asdict
from pathlib import Path

DEFAULT_SRC = "D:/work/auto_tune/kv-cache-analyse"
HERE = Path(__file__).resolve().parent
ROOT = HERE.parent  # frontend/kv-calculator(应用根)
# 对拍 fixtures 位于平台级 test/kv-calculator/fixtures(与测试脚本同目录)
FIXTURES_DIR = ROOT.parent.parent / "test" / "kv-calculator" / "fixtures"  # 平台根/test

GROUPS = [
    ("dsv4-", "DeepSeek-V4 结构"),
    ("glm-", "GLM DSA 结构"),
    ("qwen", "Qwen 混合 (legacy)"),
]

# 模型库:family 归属(clean name 前缀 → 家族)。前缀按长→短排列(Qwen3.8 先于 Qwen3)。
# 家族清单对齐 kvcache.ai(58 模型/13 家族),仅收录引擎口径可准确计算的架构。
MODEL_FAMILIES = [
    ("DeepSeek", "DeepSeek"),
    ("GLM", "GLM"),
    ("Kimi", "Kimi"),
    ("MiniMax", "MiniMax"),
    ("Qwen", "Qwen"),
    ("Llama", "Llama"),
    ("Cohere", "Cohere"),
]
# 家族显示顺序(新→旧)
_FAMILY_ORDER = ["DeepSeek", "GLM", "Kimi", "MiniMax", "Qwen", "Llama", "Cohere", "其他"]

# 工具级 mla override 扩展(源仓库没有的模型;引擎代码不变,Python 引擎配上同数据得同结果)。
# 仅当 override 值可从 config 结构严格推导时才加:
_TOOL_MLA_OVERRIDES = {
    # Kimi-K2/K2.5/K2.6: MLA latent (kv_lora 512 + qk_rope 64) × 61 层,与 DeepSeek-V3 的
    # MLA 维度和层数完全相同 → 沿用 V3 的实测校准值 2×61×576×2 = 140544
    "kimi-k2": 140544,
    "kimi-k2.5": 140544,
    "kimi-k2.6": 140544,
}

# 工具级参数量表扩展(仅当名字后缀正则会错抓或参数表缺失时才加):
_TOOL_PARAMS_B = {
    # 后缀正则会错抓 "a95b"→95(实际 2.4T)
    "qwen3.8-2.4t-a95b": 2400,
    # MiniMax M2 系列与 M2.5 架构/参数规模相同(230B),无参数表条目
    "minimax-m2": 230,
    "minimax-m2.1": 230,
    "minimax-m2.7": 230,
}

_QUANT_SUFFIX_RE = re.compile(
    r"-(?:w\d+a\d+c?\d*|bf16|bfloat16|fp16|fp8|fp8e4m3)(?:-mtp)?$", re.IGNORECASE)


def clean_model_name(name: str) -> str:
    """去掉量化/MTP 后缀:DeepSeek-V4-Flash-w8a8-mtp → DeepSeek-V4-Flash。"""
    s = _QUANT_SUFFIX_RE.sub("", str(name).strip())
    s = re.sub(r"-mtp$", "", s, flags=re.IGNORECASE)
    return s


def model_family(clean_name: str) -> str:
    for prefix, fam in MODEL_FAMILIES:
        if clean_name.startswith(prefix):
            return fam
    return "其他"


# 额外模型(config 来自 tools/model_configs/,官方 ModelScope 拉取;无 golden case,
# 参考默认为该模型典型部署配方)。compute_name 用于引擎查表(R1 与 V3 架构相同)。
def _model(config, name, family, quant, device="a2", npus=None, tp=8, mml=131072,
           il=16384, ol=1024, mns=64, util=0.9, note="", compute_name=None, block_size=None):
    serving = {"tp": tp, "max_model_len": mml, "max_num_seqs": mns,
               "max_num_batched_tokens": 8192, "gpu_memory_utilization": util,
               "num_speculative_tokens": 0}
    if block_size:
        serving["block_size"] = block_size
    return {
        "config": config,
        "name": name,
        "family": family,
        "compute_name": compute_name or name,
        "note": note,
        "quantization_default": quant,
        "defaults": {
            "device_type": device, "num_npus": npus or tp, "input_len": il, "output_len": ol,
            "serving": serving, "enable_prefix_caching": None,
        },
    }


_EXTRA_MODELS = [
    # ---- DeepSeek(5) ----
    _model("DeepSeek-V4-Pro.json", "DeepSeek-V4-Pro", "DeepSeek", "w4a8",
           device="a5", npus=16, tp=16, block_size=128,
           note="~1.5T · 61 层/384 专家 · head_dim 512;官方基线 block 128"),
    _model("DeepSeek-V3.2.json", "DeepSeek-V3.2", "DeepSeek", "w8a8", tp=16,
           note="671B MLA MoE + DSA indexer(index_topk 2048)"),
    _model("DeepSeek-V3.json", "DeepSeek-V3", "DeepSeek", "w8a8", tp=16,
           note="671B MLA MoE(无 indexer)"),
    _model("DeepSeek-R1.json", "DeepSeek-R1", "DeepSeek", "w8a8", tp=16,
           compute_name="DeepSeek-V3", note="与 V3 同架构(671B MLA MoE)"),
    # ---- GLM(3) ----
    _model("GLM-5.1.json", "GLM-5.1", "GLM", "w4a8", tp=8, mns=32, util=0.97,
           note="744B DSA;config 无 indexer_types → 按 all-full 保守计"),
    _model("GLM-5.json", "GLM-5", "GLM", "w4a8", tp=8, mns=32, util=0.97,
           note="744B DSA;config 无 indexer_types → 按 all-full 保守计"),
    # ---- Kimi(3) ----
    _model("Kimi-K2.json", "Kimi-K2", "Kimi", "w4a8", tp=16,
           note="~1T MLA MoE(384 专家);config 取自 K2-Thinking(同架构)"),
    _model("Kimi-K2.5.json", "Kimi-K2.5", "Kimi", "w4a8", tp=16,
           note="~1T MLA MoE;MLA 维度/层数与 K2 相同"),
    _model("Kimi-K2.6.json", "Kimi-K2.6", "Kimi", "w4a8", tp=16,
           note="~1T MLA MoE;MLA 维度/层数与 K2 相同"),
    # ---- MiniMax(4) ----
    _model("MiniMax-M2.7.json", "MiniMax-M2.7", "MiniMax", "w8a8", tp=8,
           note="230B GQA MoE(256 专家)"),
    _model("MiniMax-M2.5.json", "MiniMax-M2.5", "MiniMax", "w8a8", tp=8,
           note="230B GQA MoE(256 专家)"),
    _model("MiniMax-M2.1.json", "MiniMax-M2.1", "MiniMax", "w8a8", tp=8,
           note="230B GQA MoE(256 专家);架构与 M2.5 相同"),
    _model("MiniMax-M2.json", "MiniMax-M2", "MiniMax", "w8a8", tp=8,
           note="230B GQA MoE(256 专家)"),
    # ---- Qwen3.8(1) ----
    _model("Qwen3.8-2.4T-A95B.json", "Qwen3.8-2.4T-A95B", "Qwen", "w4a8",
           device="a5", npus=16, tp=16,
           note="2.4T 混合 GDN MoE(512 专家,A95B)"),
    # ---- Qwen3.6(2) ----
    _model("Qwen3.6-35B-A3B.json", "Qwen3.6-35B-A3B", "Qwen", "w8a8", tp=1, mns=32,
           note="35B 混合 GDN MoE(A3B)"),
    _model("Qwen3.6-27B.json", "Qwen3.6-27B", "Qwen", "w8a8", tp=2, mns=32,
           note="27B 混合 GDN dense"),
    # ---- Qwen3.5(6;另 2 个走 golden) ----
    _model("Qwen3.5-122B-A10B.json", "Qwen3.5-122B-A10B", "Qwen", "w8a8", tp=4, mns=32,
           note="122B 混合 GDN MoE(A10B)"),
    _model("Qwen3.5-35B-A3B.json", "Qwen3.5-35B-A3B", "Qwen", "w8a8", tp=2, mns=32,
           note="35B 混合 GDN MoE(A3B)"),
    _model("Qwen3.5-9B.json", "Qwen3.5-9B", "Qwen", "bf16", tp=1, mns=32,
           note="9B 混合 GDN dense"),
    _model("Qwen3.5-4B.json", "Qwen3.5-4B", "Qwen", "bf16", tp=1, mns=32,
           note="4B 混合 GDN dense"),
    _model("Qwen3.5-2B.json", "Qwen3.5-2B", "Qwen", "bf16", tp=1, mns=32, il=8192, ol=512,
           note="2B 混合 GDN dense"),
    _model("Qwen3.5-0.8B.json", "Qwen3.5-0.8B", "Qwen", "bf16", tp=1, mns=32, il=8192, ol=512,
           note="0.8B 混合 GDN dense"),
    # ---- Qwen3(8) ----
    _model("Qwen3-235B-A22B.json", "Qwen3-235B-A22B", "Qwen", "w8a8", tp=8, mml=32768,
           note="235B MoE(A22B,128 专家)"),
    _model("Qwen3-32B.json", "Qwen3-32B", "Qwen", "w8a8", tp=2, mml=32768, mns=32,
           note="dense GQA"),
    _model("Qwen3-30B-A3B.json", "Qwen3-30B-A3B", "Qwen", "w8a8", tp=1, mml=32768, mns=32,
           note="30B MoE(A3B,128 专家)"),
    _model("Qwen3-14B.json", "Qwen3-14B", "Qwen", "bf16", tp=1, mml=32768, mns=32, il=8192, ol=512,
           note="dense GQA"),
    _model("Qwen3-8B.json", "Qwen3-8B", "Qwen", "bf16", tp=1, mml=32768, mns=32, il=8192, ol=512,
           note="dense GQA"),
    _model("Qwen3-4B.json", "Qwen3-4B", "Qwen", "bf16", tp=1, mml=32768, mns=32, il=8192, ol=512,
           note="dense GQA"),
    _model("Qwen3-1.7B.json", "Qwen3-1.7B", "Qwen", "bf16", tp=1, mml=32768, mns=32, il=8192, ol=512,
           note="dense GQA"),
    _model("Qwen3-0.6B.json", "Qwen3-0.6B", "Qwen", "bf16", tp=1, mml=32768, mns=32, il=8192, ol=512,
           note="dense GQA"),
    # ---- Qwen2.5(5) ----
    _model("Qwen2.5-72B.json", "Qwen2.5-72B", "Qwen", "w8a8", tp=2, mml=32768, mns=32,
           note="dense GQA"),
    _model("Qwen2.5-Coder-32B.json", "Qwen2.5-Coder-32B", "Qwen", "w8a8", tp=2, mml=32768, mns=32,
           note="dense GQA · 代码模型"),
    _model("Qwen2.5-32B.json", "Qwen2.5-32B", "Qwen", "w8a8", tp=2, mml=32768, mns=32,
           note="dense GQA"),
    _model("Qwen2.5-14B.json", "Qwen2.5-14B", "Qwen", "bf16", tp=1, mml=32768, mns=32, il=8192, ol=512,
           note="dense GQA"),
    _model("Qwen2.5-7B.json", "Qwen2.5-7B", "Qwen", "bf16", tp=1, mml=32768, mns=32, il=8192, ol=512,
           note="dense GQA"),
    # ---- Llama(3) ----
    _model("Llama-3.3-70B.json", "Llama-3.3-70B", "Llama", "w8a8", tp=2, mns=32,
           note="dense GQA"),
    _model("Llama-3.1-70B.json", "Llama-3.1-70B", "Llama", "w8a8", tp=2, mns=32,
           note="dense GQA"),
    _model("Llama-3.1-8B.json", "Llama-3.1-8B", "Llama", "bf16", tp=1, mns=32, il=8192, ol=512,
           note="dense GQA"),
    # ---- Cohere(1) ----
    _model("Command-R-V01.json", "Command-R-V01", "Cohere", "w8a8", tp=1, mns=32,
           note="35B MHA(v01-2024)"),
]


# ---------------------------------------------------------------- helpers
def _read(path: Path) -> bytes:
    return path.read_bytes()


def content_hash(src: Path, cases: list[str]) -> str:
    """sha256 over sorted(golden inputs + references) — 供对拍 staleness 检查。"""
    h = hashlib.sha256()
    for case in cases:
        h.update(_read(src / "tests/golden/inputs" / case / "deploy-config.md"))
        h.update(_read(src / "tests/golden/inputs" / case / "model_config.json"))
    h.update(_read(src / "references/memory_defaults.json"))
    h.update(_read(src / "references/model_params_b.json"))
    return h.hexdigest()


def source_commit(src: Path) -> str:
    try:
        out = subprocess.run(
            ["git", "-C", str(src), "rev-parse", "--short", "HEAD"],
            capture_output=True, text=True, timeout=10,
        )
        if out.returncode == 0:
            return out.stdout.strip()
    except (OSError, subprocess.TimeoutExpired):
        pass
    return "unknown"


def resolve_flags(md_text: str) -> tuple[bool, bool, bool | None]:
    """复刻 kvcap/evaluate.py evaluate_from_config 的 flag 检测(CLI 全缺省时):
    sfa/li c8 正则 + prefix caching 三态。"""
    sfa = bool(re.search(r'"enable_sparse_sfa_c8"\s*:\s*true', md_text))
    li = bool(re.search(r'"enable_sparse_li_c8"\s*:\s*true', md_text))
    prefix = None
    if re.search(r"--no-enable-prefix-caching", md_text):
        prefix = False
    elif re.search(r"--enable-prefix-caching", md_text):
        prefix = True
    return sfa, li, prefix


def group_of(case_id: str) -> str:
    for prefix, name in GROUPS:
        if case_id.startswith(prefix):
            return name
    return "其他"


def make_label(case_id: str, cfg: dict, serving: dict) -> str:
    model = str(cfg.get("model") or case_id)
    quant = str(cfg.get("quantization") or "")
    dev = str(cfg.get("device_type") or "").upper()
    npus = cfg.get("num_npus")
    il, ol = cfg.get("input_len"), cfg.get("output_len")
    parts = [model]
    if quant:
        parts.append(quant)
    if dev and npus:
        parts.append(f"{dev}×{npus}")
    if isinstance(il, int) and isinstance(ol, int):
        io = f"{il // 1024}k/{ol // 1024}k" if il % 1024 == 0 and ol % 1024 == 0 else f"{il}/{ol}"
        parts.append(io)
    spec = serving.get("num_speculative_tokens") or 0
    if spec:
        parts.append(f"MTP{spec}")
    dp, tp = serving.get("dp"), serving.get("tp")
    if isinstance(dp, int) and dp > 1:
        parts.append(f"DP{dp}TP{tp}")
    if "pd-prefill" in case_id:
        parts.append("PD-prefill")
    elif "pd-decode" in case_id:
        parts.append("PD-decode")
    if "blk128" in case_id:
        parts.append("blk128")
    return " · ".join(parts)


def build_preset(case_dir: Path, parse_md) -> dict:
    """从 (deploy-config.md, model_config.json) 目录组装 preset.input(引擎直消费)。"""
    cfg = parse_md(str(case_dir / "deploy-config.md"))
    serving_raw = cfg.get("serving") or {}
    md_text = (case_dir / "deploy-config.md").read_text(encoding="utf-8")
    sfa, li, prefix = resolve_flags(md_text)
    model_config = json.loads((case_dir / "model_config.json").read_text(encoding="utf-8"))
    serving = {}
    for k in ("tp", "dp", "max_model_len", "max_num_seqs", "max_num_batched_tokens",
              "block_size", "pipeline_parallel_size", "pp_layer_partition", "async_scheduling"):
        if k in serving_raw:
            serving[k] = serving_raw[k]
    if "gpu_memory_utilization" in serving_raw:
        serving["gpu_memory_utilization"] = serving_raw["gpu_memory_utilization"]
    serving["num_speculative_tokens"] = serving_raw.get("num_speculative_tokens", 0)
    return {
        "id": case_dir.name,
        "group": group_of(case_dir.name),
        "label": make_label(case_dir.name, cfg, serving_raw),
        "input": {
            "model": cfg.get("model"),
            "quantization": cfg.get("quantization"),
            "device_type": cfg.get("device_type"),
            "num_npus": cfg.get("num_npus"),
            "input_len": cfg.get("input_len"),
            "output_len": cfg.get("output_len"),
            "serving": serving,
            "enable_sparse_sfa_c8": sfa,
            "enable_sparse_li_c8": li,
            "enable_prefix_caching": prefix,
            "model_config": model_config,
        },
    }


def build_model_library(case_dirs: list, parse_md) -> dict:
    """从 golden case 去重出模型库:family → 干净模型名 + config + 参考部署默认。"""
    import hashlib as _hl
    seen: dict[str, dict] = {}
    for case_dir in case_dirs:
        cfg = parse_md(str(case_dir / "deploy-config.md"))
        model = str(cfg.get("model") or "")
        cfg_bytes = (case_dir / "model_config.json").read_bytes()
        key = _hl.md5(cfg_bytes).hexdigest()
        if key in seen:
            continue
        serving_raw = cfg.get("serving") or {}
        serving = {}
        for k in ("tp", "max_model_len", "max_num_seqs", "max_num_batched_tokens",
                  "block_size", "pipeline_parallel_size", "pp_layer_partition", "async_scheduling"):
            if k in serving_raw:
                serving[k] = serving_raw[k]
        if "gpu_memory_utilization" in serving_raw:
            serving["gpu_memory_utilization"] = serving_raw["gpu_memory_utilization"]
        serving["num_speculative_tokens"] = serving_raw.get("num_speculative_tokens", 0)
        # c8 开关(DSA indexer K 量化)与 prefix caching 状态属于参考部署配方,必须随默认值走
        md_text = (case_dir / "deploy-config.md").read_text(encoding="utf-8")
        sfa, li, prefix = resolve_flags(md_text)
        clean = clean_model_name(model)
        seen[key] = {
            "name": clean,
            "family": model_family(clean),
            "compute_name": clean,
            "note": "",
            "quantization_default": str(cfg.get("quantization") or "bf16").replace("w8a8c8", "w8a8").replace("w4a8c8", "w4a8"),
            "defaults": {
                "device_type": cfg.get("device_type"),
                "num_npus": cfg.get("num_npus"),
                "input_len": cfg.get("input_len"),
                "output_len": cfg.get("output_len"),
                "serving": serving,
                "enable_prefix_caching": prefix,
                "enable_sparse_sfa_c8": sfa,
                "enable_sparse_li_c8": li,
            },
            "model_config": json.loads(cfg_bytes.decode("utf-8")),
        }
    # 额外模型(官方 config,无 golden case)
    for spec in _EXTRA_MODELS:
        cfg_path = HERE / "model_configs" / spec["config"]
        seen["extra:" + spec["name"]] = {
            "name": spec["name"],
            "family": spec["family"],
            "compute_name": spec["compute_name"],
            "note": spec.get("note", ""),
            "quantization_default": spec["quantization_default"],
            "defaults": spec["defaults"],
            "model_config": json.loads(cfg_path.read_text(encoding="utf-8")),
        }
    # family 分组 + 家族内排序(新→旧)
    _ORDER = {
        "DeepSeek": ["DeepSeek-V4-Pro", "DeepSeek-V4-Flash", "DeepSeek-V3.2", "DeepSeek-V3", "DeepSeek-R1"],
        "GLM": ["GLM-5.2", "GLM-5.1", "GLM-5"],
        "Kimi": ["Kimi-K2.6", "Kimi-K2.5", "Kimi-K2"],
        "MiniMax": ["MiniMax-M2.7", "MiniMax-M2.5", "MiniMax-M2.1", "MiniMax-M2"],
        "Qwen": [
            # Qwen3.8
            "Qwen3.8-2.4T-A95B",
            # Qwen3.6
            "Qwen3.6-35B-A3B", "Qwen3.6-27B",
            # Qwen3.5
            "Qwen3.5-397B-A17B", "Qwen3.5-122B-A10B", "Qwen3.5-35B-A3B", "Qwen3.5-27B",
            "Qwen3.5-9B", "Qwen3.5-4B", "Qwen3.5-2B", "Qwen3.5-0.8B",
            # Qwen3
            "Qwen3-235B-A22B", "Qwen3-32B", "Qwen3-30B-A3B", "Qwen3-14B",
            "Qwen3-8B", "Qwen3-4B", "Qwen3-1.7B", "Qwen3-0.6B",
            # Qwen2.5
            "Qwen2.5-72B", "Qwen2.5-Coder-32B", "Qwen2.5-32B", "Qwen2.5-14B", "Qwen2.5-7B",
        ],
        "Llama": ["Llama-3.3-70B", "Llama-3.1-70B", "Llama-3.1-8B"],
        "Cohere": ["Command-R-V01"],
    }
    # 家族分组
    families: dict[str, list] = {}
    for entry in seen.values():
        families.setdefault(entry["family"], []).append(entry)
    fam_list = []
    for name in _FAMILY_ORDER:
        if name in families:
            models = families.pop(name)
            order = _ORDER.get(name, [])
            models.sort(key=lambda m: order.index(m["name"]) if m["name"] in order else len(order))
            fam_list.append({"name": name, "models": models})
    for fam, entries in families.items():
        fam_list.append({"name": fam, "models": entries})
    return {"families": fam_list}


# ---------------------------------------------------------------- synthetic
def make_md(model, quant, device, npus, ilen, olen, tp=None, dp=None,
            spec_tokens=None, block_size=None, mnbt=None, mml=None, mns=None,
            util=None, additional=None, prefix_caching=None, extra="") -> str:
    """合成 deploy-config.md(供真实解析器消费)。"""
    flags = []
    if tp is not None:
        flags.append(f"--tensor-parallel-size {tp}")
    if dp is not None:
        flags.append(f"--data-parallel-size {dp}")
    if mml is not None:
        flags.append(f"--max-model-len {mml}")
    if mns is not None:
        flags.append(f"--max-num-seqs {mns}")
    if mnbt is not None:
        flags.append(f"--max-num-batched-tokens {mnbt}")
    if util is not None:
        flags.append(f"--gpu-memory-utilization {util}")
    if block_size is not None:
        flags.append(f"--block-size {block_size}")
    if prefix_caching is True:
        flags.append("--enable-prefix-caching")
    elif prefix_caching is False:
        flags.append("--no-enable-prefix-caching")
    if spec_tokens:
        spec = json.dumps({"num_speculative_tokens": spec_tokens, "method": "mtp"},
                          ensure_ascii=False)
        flags.append(f"--speculative-config '{spec}'")
    if additional is not None:
        flags.append(f"--additional-config '{json.dumps(additional, ensure_ascii=False)}'")
    flags.append(extra)
    body = " \\\n    ".join(f for f in flags if f)
    return f"""# 合成 case

## 基本参数

- 模型名称: {model}
- 量化格式: {quant}
- 设备类型: {device}
- NPU卡数: {npus}
- 输入长度: {ilen}
- 输出长度: {olen}
- 部署策略: 合成

## 服务化配置

```bash
vllm serve /models/{model} \\
    {body}
```
"""


def strip_keys(cfg: dict, keys: list[str]) -> dict:
    return {k: v for k, v in cfg.items() if k not in keys}


def synthetic_specs(src: Path) -> list[dict]:
    """7 个合成 case:定义 (name, md 文本, model_config dict)。"""
    qwen_cfg = json.loads(
        (src / "tests/golden/inputs/qwen3.5-27b-w8a8-mtp-a2-2card-16k1k/model_config.json")
        .read_text(encoding="utf-8"))
    dsv4_cfg = json.loads(
        (src / "tests/golden/inputs/dsv4-flash-w8a8-mtp-a2-16k1k/model_config.json")
        .read_text(encoding="utf-8"))
    glm_cfg = json.loads(
        (src / "tests/golden/inputs/glm-5.2-w4a8c8-a2-16k1k/model_config.json")
        .read_text(encoding="utf-8"))

    qwen_hybrid_nodims = strip_keys(
        qwen_cfg, ["linear_num_key_heads", "linear_num_value_heads",
                   "linear_key_head_dim", "linear_value_head_dim",
                   "linear_conv_kernel_dim"])
    minimal_cfg = {"architectures": ["LlamaForCausalLM"],
                   "num_hidden_layers": 30, "hidden_size": 5120}
    v32_cfg = {
        "architectures": ["DeepseekV32ForCausalLM"],
        "num_hidden_layers": 61, "hidden_size": 7168,
        "num_attention_heads": 128, "num_key_value_heads": 128,
        "kv_lora_rank": 512, "q_lora_rank": 1536,
        "qk_rope_head_dim": 64, "qk_nope_head_dim": 128, "v_head_dim": 128,
        "index_topk": 2048, "index_n_heads": 32, "index_head_dim": 128,
        "indexer_types": ["full"] * 31 + ["shared"] * 30,
        "n_routed_experts": 256, "n_shared_experts": 1,
        "moe_intermediate_size": 2048, "vocab_size": 129280,
        "mtp_num_hidden_layers": 1, "num_nextn_predict_layers": 1,
        "max_position_embeddings": 163840,
    }
    return [
        {   # ① A3 全名 16 卡(world 32, TP8→DP4, Qwen MoE→EP32)
            "name": "a3-atlas16-qwen27b-tp8",
            "md": make_md("Qwen3.5-27B-w8a8-mtp", "w8a8", "Atlas 800I A3", 16,
                          16384, 1024, tp=8, spec_tokens=3, mml=131072,
                          mnbt=16384, mns=64, util=0.9),
            "model_config": qwen_cfg,
        },
        {   # ② A5 950PR + DSV4 blk64 spec=0(A5 块表 + mtp=0 路径)
            "name": "a5-950pr-dsv4-blk64-spec0",
            "md": make_md("DeepSeek-V4-Flash-w8a8-mtp", "w8a8", "950PR", 8,
                          16384, 1024, tp=8, block_size=64, mml=131072,
                          mnbt=16384, mns=128, util=0.9),
            "model_config": dsv4_cfg,
        },
        {   # ③ a5-dt 96GiB 常规计算
            "name": "a5-dt-dsv4-96g",
            "md": make_md("DeepSeek-V4-Flash-w8a8-mtp", "w8a8", "a5-dt", 8,
                          8192, 1024, tp=8, mml=65536, mnbt=8192, mns=64, util=0.9),
            "model_config": dsv4_cfg,
        },
        {   # ④ GLM-5.2 + li_c8 on A5 → 预期 ValueError(比对错误文案)
            "name": "a5-glm-li-c8-error",
            "md": make_md("GLM-5.2-w4a8c8", "w4a8c8", "a5", 8,
                          16384, 1024, tp=8, mml=131072, mnbt=16384, mns=32,
                          util=0.9, additional={"enable_sparse_li_c8": True}),
            "model_config": glm_cfg,
            "expect_error": True,
        },
        {   # ⑤ Qwen 混合缺 linear_* 维度 → hybrid 回退(block 128 + 1.023 因子)
            "name": "qwen27b-hybrid-nodims",
            "md": make_md("Qwen3.5-27B-w8a8-mtp", "w8a8", "a2", 2,
                          16384, 1024, tp=2, spec_tokens=3, mml=133000,
                          mnbt=16384, mns=32, util=0.9),
            "model_config": qwen_hybrid_nodims,
        },
        {   # ⑥ 极简 config + name_suffix 参数 → marketed_only + fallback bpt
            "name": "minimal-9b-marketed-fallback",
            "md": make_md("Test-9B", "bf16", "a2", 1,
                          4096, 512, mml=8192, mns=16, util=0.9),
            "model_config": minimal_cfg,
        },
        {   # ⑦ DeepSeek-V3.2(mla_override 命中 + DSA 结构分支)
            "name": "dsv32-mla-override",
            "md": make_md("DeepSeek-V3.2", "w8a8", "a2", 8,
                          16384, 1024, tp=8, mml=163840, mnbt=16384, mns=64,
                          util=0.9, spec_tokens=3),
            "model_config": v32_cfg,
        },
    ]


def run_synthetic(spec: dict, tmp_root: Path, parse_md, evaluate_from_config) -> dict:
    """落地合成 case 文件 → 走真实 evaluate_from_config → (input, expected|error)。"""
    d = tmp_root / spec["name"]
    d.mkdir(parents=True, exist_ok=True)
    (d / "deploy-config.md").write_text(spec["md"], encoding="utf-8")
    (d / "model_config.json").write_text(
        json.dumps(spec["model_config"], ensure_ascii=False), encoding="utf-8")
    preset = build_preset(d, parse_md)
    try:
        result = evaluate_from_config(d / "model_config.json", d / "deploy-config.md")
        expected = result
        preset["expect_error"] = False
    except ValueError as e:
        expected = {"error": str(e)}
        preset["expect_error"] = True
    return {"name": spec["name"], "input": preset["input"],
            "expect_error": preset["expect_error"], "expected": expected}


# ---------------------------------------------------------------- writers
def write_js(path: Path, header: str, assign: str, payload: dict) -> None:
    body = json.dumps(payload, ensure_ascii=False, indent=1)
    path.write_text(f"/* {header} — 由 tools/build_presets.py 生成,勿手改 */\n"
                    f";(function (global) {{ \"use strict\";\n"
                    f"  const KVC = (global.KVC = global.KVC || {{}});\n"
                    f"  {assign} = {body};\n"
                    f"}})(globalThis);\n", encoding="utf-8", newline="\n")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--src", default=DEFAULT_SRC)
    ap.add_argument("--only", choices=["presets", "data", "fixtures", "all"], default="all")
    args = ap.parse_args()
    src = Path(args.src).resolve()
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")

    sys.path.insert(0, str(src / "scripts"))
    from deploy_config import parse_deploy_config_md          # noqa: E402
    from model_profile import build_model_profile             # noqa: E402
    from kvcap.evaluate import evaluate_from_config           # noqa: E402

    case_dirs = sorted((src / "tests/golden/inputs").iterdir())
    cases = [p.name for p in case_dirs if p.is_dir()]
    chash = content_hash(src, cases)
    commit = source_commit(src)
    version = "1"

    # ---- data.js
    if args.only in ("data", "all"):
        memory_defaults = json.loads((src / "references/memory_defaults.json").read_text(encoding="utf-8"))
        params_raw = json.loads((src / "references/model_params_b.json").read_text(encoding="utf-8"))
        params_table = {str(k).lower(): float(v) for k, v in params_raw.get("models", {}).items()}
        for k, v in _TOOL_PARAMS_B.items():
            if k not in params_table:
                params_table[k] = float(v)
        for table_name, table in (("mla_kv_bytes_per_token_overrides", memory_defaults.get("mla_kv_bytes_per_token_overrides", {})),
                                   ("peak_activation_by_family", memory_defaults.get("peak_activation_by_family", {})),
                                   ("non_torch_gb_by_device", memory_defaults.get("non_torch_gb_by_device", {})),
                                   ("v4_replicated_modules_gb_by_device", memory_defaults.get("v4_replicated_modules_gb_by_device", {})),
                                   ("paramsTable", params_table)):  # noqa: E128
            bad = [k for k in table if str(k).isdigit()]
            if bad:
                raise SystemExit(f"顺序敏感表 {table_name} 含整数字形键 {bad},JS 会重排,需先改源表")
        data = {"version": version, "sourceRepo": str(src), "sourceCommit": commit,
                "contentHash": chash, "memoryDefaults": memory_defaults,
                "paramsTable": params_table}
        # 工具级 mla override 扩展(仅新增键,追加在源表之后,不影响源模型匹配顺序)
        if _TOOL_MLA_OVERRIDES:
            merged_ov = dict(memory_defaults.get("mla_kv_bytes_per_token_overrides") or {})
            for k, v in _TOOL_MLA_OVERRIDES.items():
                if k not in merged_ov:
                    merged_ov[k] = v
            memory_defaults["mla_kv_bytes_per_token_overrides"] = merged_ov
            data["toolOverrides"] = dict(_TOOL_MLA_OVERRIDES)
            print(f"data.js: 工具级 override 扩展 {list(_TOOL_MLA_OVERRIDES)}(结构推导,见 build_presets.py 注释)")
        write_js(ROOT / "js/engine/data.js", "data.js",
                 "KVC.DATA", data)
        print(f"data.js: {len(params_table)} params, commit={commit}, hash={chash[:12]}…")

    # ---- presets.js + profiles fixtures
    if args.only in ("presets", "fixtures", "all"):
        presets = {"version": version, "sourceRepo": str(src), "sourceCommit": commit,
                   "contentHash": chash, "cases": []}
        profiles_dir = FIXTURES_DIR / "profiles"
        profiles_dir.mkdir(parents=True, exist_ok=True)
        print(f"\n{'case':52s} {'branch':10s} tp spec prefix")
        for case_dir in case_dirs:
            if not case_dir.is_dir():
                continue
            preset = build_preset(case_dir, parse_deploy_config_md)
            presets["cases"].append(preset)
            inp = preset["input"]
            runtime_spec = int(inp["serving"].get("num_speculative_tokens") or 0)
            profile_obj = build_model_profile(inp["model"], inp["quantization"],
                                              case_dir / "model_config.json", runtime_spec)
            branch = ("v4" if (profile_obj.compress_ratios)
                      else "dsa" if profile_obj.index_topk else "legacy")
            (profiles_dir / f"{case_dir.name}.json").write_text(
                json.dumps({"input": {"model": inp["model"],
                                      "quantization": inp["quantization"],
                                      "model_config": inp["model_config"],
                                      "runtime_spec_tokens": runtime_spec},
                            "expected": asdict(profile_obj)},
                           ensure_ascii=False, indent=1), encoding="utf-8", newline="\n")
            print(f"{case_dir.name:52s} {branch:10s} {str(inp['serving'].get('tp')):>2s} "
                  f"{str(runtime_spec):>4s} {str(inp['enable_prefix_caching']):>6s}")
        if args.only in ("presets", "all"):
            write_js(ROOT / "js/presets.js", "presets.js", "KVC.PRESETS", presets)
            print(f"\npresets.js: {len(presets['cases'])} cases")
            models = build_model_library(case_dirs, parse_deploy_config_md)
            models_payload = {"version": version, "sourceRepo": str(src),
                              "sourceCommit": commit, "contentHash": chash, **models}
            write_js(ROOT / "js/models.js", "models.js", "KVC.MODELS", models_payload)
            n_models = sum(len(f["models"]) for f in models["families"])
            print(f"models.js: {n_models} models / {len(models['families'])} families")
            for f in models["families"]:
                print("  " + f["name"] + ": " + ", ".join(m["name"] for m in f["models"]))

    # ---- synthetic fixtures
    if args.only in ("fixtures", "all"):
        synth_dir = FIXTURES_DIR / "synthetic"
        if synth_dir.exists():
            for p in synth_dir.iterdir():
                if p.is_dir():
                    for f in p.iterdir():
                        f.unlink()
                    p.rmdir()
        synth_dir.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory() as td:
            tmp_root = Path(td)
            for spec in synthetic_specs(src):
                rec = run_synthetic(spec, tmp_root, parse_deploy_config_md, evaluate_from_config)
                d = synth_dir / rec["name"]
                d.mkdir(parents=True, exist_ok=True)
                (d / "input.json").write_text(
                    json.dumps(rec["input"], ensure_ascii=False, indent=1),
                    encoding="utf-8", newline="\n")
                (d / "expected.json").write_text(
                    json.dumps(rec["expected"], ensure_ascii=False, indent=1),
                    encoding="utf-8", newline="\n")
                status = "ERROR(预期)" if rec["expect_error"] else "ok"
                print(f"synthetic {rec['name']:32s} {status}")
    print("\nbuild 完成。")


if __name__ == "__main__":
    main()

"""网页与本机 MCP 之间的同源联动中继。

这里只保存配对会话、当前选择摘要和定位命令，不读取业务数据文件。
浏览器通过轮询上报选择并领取命令，MCP 通过同一组 HTTP 接口读写联动状态。
"""
from __future__ import annotations

import json
import math
import os
import re
import secrets
import threading
import time
from typing import Any, Dict, Optional, Tuple

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse


PREFIX = "/api/v1/web-link"
MAX_BODY_BYTES = 32 * 1024
MAX_SESSIONS = 128
MAX_PENDING_COMMANDS = 8
DEFAULT_BROWSER_TIMEOUT_S = 15.0
DEFAULT_COMMAND_TIMEOUT_S = 30.0
DEFAULT_SESSION_IDLE_S = 12 * 60 * 60
DEFAULT_PAIR_TTL_S = 600.0
PAIR_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
GROUP_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
CODE_RE = re.compile(r"^[a-z0-9_]{1,64}$")
NO_STORE = {"Cache-Control": "no-store"}
PAGE_TITLES = {
    "home": "工作台",
    "workload-analysis": "AI负载分析",
    "kv-calculator": "显存计算",
    "vllm-scheduler": "调度仿真",
    "host-analysis": "Host分析",
    "vllm-model-visualize": "模型结构分析",
    "community-daily": "社区日报",
    "guide": "使用说明和案例",
}
ACTION_KINDS = {
    "navigate",
    "group_switch",
    "selection",
    "scheduler_params",
    "scheduler_result",
    "memory_params",
    "memory_result",
    "host_file",
    "host_thread",
}
MAX_RECENT_ACTIONS = 8
MAX_ACTION_CHANGES = 5
PARAM_ACTION_FIELDS = {
    "scheduler_params": {
        "mnbt", "mns", "mml", "kv_tokens", "block_size", "chunked", "long_th",
        "max_pp", "policy", "srf_th", "long_max_wait_ms", "prefix_cache", "prefix_hit",
        "mode", "rate", "client_c", "req_num", "pd_mode",
        "p_parallel.dp", "p_parallel.pp", "p_parallel.tp", "p_parallel.ep",
        "d_parallel.dp", "d_parallel.pp", "d_parallel.tp", "d_parallel.ep",
    },
    "memory_params": {
        "model", "quantization", "device_type", "num_npus", "tp", "input_len", "output_len",
    },
}
_INVALID_PARAM_VALUE = object()


def _error(code: str, message: str, status: int = 400, details: Optional[Dict[str, Any]] = None) -> JSONResponse:
    error: Dict[str, Any] = {"code": code, "message": message}
    if details is not None:
        error["details"] = details
    return JSONResponse({"ok": False, "error": error}, status_code=status, headers=NO_STORE)


def _ok(payload: Dict[str, Any], status: int = 200) -> JSONResponse:
    body = {"ok": True}
    body.update(payload)
    return JSONResponse(body, status_code=status, headers=NO_STORE)


def _clean_str(value: Any, max_len: int) -> Optional[str]:
    if not isinstance(value, str):
        return None
    text = value.strip()
    if not text:
        return None
    text = "".join(ch for ch in text if ord(ch) >= 32 and ord(ch) != 127)
    return text[:max_len] or None


def _clean_int(value: Any, minimum: int = 0, maximum: int = 1_000_000_000) -> Optional[int]:
    if isinstance(value, bool) or not isinstance(value, int):
        return None
    if value < minimum or value > maximum:
        return None
    return value


def _clean_version(value: Any, minimum: int = 1) -> Optional[int]:
    if isinstance(value, bool) or not isinstance(value, int):
        return None
    if value < minimum or value > 2_147_483_647:
        return None
    return value


def _clean_rank(value: Any) -> Optional[Dict[str, int]]:
    if not isinstance(value, dict):
        return None
    cleaned: Dict[str, int] = {}
    for field in ("dp", "pp", "tp", "dcp", "ep", "rn"):
        number = _clean_int(value.get(field))
        if number is not None:
            cleaned[field] = number
    return cleaned or None


def _clean_selection(value: Any) -> Optional[Dict[str, Any]]:
    if not isinstance(value, dict):
        return None
    cleaned: Dict[str, Any] = {}
    kind = _clean_str(value.get("kind"), 24)
    if kind:
        cleaned["kind"] = kind
    for field in ("passIdx", "chunkK", "w0", "w1", "t0", "t1", "layerJ", "spec", "specStep", "st"):
        number = _clean_int(value.get(field))
        if number is not None:
            cleaned[field] = number
    phase = _clean_str(value.get("phase"), 24)
    if phase:
        cleaned["phase"] = phase
    op = _clean_str(value.get("op"), 160)
    if op:
        cleaned["op"] = op
    return cleaned or None


def _clean_card(value: Any) -> Optional[Dict[str, Any]]:
    if not isinstance(value, dict):
        return None
    cleaned: Dict[str, Any] = {}
    index = _clean_int(value.get("index"))
    if index is not None:
        cleaned["index"] = index
    key = _clean_str(value.get("key"), 128)
    if key:
        cleaned["key"] = key
    rank = _clean_rank(value.get("rank"))
    if rank is not None:
        cleaned["rank"] = rank
    label = _clean_str(value.get("label"), 120)
    if label:
        cleaned["label"] = label
    return cleaned or None


MCP_STATUSES = {
    "ready",
    "needs_root",
    "needs_auth",
    "needs_source",
    "registering",
    "failed",
    "unsupported",
}


def _clean_mcp(value: Any) -> Optional[Dict[str, Any]]:
    if not isinstance(value, dict):
        return None
    cleaned: Dict[str, Any] = {}
    status = _clean_str(value.get("status"), 24)
    if status in MCP_STATUSES:
        cleaned["status"] = status
    if isinstance(value.get("registered"), bool):
        cleaned["registered"] = value["registered"]
    for field, limit in (("local_group", 64), ("root_id", 128), ("root_name", 200), ("error", 200)):
        text = _clean_str(value.get(field), limit)
        if text:
            cleaned[field] = text
    if "local_group" in cleaned and not GROUP_RE.match(cleaned["local_group"]):
        cleaned.pop("local_group")
    return cleaned or None


def _clean_bool(value: Any) -> Optional[bool]:
    return value if isinstance(value, bool) else None


def _clean_number(value: Any) -> Optional[float]:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if not math.isfinite(value) or abs(value) > 1e15:
        return None
    return value


def _clean_param_value(value: Any) -> Any:
    if value is None:
        return None
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        if not math.isfinite(value) or abs(value) > 1e15:
            return _INVALID_PARAM_VALUE
        return value
    if isinstance(value, str):
        text = _clean_str(value, 80)
        return text if text is not None else _INVALID_PARAM_VALUE
    return _INVALID_PARAM_VALUE


def _clean_param_change(kind: str, value: Any) -> Optional[Dict[str, Any]]:
    if not isinstance(value, dict):
        return None
    key = value.get("key")
    if not isinstance(key, str) or key not in PARAM_ACTION_FIELDS.get(kind, set()):
        return None
    if "before" not in value or "after" not in value:
        return None
    before = _clean_param_value(value["before"])
    after = _clean_param_value(value["after"])
    if before is _INVALID_PARAM_VALUE or after is _INVALID_PARAM_VALUE:
        return None
    return {"key": key, "before": before, "after": after}


def _clean_param_changes(kind: str, value: Any) -> Optional[List[Dict[str, Any]]]:
    if kind not in PARAM_ACTION_FIELDS or not isinstance(value, list):
        return None
    cleaned = []
    for item in value[:MAX_ACTION_CHANGES]:
        change = _clean_param_change(kind, item)
        if change is not None:
            cleaned.append(change)
    return cleaned or None


def _clean_filename(value: Any) -> Optional[str]:
    text = _clean_str(value, 260)
    if not text:
        return None
    name = text.replace("\\", "/").split("/")[-1].strip()
    if not name or name in (".", ".."):
        return None
    return name[:200]


def _clean_spec(value: Any, spec: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    if not isinstance(value, dict):
        return None
    cleaned: Dict[str, Any] = {}
    for field, cleaner in spec.items():
        raw = value.get(field)
        if raw is None:
            continue
        out = cleaner(raw)
        if out is not None:
            cleaned[field] = out
    return cleaned or None


def _clean_number_spec(value: Any, fields: Tuple[str, ...]) -> Optional[Dict[str, Any]]:
    if not isinstance(value, dict):
        return None
    cleaned: Dict[str, Any] = {}
    for field in fields:
        number = _clean_number(value.get(field))
        if number is not None:
            cleaned[field] = number
    return cleaned or None


def _clean_workload_state(value: Any) -> Optional[Dict[str, Any]]:
    return _clean_spec(value, {
        "ready": _clean_bool,
        "group_id": lambda raw: _clean_str(raw, 128),
        "group_name": lambda raw: _clean_str(raw, 200),
        "dataset_id": lambda raw: _clean_str(raw, 128),
        "dataset_label": lambda raw: _clean_str(raw, 200),
        "form": lambda raw: _clean_str(raw, 32),
        "model": lambda raw: _clean_str(raw, 120),
        "selection": _clean_selection,
        "card": _clean_card,
        "selection_label": lambda raw: _clean_str(raw, 200),
        "layer_count": lambda raw: _clean_int(raw, 0, 10_000_000),
        "rank_count": lambda raw: _clean_int(raw, 0, 10_000_000),
    })


def _clean_memory_assumptions(value: Any) -> Optional[Dict[str, Any]]:
    return _clean_spec(value, {
        "model": lambda raw: _clean_str(raw, 120),
        "quantization": lambda raw: _clean_str(raw, 32),
        "device_type": lambda raw: _clean_str(raw, 32),
        "num_npus": lambda raw: _clean_int(raw, 0, 100_000),
        "tp": lambda raw: _clean_int(raw, 0, 100_000),
        "input_len": lambda raw: _clean_int(raw, 0, 100_000_000),
        "input_len_effective": lambda raw: _clean_int(raw, 0, 100_000_000),
        "chat_template": lambda raw: _clean_str(raw, 32),
        "chat_template_calibrated": _clean_bool,
        "output_len": lambda raw: _clean_int(raw, 0, 100_000_000),
        "max_model_len": lambda raw: _clean_int(raw, 0, 100_000_000),
        "gpu_memory_utilization": _clean_number,
    })


def _clean_memory_combo(value: Any) -> Optional[Dict[str, Any]]:
    return _clean_spec(value, {
        "dp": lambda raw: _clean_int(raw, 0, 100_000),
        "tp": lambda raw: _clean_int(raw, 0, 100_000),
        "ep": lambda raw: _clean_int(raw, 0, 100_000),
        "label": lambda raw: _clean_str(raw, 120),
    })


def _clean_memory_gib(value: Any) -> Optional[Dict[str, Any]]:
    return _clean_number_spec(value, (
        "npu_hbm", "os_reserved", "free_hbm", "vllm_budget", "weight_per_rank",
        "peak_activation", "non_torch", "npu_graph", "budget_per_rank", "available_kv",
    ))


def _clean_memory_pool(value: Any) -> Optional[Dict[str, Any]]:
    return _clean_spec(value, {
        "tokens": lambda raw: _clean_int(raw, 0, 100_000_000_000),
        "num_blocks": lambda raw: _clean_int(raw, 0, 100_000_000_000),
        "usable_blocks": lambda raw: _clean_int(raw, 0, 100_000_000_000),
        "block_size": lambda raw: _clean_int(raw, 0, 10_000_000),
        "bytes_per_block": lambda raw: _clean_int(raw, 0, 100_000_000_000),
        "kv_bytes_per_token": lambda raw: _clean_int(raw, 0, 100_000_000_000),
        "single_max_tokens": lambda raw: _clean_int(raw, 0, 100_000_000_000),
    })


def _clean_memory_blocks(value: Any) -> Optional[Dict[str, Any]]:
    return _clean_number_spec(value, (
        "admission_required", "peak_held", "end_held", "start_held", "sawtooth_delta",
    ))


def _clean_memory_prefill(value: Any) -> Optional[Dict[str, Any]]:
    return _clean_number_spec(value, (
        "total", "per_rank", "admission_blocks", "resident_blocks", "single_max_tokens",
    ))


def _clean_memory_decode(value: Any) -> Optional[Dict[str, Any]]:
    return _clean_number_spec(value, (
        "total", "per_rank", "remote_adm_blocks", "peak_held_blocks",
        "token_budget_ref_per_rank", "single_max_tokens",
    ))


def _clean_memory_concurrency(value: Any) -> Optional[Dict[str, Any]]:
    return _clean_spec(value, {
        "effective": _clean_number,
        "effective_per_rank": _clean_number,
        "steady_end": _clean_number,
        "admission_wave1": _clean_number,
        "memory": _clean_number,
        "memory_per_rank": _clean_number,
        "vllm": _clean_number,
        "max_model_len_vllm": _clean_number,
        "typical": _clean_number,
        "max_num_seqs": _clean_number,
        "max_num_seqs_per_rank": _clean_number,
        "blocks": _clean_memory_blocks,
        "prefill": _clean_memory_prefill,
        "decode": _clean_memory_decode,
    })


def _clean_memory_result(value: Any) -> Optional[Dict[str, Any]]:
    return _clean_spec(value, {
        "ok": _clean_bool,
        "caliber": lambda raw: _clean_str(raw, 32),
        "error": lambda raw: _clean_str(raw, 200),
        "phase": lambda raw: _clean_str(raw, 32),
        "assumptions": _clean_memory_assumptions,
        "combo": _clean_memory_combo,
        "gib": _clean_memory_gib,
        "pool": _clean_memory_pool,
        "concurrency": _clean_memory_concurrency,
    })


def _clean_memory_state(value: Any) -> Optional[Dict[str, Any]]:
    return _clean_spec(value, {
        "ready": _clean_bool,
        "model": lambda raw: _clean_str(raw, 120),
        "quantization": lambda raw: _clean_str(raw, 32),
        "device_type": lambda raw: _clean_str(raw, 32),
        "num_npus": lambda raw: _clean_int(raw, 0, 100_000),
        "tp": lambda raw: _clean_int(raw, 0, 100_000),
        "input_len": lambda raw: _clean_int(raw, 0, 100_000_000),
        "output_len": lambda raw: _clean_int(raw, 0, 100_000_000),
        "error": lambda raw: _clean_str(raw, 200),
        "has_result": _clean_bool,
        "result": _clean_memory_result,
    })


def _clean_scheduler_mounted(value: Any) -> Optional[Dict[str, Any]]:
    return _clean_spec(value, {
        "log": _clean_bool,
        "log_p": _clean_bool,
        "log_d": _clean_bool,
        "plot": _clean_bool,
        "stats": _clean_bool,
        "pd_mode": _clean_bool,
    })


def _clean_scheduler_parallel(value: Any) -> Optional[Dict[str, Any]]:
    return _clean_spec(value, {
        "dp": lambda raw: _clean_int(raw, 0, 100_000),
        "tp": lambda raw: _clean_int(raw, 0, 100_000),
        "pp": lambda raw: _clean_int(raw, 0, 100_000),
        "ep": lambda raw: _clean_int(raw, 0, 100_000),
    })


def _clean_scheduler_params(value: Any) -> Optional[Dict[str, Any]]:
    return _clean_spec(value, {
        "mnbt": _clean_number,
        "mns": _clean_number,
        "mml": _clean_number,
        "kv_tokens": _clean_number,
        "block_size": _clean_number,
        "chunked": _clean_bool,
        "long_th": _clean_number,
        "max_pp": _clean_number,
        "policy": lambda raw: _clean_str(raw, 24),
        "srf_th": _clean_number,
        "long_max_wait_ms": _clean_number,
        "prefix_cache": _clean_bool,
        "prefix_hit": _clean_number,
        "mode": lambda raw: _clean_str(raw, 24),
        "rate": _clean_number,
        "client_c": _clean_number,
        "req_num": _clean_number,
        "pd_mode": lambda raw: _clean_str(raw, 24),
        "p_parallel": _clean_scheduler_parallel,
        "d_parallel": _clean_scheduler_parallel,
    })


def _clean_scheduler_metrics(value: Any) -> Optional[Dict[str, Any]]:
    return _clean_spec(value, {
        "n": _clean_number,
        "done": _clean_number,
        "capped": _clean_number,
        "preempts": _clean_number,
        "break_reason": lambda raw: _clean_str(raw, 64),
        "sim_dur": _clean_number,
        "ttft_mean": _clean_number,
        "ttft_p50": _clean_number,
        "ttft_p90": _clean_number,
        "ttft_p99": _clean_number,
        "tpot_mean": _clean_number,
        "tpot_p50": _clean_number,
        "tpot_p90": _clean_number,
        "e2e_mean": _clean_number,
        "e2e_p50": _clean_number,
        "throughput": _clean_number,
        "out_tok": _clean_number,
    })


def _clean_scheduler_state(value: Any) -> Optional[Dict[str, Any]]:
    return _clean_spec(value, {
        "ready": _clean_bool,
        "dataset": lambda raw: _clean_str(raw, 160),
        "n_reqs": _clean_number,
        "c0": _clean_number,
        "lam": _clean_number,
        "isl": _clean_number,
        "has_log": _clean_bool,
        "has_obs_stats": _clean_bool,
        "pd_mode": lambda raw: _clean_str(raw, 24),
        "precision": lambda raw: _clean_str(raw, 32),
        "mounted": _clean_scheduler_mounted,
        "params": _clean_scheduler_params,
        "metrics": _clean_scheduler_metrics,
        "error": lambda raw: _clean_str(raw, 200),
    })


def _clean_host_summary(value: Any) -> Optional[Dict[str, Any]]:
    return _clean_spec(value, {
        "duration_us": _clean_number,
        "start_ts": _clean_number,
        "end_ts": _clean_number,
        "cpu_count": lambda raw: _clean_int(raw, 0, 1_000_000),
        "cpus": lambda raw: [item for item in (
            _clean_int(entry, 0, 1_000_000) for entry in raw[:256]
        ) if item is not None] if isinstance(raw, list) else None,
        "event_count": lambda raw: _clean_int(raw, 0, 100_000_000_000),
        "parsed_events": lambda raw: _clean_int(raw, 0, 100_000_000_000),
        "thread_count": lambda raw: _clean_int(raw, 0, 100_000_000),
        "task_count": lambda raw: _clean_int(raw, 0, 100_000_000),
        "warnings": lambda raw: [
            item for item in (_clean_str(entry, 200) for entry in raw[:10]) if item
        ] if isinstance(raw, list) else None,
    })


def _clean_host_thread(value: Any) -> Optional[Dict[str, Any]]:
    return _clean_spec(value, {
        "comm": lambda raw: _clean_str(raw, 120),
        "rank": lambda raw: _clean_int(raw, 0, 1_000_000),
        "running_us": _clean_number,
        "pid_count": lambda raw: _clean_int(raw, 0, 1_000_000),
        "preempt_us": _clean_number,
        "resource_us": _clean_number,
        "irq_us": _clean_number,
        "switches": _clean_number,
        "migrations": _clean_number,
    })


def _clean_host_state(value: Any) -> Optional[Dict[str, Any]]:
    return _clean_spec(value, {
        "ready": _clean_bool,
        "error": lambda raw: _clean_str(raw, 200),
        "format": lambda raw: _clean_str(raw, 32),
        "file": _clean_filename,
        "cpu_filter": lambda raw: _clean_str(raw, 64),
        "summary": _clean_host_summary,
        "selected": _clean_host_thread,
        "top": lambda raw: [
            item for item in (_clean_host_thread(entry) for entry in raw[:8]) if item is not None
        ] if isinstance(raw, list) else None,
    })


APPLY_KINDS = {"scheduler_params", "memory_params"}


def _clean_apply_params(kind: str, value: Any) -> Optional[Dict[str, Any]]:
    """参数应用指令的参数清洗：只放行 PARAM_ACTION_FIELDS 白名单，点号键并入并行嵌套。"""
    if kind not in APPLY_KINDS or not isinstance(value, dict):
        return None
    fields = PARAM_ACTION_FIELDS.get(kind, set())
    cleaned: Dict[str, Any] = {}
    for key in fields:
        if key not in value or value[key] is None:
            continue
        raw = value[key]
        if "." in key:
            parent, child = key.split(".", 1)
            if parent not in ("p_parallel", "d_parallel") or not re.fullmatch(r"[A-Za-z]+", child):
                continue
            if isinstance(raw, bool) or not isinstance(raw, (int, float)):
                continue
            number = _clean_number(raw)
            if number is not None:
                cleaned.setdefault(parent, {})[child] = number
            continue
        if key in ("chunked", "prefix_cache"):
            if isinstance(raw, bool):
                cleaned[key] = raw
            continue
        if key in ("policy", "mode", "pd_mode", "model", "quantization", "device_type"):
            limit = 120 if key == "model" else 32
            text = _clean_str(raw, limit)
            if text:
                cleaned[key] = text
            continue
        if key in ("p_parallel", "d_parallel"):
            parallel = _clean_scheduler_parallel(raw)
            if parallel is not None:
                cleaned[key] = parallel
            continue
        if isinstance(raw, bool) or not isinstance(raw, (int, float)):
            continue
        number = _clean_number(raw)
        if number is not None:
            cleaned[key] = number
    return cleaned or None


def _clean_apply_result(kind: str, value: Any) -> Optional[Dict[str, Any]]:
    """浏览器应用参数后的回执：只保留页面摘要（实际应用参数 / 指标 / 状态），有界清洗。"""
    if kind not in APPLY_KINDS or not isinstance(value, dict):
        return None
    cleaned: Dict[str, Any] = {}
    if isinstance(value.get("ready"), bool):
        cleaned["ready"] = value["ready"]
    error = _clean_str(value.get("error"), 200)
    if error:
        cleaned["error"] = error
    if kind == "scheduler_params":
        params = _clean_scheduler_params(value.get("params"))
        if params is not None:
            cleaned["params"] = params
        metrics = _clean_scheduler_metrics(value.get("metrics"))
        if metrics is not None:
            cleaned["metrics"] = metrics
        dataset = _clean_str(value.get("dataset"), 160)
        if dataset:
            cleaned["dataset"] = dataset
        pd_mode = _clean_str(value.get("pd_mode"), 24)
        if pd_mode:
            cleaned["pd_mode"] = pd_mode
        precision = _clean_str(value.get("precision"), 32)
        if precision:
            cleaned["precision"] = precision
        return cleaned or None
    if kind == "memory_params":
        result = _clean_memory_result(value.get("result"))
        if result is not None:
            cleaned["result"] = result
        return cleaned or None
    return None


def _clean_action(value: Any) -> Optional[Dict[str, Any]]:
    cleaned = _clean_spec(value, {
        "kind": lambda raw: _clean_str(raw, 32),
        "at": lambda raw: _clean_int(raw, 0, 10_000_000_000_000),
        "page_id": lambda raw: _clean_str(raw, 64),
        "summary": lambda raw: _clean_str(raw, 200),
    })
    if not cleaned:
        return None
    if cleaned["kind"] not in ACTION_KINDS:
        return None
    if cleaned["page_id"] not in PAGE_TITLES:
        return None
    if "at" not in cleaned:
        return None
    cleaned["title"] = PAGE_TITLES[cleaned["page_id"]]
    if cleaned["kind"] in PARAM_ACTION_FIELDS:
        changes = _clean_param_changes(cleaned["kind"], value.get("changes"))
        if changes is not None:
            cleaned["changes"] = changes
    return cleaned


def _clean_recent_actions(value: Any) -> Optional[List[Dict[str, Any]]]:
    if not isinstance(value, list):
        return None
    cleaned = []
    for item in value:
        action = _clean_action(item)
        if action is not None:
            cleaned.append(action)
    return cleaned[-MAX_RECENT_ACTIONS:]


MAX_WORKBENCH_GROUPS = 32
MAX_WORKBENCH_SOURCES = 12


def _clean_workbench_source(value: Any) -> Optional[Dict[str, Any]]:
    return _clean_spec(value, {
        "type": lambda raw: _clean_str(raw, 24),
        "name": lambda raw: _clean_filename(raw),
    })


def _clean_workbench_group(value: Any) -> Optional[Dict[str, Any]]:
    """工作台单个数据组的摘要：只保留组 id/名称、挂载源类型与显示文件名、本地登记状态。"""
    if not isinstance(value, dict):
        return None
    cleaned = _clean_spec(value, {
        "id": lambda raw: _clean_str(raw, 128),
        "name": lambda raw: _clean_str(raw, 200),
    })
    if not cleaned or not cleaned.get("id"):
        return None
    if isinstance(value.get("sources"), list):
        sources = []
        for item in value["sources"][:MAX_WORKBENCH_SOURCES]:
            source = _clean_workbench_source(item)
            if source is not None and source.get("type") and source.get("name"):
                sources.append(source)
        if sources:
            cleaned["sources"] = sources
    mcp = _clean_mcp(value.get("mcp"))
    if mcp is not None:
        cleaned["mcp"] = mcp
    return cleaned


def _clean_workbench(value: Any) -> Optional[Dict[str, Any]]:
    """工作台挂载清单：网页实际显示的组与挂载源（仅元数据，不含原始文件与本机路径）。"""
    if not isinstance(value, dict):
        return None
    cleaned: Dict[str, Any] = {}
    if isinstance(value.get("ready"), bool):
        cleaned["ready"] = value["ready"]
    if isinstance(value.get("groups"), list):
        groups = []
        for item in value["groups"][:MAX_WORKBENCH_GROUPS]:
            group = _clean_workbench_group(item)
            if group is not None:
                groups.append(group)
        if groups:
            cleaned["groups"] = groups
    return cleaned or None


def _clean_page(value: Any) -> Optional[Dict[str, str]]:
    if not isinstance(value, dict):
        return None
    page_id = _clean_str(value.get("id"), 64)
    if page_id not in PAGE_TITLES:
        return None
    route = _clean_str(value.get("route"), 80)
    if route != "#" + page_id:
        return None
    return {"id": page_id, "title": PAGE_TITLES[page_id], "route": route}


def _clean_page_state(page_id: str, value: Any) -> Optional[Dict[str, Any]]:
    if not isinstance(value, dict):
        return None
    if page_id == "workload-analysis":
        return _clean_workload_state(value)
    if page_id == "kv-calculator":
        return _clean_memory_state(value)
    if page_id == "vllm-scheduler":
        return _clean_scheduler_state(value)
    if page_id == "host-analysis":
        return _clean_host_state(value)
    ready = value.get("ready")
    return {"ready": ready} if isinstance(ready, bool) else None


def _clean_context(value: Any) -> Optional[Dict[str, Any]]:
    if not isinstance(value, dict):
        return None
    cleaned: Dict[str, Any] = {}
    for field, limit in (
        ("group_id", 128),
        ("group_name", 200),
        ("dataset_id", 128),
        ("dataset_label", 200),
        ("form", 32),
        ("model", 120),
        ("selection_label", 200),
    ):
        text = _clean_str(value.get(field), limit)
        if text:
            cleaned[field] = text
    if isinstance(value.get("ready"), bool):
        cleaned["ready"] = value["ready"]
    for field in ("layer_count", "rank_count"):
        number = _clean_int(value.get(field), 0, 10_000_000)
        if number is not None:
            cleaned[field] = number
    selection = _clean_selection(value.get("selection"))
    if selection is not None:
        cleaned["selection"] = selection
    card = _clean_card(value.get("card"))
    if card is not None:
        cleaned["card"] = card
    mcp = _clean_mcp(value.get("mcp"))
    if mcp is not None:
        cleaned["mcp"] = mcp
    page = _clean_page(value.get("page"))
    if page is not None:
        cleaned["page"] = page
        state = _clean_page_state(page["id"], value.get("page_state"))
        if state is not None:
            cleaned["page_state"] = state
    workbench = _clean_workbench(value.get("workbench"))
    if workbench is not None:
        cleaned["workbench"] = workbench
    actions = _clean_recent_actions(value.get("recent_actions"))
    if actions is not None:
        cleaned["recent_actions"] = actions
    return cleaned


def _clean_target(value: Any) -> Optional[Dict[str, Any]]:
    if not isinstance(value, dict):
        return None
    cleaned: Dict[str, Any] = {}
    for field, limit in (("kind", 24), ("datasetId", 128)):
        text = _clean_str(value.get(field), limit)
        if text:
            cleaned[field] = text
    card = _clean_card(value.get("card"))
    if card is not None:
        cleaned["card"] = card
    for field in ("chunk", "chunkK", "passIdx", "layer", "layerJ", "w0", "w1", "t0", "t1"):
        number = _clean_int(value.get(field))
        if number is not None:
            cleaned[field] = number
    op = _clean_str(value.get("op"), 160)
    if op:
        cleaned["op"] = op
    phase = _clean_str(value.get("phase"), 24)
    if phase:
        cleaned["phase"] = phase
    return cleaned or None


def _normalize_code(value: Any) -> Optional[str]:
    text = _clean_str(value, 40)
    if not text:
        return None
    normalized = re.sub(r"[\s-]+", "", text).upper()
    if len(normalized) != 8 or not re.fullmatch(r"[A-Z2-9]+", normalized):
        return None
    return normalized


def _new_pair_code() -> str:
    raw = "".join(secrets.choice(PAIR_ALPHABET) for _ in range(8))
    return f"{raw[:4]}-{raw[4:]}"


def _issue_pair_code(session: "_Session", now: float) -> None:
    previous = session.pair_code
    code = _new_pair_code()
    while code == previous:
        code = _new_pair_code()
    session.pair_code = code
    session.pair_expires_at = now + STORE.pair_ttl_s


class _Session:
    def __init__(self, now: float, browser_timeout_s: float, command_timeout_s: float, pair_ttl_s: float, session_idle_s: float) -> None:
        self.session_id = "wl-" + secrets.token_hex(12)
        self.browser_token = secrets.token_urlsafe(24)
        self.agent_token: Optional[str] = None
        self.agent_name: Optional[str] = None
        self.agent_root_id: Optional[str] = None
        self.pair_code = _new_pair_code()
        self.created_at = now
        self.pair_expires_at = now + pair_ttl_s
        self.paired_at: Optional[float] = None
        self.last_browser_poll: Optional[float] = None
        self.last_agent_access: Optional[float] = None
        self.browser_timeout_s = browser_timeout_s
        self.command_timeout_s = command_timeout_s
        self.session_idle_s = session_idle_s
        self.selection_version = 0
        self.context: Optional[Dict[str, Any]] = None
        self.root_id: Optional[str] = None
        self.bindings: Dict[str, Dict[str, Any]] = {}
        self.commands: Dict[str, Dict[str, Any]] = {}


class WebLinkStore:
    def __init__(
        self,
        browser_timeout_s: float = DEFAULT_BROWSER_TIMEOUT_S,
        command_timeout_s: float = DEFAULT_COMMAND_TIMEOUT_S,
        session_idle_s: float = DEFAULT_SESSION_IDLE_S,
        pair_ttl_s: float = DEFAULT_PAIR_TTL_S,
        max_sessions: int = MAX_SESSIONS,
    ) -> None:
        self.lock = threading.RLock()
        self.browser_timeout_s = browser_timeout_s
        self.command_timeout_s = command_timeout_s
        self.session_idle_s = session_idle_s
        self.pair_ttl_s = pair_ttl_s
        self.max_sessions = max_sessions
        self.sessions: Dict[str, _Session] = {}

    def cleanup(self, now: Optional[float] = None) -> None:
        current = time.time() if now is None else now
        with self.lock:
            for sid in list(self.sessions):
                session = self.sessions[sid]
                last_active = max(
                    session.created_at,
                    session.last_browser_poll or 0.0,
                    session.last_agent_access or 0.0,
                )
                if current - last_active > session.session_idle_s:
                    del self.sessions[sid]

    def create_session(self, now: Optional[float] = None) -> Optional[_Session]:
        current = time.time() if now is None else now
        self.cleanup(current)
        with self.lock:
            if len(self.sessions) >= self.max_sessions:
                return None
            session = _Session(
                current,
                self.browser_timeout_s,
                self.command_timeout_s,
                self.pair_ttl_s,
                self.session_idle_s,
            )
            self.sessions[session.session_id] = session
            return session

    def find_by_code(self, raw_code: Any, now: Optional[float] = None) -> Optional[_Session]:
        current = time.time() if now is None else now
        self.cleanup(current)
        normalized = _normalize_code(raw_code)
        if not normalized:
            return None
        with self.lock:
            for session in self.sessions.values():
                if _normalize_code(session.pair_code) == normalized:
                    return session
        return None


STORE = WebLinkStore()


def reset_store(
    browser_timeout_s: float = DEFAULT_BROWSER_TIMEOUT_S,
    command_timeout_s: float = DEFAULT_COMMAND_TIMEOUT_S,
    session_idle_s: float = DEFAULT_SESSION_IDLE_S,
    pair_ttl_s: float = DEFAULT_PAIR_TTL_S,
) -> WebLinkStore:
    global STORE
    STORE = WebLinkStore(
        browser_timeout_s=browser_timeout_s,
        command_timeout_s=command_timeout_s,
        session_idle_s=session_idle_s,
        pair_ttl_s=pair_ttl_s,
    )
    return STORE


def _request_token(request: Request) -> str:
    return (request.headers.get("x-pae-link-token") or "").strip()


def _token_matches(expected: Optional[str], token: str) -> bool:
    return bool(expected) and bool(token) and secrets.compare_digest(expected, token)


def _browser_connected(session: _Session, now: float) -> bool:
    if session.agent_token is None or session.last_browser_poll is None:
        return False
    return now - session.last_browser_poll <= session.browser_timeout_s


def _browser_polling(session: _Session, now: float) -> bool:
    """浏览器是否在新鲜轮询（不要求已配对，用于免配对模式列出可接管会话）。"""
    return session.last_browser_poll is not None and now - session.last_browser_poll <= session.browser_timeout_s


def _status(session: _Session, now: float) -> str:
    if session.agent_token is None:
        return "not_paired"
    return "connected" if _browser_connected(session, now) else "browser_disconnected"


def _current_group_id(session: _Session) -> Optional[str]:
    context = session.context or {}
    value = context.get("group_id")
    return value if isinstance(value, str) else None


def _binding_list(session: _Session) -> list:
    return [dict(item) for item in session.bindings.values()]


def _current_binding(session: _Session) -> Optional[Dict[str, Any]]:
    group_id = _current_group_id(session)
    if not group_id:
        return None
    binding = session.bindings.get(group_id)
    return dict(binding) if binding else None


def _state_view(session: _Session, now: float) -> Dict[str, Any]:
    return {
        "session_id": session.session_id,
        "paired": session.agent_token is not None,
        "status": _status(session, now),
        "agent_name": session.agent_name,
        "browser_connected": _browser_connected(session, now),
        "selection_version": session.selection_version,
        "context": session.context,
        "web_group_id": _current_group_id(session),
        "binding": _current_binding(session),
        "bindings": _binding_list(session),
        "pair_expires_at": session.pair_expires_at,
    }


def _pair_expired(session: _Session, now: float) -> bool:
    return bool(session.pair_code) and session.pair_expires_at is not None and now > session.pair_expires_at


async def _read_payload(request: Request) -> Tuple[Optional[Dict[str, Any]], Optional[JSONResponse]]:
    raw = await request.body()
    if len(raw) > MAX_BODY_BYTES:
        return None, _error("payload_too_large", "请求体超过大小限制", 413)
    if not raw:
        return {}, None
    try:
        data = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        return None, _error("invalid_json", "请求体不是合法 JSON", 400)
    if not isinstance(data, dict):
        return None, _error("invalid_argument", "请求体必须是 JSON 对象", 400)
    return data, None


def _auth_error(session: _Session, request: Request, role: str) -> Optional[JSONResponse]:
    token = _request_token(request)
    if role == "browser":
        allowed = _token_matches(session.browser_token, token)
    elif role == "agent":
        allowed = _token_matches(session.agent_token, token)
    else:
        allowed = _token_matches(session.browser_token, token) or _token_matches(session.agent_token, token)
    if allowed:
        return None
    return _error("unauthorized", "会话令牌无效或与当前角色不匹配", 401)


def allow_unpaired() -> bool:
    """本机免配对模式：由 PAE_WEB_LINK_ALLOW_UNPAIRED=1 显式开启。
    开启后允许本机进程列出在线会话并无码接管（读到网页状态并下发指令）；
    默认关闭，保持「必须配对码授权」的安全行为。"""
    raw = os.environ.get("PAE_WEB_LINK_ALLOW_UNPAIRED", "").strip().lower()
    return raw in ("1", "true", "yes")


def _session_summary(session: _Session) -> Dict[str, Any]:
    context = session.context or {}
    page = context.get("page") or {}
    return {
        "session_id": session.session_id,
        "paired": session.agent_token is not None,
        "selection_version": session.selection_version,
        "group_id": context.get("group_id"),
        "group_name": context.get("group_name"),
        "page_id": page.get("id") if isinstance(page, dict) else None,
        "last_browser_poll": session.last_browser_poll,
    }


def _update_session_root(session: _Session, context: Dict[str, Any]) -> None:
    root_id = (context.get("mcp") or {}).get("root_id")
    if not root_id or root_id == session.root_id:
        return
    if session.root_id is not None or (session.agent_root_id and session.agent_root_id != root_id):
        session.agent_token = None
        session.agent_name = None
        session.agent_root_id = None
        session.paired_at = None
        session.last_agent_access = None
        _issue_pair_code(session, time.time())
        session.bindings.clear()
        session.commands.clear()
    session.root_id = root_id


def _apply_browser_update(session: _Session, payload: Dict[str, Any]) -> Optional[JSONResponse]:
    version = _clean_version(payload.get("client_version"), 0)
    if version is None:
        return _error("invalid_argument", "client_version 必须是非负整数", 400)
    context: Optional[Dict[str, Any]] = None
    if "context" in payload and payload.get("context") is not None:
        raw_context = payload.get("context")
        if not isinstance(raw_context, dict):
            return _error("invalid_argument", "context 必须是对象", 400)
        context = _clean_context(raw_context)
    if version < session.selection_version:
        return _error(
            "stale_client_version",
            "网页提交的选择版本落后，请读取 current_version 后重新上报",
            409,
            {"current_version": session.selection_version},
        )
    if version == session.selection_version:
        if context is not None and context != session.context:
            return _error(
                "stale_client_version",
                "同一选择版本对应了不同上下文，请递增版本后重试",
                409,
                {"current_version": session.selection_version},
            )
        return None
    if context is None:
        return _error("invalid_argument", "选择版本前进时必须携带当前上下文", 400)
    _update_session_root(session, context)
    session.selection_version = version
    session.context = context
    _sync_auto_binding(session)
    return None


def _sync_auto_binding(session: _Session) -> None:
    group_id = _current_group_id(session)
    if not group_id:
        return
    context = session.context or {}
    summary = context.get("mcp") if isinstance(context.get("mcp"), dict) else None
    ready = (
        isinstance(summary, dict)
        and summary.get("status") == "ready"
        and summary.get("registered") is True
        and summary.get("local_group") == group_id
    )
    existing = session.bindings.get(group_id)
    if existing is not None and existing.get("source") == "manual":
        return
    if not ready:
        if existing is not None:
            session.bindings.pop(group_id, None)
        return
    session.bindings[group_id] = {
        "web_group_id": group_id,
        "local_group": group_id,
        "bound_at": time.time(),
        "source": "auto",
        "root_id": summary.get("root_id"),
        "root_name": summary.get("root_name"),
    }


def _prune_commands(session: _Session, now: float) -> None:
    for command in session.commands.values():
        if command["status"] == "pending" and now > command["expires_at"]:
            command["status"] = "done"
            command["timed_out"] = True
            command["result"] = {
                "ok": False,
                "code": "timeout",
                "message": "定位请求已超时，请检查网页连接后重新发起",
            }


def _next_pending(session: _Session) -> Optional[Dict[str, Any]]:
    now = time.time()
    pending = [
        command
        for command in session.commands.values()
        if command["status"] == "pending"
        and (
            command.get("delivered_at") is None
            or now - command["delivered_at"] > 5.0
        )
    ]
    if not pending:
        return None
    pending.sort(key=lambda item: item["created_at"])
    command = pending[0]
    command["delivered_at"] = now
    return command


def _command_payload(command: Dict[str, Any]) -> Dict[str, Any]:
    payload = {
        "request_id": command["request_id"],
        "expected_version": command["expected_version"],
        "target": command["target"],
        "created_at": command["created_at"],
        "expires_at": command["expires_at"],
    }
    kind = command.get("kind")
    if kind:
        payload["kind"] = kind
    if kind in APPLY_KINDS and isinstance(command.get("params"), dict):
        payload["params"] = command["params"]
        expected_group_id = command.get("expected_group_id")
        if expected_group_id:
            payload["expected_group_id"] = expected_group_id
    return payload


def _command_detail(command: Dict[str, Any]) -> Dict[str, Any]:
    detail = _command_payload(command)
    detail["status"] = command["status"]
    detail["result"] = command["result"]
    if command.get("acked_at") is not None:
        detail["acked_at"] = command["acked_at"]
    return detail


def create_router() -> APIRouter:
    router = APIRouter(prefix=PREFIX, tags=["web-link"])

    @router.post("/sessions")
    async def create_session() -> JSONResponse:
        session = STORE.create_session()
        if session is None:
            return _error("too_many_sessions", "联动会话数量已达上限，请关闭不用的标签页后重试", 429)
        return _ok(
            {
                "session": {
                    "session_id": session.session_id,
                    "browser_token": session.browser_token,
                    "pair_code": session.pair_code,
                    "pair_expires_at": session.pair_expires_at,
                    "created_at": session.created_at,
                }
            }
        )

    @router.get("/sessions")
    async def list_sessions() -> JSONResponse:
        """免配对模式：列出浏览器在线的会话摘要（仅元数据），供本机 Agent 无码接管。"""
        if not allow_unpaired():
            return _error("unpaired_disabled", "本机免配对模式未开启（PAE_WEB_LINK_ALLOW_UNPAIRED=1），请使用配对码", 403)
        now = time.time()
        with STORE.lock:
            summaries = []
            for session in STORE.sessions.values():
                if not _browser_polling(session, now):
                    continue
                summaries.append(_session_summary(session))
            summaries.sort(key=lambda item: item.get("last_browser_poll") or 0.0, reverse=True)
        return _ok({"sessions": summaries[:16]})

    @router.post("/sessions/{session_id}/adopt")
    async def adopt_session(session_id: str) -> JSONResponse:
        """免配对模式：无码接管指定会话（浏览器在线即可），覆盖已有 agent 令牌。"""
        if not allow_unpaired():
            return _error("unpaired_disabled", "本机免配对模式未开启（PAE_WEB_LINK_ALLOW_UNPAIRED=1），请使用配对码", 403)
        session = STORE.sessions.get(session_id)
        if session is None:
            return _error("session_not_found", "联动会话不存在或已过期，请重新打开网页会话", 404)
        now = time.time()
        with STORE.lock:
            if not _browser_polling(session, now):
                return _error("web_disconnected", "网页已断开轮询，请刷新或重新打开网页后重试", 409)
            session.agent_token = secrets.token_urlsafe(32)
            session.agent_name = "pae-mcp-local"
            session.paired_at = now
            session.last_agent_access = now
            session.pair_code = None
            session.pair_expires_at = None
            return _ok(
                {
                    "session_id": session.session_id,
                    "agent_token": session.agent_token,
                    "agent_name": session.agent_name,
                    "selection_version": session.selection_version,
                    "status": _status(session, now),
                }
            )

    @router.post("/sessions/{session_id}/poll")
    async def poll_session(session_id: str, request: Request) -> JSONResponse:
        session = STORE.sessions.get(session_id)
        if session is None:
            return _error("session_not_found", "联动会话不存在或已过期，请重新打开网页会话", 404)
        auth = _auth_error(session, request, "browser")
        if auth is not None:
            return auth
        payload, parse_error = await _read_payload(request)
        if parse_error is not None or payload is None:
            return parse_error  # type: ignore[return-value]
        now = time.time()
        with STORE.lock:
            session.last_browser_poll = now
            update_error = _apply_browser_update(session, payload)
            if update_error is not None:
                return update_error
            _prune_commands(session, now)
            command = _next_pending(session)
            paired = session.agent_token is not None
            response = {
                "session_id": session.session_id,
                "paired": paired,
                "status": "paired" if paired else ("pair_expired" if _pair_expired(session, now) else "waiting_agent"),
                "agent_name": session.agent_name,
                "pair_code": session.pair_code,
                "pair_expired": _pair_expired(session, now),
                "pair_expires_at": session.pair_expires_at,
                "selection_version": session.selection_version,
                "pending_command": _command_payload(command) if command else None,
                "binding": _current_binding(session),
                "current_group_id": _current_group_id(session),
            }
        return _ok(response)

    @router.post("/claim")
    async def claim_session(request: Request) -> JSONResponse:
        payload, parse_error = await _read_payload(request)
        if parse_error is not None or payload is None:
            return parse_error  # type: ignore[return-value]
        raw_code = _clean_str(payload.get("code"), 40)
        if not raw_code:
            return _error("invalid_argument", "缺少配对码", 400)
        now = time.time()
        root_id = _clean_str(payload.get("root_id"), 128)
        with STORE.lock:
            session = STORE.find_by_code(raw_code, now)
            if session is None:
                return _error("pair_code_invalid", "配对码不存在或已失效，请在网页重新获取", 404)
            if not session.pair_code or session.pair_expires_at is None or now > session.pair_expires_at:
                return _error("pair_expired", "配对码已过期，请在网页刷新配对码", 410)
            if root_id and session.root_id and root_id != session.root_id:
                return _error("web_root_mismatch", "本机数据根与网页当前数据根不一致，请更新 MCP 的 PAE_MCP_DATA_ROOT 后重新配对", 409)
            agent_name = _clean_str(payload.get("agent_name"), 64) or "mcp-agent"
            session.agent_token = secrets.token_urlsafe(32)
            session.agent_name = agent_name
            session.agent_root_id = root_id
            session.paired_at = now
            session.last_agent_access = now
            session.pair_code = None
            session.pair_expires_at = None
            return _ok(
                {
                    "session_id": session.session_id,
                    "agent_token": session.agent_token,
                    "agent_name": session.agent_name,
                    "selection_version": session.selection_version,
                    "status": _status(session, now),
                }
            )

    @router.post("/sessions/{session_id}/pair-code")
    async def regenerate_pair_code(session_id: str, request: Request) -> JSONResponse:
        session = STORE.sessions.get(session_id)
        if session is None:
            return _error("session_not_found", "联动会话不存在或已过期", 404)
        now = time.time()
        with STORE.lock:
            auth = _auth_error(session, request, "browser")
            if auth is not None:
                return auth
            _issue_pair_code(session, now)
            return _ok(
                {
                    "session_id": session.session_id,
                    "pair_code": session.pair_code,
                    "pair_expires_at": session.pair_expires_at,
                    "paired": session.agent_token is not None,
                }
            )

    @router.get("/sessions/{session_id}/state")
    async def session_state(session_id: str, request: Request) -> JSONResponse:
        session = STORE.sessions.get(session_id)
        if session is None:
            return _error("session_not_found", "联动会话不存在或已过期", 404)
        now = time.time()
        with STORE.lock:
            auth = _auth_error(session, request, "any")
            if auth is not None:
                return auth
            if _token_matches(session.agent_token, _request_token(request)):
                session.last_agent_access = now
            return _ok(_state_view(session, now))

    @router.post("/sessions/{session_id}/bind")
    async def bind_group(session_id: str, request: Request) -> JSONResponse:
        session = STORE.sessions.get(session_id)
        if session is None:
            return _error("session_not_found", "联动会话不存在或已过期", 404)
        payload, parse_error = await _read_payload(request)
        if parse_error is not None or payload is None:
            return parse_error  # type: ignore[return-value]
        local_group = _clean_str(payload.get("local_group"), 64)
        if not local_group or not GROUP_RE.match(local_group):
            return _error("invalid_argument", "local_group 必须符合本地数据组命名规则", 400)
        with STORE.lock:
            auth = _auth_error(session, request, "agent")
            if auth is not None:
                return auth
            current_group = _current_group_id(session)
            requested_group = _clean_str(payload.get("web_group_id"), 128) or current_group
            if requested_group is None or requested_group != current_group:
                return _error(
                    "group_mismatch",
                    "只能绑定网页当前显示的数据组；请先在网页切到目标组后再绑定",
                    409,
                    {"current_group_id": current_group, "requested_group_id": requested_group},
                )
            now = time.time()
            binding = {
                "web_group_id": requested_group,
                "local_group": local_group,
                "bound_at": now,
                "source": "manual",
            }
            session.bindings[requested_group] = binding
            session.last_agent_access = now
            return _ok({"binding": dict(binding), "bindings": _binding_list(session)})

    @router.post("/sessions/{session_id}/locate")
    async def locate(session_id: str, request: Request) -> JSONResponse:
        session = STORE.sessions.get(session_id)
        if session is None:
            return _error("session_not_found", "联动会话不存在或已过期", 404)
        payload, parse_error = await _read_payload(request)
        if parse_error is not None or payload is None:
            return parse_error  # type: ignore[return-value]
        expected_version = _clean_version(payload.get("expected_version"), 0)
        if expected_version is None:
            return _error("invalid_argument", "expected_version 必须是非负整数", 400)
        target = _clean_target(payload.get("target"))
        if target is None:
            return _error("invalid_target", "target 至少需要包含卡、chunk、阶段或算子之一", 400)
        now = time.time()
        with STORE.lock:
            auth = _auth_error(session, request, "agent")
            if auth is not None:
                return auth
            if expected_version != session.selection_version:
                return _error(
                    "stale_selection",
                    "网页当前选择已经变化，请读取最新上下文后重试",
                    409,
                    {"current_version": session.selection_version},
                )
            if not _browser_connected(session, now):
                return _error("web_disconnected", "网页已断开轮询，请刷新或重新打开网页后重试", 409)
            _prune_commands(session, now)
            pending = [command for command in session.commands.values() if command["status"] == "pending"]
            if len(pending) >= MAX_PENDING_COMMANDS:
                return _error("too_many_commands", "待处理的定位请求过多，请等待网页完成后再试", 429)
            request_id = "req-" + secrets.token_hex(8)
            command = {
                "request_id": request_id,
                "kind": "locate",
                "expected_version": expected_version,
                "target": target,
                "status": "pending",
                "created_at": now,
                "expires_at": now + session.command_timeout_s,
                "delivered_at": None,
                "acked_at": None,
                "timed_out": False,
                "result": None,
                "web_group_id": _current_group_id(session),
            }
            session.commands[request_id] = command
            session.last_agent_access = now
            return _ok(
                {
                    "request_id": request_id,
                    "status": "pending",
                    "expected_version": expected_version,
                    "web_group_id": command["web_group_id"],
                    "expires_at": command["expires_at"],
                }
            )

    @router.post("/sessions/{session_id}/apply")
    async def apply_params(session_id: str, request: Request) -> JSONResponse:
        """参数应用指令：只接受显式授权动作（scheduler_params / memory_params）。
        写入准确值、由网页触发重算/重仿真并返回回执；按会话/数据组/选择版本隔离，
        页面或数据组切换后拒绝把旧请求应用到新目标。
        """
        session = STORE.sessions.get(session_id)
        if session is None:
            return _error("session_not_found", "联动会话不存在或已过期", 404)
        payload, parse_error = await _read_payload(request)
        if parse_error is not None or payload is None:
            return parse_error  # type: ignore[return-value]
        kind = _clean_str(payload.get("kind"), 32)
        if kind not in APPLY_KINDS:
            return _error("invalid_kind", "kind 必须是 scheduler_params 或 memory_params", 400)
        params = _clean_apply_params(kind, payload.get("params"))
        if params is None:
            return _error("invalid_params", "params 缺少合法的可应用参数", 400)
        expected_version = _clean_version(payload.get("expected_version"), 0)
        if expected_version is None:
            return _error("invalid_argument", "expected_version 必须是非负整数", 400)
        expected_group_id = _clean_str(payload.get("expected_group_id"), 128)
        now = time.time()
        with STORE.lock:
            auth = _auth_error(session, request, "agent")
            if auth is not None:
                return auth
            if expected_version != session.selection_version:
                return _error(
                    "stale_selection",
                    "网页当前状态已经变化，请读取最新上下文后重试",
                    409,
                    {"current_version": session.selection_version},
                )
            current_group = _current_group_id(session)
            if expected_group_id and current_group and expected_group_id != current_group:
                return _error(
                    "group_mismatch",
                    "网页当前数据组已切换，拒绝把旧请求应用到新数据组",
                    409,
                    {"current_group_id": current_group, "expected_group_id": expected_group_id},
                )
            if not _browser_connected(session, now):
                return _error("web_disconnected", "网页已断开轮询，请刷新或重新打开网页后重试", 409)
            _prune_commands(session, now)
            pending = [command for command in session.commands.values() if command["status"] == "pending"]
            if len(pending) >= MAX_PENDING_COMMANDS:
                return _error("too_many_commands", "待处理的应用请求过多，请等待网页完成后再试", 429)
            request_id = "req-" + secrets.token_hex(8)
            command = {
                "request_id": request_id,
                "kind": kind,
                "params": params,
                "expected_version": expected_version,
                "expected_group_id": expected_group_id or current_group,
                "target": None,
                "status": "pending",
                "created_at": now,
                "expires_at": now + session.command_timeout_s,
                "delivered_at": None,
                "acked_at": None,
                "timed_out": False,
                "result": None,
                "web_group_id": current_group,
            }
            session.commands[request_id] = command
            session.last_agent_access = now
            return _ok(
                {
                    "request_id": request_id,
                    "status": "pending",
                    "kind": kind,
                    "expected_version": expected_version,
                    "web_group_id": current_group,
                    "expires_at": command["expires_at"],
                }
            )

    @router.get("/sessions/{session_id}/commands/{request_id}")
    async def get_command(session_id: str, request_id: str, request: Request) -> JSONResponse:
        session = STORE.sessions.get(session_id)
        if session is None:
            return _error("session_not_found", "联动会话不存在或已过期", 404)
        now = time.time()
        with STORE.lock:
            auth = _auth_error(session, request, "agent")
            if auth is not None:
                return auth
            _prune_commands(session, now)
            command = session.commands.get(request_id)
            if command is None:
                return _error("command_not_found", "定位请求不存在或已清理", 404)
            session.last_agent_access = now
            return _ok(_command_detail(command))

    @router.post("/sessions/{session_id}/commands/{request_id}/ack")
    async def ack_command(session_id: str, request_id: str, request: Request) -> JSONResponse:
        session = STORE.sessions.get(session_id)
        if session is None:
            return _error("session_not_found", "联动会话不存在或已过期", 404)
        auth = _auth_error(session, request, "browser")
        if auth is not None:
            return auth
        payload, parse_error = await _read_payload(request)
        if parse_error is not None or payload is None:
            return parse_error  # type: ignore[return-value]
        ok_value = payload.get("ok")
        if not isinstance(ok_value, bool):
            return _error("invalid_argument", "ok 必须是布尔值", 400)
        now = time.time()
        with STORE.lock:
            session.last_browser_poll = now
            _prune_commands(session, now)
            command = session.commands.get(request_id)
            if command is None:
                return _error("command_not_found", "定位请求不存在或已清理", 404)
            if command["status"] == "done":
                if command.get("timed_out"):
                    return _error(
                        "command_expired",
                        "定位请求已超时，不再接受回执",
                        409,
                        {"result": command["result"]},
                    )
                return _error(
                    "already_acked",
                    "该定位请求已经收到过回执",
                    409,
                    {"result": command["result"]},
                )
            update_error = _apply_browser_update(session, payload)
            if update_error is not None:
                command["delivered_at"] = None
                return update_error
            if request_id not in session.commands:
                return _error("web_root_changed", "数据根已切换，之前的定位请求已失效", 409)
            if ok_value:
                result: Dict[str, Any] = {"ok": True}
                kind = command.get("kind")
                if kind in APPLY_KINDS:
                    applied = _clean_apply_result(kind, payload.get("applied"))
                    if applied is not None:
                        result["applied"] = applied
            else:
                code = _clean_str(payload.get("code"), 64)
                if not code or not CODE_RE.match(code):
                    code = "locate_failed"
                message = _clean_str(payload.get("message"), 300) or "网页无法应用定位"
                result = {"ok": False, "code": code, "message": message}
            command["status"] = "done"
            command["result"] = result
            command["acked_at"] = now
            return _ok(
                {
                    "request_id": request_id,
                    "status": "done",
                    "result": result,
                    "selection_version": session.selection_version,
                    "binding": _current_binding(session),
                }
            )

    return router

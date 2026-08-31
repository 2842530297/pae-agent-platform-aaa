"""Shared detect/run button flow: one successful click disables the button until a new file is chosen."""
from __future__ import annotations

import gradio as gr

from frontend import api_client
from frontend.pages.helpers import (
    btn_off,
    btn_on,
    ensure_session,
    format_detect,
    format_kpi,
    format_progress,
    has_upload,
    ingest_upload,
    progress_cb,
    report_iframe,
)


def _detect_or_cleanup(agent: str, mode: str, inputs: dict, staging_ids: list[str], session_id: str):
    try:
        result = api_client.detect(agent, mode, inputs, session_id)
        if not result.get("ok"):
            for sid in staging_ids:
                api_client.delete_staging(sid, session_id)
        return result
    except Exception:
        for sid in staging_ids:
            try:
                api_client.delete_staging(sid, session_id)
            except api_client.ApiError:
                pass
        raise


def on_single_file(file_obj):
    ready = has_upload(file_obj)
    return btn_on() if ready else btn_off(), btn_off(), "", "", ""


def on_compare_files(file_a, file_b):
    ready = has_upload(file_a, file_b)
    return btn_on() if ready else btn_off(), btn_off(), "", "", "", ""


def detect_single(agent: str, session_id, zip_file, progress=gr.Progress(), extra: dict | None = None):
    try:
        session_id = ensure_session(session_id)
    except api_client.ApiError as exc:
        yield f"<p class='pae-msg-err'>{exc.message}</p>", "", btn_off(), btn_off()
        return
    yield format_progress(0.02, "正在上传压缩包到分析服务…"), "", btn_off(), btn_off()
    try:
        uploaded = ingest_upload(zip_file, session_id, on_progress=progress_cb(progress, 0.05, 0.7, "上传中"))
        progress(0.8, desc="正在识别数据格式")
        yield format_progress(0.8, "正在识别数据格式…"), "", btn_off(), btn_off()
        payload = {"data_path": uploaded["path"], **(extra or {})}
        result = _detect_or_cleanup(agent, "single", payload, [uploaded["staging_id"]], session_id)
        mb = max(uploaded.get("bytes") or 0, 0) // (1024 * 1024)
        note = f"<p class='pae-msg-muted'>已占用临时空间约 {mb} MB，生成报告后自动删除。</p>"
        progress(1, desc="识别完成")
        ok = bool(result.get("ok"))
        yield (
            format_detect(result) + note,
            uploaded["path"] if ok else "",
            btn_off() if ok else btn_on(),
            btn_on() if ok else btn_off(),
        )
    except api_client.ApiError as exc:
        yield f"<p class='pae-msg-err'>{exc.message}</p>", "", btn_on(), btn_off()


def run_single(agent: str, session_id, resolved_path, force_refresh, progress=gr.Progress(), extra: dict | None = None):
    yield "<p class='pae-msg-muted'>正在生成报告…</p>", btn_off(), btn_off()
    try:
        session_id = ensure_session(session_id)
        progress(0.15, desc="正在生成报告")
        payload = {"data_path": resolved_path, **(extra or {})}
        result = api_client.run(agent, "single", payload, bool(force_refresh), session_id)
        progress(1, desc="报告已生成")
        kpi = format_kpi(result.get("summary"), result.get("cache_hit", False), result.get("elapsed_ms"))
        done = "<p class='pae-msg-ok'>原始数据包已删除。报告仅当前浏览器会话可见，关闭或点「清除我的数据」后也会删除。</p>"
        yield kpi + done + report_iframe(result["job_id"], result.get("artifacts") or []), btn_off(), btn_off()
    except api_client.ApiError as exc:
        yield f"<p class='pae-msg-err'>{exc.message}</p>", btn_off(), btn_on()


def detect_compare(agent: str, session_id, zip_a, zip_b, progress=gr.Progress(), extra: dict | None = None):
    staging = []
    try:
        session_id = ensure_session(session_id)
    except api_client.ApiError as exc:
        yield f"<p class='pae-msg-err'>{exc.message}</p>", "", "", btn_off(), btn_off()
        return
    yield format_progress(0.02, "正在上传基准数据包…"), "", "", btn_off(), btn_off()
    try:
        a = ingest_upload(zip_a, session_id, on_progress=progress_cb(progress, 0.05, 0.35, "上传基准"))
        staging.append(a["staging_id"])
        yield format_progress(0.42, "正在上传对比数据包…"), "", "", btn_off(), btn_off()
        b = ingest_upload(zip_b, session_id, on_progress=progress_cb(progress, 0.42, 0.35, "上传对比"))
        staging.append(b["staging_id"])
        progress(0.82, desc="正在识别两侧数据")
        yield format_progress(0.85, "正在识别两侧数据…"), "", "", btn_off(), btn_off()
        payload = {"path_a": a["path"], "path_b": b["path"], **(extra or {})}
        result = _detect_or_cleanup(agent, "compare", payload, staging, session_id)
        ok = bool(result.get("ok"))
        progress(1, desc="识别完成")
        yield (
            format_detect(result),
            a["path"] if ok else "",
            b["path"] if ok else "",
            btn_off() if ok else btn_on(),
            btn_on() if ok else btn_off(),
        )
    except api_client.ApiError as exc:
        for sid in staging:
            try:
                api_client.delete_staging(sid, session_id)
            except api_client.ApiError:
                pass
        yield f"<p class='pae-msg-err'>{exc.message}</p>", "", "", btn_on(), btn_off()


def run_compare(agent: str, session_id, path_a, path_b, force_refresh, progress=gr.Progress(), extra: dict | None = None):
    yield "<p class='pae-msg-muted'>正在生成比对报告…</p>", btn_off(), btn_off()
    try:
        session_id = ensure_session(session_id)
        progress(0.15, desc="正在生成比对报告")
        payload = {"path_a": path_a, "path_b": path_b, **(extra or {})}
        result = api_client.run(agent, "compare", payload, bool(force_refresh), session_id)
        progress(1, desc="报告已生成")
        kpi = format_kpi(result.get("summary"), result.get("cache_hit", False), result.get("elapsed_ms"))
        done = "<p class='pae-msg-ok'>两侧原始数据已删除。报告仅当前会话可见。</p>"
        yield kpi + done + report_iframe(result["job_id"], result.get("artifacts") or []), btn_off(), btn_off()
    except api_client.ApiError as exc:
        yield f"<p class='pae-msg-err'>{exc.message}</p>", btn_off(), btn_on()

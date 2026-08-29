from __future__ import annotations

import html
import re
from typing import Any

from frontend import api_client

_SID_RE = re.compile(r"^[a-f0-9]{32}$")


def local_file_path(file_obj) -> str | None:
    if not file_obj:
        return None
    if isinstance(file_obj, str):
        return file_obj
    path = getattr(file_obj, "name", None) or getattr(file_obj, "path", None)
    if isinstance(file_obj, dict):
        path = file_obj.get("path") or file_obj.get("name") or path
    return str(path) if path else None


def ingest_upload(file_obj, session_id: str, on_progress=None) -> dict:
    path = local_file_path(file_obj)
    if not path:
        raise api_client.ApiError("请先选择要上传的压缩包。")
    return api_client.upload_archive(path, ensure_session(session_id), on_progress=on_progress)


def ensure_session(session_id) -> str:
    sid = str(session_id or "").strip()
    if not _SID_RE.fullmatch(sid):
        raise api_client.ApiError("会话未就绪，请刷新页面后再试。")
    return sid


def btn_on():
    import gradio as gr
    return gr.update(interactive=True)


def btn_off():
    import gradio as gr
    return gr.update(interactive=False)


def has_upload(*files) -> bool:
    return all(local_file_path(f) for f in files)


def format_progress(pct: float, text: str, indeterminate: bool = False) -> str:
    pct_i = max(0, min(100, int(round(pct * 100))))
    track_cls = "pae-progress-track pae-progress-indet" if indeterminate else "pae-progress-track"
    width = 36 if indeterminate else pct_i
    label = "处理中" if indeterminate else f"{pct_i}%"
    return f"""
    <div class="pae-progress">
      <div class="pae-progress-row">
        <span>{html.escape(text)}</span>
        <span class="pae-progress-pct">{label}</span>
      </div>
      <div class="{track_cls}"><div class="pae-progress-fill" style="width:{width}%"></div></div>
    </div>
    """


def progress_cb(progress, start: float, span: float, label: str):
    last = [-1]

    def cb(sent: int, total: int):
        frac = start + span * min(1.0, sent / max(total, 1))
        step = int(frac * 50)
        if step == last[0] and sent < total:
            return
        last[0] = step
        if progress is not None:
            mb_s = sent // (1024 * 1024)
            mb_t = max(total, 1) // (1024 * 1024)
            progress(frac, desc=f"{label} {mb_s}/{mb_t} MB")

    return cb


ICONS = {
    "cluster": "▣",
    "card": "◆",
    "fast-slow-rank": "⚡",
    "path-b": "◎",
    "new-agent-guide": "+",
}


def format_detect(result: dict[str, Any]) -> str:
    ok = result.get("ok")
    tone = "#34d399" if ok else "#f87171"
    bg = "rgba(52,211,153,0.08)" if ok else "rgba(248,113,113,0.08)"
    title = "可以生成报告" if ok else "还不能分析"
    found = result.get("found_files") or []
    missing = result.get("missing_files") or []
    found_html = "".join(
        f"<code style='display:inline-block;margin:3px 6px 3px 0;padding:3px 8px;border-radius:8px;background:#0b1220;color:#93c5fd;font-size:12px;'>{html.escape(str(x))}</code>"
        for x in found[:20]
    ) or "<span style='color:#64748b;'>无</span>"
    missing_block = ""
    if missing:
        chips = "".join(
            f"<code style='display:inline-block;margin:3px 6px 3px 0;padding:3px 8px;border-radius:8px;background:#1c1010;color:#fca5a5;font-size:12px;'>{html.escape(str(x))}</code>"
            for x in missing[:12]
        )
        missing_block = f"<div style='margin-top:10px;color:#94a3b8;font-size:13px;'>缺少 {chips}</div>"
    suggest = result.get("suggest_page")
    suggest_html = ""
    if suggest == "card":
        suggest_html = "<div style='margin-top:10px;color:#fde68a;'>建议改去「单卡分析」页。</div>"
    elif suggest == "cluster":
        suggest_html = "<div style='margin-top:10px;color:#fde68a;'>建议改去「集群分析」页。</div>"
    return f"""
    <div style="background:{bg};border:1px solid {tone}33;border-left:4px solid {tone};border-radius:16px;padding:18px 20px;">
      <div style="color:{tone};font-weight:800;margin-bottom:6px;letter-spacing:0.04em;">{title}</div>
      <div style="color:#e2e8f0;line-height:1.55;">{html.escape(str(result.get('message', '')))}</div>
      <div style="color:#8b9bb4;margin-top:8px;font-size:13px;">格式 {html.escape(str(result.get('format', '?')))} · {html.escape(str(result.get('hint', '')))}</div>
      {suggest_html}
      <div style="margin-top:12px;color:#94a3b8;font-size:13px;">当前目录看到</div>
      <div style="margin-top:6px;">{found_html}</div>
      {missing_block}
    </div>
    """


def format_kpi(summary: dict[str, Any] | None, cache_hit: bool, elapsed_ms: int | None) -> str:
    if not summary:
        return ""
    palette = ["#34d399", "#60a5fa", "#fbbf24", "#c4b5fd", "#f87171", "#22d3ee"]
    labels = {
        "rank_count": "Rank 数",
        "step_count": "Step 数",
        "avg_stage_ms": "平均 Stage (ms)",
        "compute_ratio": "计算占比",
        "comm_ratio": "通信占比",
        "free_ratio": "空闲占比",
        "stage_delta_pct": "Stage 变化 %",
        "kernel_total": "Kernel 数",
        "operator_total": "算子数",
        "rank_id": "Rank",
        "format": "格式",
    }
    cards = []
    i = 0
    for key, label in labels.items():
        if key not in summary:
            continue
        color = palette[i % len(palette)]
        i += 1
        cards.append(
            f"""<div style="flex:1;min-width:140px;background:#101827;border:1px solid rgba(148,163,184,0.14);border-radius:16px;padding:16px 18px;">
              <div style="color:#8b9bb4;font-size:12px;letter-spacing:0.04em;">{label}</div>
              <div style="font-size:24px;font-weight:800;color:{color};margin-top:6px;letter-spacing:-0.03em;">{html.escape(str(summary[key]))}</div>
            </div>"""
        )
    cache_text = "已用本地缓存" if cache_hit else "重新提取"
    elapsed = f"{elapsed_ms} ms" if elapsed_ms is not None else "-"
    return f"""
    <div style="margin:8px 0 14px;">
      <div style="display:flex;flex-wrap:wrap;gap:10px;">{''.join(cards)}</div>
      <div style="margin-top:10px;color:#8b9bb4;font-size:12px;">{cache_text} · 耗时 {elapsed}</div>
    </div>
    """


def report_iframe(job_id: str, artifacts: list[dict]) -> str:
    from frontend.file_proxy import local_file_url

    html_art = next((a for a in artifacts if a.get("kind") == "html" or str(a.get("filename", "")).endswith(".html")), None)
    if not html_art:
        return "<p style='color:#8b9bb4;'>没有 HTML 报告。</p>"
    preview = local_file_url(html_art.get("url") or "")
    if not preview:
        return "<p style='color:#f87171;'>报告已生成，但无法嵌入预览。</p>"
    extras = []
    for a in artifacts:
        href = local_file_url(a.get("url") or "", download=True)
        name = a.get("filename") or "file"
        extras.append(
            f"<a class='pae-dl' href='{html.escape(href)}' download='{html.escape(name)}' "
            f"style='color:#93c5fd;margin-right:14px;text-decoration:none;font-size:13px;'>{html.escape(name)}</a>"
        )
    frame = (
        f'<iframe class="pae-report-frame" title="报告预览" '
        f'src="{html.escape(preview)}"></iframe>'
    )
    open_link = (
        f'<a href="{html.escape(preview)}" target="_blank" '
        f'style="color:#34d399;font-weight:700;text-decoration:none;">在新标签打开完整报告 →</a>'
    )
    return f"""
    <div class="pae-report" data-job="{html.escape(job_id or "")}">
      <div style="display:flex;justify-content:space-between;align-items:center;margin:4px 0 10px;gap:12px;flex-wrap:wrap;">
        {open_link}
        <div style="color:#8b9bb4;font-size:13px;">下载 {''.join(extras)}</div>
      </div>
      <div class="pae-report-preview">
        <div class="pae-report-wait">报告加载中，请稍候…</div>
        {frame}
        <div class="pae-report-fade"></div>
      </div>
      <details class="pae-report-more">
        <summary>展开更多预览高度</summary>
      </details>
    </div>
    """


def format_jobs(jobs: list[dict]) -> str:
    if not jobs:
        return """
        <div style="background:#101827;border:1px dashed rgba(148,163,184,0.25);border-radius:16px;padding:28px;color:#8b9bb4;text-align:center;">
          本会话还没有分析任务。从「集群分析」开始上传压缩包；列表只显示你自己的任务。
        </div>
        """
    rows = ""
    for job in jobs:
        cache_flag = "缓存" if job.get("cache_hit") else "新提取"
        status = job.get("status", "")
        ok = status == "success"
        color = "#34d399" if ok else "#f87171"
        summary = job.get("summary") or {}
        extra = summary.get("avg_stage_ms", summary.get("format", ""))
        rows += f"""
        <div style="display:grid;grid-template-columns:160px 1fr 90px 80px 1fr 140px;gap:8px;padding:12px 14px;border-bottom:1px solid rgba(148,163,184,0.08);align-items:center;">
          <div style="color:#8b9bb4;font-size:12px;">{html.escape(str(job.get('created_at', '')))}</div>
          <div style="font-weight:600;">{html.escape(str(job.get('agent_type', '')))} <span style="color:#64748b;font-weight:400;">/ {html.escape(str(job.get('mode', '')))}</span></div>
          <div style="color:{color};font-size:12px;font-weight:700;">{html.escape(status)}</div>
          <div style="color:#93c5fd;font-size:12px;">{html.escape(cache_flag)}</div>
          <div style="color:#cbd5e1;font-size:13px;">{html.escape(str(extra))}</div>
          <div style="font-family:'JetBrains Mono',monospace;font-size:11px;color:#64748b;">{html.escape(str(job.get('id', '')))}</div>
        </div>
        """
    return f"""
    <div style="background:#101827;border:1px solid rgba(148,163,184,0.14);border-radius:16px;overflow:hidden;">
      <div style="display:grid;grid-template-columns:160px 1fr 90px 80px 1fr 140px;gap:8px;padding:10px 14px;color:#64748b;font-size:11px;letter-spacing:0.08em;text-transform:uppercase;border-bottom:1px solid rgba(148,163,184,0.1);">
        <div>时间</div><div>工具</div><div>状态</div><div>缓存</div><div>摘要</div><div>任务 ID</div>
      </div>
      {rows}
    </div>
    """


UPLOAD_NOTE = """
<p style="color:#9aa8bd;line-height:1.65;margin:8px 0 0;font-size:13px;">
只把<strong style="color:#e2e8f0;">分析需要的子目录</strong>打成 zip / tar.gz，不要打包整个训练任务。
数据解压后占用临时空间，<strong style="color:#34d399;">报告生成后会自动删除原始包</strong>，只保留本会话的 HTML 报告。
超过上限或识别失败也会立刻清理。报告仅当前浏览器可见，点「清除我的数据」可全部抹掉。
</p>
"""

CLUSTER_HINT = """
<div class="pae-hint">
  <strong>把下面之一打进压缩包即可</strong>
  <ul>
    <li><code>cluster.db</code>（旧版，可在根目录或 <code>cluster_analysis_output/</code> 下）</li>
    <li><code>cluster_analysis_output/cluster_analysis.db</code>（新版）</li>
    <li><code>cluster_step_trace_time.csv</code> + <code>communication_group.json</code>（TEXT）</li>
  </ul>
  <p>推荐只打包 <code>cluster_analysis_output</code>。单卡 <code>*_ascend_pt</code> 请去单卡分析。</p>
</div>
"""

CARD_HINT = """
<div class="pae-hint">
  <strong>把下面之一打进压缩包即可</strong>
  <ul>
    <li><code>*_ascend_pt</code> 或 <code>PROF_*</code></li>
    <li>其中的 <code>ASCEND_PROFILER_OUTPUT/</code></li>
    <li><code>mindstudio_insight_data.db</code> / <code>ascend_pytorch_profiler_*.db</code> / <code>kernel_details.csv</code></li>
  </ul>
  <p>推荐只打包单卡采集目录。集群 <code>cluster_analysis_output</code> 请去集群分析。</p>
</div>
"""

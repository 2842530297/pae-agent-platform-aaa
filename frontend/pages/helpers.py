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
    "cluster-analysis": "▣",
    "cluster": "▣",
    "card": "▣",
    "compare-analyzer": "⇄",
    "compare": "⇄",
    "ascend-dump-analyzer": "⧉",
    "dump": "⧉",
    "ibmc_analyzer": "⬡",
    "ibmc": "⬡",
    "kv-cache": "▤",
    "fast-slow-rank": "⚡",
    "new-agent-guide": "+",
}


def format_detect(result: dict[str, Any]) -> str:
    ok = result.get("ok")
    title = "可以生成报告" if ok else "还不能分析"
    found = result.get("found_files") or []
    missing = result.get("missing_files") or []
    found_html = "".join(
        f"<code class='pae-chip'>{html.escape(str(x))}</code>"
        for x in found[:20]
    ) or "<span class='pae-msg-muted'>无</span>"
    missing_block = ""
    if missing:
        chips = "".join(
            f"<code class='pae-chip-miss'>{html.escape(str(x))}</code>"
            for x in missing[:12]
        )
        missing_block = f"<div class='pae-detect-label'>缺少 {chips}</div>"
    suggest = result.get("suggest_page")
    suggest_html = ""
    suggest_map = {
        "compare-analyzer": "性能比对",
        "compare": "性能比对",
        "ascend-dump-analyzer": "环境 Dump",
        "dump": "环境 Dump",
        "ibmc_analyzer": "IBMC分析",
        "ibmc": "IBMC分析",
        "cluster-analysis": "集群性能分析",
    }
    if suggest in suggest_map:
        suggest_html = f"<div class='pae-detect-suggest'>建议改去「{suggest_map[suggest]}」。</div>"
    tone = "" if ok else " bad"
    return f"""
    <div class="pae-detect{tone}">
      <div class="pae-detect-title">{title}</div>
      <div class="pae-detect-msg">{html.escape(str(result.get('message', '')))}</div>
      <div class="pae-detect-meta">格式 {html.escape(str(result.get('format', '?')))} · {html.escape(str(result.get('hint', '')))}</div>
      {suggest_html}
      <div class="pae-detect-label">当前目录看到</div>
      <div style="margin-top:6px;">{found_html}</div>
      {missing_block}
    </div>
    """


def format_kpi(summary: dict[str, Any] | None, cache_hit: bool, elapsed_ms: int | None) -> str:
    if not summary:
        return ""
    palette = ["pae-kpi-v0", "pae-kpi-v1", "pae-kpi-v2", "pae-kpi-v3", "pae-kpi-v4", "pae-kpi-v5"]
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
        "verdict": "判定",
        "product_sn": "SN",
        "ibmc_version": "iBMC",
        "npu_count": "NPU 数",
        "p0": "P0",
        "p1": "P1",
        "machine_count": "机器数",
    }
    cards = []
    i = 0
    for key, label in labels.items():
        if key not in summary:
            continue
        color = palette[i % len(palette)]
        i += 1
        cards.append(
            f"""<div class="pae-kpi-card pae-kpi-tone-{i % 6}">
              <div class="pae-kpi-label">{label}</div>
              <div class="pae-kpi-val {color}">{html.escape(str(summary[key]))}</div>
            </div>"""
        )
    cache_text = "已用本地缓存" if cache_hit else "重新提取"
    elapsed = f"{elapsed_ms} ms" if elapsed_ms is not None else "-"
    return f"""
    <div class="pae-kpi-wrap">
      <div class="pae-kpi-row">{''.join(cards)}</div>
      <div class="pae-kpi-meta">{cache_text} · 耗时 {elapsed}</div>
    </div>
    """


def report_iframe(job_id: str, artifacts: list[dict]) -> str:
    from frontend.file_proxy import local_file_url

    html_art = next((a for a in artifacts if a.get("kind") == "html" or str(a.get("filename", "")).endswith(".html")), None)
    if not html_art:
        return "<p class='pae-msg-muted'>没有 HTML 报告。</p>"
    preview = local_file_url(html_art.get("url") or "")
    if not preview:
        return "<p class='pae-msg-err'>报告已生成，但无法嵌入预览。</p>"
    extras = []
    for a in artifacts:
        href = local_file_url(a.get("url") or "", download=True)
        name = a.get("filename") or "file"
        extras.append(
            f"<a class='pae-dl' href='{html.escape(href)}' download='{html.escape(name)}'>{html.escape(name)}</a>"
        )
    frame = (
        f'<iframe class="pae-report-frame" title="报告预览" '
        f'src="{html.escape(preview)}"></iframe>'
    )
    open_link = (
        f'<a class="pae-open" href="{html.escape(preview)}" target="_blank">'
        f"在新标签打开完整报告 →</a>"
    )
    return f"""
    <div class="pae-report" data-job="{html.escape(job_id or "")}">
      <div class="pae-report-bar">
        {open_link}
        <div class="dl-label">下载 {''.join(extras)}</div>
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
        <div class="pae-jobs-empty">
          <div class="pae-jobs-empty-mark">◇</div>
          <p>本会话还没有分析任务</p>
          <span>从左侧打开工具并上传压缩包后，任务会出现在这里。</span>
        </div>
        """
    rows = ""
    for job in jobs:
        cache_flag = "缓存" if job.get("cache_hit") else "新提取"
        status = job.get("status", "")
        ok = status == "success"
        summary = job.get("summary") or {}
        extra = summary.get("avg_stage_ms", summary.get("format", ""))
        rows += f"""
        <div class="pae-jobs-row">
          <div class="muted">{html.escape(str(job.get('created_at', '')))}</div>
          <div style="font-weight:600;">{html.escape(str(job.get('agent_type', '')))} <span class="mode">/ {html.escape(str(job.get('mode', '')))}</span></div>
          <div><span class="pae-pill {'ok' if ok else 'bad'}">{html.escape(status)}</span></div>
          <div class="cache">{html.escape(cache_flag)}</div>
          <div class="extra">{html.escape(str(extra))}</div>
          <div class="jid">{html.escape(str(job.get('id', '')))}</div>
        </div>
        """
    return f"""
    <div class="pae-jobs">
      <div class="pae-jobs-head">
        <div>时间</div><div>工具</div><div>状态</div><div>缓存</div><div>摘要</div><div>任务 ID</div>
      </div>
      {rows}
    </div>
    """


UPLOAD_NOTE = """
<p class="pae-upload-note">
只把<strong>分析需要的子目录</strong>打成 zip / tar.gz，不要打包整个训练任务。
数据解压后占用临时空间，<strong class="ok">报告生成后会自动删除原始包</strong>，只保留本会话的 HTML 报告。
超过上限或识别失败也会立刻清理。报告仅当前浏览器可见，点「清除我的数据」可全部抹掉。
</p>
"""

CLUSTER_HINT = """
<div class="pae-hint">
  <strong>把下面之一打进压缩包即可</strong>
  <ul>
    <li><code>cluster_analysis_output/</code>（推荐，含 <code>cluster_analysis.db</code>）</li>
    <li><code>cluster_analysis.db</code></li>
    <li><code>cluster_step_trace_time.csv</code> + <code>communication_group.json</code>（TEXT）</li>
  </ul>
  <p>Rank profiling 请用「单卡 / 双卡」分节。</p>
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
  <p>推荐只打包单卡采集目录。集群输出请用「单集群 / 双集群」分节。</p>
</div>
"""

COMPARE_HINT = """
<div class="pae-hint">
  <strong>把下面之一打进压缩包即可</strong>
  <ul>
    <li><code>performance_comparison_result_*.xlsx</code>（msprof-analyze compare 输出）</li>
    <li>含该 xlsx 的目录</li>
  </ul>
  <p>xlsx 本身已是比对结果，本页只需上传一份。</p>
</div>
"""

DUMP_HINT = """
<div class="pae-hint">
  <strong>把下面之一打进压缩包即可</strong>
  <ul>
    <li><code>msprechecker_dumped.json</code> 或其它 dump JSON</li>
    <li>含 <code>system</code> / <code>ascend</code> / <code>env</code> / <code>_meta</code> 字段的采集结果</li>
  </ul>
  <p>两侧压缩包各放一份 dump JSON。采集脚本请在 NPU 服务器上运行，本页只做分析与比对。</p>
</div>
"""

IBMC_HINT = """
<div class="pae-hint">
  <strong>把下面之一打进压缩包即可</strong>
  <ul>
    <li>机器目录（如 <code>HuaKunAT3500G3_SN_时间戳/</code>），内含 <code>dump_info/</code></li>
    <li>直接含 <code>dump_info/AppDump</code> 与 <code>dump_info/RTOSDump</code> 的一键收集目录</li>
    <li><code>dump_info</code> 目录本身</li>
  </ul>
  <p>两侧压缩包各放一台机器的一键收集。采集请在机器侧完成，本页只做分析与比对。Ascend dump JSON 请用「环境 Dump」。</p>
</div>
"""

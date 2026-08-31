from __future__ import annotations

import gradio as gr

from frontend import api_client
from frontend.pages.helpers import ICONS, ensure_session, format_jobs, format_kpi, report_iframe
from frontend.theme import HOME_HERO


def _agent_cards_html(agents: list[dict]) -> str:
    if not agents:
        return "<p class='pae-msg-err'>无法加载工具列表，请确认后端已启动。</p>"
    cards = []
    for a in agents:
        ready = a.get("status") == "ready"
        badge = "可用" if ready else "即将上线"
        badge_cls = "pae-agent-badge" if ready else "pae-agent-badge soon"
        page_id = str(a.get("page_id") or a.get("id") or "")
        clickable = f' data-page="{page_id}" role="link" tabindex="0"' if ready and page_id else ""
        soon_cls = "" if ready else " is-soon"
        open_hint = "<p class='pae-agent-open'>打开页面 <span>→</span></p>" if ready else ""
        cards.append(
            f"""
            <div class="pae-agent-card{soon_cls}"{clickable}>
              <div class="pae-agent-top">
                <div class="pae-agent-name-row">
                  <div class="pae-agent-icon">{ICONS.get(a.get('id'), '•')}</div>
                  <div class="pae-agent-name">{a.get('name')}</div>
                </div>
                <span class="{badge_cls}">{badge}</span>
              </div>
              <p class="pae-agent-desc">{a.get('description')}</p>
              <p class="pae-agent-fit">适合 {a.get('suitable_for') or '—'}</p>
              {open_hint}
            </div>
            """
        )
    return f"<div class='pae-agent-grid'>{''.join(cards)}</div>"


def _job_choices(jobs: list[dict]) -> list[tuple[str, str]]:
    choices = []
    for j in jobs:
        if j.get("status") != "success":
            continue
        jid = str(j.get("id") or "")
        kind = f"{j.get('agent_type') or ''} / {j.get('mode') or ''}".strip(" /")
        when = str(j.get("created_at") or "")
        label = "  ·  ".join(x for x in (kind, when, jid) if x)
        choices.append((label or jid, jid))
    return choices


def refresh_home(session_id):
    try:
        session_id = ensure_session(session_id)
        agents = api_client.list_agents()
        jobs = api_client.list_jobs(20, session_id)
        return _agent_cards_html(agents), format_jobs(jobs), gr.update(choices=_job_choices(jobs))
    except api_client.ApiError as exc:
        err = f"<p class='pae-msg-err'>{exc.message}</p>"
        return err, err, gr.update(choices=[])


def open_job(session_id, choice: str):
    if not choice:
        return "请先选择一条任务。"
    job_id = str(choice).split("|", 1)[0].strip()
    try:
        job = api_client.get_job(job_id, ensure_session(session_id))
    except api_client.ApiError as exc:
        return f"<p class='pae-msg-err'>{exc.message}</p>"
    return format_kpi(job.get("summary"), job.get("cache_hit", False), job.get("elapsed_ms")) + report_iframe(
        job_id, job.get("artifacts") or []
    )


def wipe_my_data(session_id):
    try:
        session_id = ensure_session(session_id)
        api_client.wipe_session(session_id)
        agents = api_client.list_agents()
        empty = format_jobs([])
        return _agent_cards_html(agents), empty, gr.update(choices=[]), "<p class='pae-msg-ok'>本会话的上传、缓存和报告已全部删除。</p>"
    except api_client.ApiError as exc:
        err = f"<p class='pae-msg-err'>{exc.message}</p>"
        return err, err, gr.update(choices=[]), err


def build_home(session):
    with gr.Column(visible=True, elem_classes=["pae-page"]) as page:
        gr.HTML(HOME_HERO)
        cards = gr.HTML()
        with gr.Row(elem_classes=["pae-toolbar"], equal_height=True):
            refresh = gr.Button("刷新列表", elem_classes=["ghost-btn"], scale=1, min_width=0)
            wipe = gr.Button("清除我的数据", elem_classes=["danger-btn"], scale=1, min_width=0)
        gr.HTML("<div class='pae-section-label'>本会话任务（仅自己可见）</div>")
        jobs_html = gr.HTML()
        with gr.Row(elem_id="pae-job-row"):
            job_pick = gr.Dropdown(
                label="回看本会话报告",
                choices=[],
                interactive=True,
                filterable=True,
                container=True,
                elem_id="pae-job-pick",
            )
            open_btn = gr.Button("打开该任务报告", elem_classes=["tool-btn"], scale=0, min_width=160)
        job_view = gr.HTML(elem_classes=["pae-result"])
        refresh.click(refresh_home, inputs=[session], outputs=[cards, jobs_html, job_pick])
        open_btn.click(open_job, inputs=[session, job_pick], outputs=[job_view])
        wipe.click(wipe_my_data, inputs=[session], outputs=[cards, jobs_html, job_pick, job_view])
    return page, (refresh_home, [cards, jobs_html, job_pick])

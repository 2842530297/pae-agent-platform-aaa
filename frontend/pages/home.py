from __future__ import annotations

import gradio as gr

from frontend import api_client
from frontend.pages.helpers import ICONS, ensure_session, format_jobs, format_kpi, report_iframe
from frontend.theme import HOME_HERO


def _agent_cards_html(agents: list[dict]) -> str:
    if not agents:
        return "<p style='color:#f87171;'>无法加载工具列表，请确认后端已启动。</p>"
    cards = []
    for a in agents:
        ready = a.get("status") == "ready"
        badge = "可用" if ready else "即将上线"
        badge_color = "#34d399" if ready else "#fbbf24"
        cards.append(
            f"""
            <div style="background:linear-gradient(180deg,#182236,#121a2b);border:1px solid rgba(148,163,184,0.14);border-radius:18px;padding:20px 20px 18px;min-height:168px;box-shadow:0 12px 28px rgba(0,0,0,0.18);">
              <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;">
                <div style="display:flex;align-items:center;gap:10px;">
                  <div style="width:36px;height:36px;border-radius:10px;background:rgba(52,211,153,0.12);color:#6ee7b7;display:flex;align-items:center;justify-content:center;font-size:18px;">{ICONS.get(a.get('id'), '•')}</div>
                  <div style="font-size:18px;font-weight:800;color:#f8fafc;">{a.get('name')}</div>
                </div>
                <span style="color:{badge_color};font-size:11px;border:1px solid {badge_color}66;background:{badge_color}14;padding:4px 10px;border-radius:999px;font-weight:700;">{badge}</span>
              </div>
              <p style="color:#b7c3d6;margin:14px 0 10px;line-height:1.55;font-size:14px;">{a.get('description')}</p>
              <p style="color:#64748b;font-size:12px;margin:0;">适合 {a.get('suitable_for') or '—'}</p>
            </div>
            """
        )
    return f"<div style='display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:16px;margin-top:8px;'>{''.join(cards)}</div>"


def _job_choices(jobs: list[dict]) -> list[str]:
    choices = []
    for j in jobs:
        if j.get("status") == "success":
            choices.append(f"{j['id']} | {j.get('agent_type')} / {j.get('mode')} | {j.get('created_at')}")
    return choices


def refresh_home(session_id):
    try:
        session_id = ensure_session(session_id)
        agents = api_client.list_agents()
        jobs = api_client.list_jobs(20, session_id)
        return _agent_cards_html(agents), format_jobs(jobs), gr.update(choices=_job_choices(jobs))
    except api_client.ApiError as exc:
        err = f"<p style='color:#f87171;'>{exc.message}</p>"
        return err, err, gr.update(choices=[])


def open_job(session_id, choice: str):
    if not choice:
        return "请先选择一条任务。"
    job_id = str(choice).split("|", 1)[0].strip()
    try:
        job = api_client.get_job(job_id, ensure_session(session_id))
    except api_client.ApiError as exc:
        return f"<p style='color:#f87171;'>{exc.message}</p>"
    return format_kpi(job.get("summary"), job.get("cache_hit", False), job.get("elapsed_ms")) + report_iframe(
        job_id, job.get("artifacts") or []
    )


def wipe_my_data(session_id):
    try:
        session_id = ensure_session(session_id)
        api_client.wipe_session(session_id)
        agents = api_client.list_agents()
        empty = format_jobs([])
        return _agent_cards_html(agents), empty, gr.update(choices=[]), "<p style='color:#34d399;'>本会话的上传、缓存和报告已全部删除。</p>"
    except api_client.ApiError as exc:
        err = f"<p style='color:#f87171;'>{exc.message}</p>"
        return err, err, gr.update(choices=[]), err


def build_home(session):
    with gr.Column(visible=True, elem_classes=["pae-page"]) as page:
        gr.HTML(HOME_HERO)
        cards = gr.HTML()
        with gr.Row():
            to_cluster = gr.Button("打开集群分析", variant="primary", elem_classes=["primary-btn"])
            to_card = gr.Button("打开单卡分析", elem_classes=["ghost-btn"])
            refresh = gr.Button("刷新列表", elem_classes=["ghost-btn"])
            wipe = gr.Button("清除我的数据", elem_classes=["ghost-btn"])
        gr.HTML("<div style='margin:18px 0 8px;font-size:13px;letter-spacing:0.12em;color:#8b9bb4;font-weight:700;'>本会话任务（仅自己可见）</div>")
        jobs_html = gr.HTML()
        with gr.Row(elem_id="pae-job-row"):
            job_pick = gr.Dropdown(
                label="回看本会话报告",
                choices=[],
                interactive=True,
                filterable=True,
                elem_id="pae-job-pick",
            )
            open_btn = gr.Button("打开该任务报告", elem_classes=["primary-btn"], variant="primary", scale=0, min_width=160)
        job_view = gr.HTML(elem_classes=["pae-result"])
        refresh.click(refresh_home, inputs=[session], outputs=[cards, jobs_html, job_pick])
        open_btn.click(open_job, inputs=[session, job_pick], outputs=[job_view])
        wipe.click(wipe_my_data, inputs=[session], outputs=[cards, jobs_html, job_pick, job_view])
    return page, to_cluster, to_card, (refresh_home, [cards, jobs_html, job_pick])

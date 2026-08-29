from __future__ import annotations

import os
import re
import sys
from pathlib import Path
from uuid import uuid4

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import gradio as gr

from frontend.pages.cluster import build_cluster
from frontend.pages.home import build_home, refresh_home
from frontend.pages.single_card import build_card
from frontend.theme import CUSTOM_CSS, HEAD, NAV_BRAND, make_theme

_SID_RE = re.compile(r"^[a-f0-9]{32}$")
_SAVE_SID_JS = """
(sid) => {
  if (window.paeWriteSid) window.paeWriteSid(sid || '');
}
"""


def _show(page: str):
    return (
        gr.update(visible=page == "home"),
        gr.update(visible=page == "cluster"),
        gr.update(visible=page == "card"),
    )


def build_app() -> gr.Blocks:
    with gr.Blocks(
        title="PAE Agent Platform",
        css=CUSTOM_CSS,
        theme=make_theme(),
        head=HEAD,
        fill_height=True,
        fill_width=True,
        analytics_enabled=False,
    ) as demo:
        sid_box = gr.Textbox(visible=False, elem_id="pae-sid-box")
        with gr.Row(elem_id="pae-shell"):
            with gr.Column(scale=1, min_width=240, elem_id="pae-nav"):
                gr.HTML(NAV_BRAND)
                nav_home = gr.Button("工作台", elem_id="nav-home", elem_classes=["nav-btn", "is-active"])
                nav_cluster = gr.Button("集群分析", elem_id="nav-cluster", elem_classes=["nav-btn"])
                nav_card = gr.Button("单卡分析", elem_id="nav-card", elem_classes=["nav-btn"])
                gr.HTML("<div class='nav-note'>数据按浏览器标签页隔离。刷新保持同一会话，关闭标签即换新。</div>")
            with gr.Column(scale=5, elem_id="pae-main"):
                with gr.Row(elem_id="pae-topbar"):
                    theme_btn = gr.Button("☀", elem_id="pae-theme-toggle", size="sm")
                home_page, home_to_cluster, home_to_card, home_load = build_home(sid_box)
                cluster_page, cluster_to_card = build_cluster(sid_box)
                card_page, card_to_cluster = build_card(sid_box)

        def _boot(current: str | None = None):
            raw = str(current or "").strip()
            sid = raw if _SID_RE.fullmatch(raw) else uuid4().hex
            cards, jobs, pick = refresh_home(sid)
            return sid, cards, jobs, pick

        demo.load(
            _boot,
            inputs=[sid_box],
            outputs=[sid_box, *home_load[1]],
            js="""
            (current) => {
              if (window.paeApplyTheme) {
                var t = 'dark';
                try { if (localStorage.getItem('paeTheme') === 'light') t = 'light'; } catch (e) {}
                window.paeApplyTheme(t);
              }
              const stored = (window.paeReadSid && window.paeReadSid()) || '';
              return [stored || current || ''];
            }
            """,
        ).then(
            fn=None,
            inputs=[sid_box],
            js=_SAVE_SID_JS,
        )
        outs = [home_page, cluster_page, card_page]
        kw = dict(outputs=outs, show_progress="hidden")
        nav_home.click(lambda: _show("home"), js="() => { window.paeGo('home'); }", **kw)
        nav_cluster.click(lambda: _show("cluster"), js="() => { window.paeGo('cluster'); }", **kw)
        nav_card.click(lambda: _show("card"), js="() => { window.paeGo('card'); }", **kw)
        home_to_cluster.click(lambda: _show("cluster"), js="() => { window.paeGo('cluster'); }", **kw)
        home_to_card.click(lambda: _show("card"), js="() => { window.paeGo('card'); }", **kw)
        cluster_to_card.click(lambda: _show("card"), js="() => { window.paeGo('card'); }", **kw)
        card_to_cluster.click(lambda: _show("cluster"), js="() => { window.paeGo('cluster'); }", **kw)
        theme_btn.click(
            fn=None,
            js="() => { if (window.paeToggleTheme) window.paeToggleTheme(); }",
            show_progress="hidden",
        )
    return demo


def create_server():
    """Gradio UI plus same-origin `/pae-files` proxy (preview iframe + download)."""
    from fastapi import FastAPI

    from frontend.file_proxy import router as file_router

    parent = FastAPI(docs_url=None, redoc_url=None)
    parent.include_router(file_router)
    demo = build_app()
    return gr.mount_gradio_app(
        parent,
        demo,
        path="/",
        max_file_size=int(os.environ.get("MAX_UPLOAD_BYTES", str(2 * 1024 * 1024 * 1024))),
        show_api=False,
        ssr_mode=False,
        server_name=os.environ.get("GRADIO_SERVER_NAME", "0.0.0.0"),
        server_port=int(os.environ.get("GRADIO_SERVER_PORT", "3000")),
    )


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        create_server(),
        host=os.environ.get("GRADIO_SERVER_NAME", "0.0.0.0"),
        port=int(os.environ.get("GRADIO_SERVER_PORT", "3000")),
        forwarded_allow_ips="*",
    )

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

from frontend.pages.cluster_analysis import build_cluster_analysis
from frontend.pages.compare import build_compare
from frontend.pages.dump import build_dump
from frontend.pages.home import build_home, refresh_home
from frontend.pages.ibmc import build_ibmc
from frontend.pages.kv_cache import build_kv_cache
from frontend.theme import CUSTOM_CSS, HEAD, NAV_BRAND, make_theme

_SID_RE = re.compile(r"^[a-f0-9]{32}$")
_SAVE_SID_JS = """
(sid) => {
  if (window.paeWriteSid) window.paeWriteSid(sid || '');
}
"""

PAGES = ("home", "cluster-analysis", "compare-analyzer", "ascend-dump-analyzer", "ibmc_analyzer", "kv-cache")


def _show(page: str):
    return tuple(gr.update(visible=page == name) for name in PAGES)


def build_app() -> gr.Blocks:
    with gr.Blocks(
        title="昇启AI agent平台",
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
                nav_home = gr.Button("工作台", elem_id="nav-home", elem_classes=["nav-btn", "nav-overview", "is-active"])
                gr.HTML("<div class='nav-section' aria-hidden='true'></div>", elem_classes=["nav-section-wrap"])
                nav_cluster = gr.Button("集群性能分析", elem_id="nav-cluster-analysis", elem_classes=["nav-btn"])
                nav_prof = gr.Button("AI负载分析", elem_id="nav-profiling-ai", elem_classes=["nav-btn"])
                nav_compare = gr.Button("性能比对", elem_id="nav-compare-analyzer", elem_classes=["nav-btn"])
                nav_dump = gr.Button("环境 Dump", elem_id="nav-ascend-dump-analyzer", elem_classes=["nav-btn"])
                nav_ibmc = gr.Button("IBMC分析", elem_id="nav-ibmc_analyzer", elem_classes=["nav-btn"])
                nav_kv = gr.Button("显存计算", elem_id="nav-kv-cache", elem_classes=["nav-btn"])
                gr.HTML("<div class='nav-note'>按 Skill 分工具。数据按浏览器标签页隔离。刷新保持同一会话，关闭标签即换新。</div>")
            with gr.Column(scale=5, elem_id="pae-main"):
                with gr.Row(elem_id="pae-topbar"):
                    theme_btn = gr.Button("☀", elem_id="pae-theme-toggle", size="sm")
                home_page, home_load = build_home(sid_box)
                cluster_page = build_cluster_analysis(sid_box)
                compare_page = build_compare(sid_box)
                dump_page = build_dump(sid_box)
                ibmc_page = build_ibmc(sid_box)
                kv_page = build_kv_cache()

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
        outs = [home_page, cluster_page, compare_page, dump_page, ibmc_page, kv_page]
        kw = dict(outputs=outs, show_progress="hidden")
        nav_home.click(lambda: _show("home"), js="() => { window.paeGo('home'); }", **kw)
        nav_cluster.click(lambda: _show("cluster-analysis"), js="() => { window.paeGo('cluster-analysis'); }", **kw)
        nav_prof.click(
            fn=None,
            js="() => { window.location.href = '/profiling-ai/'; }",
            show_progress="hidden",
        )
        nav_compare.click(lambda: _show("compare-analyzer"), js="() => { window.paeGo('compare-analyzer'); }", **kw)
        nav_dump.click(lambda: _show("ascend-dump-analyzer"), js="() => { window.paeGo('ascend-dump-analyzer'); }", **kw)
        nav_ibmc.click(lambda: _show("ibmc_analyzer"), js="() => { window.paeGo('ibmc_analyzer'); }", **kw)
        nav_kv.click(lambda: _show("kv-cache"), js="() => { window.paeGo('kv-cache'); }", **kw)
        theme_btn.click(
            fn=None,
            js="() => { if (window.paeToggleTheme) window.paeToggleTheme(); }",
            show_progress="hidden",
        )
    return demo


def create_server():
    """Gradio UI plus same-origin `/pae-files` proxy (preview iframe + download)."""
    from fastapi import FastAPI

    from frontend.chat_proxy import router as chat_router
    from frontend.file_proxy import router as file_router

    parent = FastAPI(docs_url=None, redoc_url=None)
    parent.include_router(chat_router)
    web = Path(__file__).resolve().parent / "static" / "profiling-ai"
    if web.is_dir():
        from fastapi.staticfiles import StaticFiles

        parent.mount("/profiling-ai", StaticFiles(directory=str(web), html=True), name="profiling-ai")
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

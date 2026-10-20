"""Gradio host around the existing three-column shell.

Blocks only mount the current page (nav + stage + chat). Static assets
and the LLM chat proxy stay on the FastAPI parent.
"""
from __future__ import annotations

import os
import re
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import gradio as gr
import httpx
from fastapi import FastAPI, Request
from fastapi.responses import HTMLResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles

from frontend.chat_proxy import router as chat_router
from frontend.host_analysis_api import router as host_analysis_router
from frontend.static_cache import (
    HTML_NO_STORE,
    QUERY_KEY,
    StaticCache,
    apply_cache_headers,
    read_response_body,
)

FRONT = Path(__file__).resolve().parent
SHELL = FRONT / "shell"
WORKLOAD = FRONT / "workload-analysis"
KVAPP = FRONT / "kv-calculator"
SCHEDAPP = FRONT / "vllm-scheduler"
HOSTAPP = FRONT / "host-analysis"
MODELAPP = FRONT / "vllm-model-visualize"
DAILYAPP = FRONT / "community-daily"
GUIDE = FRONT / "guide"
AGENT = FRONT / "agent"
QUERY = FRONT / "query"
SKILLS = ROOT / "skills"

# Morning snapshot published by hucheng-star/vllm-ascend-monitor.
# The Windows task pushes data/state.json at 07:00 Shanghai; this process
# caches the body so each page view does not hit GitHub.
_SNAPSHOT_URL = (
    "https://raw.githubusercontent.com/hucheng-star/vllm-ascend-monitor/main/data/state.json"
)
_SNAPSHOT_TTL_S = 600
_SNAPSHOT_MIN_REFRESH_S = 30
_snapshot_cache: dict[str, object] = {"at": 0.0, "body": b""}


async def _community_daily_snapshot(refresh: bool) -> Response:
    now = time.monotonic()
    cached = _snapshot_cache["body"]
    age = now - float(_snapshot_cache["at"])
    if isinstance(cached, bytes) and cached and age < (_SNAPSHOT_MIN_REFRESH_S if refresh else _SNAPSHOT_TTL_S):
        return Response(content=cached, media_type="application/json", headers={"Cache-Control": "no-store"})
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(30.0, connect=10.0), follow_redirects=True) as client:
            resp = await client.get(_SNAPSHOT_URL, headers={"User-Agent": "pae-community-daily", "Accept": "application/json"})
            resp.raise_for_status()
    except httpx.HTTPError:
        if isinstance(cached, bytes) and cached:
            return Response(content=cached, media_type="application/json", headers={"Cache-Control": "no-store"})
        return Response(
            content=b'{"error":"snapshot unavailable"}',
            status_code=502,
            media_type="application/json",
            headers={"Cache-Control": "no-store"},
        )
    body = resp.content
    _snapshot_cache["at"] = now
    _snapshot_cache["body"] = body
    return Response(content=body, media_type="application/json", headers={"Cache-Control": "no-store"})


# Cached iframe src from older shells.
_LEGACY_PREFIX = (
    ("/profiling-ai", "/workload-analysis"),
    ("/kv-app", "/kv-calculator"),
)

HEAD_TEMPLATE = """
<link rel="stylesheet" href="__SHELL_CSS__">
<style>
html, body {
  background:var(--page-bg)!important;
  color:var(--fg)!important;
}
.gradio-container, .gradio-container .prose {
  color:var(--fg)!important;
}
</style>
<script>
(function () {
  try {
    var t = localStorage.getItem('paeTheme');
    var dark = t === 'dark';
    document.documentElement.classList.add(dark ? 'pae-theme-dark' : 'pae-theme-light');
    document.documentElement.classList.toggle('dark', dark);
    if (localStorage.getItem('paeNavCollapsed') === '1') document.documentElement.classList.add('nav-collapsed');
    if (localStorage.getItem('paeChatCollapsed') === '1') document.documentElement.classList.add('chat-collapsed');
    var cw = parseInt(localStorage.getItem('paeChatW'), 10);
    if (cw >= 240 && cw <= 900) document.documentElement.style.setProperty('--chat-w', cw + 'px');
  } catch (e) {
    document.documentElement.classList.add('pae-theme-light');
  }
})();
</script>
<script src="__QUERY_JS__"></script>
<script src="__GROUP_JS__"></script>
<script src="__QUERY_HOST__"></script>
<script src="__GROUP_HOST__"></script>
<script src="__HOST_TRACE_HOST__"></script>
<script src="__SHELL_JS__" defer></script>
<script src="__AGENT_MD__" defer></script>
<script src="__AGENT_JS__" defer></script>
"""

GRADIO_CSS = """
footer, .footer, .built-with { display: none !important; }
.gradio-container {
  max-width: none !important;
  width: 100% !important;
  height: 100vh !important;
  height: 100dvh !important;
  padding: 0 !important;
  margin: 0 !important;
  background: var(--page-bg) !important;
  --body-text-color: var(--fg) !important;
  color: var(--fg) !important;
}
.gradio-container .prose #pae-html,
.gradio-container .prose #pae-html #pae-shell,
.gradio-container .prose #pae-html #pae-shell .pae-chat-msg,
.gradio-container .prose #pae-html #pae-shell .pae-chat-msg.md,
.gradio-container .prose #pae-html #pae-shell .pae-chat-msg.md * {
  color: var(--fg) !important;
}
.gradio-container .prose a,
.gradio-container .prose #pae-html a,
.gradio-container .prose #pae-html #pae-shell a {
  text-decoration: none !important;
}
.gradio-container .prose #pae-html #pae-shell #topTitle,
.gradio-container .prose #pae-html #pae-shell .chat-head,
.gradio-container .prose #pae-html #pae-shell .chat-head-title,
.gradio-container .prose #pae-html #pae-shell .home-hero h1,
.gradio-container .prose #pae-html #pae-shell .home-group-card h2,
.gradio-container .prose #pae-html #pae-shell .home-modal-box h3,
.gradio-container .prose #pae-html #pae-shell .home-import-title strong,
.gradio-container .prose #pae-html #pae-shell .pae-chat-msg.md h1,
.gradio-container .prose #pae-html #pae-shell .pae-chat-msg.md h2,
.gradio-container .prose #pae-html #pae-shell .pae-chat-msg.md h3 {
  color: var(--heading) !important;
}
.gradio-container .prose #pae-html #pae-shell .home-visit-stats {
  color: var(--fg3) !important;
}
.gradio-container .prose #pae-html #pae-shell .home-visit-stats b {
  color: var(--fg2) !important;
  font-weight: 600 !important;
}
.gradio-container .prose #pae-html #pae-shell .pae-chat-form textarea:placeholder-shown {
  color: var(--placeholder) !important;
  -webkit-text-fill-color: var(--placeholder) !important;
}
.gradio-container .prose #pae-html #pae-shell .pae-chat-form textarea:not(:placeholder-shown),
.gradio-container .prose #pae-html #pae-shell .pae-chat-form textarea:focus:not(:placeholder-shown) {
  color: var(--input-fg) !important;
  -webkit-text-fill-color: var(--input-fg) !important;
}
.gradio-container .prose #pae-html #pae-shell .pae-chat-form textarea::placeholder,
.gradio-container .prose #pae-html #pae-shell .pae-chat-form textarea::-webkit-input-placeholder {
  color: var(--placeholder) !important;
  opacity: 1 !important;
  -webkit-text-fill-color: var(--placeholder) !important;
}
.gradio-container .contain,
.gradio-container .main,
.gradio-container .wrap,
.gradio-container .column,
.gradio-container .block,
.gradio-container .gap,
.gradio-container .form,
.gradio-container .prose,
.gradio-container .fillable,
#pae-html,
#pae-html > * {
  max-width: none !important;
  width: 100% !important;
  height: 100% !important;
  min-height: 0 !important;
  padding: 0 !important;
  margin: 0 !important;
  border: none !important;
  box-shadow: none !important;
  background: transparent !important;
  overflow: hidden !important;
}
#pae-html > #pae-shell {
  padding: 18px 24px !important;
  gap: 28px !important;
  box-sizing: border-box !important;
}
"""


def _shell_inner() -> str:
    text = (SHELL / "index.html").read_text(encoding="utf-8")
    match = re.search(r"<body[^>]*>([\s\S]*)</body>", text, re.I)
    if not match:
        raise RuntimeError("frontend/shell/index.html missing <body>")
    return re.sub(r"<script\b[\s\S]*?</script>", "", match.group(1), flags=re.I).strip()


def _render_head(cache: StaticCache) -> str:
    return (
        HEAD_TEMPLATE.replace("__SHELL_CSS__", cache.url("/shell/shell.css"))
        .replace("__QUERY_JS__", cache.url("/query/core.js"))
        .replace("__GROUP_JS__", cache.url("/query/group.js"))
        .replace("__QUERY_HOST__", cache.url("/query/host.js"))
        .replace("__GROUP_HOST__", cache.url("/query/group_host.js"))
        .replace("__HOST_TRACE_HOST__", cache.url("/query/host_host.js"))
        .replace("__SHELL_JS__", cache.url("/shell/shell.js"))
        .replace("__AGENT_MD__", cache.url("/agent/md.js"))
        .replace("__AGENT_JS__", cache.url("/agent/dist/agent.bundle.js"))
    )


def _html_component(markup: str):
    kwargs = {"value": markup, "elem_id": "pae-html"}
    for extra in ({"container": False, "padding": False}, {"container": False}, {}):
        try:
            return gr.HTML(**kwargs, **extra)
        except TypeError:
            continue
    return gr.HTML(markup)


def build_blocks(head: str) -> gr.Blocks:
    with gr.Blocks(
        title="AI可视化负载分析平台",
        css=GRADIO_CSS,
        head=head,
        fill_height=True,
        analytics_enabled=False,
    ) as demo:
        _html_component(_shell_inner())
    return demo


def _mount_gradio(parent: FastAPI, demo: gr.Blocks) -> FastAPI:
    kwargs = {
        "show_api": False,
        "app_kwargs": {"redirect_slashes": False},
    }
    try:
        return gr.mount_gradio_app(parent, demo, path="/", ssr_mode=False, **kwargs)
    except TypeError:
        try:
            return gr.mount_gradio_app(parent, demo, path="/", ssr_mode=False)
        except TypeError:
            return gr.mount_gradio_app(parent, demo, path="/")


def create_app() -> FastAPI:
    cache = StaticCache(
        [
            ("/shell", SHELL),
            ("/agent", AGENT),
            ("/query", QUERY),
            ("/workload-analysis", WORKLOAD),
            ("/kv-calculator", KVAPP),
            ("/vllm-scheduler", SCHEDAPP),
            ("/host-analysis", HOSTAPP),
            ("/vllm-model-visualize", MODELAPP),
            ("/community-daily", DAILYAPP),
            ("/guide", GUIDE),
        ]
    )
    app = FastAPI(
        title="AI可视化负载分析平台",
        docs_url=None,
        redoc_url=None,
        redirect_slashes=False,
    )
    app.include_router(chat_router)
    app.include_router(host_analysis_router)

    @app.get("/health")
    def health():
        return {"ok": True, "service": "pae-frontend"}

    @app.get("/api/v1/community-daily/snapshot")
    async def community_daily_snapshot(refresh: int = 0):
        return await _community_daily_snapshot(bool(refresh))

    @app.middleware("http")
    async def legacy_static(request: Request, call_next):
        path = request.scope.get("path") or ""
        for old, new in _LEGACY_PREFIX:
            if path == old or path.startswith(old + "/"):
                dest = new + path[len(old):]
                if dest == new:
                    dest += "/"
                qs = request.scope.get("query_string") or b""
                if qs:
                    dest = dest + "?" + qs.decode("latin-1")
                return RedirectResponse(dest, status_code=307)
        return await call_next(request)

    if WORKLOAD.is_dir():
        app.mount("/workload-analysis", StaticFiles(directory=str(WORKLOAD), html=True), name="workload-analysis")
    if KVAPP.is_dir():
        app.mount("/kv-calculator", StaticFiles(directory=str(KVAPP), html=True), name="kv-calculator")
    if SCHEDAPP.is_dir():
        app.mount("/vllm-scheduler", StaticFiles(directory=str(SCHEDAPP), html=True), name="vllm-scheduler")
    if HOSTAPP.is_dir():
        app.mount("/host-analysis", StaticFiles(directory=str(HOSTAPP), html=True), name="host-analysis")
    if MODELAPP.is_dir():
        app.mount("/vllm-model-visualize", StaticFiles(directory=str(MODELAPP), html=True), name="vllm-model-visualize")
    if DAILYAPP.is_dir():
        app.mount("/community-daily", StaticFiles(directory=str(DAILYAPP), html=True), name="community-daily")
    if GUIDE.is_dir():
        app.mount("/guide", StaticFiles(directory=str(GUIDE), html=True), name="guide")
    if AGENT.is_dir():
        app.mount("/agent", StaticFiles(directory=str(AGENT)), name="agent")
    if SHELL.is_dir():
        app.mount("/shell", StaticFiles(directory=str(SHELL)), name="shell")
    if QUERY.is_dir():
        app.mount("/query", StaticFiles(directory=str(QUERY)), name="query")
    if SKILLS.is_dir():
        app.mount("/skills", StaticFiles(directory=str(SKILLS)), name="skills")

    @app.middleware("http")
    async def gradio_root(request: Request, call_next):
        # Gradio mounted at "/" only matches "//"; keep the browser URL at "/".
        if request.scope.get("path") == "/":
            request.scope["path"] = "//"
        return await call_next(request)

    @app.middleware("http")
    async def static_cache(request: Request, call_next):
        response = await call_next(request)
        path = request.scope.get("path") or ""
        ctype = (response.headers.get("content-type") or "").lower()
        is_html = "text/html" in ctype
        rewrite = request.method == "GET" and cache.should_rewrite_html(path)
        if rewrite and (is_html or response.status_code == 304):
            text = None
            if response.status_code == 200 and is_html:
                body = await read_response_body(response)
                try:
                    text = body.decode("utf-8")
                except UnicodeDecodeError:
                    text = None
            if text is None:
                disk = cache.html_disk_path(path)
                if disk is not None:
                    text = disk.read_text(encoding="utf-8")
            if text is not None:
                headers = dict(response.headers)
                for key in list(headers):
                    if str(key).lower() in ("content-length", "content-type", "etag", "last-modified"):
                        headers.pop(key, None)
                apply_cache_headers(headers, HTML_NO_STORE)
                page = path if path.endswith("/") or path.endswith(".html") else path + "/"
                return HTMLResponse(cache.rewrite_html(text, page), status_code=200, headers=headers)
        cc = cache.cache_control(path, request.query_params.get(QUERY_KEY), html=is_html)
        if cc:
            apply_cache_headers(response.headers, cc)
        return response

    return _mount_gradio(app, build_blocks(_render_head(cache)))


app = create_app()


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        app,
        host=os.environ.get("GRADIO_SERVER_NAME", "0.0.0.0"),
        port=int(os.environ.get("GRADIO_SERVER_PORT", "3000")),
        forwarded_allow_ips="*",
    )

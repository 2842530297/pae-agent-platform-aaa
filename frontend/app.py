"""Gradio host around the existing three-column shell.

Blocks only mount the current page (nav + stage + chat). Static assets,
kv-cache proxy, and the LLM chat proxy stay on the FastAPI parent.
"""
from __future__ import annotations

import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import gradio as gr
import httpx
from fastapi import FastAPI, Request, Response
from fastapi.staticfiles import StaticFiles

from frontend.chat_proxy import router as chat_router

FRONT = Path(__file__).resolve().parent
SHELL = FRONT / "static" / "shell"
PROF = FRONT / "static" / "profiling-ai"
SKILLS = ROOT / "skills"
KV_UPSTREAM = "https://eco-sphere.github.io/infer-memory-visualizer"
_KV_TIMEOUT = httpx.Timeout(30.0, connect=10.0)
_STRIP = {
    "content-encoding",
    "content-length",
    "transfer-encoding",
    "x-frame-options",
    "content-security-policy",
}

HEAD = """
<link rel="stylesheet" href="/shell/shell.css">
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
<script src="/shell/shell.js?v=2" defer></script>
<script src="/profiling-ai/js/md.js?v=2" defer></script>
<script src="/profiling-ai/dist/agent.bundle.js?v=2" defer></script>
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
.gradio-container .prose #pae-html #pae-shell #topTitle,
.gradio-container .prose #pae-html #pae-shell .chat-head,
.gradio-container .prose #pae-html #pae-shell .home-hero h1,
.gradio-container .prose #pae-html #pae-shell .pae-chat-msg.md h1,
.gradio-container .prose #pae-html #pae-shell .pae-chat-msg.md h2,
.gradio-container .prose #pae-html #pae-shell .pae-chat-msg.md h3 {
  color: var(--heading) !important;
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
"""


def _shell_inner() -> str:
    text = (SHELL / "index.html").read_text(encoding="utf-8")
    match = re.search(r"<body[^>]*>([\s\S]*)</body>", text, re.I)
    if not match:
        raise RuntimeError("frontend/static/shell/index.html missing <body>")
    return re.sub(r"<script\b[\s\S]*?</script>", "", match.group(1), flags=re.I).strip()


def _html_component(markup: str):
    kwargs = {"value": markup, "elem_id": "pae-html"}
    for extra in ({"container": False, "padding": False}, {"container": False}, {}):
        try:
            return gr.HTML(**kwargs, **extra)
        except TypeError:
            continue
    return gr.HTML(markup)


def build_blocks() -> gr.Blocks:
    with gr.Blocks(
        title="昇启AI agent平台",
        css=GRADIO_CSS,
        head=HEAD,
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
    app = FastAPI(
        title="昇启AI agent平台",
        docs_url=None,
        redoc_url=None,
        redirect_slashes=False,
    )
    app.include_router(chat_router)

    @app.get("/health")
    def health():
        return {"ok": True, "service": "pae-frontend"}

    @app.api_route("/kv-app", methods=["GET", "HEAD"])
    @app.api_route("/kv-app/{path:path}", methods=["GET", "HEAD"])
    async def kv_proxy(request: Request, path: str = ""):
        suffix = "/" + path if path else "/"
        url = KV_UPSTREAM + suffix
        qs = str(request.query_params)
        if qs:
            url += "?" + qs
        try:
            async with httpx.AsyncClient(timeout=_KV_TIMEOUT, follow_redirects=True) as client:
                resp = await client.request(
                    request.method,
                    url,
                    headers={"User-Agent": request.headers.get("user-agent") or "pae-shell"},
                )
        except httpx.HTTPError:
            return Response(content=b"kv-cache upstream unavailable", status_code=502)
        headers = {k: v for k, v in resp.headers.items() if k.lower() not in _STRIP}
        body = resp.content
        ctype = (resp.headers.get("content-type") or "").lower()
        if "text/html" in ctype and b"<head" in body[:4096].lower():
            inject = b'<base href="/kv-app/">'
            lower = body.lower()
            idx = lower.find(b"<head")
            if idx >= 0:
                gt = body.find(b">", idx)
                if gt > 0:
                    body = body[: gt + 1] + inject + body[gt + 1 :]
        return Response(
            content=body,
            status_code=resp.status_code,
            media_type=resp.headers.get("content-type"),
            headers=headers,
        )

    if PROF.is_dir():
        app.mount("/profiling-ai", StaticFiles(directory=str(PROF), html=True), name="profiling-ai")
    if SHELL.is_dir():
        app.mount("/shell", StaticFiles(directory=str(SHELL)), name="shell")
    if SKILLS.is_dir():
        app.mount("/skills", StaticFiles(directory=str(SKILLS)), name="skills")

    @app.middleware("http")
    async def gradio_root(request: Request, call_next):
        # Gradio mounted at "/" only matches "//"; keep the browser URL at "/".
        if request.scope.get("path") == "/":
            request.scope["path"] = "//"
        return await call_next(request)

    @app.middleware("http")
    async def no_cache_assets(request: Request, call_next):
        response = await call_next(request)
        path = request.scope.get("path") or ""
        if path.startswith("/profiling-ai/") or path.startswith("/shell/"):
            response.headers["Cache-Control"] = "no-store, max-age=0"
            response.headers["Pragma"] = "no-cache"
        return response

    return _mount_gradio(app, build_blocks())


app = create_app()


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        app,
        host=os.environ.get("GRADIO_SERVER_NAME", "0.0.0.0"),
        port=int(os.environ.get("GRADIO_SERVER_PORT", "3000")),
        forwarded_allow_ips="*",
    )

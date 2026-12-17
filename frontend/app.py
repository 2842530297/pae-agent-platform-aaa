"""Gradio host around the existing three-column shell.

Blocks only mount the current page (nav + stage + chat). Static assets
and the LLM chat proxy stay on the FastAPI parent.
"""
from __future__ import annotations

import json
import logging
import os
import re
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import gradio as gr
from gradio import route_utils as gradio_route_utils
import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles

from frontend.chat_proxy import router as chat_router
from frontend.public_prefix import PREFIX_BOOTSTRAP, ForwardedPrefix
from frontend.community_prs import FeatureCatalogError, loads_state, query_prs
from frontend.host_analysis_api import router as host_analysis_router
from frontend.web_link import create_router as create_web_link_router
from frontend.static_cache import (
    HTML_NO_STORE,
    QUERY_KEY,
    StaticCache,
    apply_cache_headers,
    read_response_body,
)

def _install_root_url_patch() -> None:
    """Gradio 5 只读启动时的 root_path。按请求改成 scope.root_path，config.root 才带门户前缀。"""
    original = gradio_route_utils.get_root_url

    def get_root_url(request, route_path, root_path):
        discovered = str(request.scope.get("pae_public_prefix") or "").rstrip("/")
        if discovered.startswith("/") and not discovered.startswith("//"):
            root_path = discovered
        return original(request, route_path, root_path)

    gradio_route_utils.get_root_url = get_root_url


_install_root_url_patch()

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
# caches the body so each page view does not hit the upstream.
# raw.githubusercontent.com is often reset from this network, so a failed
# pull continues with the jsDelivr copies of the same file.
_SNAPSHOT_URLS = tuple(dict.fromkeys(url for url in (
    os.environ.get("PAE_COMMUNITY_SNAPSHOT_URL", "").strip(),
    "https://raw.githubusercontent.com/hucheng-star/vllm-ascend-monitor/main/data/state.json",
    "https://fastly.jsdelivr.net/gh/hucheng-star/vllm-ascend-monitor@main/data/state.json",
    "https://gcore.jsdelivr.net/gh/hucheng-star/vllm-ascend-monitor@main/data/state.json",
) if url))
_SNAPSHOT_TTL_S = 600
_SNAPSHOT_MIN_REFRESH_S = 30
_snapshot_cache: dict[str, object] = {"at": 0.0, "body": b""}
_log = logging.getLogger("uvicorn.error")


async def _fetch_snapshot() -> bytes:
    timeout = httpx.Timeout(20.0, connect=5.0)
    errors: list[str] = []
    async with httpx.AsyncClient(timeout=timeout, follow_redirects=True) as client:
        for url in _SNAPSHOT_URLS:
            try:
                resp = await client.get(url, headers={"User-Agent": "pae-community-daily", "Accept": "application/json"})
                resp.raise_for_status()
                if not resp.content.lstrip().startswith(b"{"):
                    raise httpx.HTTPError("response is not a JSON object")
                return resp.content
            except httpx.HTTPError as exc:
                errors.append(f"{url}: {exc}")
                _log.warning("community snapshot fetch failed: %s (%s)", url, exc)
    raise httpx.HTTPError("; ".join(errors) or "no snapshot url")


async def _community_daily_snapshot(refresh: bool) -> Response:
    now = time.monotonic()
    cached = _snapshot_cache["body"]
    age = now - float(_snapshot_cache["at"])
    if isinstance(cached, bytes) and cached and age < (_SNAPSHOT_MIN_REFRESH_S if refresh else _SNAPSHOT_TTL_S):
        return Response(content=cached, media_type="application/json", headers={"Cache-Control": "no-store"})
    try:
        body = await _fetch_snapshot()
    except httpx.HTTPError as exc:
        _log.warning("community snapshot unavailable: %s", exc)
        if isinstance(cached, bytes) and cached:
            return Response(content=cached, media_type="application/json", headers={"Cache-Control": "no-store"})
        return Response(
            content=b'{"error":"snapshot unavailable"}',
            status_code=502,
            media_type="application/json",
            headers={"Cache-Control": "no-store"},
        )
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
<script src="__LOCAL_ROOT_JS__"></script>
<script src="__WEB_LINK_JS__" defer></script>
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


_HEAD_ASSETS = (
    "agent/dist/agent.bundle.js",
    "query/group_host.js",
    "query/host_host.js",
    "query/core.js",
    "query/group.js",
    "query/host.js",
    "query/local_root.js",
    "query/web_link.js",
    "agent/md.js",
    "shell/shell.css",
    "shell/shell.js",
)


def _public_asset(cache: StaticCache, path: str) -> str:
    """本地首页用相对地址。门户前缀已知时，响应里再改成带前缀的绝对路径。"""
    return cache.url(path).lstrip("/")


def _boot_markup() -> str:
    js = (SHELL / "pae-base.js").read_text(encoding="utf-8")
    # Gradio 加载后会 window.parent.postMessage(..., "https://huggingface.co")，
    # 用来探测是不是嵌在 Hugging Face 里。本页不是子框架时 parent 就是自己，
    # 浏览器会因来源不一致抛错。嵌入 Hugging Face 时 parent 不是自己，保持原样。
    # 必须先 bind 当前窗口上的 postMessage。Window.prototype.postMessage 在这里是空的，
    # 再对它调用 apply 会直接抛错，iframe 高度同步也会停。
    guard = (
        "(function(){if(window.parent!==window)return;"
        "var nativePost=window.postMessage.bind(window);"
        "window.postMessage=function(message,targetOrigin,transfer){"
        "var origin=String(targetOrigin||'');"
        "if(origin==='https://huggingface.co'||origin.indexOf('.huggingface.tech')!==-1)return;"
        "if(transfer===undefined)return nativePost(message,targetOrigin);"
        "return nativePost(message,targetOrigin,transfer);};})();\n"
    )
    return "<script>\n" + guard + js + "\n</script>\n"


_MANIFEST_LINK = re.compile(
    r"""<link\b[^>]*\brel=["']manifest["'][^>]*>\s*""",
    re.IGNORECASE,
)


def _absolutize_home(html: str, prefix: str) -> str:
    html = html.replace('src="./assets/', f'src="{prefix}/assets/')
    html = html.replace('href="./assets/', f'href="{prefix}/assets/')
    for rel in _HEAD_ASSETS:
        html = html.replace(f"{rel}?", f"{prefix}/{rel}?")
    return html


def _patch_public_html(html: str, path: str, prefix: str = "") -> str:
    """只改 Gradio 首页。无前缀时注入发现脚本；有前缀时把资源写成门户绝对路径。"""
    if path not in ("/", "//"):
        return html
    # 未开启 PWA 时 Gradio 的 /manifest.json 固定返回 404，模板里的 link 只会让浏览器白请求一次。
    html = _MANIFEST_LINK.sub("", html, count=1)
    head = re.search(r"<head[^>]*>", html, flags=re.IGNORECASE)
    if head:
        extra = _boot_markup() if prefix else PREFIX_BOOTSTRAP + _boot_markup()
        html = html[:head.end()] + extra + html[head.end():]
    if prefix:
        html = _absolutize_home(html, prefix)
    marker = "window.gradio_config = "
    at = html.find(marker)
    if at < 0:
        return html
    end = html.find("</script>", at)
    if end < 0:
        return html
    end += len("</script>")
    patch = (
        "<script>(function(){if(!window.gradio_config||!window.paeAppRoot)return;"
        "var root=window.paeAppRoot().replace(/\\/$/,'');"
        "if(root&&root!==location.origin)window.gradio_config.root=root;})();</script>"
    )
    return html[:end] + patch + html[end:]


def _render_head(cache: StaticCache) -> str:
    return (
        HEAD_TEMPLATE.replace("__SHELL_CSS__", _public_asset(cache, "/shell/shell.css"))
        .replace("__QUERY_JS__", _public_asset(cache, "/query/core.js"))
        .replace("__GROUP_JS__", _public_asset(cache, "/query/group.js"))
        .replace("__QUERY_HOST__", _public_asset(cache, "/query/host.js"))
        .replace("__GROUP_HOST__", _public_asset(cache, "/query/group_host.js"))
        .replace("__HOST_TRACE_HOST__", _public_asset(cache, "/query/host_host.js"))
        .replace("__SHELL_JS__", _public_asset(cache, "/shell/shell.js"))
        .replace("__LOCAL_ROOT_JS__", _public_asset(cache, "/query/local_root.js"))
        .replace("__WEB_LINK_JS__", _public_asset(cache, "/query/web_link.js"))
        .replace("__AGENT_MD__", _public_asset(cache, "/agent/md.js"))
        .replace("__AGENT_JS__", _public_asset(cache, "/agent/dist/agent.bundle.js"))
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
    app.include_router(create_web_link_router())

    @app.get("/health")
    def health():
        return {"ok": True, "service": "pae-frontend"}

    @app.get("/api/v1/community-daily/snapshot")
    async def community_daily_snapshot(refresh: int = 0):
        return await _community_daily_snapshot(bool(refresh))

    @app.get("/api/v1/community-daily/prs")
    async def community_daily_prs(
        model: str = "",
        feature: str = "",
        category: str = "",
        days: int = 30,
        limit: int = 10,
    ):
        snap = await _community_daily_snapshot(False)
        if snap.status_code != 200:
            return snap
        try:
            state = loads_state(snap.body)
        except (json.JSONDecodeError, ValueError, UnicodeDecodeError):
            return JSONResponse({"error": "snapshot unavailable"}, status_code=502)
        try:
            status, body = query_prs(
                state, model=model, feature=feature, category=category, days=days, limit=limit,
            )
        except FeatureCatalogError:
            return JSONResponse({"error": "feature catalog unavailable"}, status_code=503)
        return JSONResponse(body, status_code=status)

    @app.middleware("http")
    async def legacy_static(request: Request, call_next):
        path = request.scope.get("path") or ""
        for old, new in _LEGACY_PREFIX:
            if path == old or path.startswith(old + "/"):
                dest = new + path[len(old):]
                if dest == new:
                    dest += "/"
                prefix = str(request.scope.get("pae_public_prefix") or "").rstrip("/")
                if prefix:
                    dest = prefix + dest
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
        public_prefix = str(request.scope.get("pae_public_prefix") or "").rstrip("/")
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
                body = _patch_public_html(cache.rewrite_html(text, page), path, public_prefix)
                return HTMLResponse(body, status_code=200, headers=headers)
        cc = cache.cache_control(path, request.query_params.get(QUERY_KEY), html=is_html)
        if cc:
            apply_cache_headers(response.headers, cc)
        return response

    # theme.css 把 ui-sans-serif / system-ui 写成 woff2 路径，安装包里没有这两个目录。
    # 这两个名字是系统字体，不能当成文件分发。用 Gradio 已带的 IBM Plex Sans 接到同一路径上。
    gradio_fonts = Path(gr.__file__).resolve().parent / "templates" / "frontend" / "static" / "fonts"
    font_alias = {
        "ui-sans-serif/ui-sans-serif-Regular.woff2": "IBMPlexSans/IBMPlexSans-Regular.woff2",
        "ui-sans-serif/ui-sans-serif-Bold.woff2": "IBMPlexSans/IBMPlexSans-Bold.woff2",
        "system-ui/system-ui-Regular.woff2": "IBMPlexSans/IBMPlexSans-Regular.woff2",
        "system-ui/system-ui-Bold.woff2": "IBMPlexSans/IBMPlexSans-Bold.woff2",
    }

    @app.get("/static/fonts/{font_path:path}")
    def theme_font(font_path: str):
        rel = font_alias.get(font_path)
        if rel is None:
            raise HTTPException(status_code=404)
        file = gradio_fonts.joinpath(*rel.split("/"))
        if not file.is_file():
            raise HTTPException(status_code=404)
        return FileResponse(file, media_type="font/woff2")

    app = _mount_gradio(app, build_blocks(_render_head(cache)))
    app.add_middleware(ForwardedPrefix)
    return app


app = create_app()


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(
        app,
        host=os.environ.get("GRADIO_SERVER_NAME", "0.0.0.0"),
        port=int(os.environ.get("GRADIO_SERVER_PORT", "3000")),
        forwarded_allow_ips="*",
    )

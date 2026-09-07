"""Static platform shell + same-origin proxies. No Gradio."""
from __future__ import annotations

import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import httpx
from fastapi import FastAPI, Request, Response
from fastapi.staticfiles import StaticFiles
from starlette.responses import FileResponse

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


def create_app() -> FastAPI:
    app = FastAPI(title="昇启AI agent平台", docs_url=None, redoc_url=None)
    app.include_router(chat_router)

    @app.get("/health")
    def health():
        return {"ok": True, "service": "pae-frontend"}

    @app.get("/")
    def index():
        return FileResponse(SHELL / "index.html")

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
        return Response(content=body, status_code=resp.status_code, media_type=resp.headers.get("content-type"), headers=headers)

    if PROF.is_dir():
        app.mount("/profiling-ai", StaticFiles(directory=str(PROF), html=True), name="profiling-ai")
    if SHELL.is_dir():
        app.mount("/shell", StaticFiles(directory=str(SHELL)), name="shell")
    if SKILLS.is_dir():
        app.mount("/skills", StaticFiles(directory=str(SKILLS)), name="skills")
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

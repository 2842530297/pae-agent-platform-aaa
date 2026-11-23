"""Same-origin proxy: browser → backend LLM gateway. Key never leaves backend."""
from __future__ import annotations

import os

import httpx
from fastapi import APIRouter, Request, Response
from starlette.responses import StreamingResponse

API_BASE_URL = os.environ.get("API_BASE_URL", "http://127.0.0.1:8000").rstrip("/")

router = APIRouter()
_STATUS_TIMEOUT = httpx.Timeout(10.0, connect=5.0)
_STATS_TIMEOUT = httpx.Timeout(5.0, connect=3.0)
_CHAT_TIMEOUT = httpx.Timeout(120.0, connect=10.0)


def _forward_headers(request: Request) -> dict[str, str]:
    headers = {"Content-Type": "application/json"}
    sid = request.headers.get("X-PAE-Session")
    if sid:
        headers["X-PAE-Session"] = sid
    uid = request.headers.get("X-PAE-User")
    if uid:
        headers["X-PAE-User"] = uid
    return headers


@router.get("/api/v1/health")
async def proxy_health():
    url = f"{API_BASE_URL}/api/v1/health"
    try:
        async with httpx.AsyncClient(timeout=_STATUS_TIMEOUT) as client:
            resp = await client.get(url)
    except httpx.HTTPError:
        return Response(content=b'{"ok":false,"service":"pae-backend"}', media_type="application/json", status_code=502)
    return Response(content=resp.content, status_code=resp.status_code, media_type=resp.headers.get("content-type") or "application/json")


@router.get("/api/v1/profiling-openai/status")
async def proxy_status(request: Request):
    url = f"{API_BASE_URL}/api/v1/profiling-openai/status"
    try:
        async with httpx.AsyncClient(timeout=_STATUS_TIMEOUT) as client:
            resp = await client.get(url, headers=_forward_headers(request))
    except httpx.HTTPError:
        return Response(content=b'{"ok":false,"configured":false}', media_type="application/json", status_code=502)
    return Response(content=resp.content, status_code=resp.status_code, media_type=resp.headers.get("content-type") or "application/json")


async def _proxy_stats(request: Request, path: str, method: str):
    url = f"{API_BASE_URL}{path}"
    try:
        async with httpx.AsyncClient(timeout=_STATS_TIMEOUT) as client:
            resp = await client.request(
                method,
                url,
                headers=_forward_headers(request),
                content=(await request.body()) if method != "GET" else None,
            )
    except httpx.HTTPError:
        return Response(
            content=b'{"error":"stats_unavailable"}',
            media_type="application/json",
            status_code=502,
        )
    return Response(
        content=resp.content,
        status_code=resp.status_code,
        media_type=resp.headers.get("content-type") or "application/json",
    )


@router.post("/api/v1/stats/pageview")
async def proxy_stats_pageview(request: Request):
    return await _proxy_stats(request, "/api/v1/stats/pageview", "POST")


@router.get("/api/v1/stats/summary")
async def proxy_stats_summary(request: Request):
    return await _proxy_stats(request, "/api/v1/stats/summary", "GET")


@router.get("/api/v1/stats")
async def proxy_stats_dashboard(request: Request):
    return await _proxy_stats(request, "/api/v1/stats", "GET")


@router.get("/api/v1/feedback/summary")
async def proxy_feedback_summary(request: Request):
    return await _proxy_stats(request, "/api/v1/feedback/summary", "GET")


@router.get("/api/v1/feedback")
async def proxy_feedback_dashboard(request: Request):
    return await _proxy_stats(request, "/api/v1/feedback", "GET")


@router.post("/api/v1/feedback")
async def proxy_feedback_submit(request: Request):
    return await _proxy_stats(request, "/api/v1/feedback", "POST")


_FETCH_TIMEOUT = httpx.Timeout(20.0, connect=5.0)


@router.post("/api/v1/web-fetch")
async def proxy_web_fetch(request: Request):
    url = f"{API_BASE_URL}/api/v1/web-fetch"
    try:
        async with httpx.AsyncClient(timeout=_FETCH_TIMEOUT) as client:
            resp = await client.post(
                url,
                headers=_forward_headers(request),
                content=await request.body(),
            )
    except httpx.HTTPError:
        return Response(
            content=b'{"ok":false,"error":"web_fetch_unavailable"}',
            media_type="application/json",
            status_code=502,
        )
    return Response(
        content=resp.content,
        status_code=resp.status_code,
        media_type=resp.headers.get("content-type") or "application/json",
    )


@router.post("/api/v1/profiling-openai/chat/completions")
async def proxy_completions(request: Request):
    url = f"{API_BASE_URL}/api/v1/profiling-openai/chat/completions"
    body = await request.body()
    client = httpx.AsyncClient(timeout=_CHAT_TIMEOUT)
    try:
        req = client.build_request("POST", url, content=body, headers=_forward_headers(request))
        resp = await client.send(req, stream=True)
    except httpx.HTTPError:
        await client.aclose()
        return Response(
            content=b'{"error":{"message":"\\u65e0\\u6cd5\\u8fde\\u63a5\\u5206\\u6790\\u670d\\u52a1"}}',
            media_type="application/json",
            status_code=502,
        )
    media = resp.headers.get("content-type") or "application/json"

    async def gen():
        try:
            async for chunk in resp.aiter_bytes():
                yield chunk
        finally:
            await resp.aclose()
            await client.aclose()

    extra = {}
    if "event-stream" in media:
        extra = {"Cache-Control": "no-cache", "X-Accel-Buffering": "no"}
    return StreamingResponse(gen(), status_code=resp.status_code, media_type=media, headers=extra)

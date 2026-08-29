"""Same-origin file proxy so the browser never talks to PUBLIC_API_URL / localhost:8000."""
from __future__ import annotations

import re
from urllib.parse import parse_qs, urlencode, urlparse

import httpx
from fastapi import APIRouter, HTTPException, Response

from frontend.api_client import API_BASE_URL, TIMEOUT

router = APIRouter()

_JOB_RE = re.compile(r"^[a-zA-Z0-9_-]{8,64}$")
_FILE_RE = re.compile(r"^[\w.\-]+$")
_ART_PATH_RE = re.compile(r"/api/v1/files/([^/?]+)/([^/?]+)")

# Tests replace this with the backend TestClient.get
backend_get = None


def local_file_url(rel_or_abs: str, download: bool = False) -> str:
    """Map a backend artifact URL to `/pae-files/{job}/{name}?k=...` on the Gradio origin."""
    if not rel_or_abs:
        return ""
    raw = rel_or_abs.strip()
    parsed = urlparse(raw if "://" in raw else f"http://local{raw if raw.startswith('/') else '/' + raw}")
    match = _ART_PATH_RE.search(parsed.path)
    if not match:
        return raw
    job_id, filename = match.group(1), match.group(2)
    token = (parse_qs(parsed.query).get("k") or [""])[0]
    query = {"k": token}
    if download:
        query["download"] = "1"
    return f"/pae-files/{job_id}/{filename}?{urlencode(query)}"


def _fetch_backend(path: str, params: dict) -> httpx.Response | Response:
    if backend_get is not None:
        return backend_get(path, params)
    url = f"{API_BASE_URL}{path}"
    with httpx.Client(timeout=TIMEOUT, follow_redirects=True) as client:
        return client.get(url, params=params)


@router.get("/pae-files/{job_id}/{filename}")
def proxy_file(job_id: str, filename: str, k: str = "", download: int = 0):
    if not _JOB_RE.fullmatch(job_id) or not _FILE_RE.fullmatch(filename):
        raise HTTPException(status_code=404, detail="文件不存在")
    params = {"k": k}
    if download:
        params["download"] = "1"
    try:
        resp = _fetch_backend(f"/api/v1/files/{job_id}/{filename}", params)
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail="无法从分析服务读取文件") from exc
    status = getattr(resp, "status_code", 502)
    if status >= 400:
        raise HTTPException(status_code=404, detail="文件不存在")
    media = resp.headers.get("content-type") or "application/octet-stream"
    headers = {}
    disp = resp.headers.get("content-disposition")
    if disp:
        headers["Content-Disposition"] = disp
    return Response(content=resp.content, media_type=media, headers=headers, status_code=status)

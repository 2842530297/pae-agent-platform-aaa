from __future__ import annotations

import os
import time
from typing import Any

import httpx

API_BASE_URL = os.environ.get("API_BASE_URL", "http://127.0.0.1:8000").rstrip("/")
PUBLIC_API_URL = os.environ.get("PUBLIC_API_URL", API_BASE_URL).rstrip("/")
TIMEOUT = httpx.Timeout(600.0, connect=10.0)


class ApiError(Exception):
    def __init__(self, message: str):
        super().__init__(message)
        self.message = message


class _ProgressFile:
    def __init__(self, path: str, callback):
        self._f = open(path, "rb")
        self._size = max(os.path.getsize(path), 1)
        self._sent = 0
        self._cb = callback
        self._last_t = 0.0
        self._last_pct = -1

    def read(self, n: int = -1):
        chunk = self._f.read(n)
        if chunk:
            self._sent += len(chunk)
            now = time.monotonic()
            pct = int(self._sent * 100 / self._size)
            if self._cb and (pct >= self._last_pct + 2 or now - self._last_t > 0.2 or self._sent >= self._size):
                self._last_pct = pct
                self._last_t = now
                self._cb(self._sent, self._size)
        return chunk

    def seek(self, offset, whence=0):
        return self._f.seek(offset, whence)

    def tell(self):
        return self._f.tell()

    def close(self):
        self._f.close()

    def __len__(self):
        return self._size


def _detail(resp: httpx.Response) -> str:
    try:
        data = resp.json()
        detail = data.get("detail", resp.text)
        if isinstance(detail, list):
            return "; ".join(str(x) for x in detail)
        return str(detail)
    except Exception:
        return resp.text or f"HTTP {resp.status_code}"


def request(method: str, path: str, session_id: str | None = None, **kwargs) -> Any:
    url = f"{API_BASE_URL}{path}"
    headers = dict(kwargs.pop("headers", None) or {})
    if session_id:
        headers["X-PAE-Session"] = session_id
    try:
        with httpx.Client(timeout=TIMEOUT) as client:
            resp = client.request(method, url, headers=headers, **kwargs)
    except httpx.ConnectError as exc:
        raise ApiError(f"无法连接后端 {API_BASE_URL}，请确认 FastAPI 已启动。") from exc
    except httpx.TimeoutException as exc:
        raise ApiError("后端处理超时。压缩包过大时请只打包分析所需目录。") from exc
    if resp.status_code >= 400:
        raise ApiError(_detail(resp))
    if resp.headers.get("content-type", "").startswith("application/json"):
        return resp.json()
    return resp


def list_agents() -> list[dict]:
    return request("GET", "/api/v1/agents").get("items", [])


def detect(agent_id: str, mode: str, inputs: dict, session_id: str) -> dict:
    return request(
        "POST",
        f"/api/v1/agents/{agent_id}/detect",
        session_id=session_id,
        json={"mode": mode, "inputs": inputs},
    )


def run(agent_id: str, mode: str, inputs: dict, force_refresh: bool, session_id: str) -> dict:
    return request(
        "POST",
        f"/api/v1/agents/{agent_id}/run",
        session_id=session_id,
        json={"mode": mode, "inputs": inputs, "force_refresh": force_refresh},
    )


def list_jobs(limit: int, session_id: str) -> list[dict]:
    return request("GET", f"/api/v1/jobs?limit={limit}", session_id=session_id).get("items", [])


def get_job(job_id: str, session_id: str) -> dict:
    return request("GET", f"/api/v1/jobs/{job_id}", session_id=session_id)


def wipe_session(session_id: str) -> dict:
    return request("DELETE", "/api/v1/session", session_id=session_id)


def upload_archive(file_path: str, session_id: str, on_progress=None) -> dict:
    name = os.path.basename(file_path)
    mime = "application/gzip" if name.endswith((".gz", ".tgz")) else "application/zip"
    wrapped = _ProgressFile(file_path, on_progress)
    try:
        return request("POST", "/api/v1/uploads", session_id=session_id, files={"file": (name, wrapped, mime)})
    finally:
        wrapped.close()


def delete_staging(staging_id: str, session_id: str) -> None:
    if not staging_id:
        return
    request("DELETE", f"/api/v1/uploads/{staging_id}", session_id=session_id)


def abs_file_url(rel_or_abs: str) -> str:
    if rel_or_abs.startswith("http://") or rel_or_abs.startswith("https://"):
        return rel_or_abs
    return f"{PUBLIC_API_URL}{rel_or_abs}"

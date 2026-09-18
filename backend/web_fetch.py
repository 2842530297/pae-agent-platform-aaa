"""Proxy HTTPS fetch for the analysis assistant (SSRF-hardened)."""
from __future__ import annotations

import ipaddress
import re
import socket
import threading
import time
from html.parser import HTMLParser
from typing import Any
from urllib.parse import urljoin, urlparse

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request

from backend.config import settings
from backend.deps import require_session

router = APIRouter()

_LOCK = threading.Lock()
_HITS: dict[str, list[float]] = {}
_RATE_WINDOW = 60.0
_RATE_MAX = 10
_MAX_REDIRECTS = 5
_USER_AGENT = "PAE-WebFetch/0.1 (+https://gitcode.com/Eco-Sphere/pae-agent-platform)"


class _TextExtractor(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._chunks: list[str] = []
        self._skip = 0

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag in ("script", "style", "noscript", "svg", "iframe"):
            self._skip += 1

    def handle_endtag(self, tag: str) -> None:
        if tag in ("script", "style", "noscript", "svg", "iframe") and self._skip:
            self._skip -= 1
        if tag in ("p", "div", "br", "li", "tr", "h1", "h2", "h3", "h4", "h5", "h6"):
            self._chunks.append("\n")

    def handle_data(self, data: str) -> None:
        if self._skip:
            return
        text = data.strip()
        if text:
            self._chunks.append(text + " ")

    def text(self) -> str:
        raw = "".join(self._chunks)
        raw = re.sub(r"[ \t]+\n", "\n", raw)
        raw = re.sub(r"\n{3,}", "\n\n", raw)
        raw = re.sub(r"[ \t]{2,}", " ", raw)
        return raw.strip()


def _html_to_text(html: str) -> str:
    parser = _TextExtractor()
    try:
        parser.feed(html)
        parser.close()
    except Exception:
        return re.sub(r"<[^>]+>", " ", html)
    return parser.text()


def _rate_ok(sid: str) -> bool:
    now = time.monotonic()
    with _LOCK:
        hits = [t for t in _HITS.get(sid, []) if now - t < _RATE_WINDOW]
        if len(hits) >= _RATE_MAX:
            _HITS[sid] = hits
            return False
        hits.append(now)
        _HITS[sid] = hits
        return True


def _parse_allow_hosts() -> list[str]:
    return [h.strip().lower() for h in settings.web_fetch_allow_hosts if h.strip()]


def _host_allowed(host: str) -> bool:
    host = host.lower().rstrip(".")
    allow = _parse_allow_hosts()
    if not allow:
        return True
    for entry in allow:
        if entry.startswith("*."):
            suffix = entry[1:]  # .example.com
            if host == entry[2:] or host.endswith(suffix):
                return True
        elif host == entry:
            return True
    return False


def _is_blocked_ip(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_multicast:
        return True
    if ip.is_reserved or ip.is_unspecified:
        return True
    # Cloud metadata / common internal ranges already covered by link_local / private
    return False


def _resolve_public(host: str) -> list[str]:
    try:
        infos = socket.getaddrinfo(host, None)
    except socket.gaierror as exc:
        raise ValueError(f"无法解析主机名：{host}") from exc
    addrs: list[str] = []
    for info in infos:
        raw = info[4][0]
        try:
            ip = ipaddress.ip_address(raw)
        except ValueError:
            continue
        if _is_blocked_ip(ip):
            raise ValueError("目标地址不可达（私网或本地地址）")
        addrs.append(str(ip))
    if not addrs:
        raise ValueError(f"无法解析主机名：{host}")
    return addrs


def validate_fetch_url(url: str) -> str:
    """Validate URL for outbound fetch. Returns normalized URL string or raises ValueError."""
    raw = (url or "").strip()
    if not raw or len(raw) > 2048:
        raise ValueError("URL 无效或过长")
    parsed = urlparse(raw)
    if parsed.scheme.lower() != "https":
        raise ValueError("仅支持 HTTPS")
    if parsed.username or parsed.password:
        raise ValueError("URL 不得包含用户名或密码")
    host = parsed.hostname
    if not host:
        raise ValueError("缺少主机名")
    port = parsed.port
    if port is not None and port not in (443,):
        raise ValueError("仅允许 HTTPS 默认端口 443")
    # Literal IP in host
    try:
        ip = ipaddress.ip_address(host)
        if _is_blocked_ip(ip):
            raise ValueError("目标地址不可达（私网或本地地址）")
    except ValueError as exc:
        if "目标地址" in str(exc):
            raise
        # not an IP literal — DNS resolve
        _resolve_public(host)
    if not _host_allowed(host):
        raise ValueError("该主机不在 WEB_FETCH_ALLOW_HOSTS 白名单中")
    # Rebuild without fragment
    path = parsed.path or "/"
    query = f"?{parsed.query}" if parsed.query else ""
    return f"https://{host}{path}{query}"


def _extract_body(content_type: str, raw: bytes, max_chars: int) -> tuple[str, bool]:
    ctype = (content_type or "").split(";")[0].strip().lower()
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        text = raw.decode("utf-8", errors="replace")
    if "html" in ctype or text.lstrip()[:15].lower().startswith("<!doctype html") or text.lstrip()[:6].lower().startswith("<html"):
        text = _html_to_text(text)
    truncated = False
    if len(text) > max_chars:
        text = text[:max_chars]
        truncated = True
    return text, truncated


async def _fetch_once(url: str) -> tuple[str, str, bytes, str]:
    """Follow redirects manually with per-hop validation. Returns final_url, content_type, body, status_reason."""
    timeout = httpx.Timeout(float(settings.web_fetch_timeout), connect=min(10.0, float(settings.web_fetch_timeout)))
    current = validate_fetch_url(url)
    headers = {
        "User-Agent": _USER_AGENT,
        "Accept": "text/html,application/xhtml+xml,application/json,text/plain,*/*;q=0.8",
    }
    max_bytes = int(settings.web_fetch_max_bytes)
    async with httpx.AsyncClient(follow_redirects=False, timeout=timeout, trust_env=False) as client:
        for _ in range(_MAX_REDIRECTS + 1):
            current = validate_fetch_url(current)
            async with client.stream("GET", current, headers=headers) as resp:
                if resp.is_redirect:
                    loc = resp.headers.get("location")
                    if not loc:
                        raise ValueError("重定向缺少 Location")
                    current = urljoin(str(resp.url), loc)
                    await resp.aread()
                    continue
                if resp.status_code >= 400:
                    await resp.aread()
                    raise ValueError(f"上游返回 HTTP {resp.status_code}")
                chunks: list[bytes] = []
                total = 0
                truncated = False
                async for chunk in resp.aiter_bytes():
                    if not chunk:
                        continue
                    if total >= max_bytes:
                        truncated = True
                        break
                    take = chunk
                    if total + len(chunk) > max_bytes:
                        take = chunk[: max_bytes - total]
                        truncated = True
                    chunks.append(take)
                    total += len(take)
                    if truncated:
                        break
                body = b"".join(chunks)
                ctype = resp.headers.get("content-type") or "application/octet-stream"
                return str(resp.url), ctype, body, ("truncated_bytes" if truncated else "ok")
    raise ValueError("重定向次数过多")


@router.post("/web-fetch")
async def web_fetch(request: Request, sid: str = Depends(require_session)) -> dict[str, Any]:
    if not _rate_ok(sid):
        raise HTTPException(status_code=429, detail="请求过于频繁，请稍后再试")
    try:
        payload = await request.json()
    except Exception as exc:
        raise HTTPException(status_code=400, detail="无效 JSON") from exc
    if not isinstance(payload, dict):
        raise HTTPException(status_code=400, detail="无效请求体")
    url = payload.get("url")
    if not isinstance(url, str):
        raise HTTPException(status_code=400, detail="缺少 url")
    max_chars_raw = payload.get("max_chars")
    max_chars = 8000
    if isinstance(max_chars_raw, int) and 500 <= max_chars_raw <= 16000:
        max_chars = max_chars_raw
    try:
        validated = validate_fetch_url(url)
    except ValueError as exc:
        return {"ok": False, "error": str(exc), "url": url}
    try:
        final_url, ctype, body, reason = await _fetch_once(validated)
        text, truncated = _extract_body(ctype, body, max_chars)
        if reason == "truncated_bytes":
            truncated = True
        return {
            "ok": True,
            "url": url,
            "final_url": final_url,
            "content_type": ctype,
            "text": text,
            "truncated": truncated,
            "chars": len(text),
        }
    except ValueError as exc:
        return {"ok": False, "error": str(exc), "url": url}
    except httpx.TimeoutException:
        return {"ok": False, "error": "请求超时", "url": url}
    except httpx.HTTPError as exc:
        return {"ok": False, "error": f"网络错误：{exc}", "url": url}

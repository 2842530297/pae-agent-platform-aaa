"""Content-hash cache for same-origin static JS/CSS.

HTML entry documents stay revalidating (`no-cache`) and are stamped with
`?h=<sha256[:12]>` on each script/link. A matching `?h=` on the asset request
gets `Cache-Control: public, max-age=31536000, immutable` so the browser keeps
the file locally until the bytes change.

Hashes follow file mtime+size, so a volume-mounted edit is picked up on the
next HTML response without restarting the process.
"""
from __future__ import annotations

import hashlib
import posixpath
import re
from pathlib import Path
from urllib.parse import unquote

IMMUTABLE = "public, max-age=31536000, immutable"
NO_CACHE = "no-cache"
HTML_NO_STORE = "no-store, no-cache"
HASH_LEN = 12
QUERY_KEY = "h"

_HASHABLE = {".js", ".css", ".mjs"}
_SKIP_DIRS = {"node_modules", "src", ".git"}
_ASSET_REF = re.compile(
    r"""(?P<pre>(?:src|href)\s*=\s*)(?P<q>['"])(?P<url>[^'"]+)(?P=q)""",
    re.I,
)
_VITE_HASHED = re.compile(r"-[A-Za-z0-9_-]{8,}\.(js|css|mjs)$")
_HTML_PREFIXES = (
    "/workload-analysis",
    "/kv-calculator",
    "/vllm-scheduler",
    "/host-analysis",
    "/vllm-model-visualize",
    "/community-daily",
    "/guide",
    "/shell",
)
_STATIC_PREFIXES = _HTML_PREFIXES + ("/agent", "/query")


def file_digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()[:HASH_LEN]


def _under_skip(path: Path, root: Path) -> bool:
    try:
        parts = path.relative_to(root).parts
    except ValueError:
        return True
    return any(p in _SKIP_DIRS for p in parts[:-1])


class StaticCache:
    def __init__(self, mounts: list[tuple[str, Path]]):
        self.mounts = [(prefix.rstrip("/") or "/", root) for prefix, root in mounts if root.is_dir()]
        self.url_to_file: dict[str, Path] = {}
        self._memo: dict[Path, tuple[float, int, str]] = {}
        self.rebuild_index()

    def rebuild_index(self) -> None:
        found: dict[str, Path] = {}
        for prefix, root in self.mounts:
            for path in root.rglob("*"):
                if not path.is_file():
                    continue
                if path.suffix.lower() not in _HASHABLE:
                    continue
                if _under_skip(path, root):
                    continue
                rel = path.relative_to(root).as_posix()
                found[f"{prefix}/{rel}"] = path
        self.url_to_file = found

    def _digest(self, path: Path) -> str:
        st = path.stat()
        prev = self._memo.get(path)
        if prev and prev[0] == st.st_mtime and prev[1] == st.st_size:
            return prev[2]
        digest = file_digest(path)
        self._memo[path] = (st.st_mtime, st.st_size, digest)
        return digest

    def digest_for(self, url_path: str) -> str | None:
        path = self.url_to_file.get(url_path)
        if path is None or not path.is_file():
            return None
        return self._digest(path)

    def url(self, url_path: str) -> str:
        digest = self.digest_for(url_path)
        if not digest:
            return url_path
        return f"{url_path}?{QUERY_KEY}={digest}"

    def resolve(self, page_path: str, src: str) -> str | None:
        raw = (src or "").strip()
        if not raw:
            return None
        lower = raw.lower()
        if lower.startswith(("http://", "https://", "//", "data:", "javascript:", "mailto:", "#")):
            return None
        path_only = unquote(raw.split("?", 1)[0].split("#", 1)[0])
        if not path_only:
            return None
        suffix = Path(path_only).suffix.lower()
        if suffix not in _HASHABLE:
            return None
        if path_only.startswith("/"):
            abs_path = posixpath.normpath(path_only)
        else:
            base = page_path or "/"
            if base.endswith(".html"):
                base = base.rsplit("/", 1)[0] + "/"
            elif not base.endswith("/"):
                base += "/"
            abs_path = posixpath.normpath(posixpath.join(base, path_only))
        if not abs_path.startswith("/"):
            abs_path = "/" + abs_path
        if ".." in abs_path.split("/"):
            return None
        if abs_path not in self.url_to_file:
            return None
        return abs_path

    def rewrite_html(self, html: str, page_path: str) -> str:
        def repl(match: re.Match[str]) -> str:
            src = match.group("url")
            abs_path = self.resolve(page_path, src)
            if not abs_path:
                return match.group(0)
            digest = self.digest_for(abs_path)
            if not digest:
                return match.group(0)
            origin = src.split("?", 1)[0].split("#", 1)[0]
            stamped = f"{origin}?{QUERY_KEY}={digest}"
            return f"{match.group('pre')}{match.group('q')}{stamped}{match.group('q')}"

        return _ASSET_REF.sub(repl, html)

    def html_disk_path(self, url_path: str) -> Path | None:
        path = url_path or ""
        for prefix, root in self.mounts:
            if path != prefix and not path.startswith(prefix + "/"):
                continue
            rel = path[len(prefix):].lstrip("/")
            if not rel or rel.endswith("/"):
                cand = (root / rel / "index.html") if rel else (root / "index.html")
            elif rel.endswith(".html"):
                cand = root / rel
            else:
                continue
            if cand.is_file():
                return cand
        return None

    def should_rewrite_html(self, url_path: str) -> bool:
        path = url_path or ""
        # Gradio mounts at "/" and rewrites the scope to "//"; its <head> is
        # baked at process start, so we must restamp ?h= on every HTML response
        # or browsers keep an immutable copy of a stale shell.js.
        if path in ("/", "//"):
            return True
        return any(path == p or path.startswith(p + "/") for p in _HTML_PREFIXES)

    def cache_control(self, url_path: str, query_h: str | None, *, html: bool) -> str | None:
        path = url_path or ""
        if html or path in ("/", "//") or path.endswith(".html") or path.endswith("/"):
            if any(path == p or path.startswith(p + "/") for p in _STATIC_PREFIXES) or path in ("/", "//"):
                return HTML_NO_STORE
            return None
        if _VITE_HASHED.search(path.rsplit("/", 1)[-1]):
            if any(path.startswith(p + "/") for p in _STATIC_PREFIXES):
                return IMMUTABLE
        expected = self.digest_for(path)
        if expected and query_h == expected:
            return IMMUTABLE
        if any(path.startswith(p + "/") for p in _STATIC_PREFIXES) or path.startswith("/skills/"):
            return NO_CACHE
        return None


def apply_cache_headers(headers, cache_control: str) -> None:
    headers["Cache-Control"] = cache_control
    if cache_control == IMMUTABLE:
        for key in list(headers):
            if str(key).lower() == "pragma":
                del headers[key]
        headers["Expires"] = "Thu, 31 Dec 2037 23:55:55 GMT"
    else:
        headers["Pragma"] = "no-cache"


async def read_response_body(response) -> bytes:
    body = getattr(response, "body", None)
    if isinstance(body, (bytes, bytearray)):
        return bytes(body)
    chunks: list[bytes] = []
    iterator = getattr(response, "body_iterator", None)
    if iterator is None:
        return b""
    async for chunk in iterator:
        if isinstance(chunk, str):
            chunk = chunk.encode("utf-8")
        chunks.append(chunk)
    return b"".join(chunks)


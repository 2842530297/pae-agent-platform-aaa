"""门户剥前缀时，从浏览器地址栏发现公开路径。

参考 ascend-rag f1a5294：不靠服务器重定向（门户会再剥一次，形成死循环），
也不靠 <base>（Gradio 用 DOMParser 注入 head 时看不到它）。
浏览器首次把 /online-ascendvis/{实例} 写入路径限定的 cookie，之后请求把它放进
scope.root_path，Gradio 的 config.root 和首页资源都带上这段前缀。
"""
from __future__ import annotations

import os
import re
from http.cookies import SimpleCookie
from urllib.parse import unquote

from starlette.responses import RedirectResponse

_SLUGS = frozenset({"online-ascendvis"})
_INSTANCE = r"[A-Za-z0-9_-]+"
_PREFIX_RE = re.compile(rf"/online-ascendvis/{_INSTANCE}")
_PUBLIC_PATH = os.getenv("PAE_PUBLIC_PATH", "").rstrip("/")
COOKIE = "pae_public_path"

# 仅首次发现时刷新一次。cookie 已在则直接返回，避免循环。
PREFIX_BOOTSTRAP = """<script>
(() => {
  const match = location.pathname.match(/^[/]online-ascendvis[/][A-Za-z0-9_-]+(?=[/]|$)/);
  if (!match) return;
  const prefix = match[0];
  const value = encodeURIComponent(prefix);
  const items = document.cookie.split('; ');
  if (items.includes('pae_public_path=' + value) || items.includes('pae_public_path=' + prefix)) return;
  document.cookie = 'pae_public_path=' + value + '; Path=' + prefix + '; SameSite=Lax'
    + (location.protocol === 'https:' ? '; Secure' : '');
  const written = document.cookie.split('; ');
  if (written.includes('pae_public_path=' + value) || written.includes('pae_public_path=' + prefix)) {
    window.stop();
    location.reload();
  }
})();
</script>"""


def valid_prefix(value: str) -> str | None:
    prefix = unquote(value or "").rstrip("/")
    if _PREFIX_RE.fullmatch(prefix):
        return prefix
    return None


class ForwardedPrefix:
    """还原公开前缀。优先级：X-Forwarded-Prefix、透传路径、PAE_PUBLIC_PATH、cookie。"""

    def __init__(self, app) -> None:
        self.app = app

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] in ("http", "websocket"):
            prefix = None
            for key, value in scope.get("headers", []):
                if key == b"x-forwarded-prefix":
                    prefix = valid_prefix(value.decode("latin-1"))
                    break
            parts = scope.get("path", "").split("/", 3)
            if (
                prefix is None
                and len(parts) >= 3
                and parts[1] in _SLUGS
                and re.fullmatch(_INSTANCE, parts[2] or "")
            ):
                prefix = f"/{parts[1]}/{parts[2]}"
                if len(parts) == 3 and scope["type"] == "http":
                    query = scope.get("query_string", b"").decode("latin-1")
                    url = prefix + "/" + (f"?{query}" if query else "")
                    await RedirectResponse(url, status_code=301)(scope, receive, send)
                    return
                scope = dict(scope)
                scope["path"] = f"/{parts[3]}" if len(parts) == 4 else "/"
                raw = scope.get("raw_path", b"").split(b"/", 3)
                scope["raw_path"] = (
                    b"/" + raw[3] if len(raw) == 4 else scope["path"].encode("utf-8")
                )
            if prefix is None and _PUBLIC_PATH:
                prefix = valid_prefix(_PUBLIC_PATH)
            if prefix is None:
                cookies = SimpleCookie()
                for key, value in scope.get("headers", []):
                    if key == b"cookie":
                        cookies.load(value.decode("latin-1"))
                cookie = cookies.get(COOKIE)
                if cookie is not None:
                    prefix = valid_prefix(cookie.value)
            if prefix is not None:
                scope = dict(scope)
                # 不写 scope["root_path"]：Starlette 会把它从请求路径里剥掉，
                # 门户已经剥过前缀时，/shell 这类挂载会 404。
                scope["pae_public_prefix"] = prefix
        await self.app(scope, receive, send)

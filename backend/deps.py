from __future__ import annotations

import re

from fastapi import Header, HTTPException

SESSION_RE = re.compile(r"^[a-f0-9]{32}$")


def require_session(x_pae_session: str | None = Header(default=None, alias="X-PAE-Session")) -> str:
    if not x_pae_session or not SESSION_RE.fullmatch(x_pae_session):
        raise HTTPException(status_code=401, detail="缺少会话，请刷新页面后再试。")
    return x_pae_session

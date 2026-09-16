"""意见收集：提交落盘 + 运维 HTML/JSON 展示（对齐 stats 模式）。"""
from __future__ import annotations

import json
import os
import secrets
import tempfile
import threading
import time
import uuid
from datetime import datetime, timezone, timedelta
from html import escape
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import HTMLResponse

from backend.deps import require_session
from backend.stats import PAGE_META

router = APIRouter()

_TZ = timezone(timedelta(hours=8), name="Asia/Shanghai")
_LOCK = threading.Lock()
_LAST_HIT: dict[str, float] = {}
_RATE_SEC = 30.0
_ROOT = Path(__file__).resolve().parent.parent
_MAX_BODY = 2000
_MAX_CONTACT = 120
_MAX_ITEMS = 5000
_KIND_LABEL = {"problem": "问题", "suggestion": "建议"}


def _now() -> datetime:
    return datetime.now(_TZ)


def feedback_path() -> Path:
    raw = (os.environ.get("PAE_FEEDBACK_PATH") or "").strip()
    return Path(raw) if raw else _ROOT / "data" / "feedback.json"


def _empty() -> dict:
    return {"updated_at": _now().isoformat(), "items": []}


def _norm_str(v: object, max_len: int) -> str:
    if not isinstance(v, str):
        return ""
    return v.strip()[:max_len]


def _public_item(item: dict) -> dict:
    sid = item.get("sid") if isinstance(item.get("sid"), str) else ""
    sid_short = (sid[:8] + "…") if len(sid) >= 8 else ""
    return {
        "id": item.get("id"),
        "kind": item.get("kind"),
        "kind_label": _KIND_LABEL.get(str(item.get("kind") or ""), str(item.get("kind") or "")),
        "body": item.get("body"),
        "contact": item.get("contact") or "",
        "page": item.get("page") or "unknown",
        "page_name": PAGE_META.get(str(item.get("page") or ""), "未知"),
        "created_at": item.get("created_at"),
        "sid_short": sid_short,
    }


def _normalize(raw: object) -> dict:
    data = raw if isinstance(raw, dict) else {}
    items_raw = data.get("items")
    items: list[dict] = []
    if isinstance(items_raw, list):
        for it in items_raw:
            if not isinstance(it, dict):
                continue
            kind = it.get("kind")
            if kind not in _KIND_LABEL:
                continue
            body = _norm_str(it.get("body"), _MAX_BODY)
            if not body:
                continue
            page = _norm_str(it.get("page"), 64)
            if page not in PAGE_META:
                page = "unknown"
            sid = it.get("sid") if isinstance(it.get("sid"), str) else ""
            iid = it.get("id") if isinstance(it.get("id"), str) and it.get("id") else secrets.token_hex(8)
            created = it.get("created_at") if isinstance(it.get("created_at"), str) else _now().isoformat()
            items.append({
                "id": iid,
                "kind": kind,
                "body": body,
                "contact": _norm_str(it.get("contact"), _MAX_CONTACT),
                "page": page,
                "created_at": created,
                "sid": sid,
            })
    stamp = data.get("updated_at") if isinstance(data.get("updated_at"), str) else _now().isoformat()
    return {"updated_at": stamp, "items": items}


def _read_unlocked() -> dict:
    path = feedback_path()
    if not path.is_file():
        return _empty()
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError, UnicodeDecodeError):
        return _empty()
    return _normalize(raw)


def _write_unlocked(data: dict) -> None:
    path = feedback_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
    fd, tmp = tempfile.mkstemp(prefix=".feedback.", suffix=".tmp", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(payload)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, path)
    except Exception:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def _allow(sid: str) -> bool:
    now = time.monotonic()
    last = _LAST_HIT.get(sid, 0.0)
    if now - last < _RATE_SEC:
        return False
    _LAST_HIT[sid] = now
    if len(_LAST_HIT) > 4096:
        cutoff = now - 600.0
        stale = [k for k, v in _LAST_HIT.items() if v < cutoff]
        for k in stale:
            _LAST_HIT.pop(k, None)
    return True


def read_summary() -> dict:
    with _LOCK:
        data = _read_unlocked()
        items = [_public_item(it) for it in reversed(data.get("items") or [])]
        return {
            "total": len(items),
            "updated_at": data.get("updated_at"),
            "items": items,
        }


def add_feedback(sid: str, kind: str, body: str, contact: str, page: str) -> dict:
    with _LOCK:
        data = _read_unlocked()
        items = list(data.get("items") or [])
        item = {
            "id": uuid.uuid4().hex[:16],
            "kind": kind,
            "body": body,
            "contact": contact,
            "page": page,
            "created_at": _now().isoformat(),
            "sid": sid,
        }
        items.append(item)
        if len(items) > _MAX_ITEMS:
            items = items[-_MAX_ITEMS:]
        data["items"] = items
        data["updated_at"] = _now().isoformat()
        _write_unlocked(data)
        public = [_public_item(it) for it in reversed(items)]
        return {
            "ok": True,
            "item": _public_item(item),
            "total": len(public),
            "updated_at": data["updated_at"],
        }


def _parse_body(raw: Any) -> tuple[str, str, str, str]:
    if not isinstance(raw, dict):
        raise HTTPException(status_code=400, detail="请求体无效")
    kind = raw.get("kind")
    if kind not in _KIND_LABEL:
        raise HTTPException(status_code=400, detail="请选择问题或建议")
    body = _norm_str(raw.get("body"), _MAX_BODY)
    if not body:
        raise HTTPException(status_code=400, detail="请填写意见正文")
    contact = _norm_str(raw.get("contact"), _MAX_CONTACT)
    page = _norm_str(raw.get("page"), 64)
    if page not in PAGE_META:
        page = "unknown"
    return kind, body, contact, page


def _dashboard_html(data: dict) -> str:
    items = data.get("items") or []
    rows = []
    for it in items[:200]:
        kind = escape(str(it.get("kind_label") or it.get("kind") or ""))
        page = escape(str(it.get("page_name") or it.get("page") or ""))
        body = escape(str(it.get("body") or "")).replace("\n", "<br>")
        contact = escape(str(it.get("contact") or "—") or "—")
        created = escape(str(it.get("created_at") or "—"))
        sid_short = escape(str(it.get("sid_short") or "—"))
        rows.append(
            "<tr>"
            f"<td>{kind}</td>"
            f"<td>{page}</td>"
            f"<td class='body'>{body}</td>"
            f"<td>{contact}</td>"
            f"<td class='mono'>{created}</td>"
            f"<td class='mono'>{sid_short}</td>"
            "</tr>"
        )
    if not rows:
        rows.append("<tr><td colspan='6'>暂无反馈</td></tr>")
    return f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>AI可视化负载分析平台 · 意见收集</title>
<style>
  :root {{
    --bg:#f6f7f9; --card:#fff; --fg:#0f172a; --muted:#64748b;
    --bd:#e2e8f0; --acc:#2563eb;
  }}
  * {{ box-sizing:border-box; }}
  body {{
    margin:0; font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;
    background:var(--bg); color:var(--fg); line-height:1.5;
  }}
  main {{ max-width:980px; margin:40px auto; padding:0 20px 48px; }}
  h1 {{ margin:0 0 6px; font-size:22px; letter-spacing:-.02em; }}
  .sub {{ margin:0 0 22px; color:var(--muted); font-size:13px; }}
  .cards {{
    display:grid; grid-template-columns:repeat(2, 1fr); gap:12px; margin-bottom:18px;
  }}
  .card {{
    background:var(--card); border:1px solid var(--bd); border-radius:14px;
    padding:16px 18px; box-shadow:0 1px 2px rgba(15,23,42,.04);
  }}
  .card .label {{ font-size:12px; color:var(--muted); font-weight:600; letter-spacing:.04em; }}
  .card .value {{ margin-top:6px; font-size:26px; font-weight:700; font-variant-numeric:tabular-nums; }}
  table {{
    width:100%; border-collapse:separate; border-spacing:0;
    background:var(--card); border:1px solid var(--bd); border-radius:14px;
    overflow:hidden; box-shadow:0 1px 2px rgba(15,23,42,.04);
  }}
  th, td {{ padding:11px 14px; text-align:left; border-bottom:1px solid var(--bd); font-size:13.5px; vertical-align:top; }}
  th {{
    background:#f8fafc; color:var(--muted); font-size:12px; font-weight:700;
    letter-spacing:.04em;
  }}
  tr:last-child td {{ border-bottom:0; }}
  td.body {{ max-width:360px; word-break:break-word; }}
  td.mono, th.mono {{ font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:12px; color:var(--muted); white-space:nowrap; }}
  .foot {{ margin-top:14px; font-size:12px; color:var(--muted); }}
  a {{ color:var(--acc); }}
  @media (max-width:720px) {{ .cards {{ grid-template-columns:1fr; }} }}
</style>
</head>
<body>
<main>
  <h1>AI可视化负载分析平台 · 意见收集</h1>
  <p class="sub">用户从壳右上角提交的问题与建议。列表新到旧，最多展示 200 条。更新于 {escape(str(data.get("updated_at") or "—"))}</p>
  <div class="cards">
    <div class="card"><div class="label">累计反馈</div><div class="value">{int(data.get("total") or 0):,}</div></div>
    <div class="card"><div class="label">本页条数</div><div class="value">{len(items[:200]):,}</div></div>
  </div>
  <table>
    <thead>
      <tr>
        <th>类型</th><th>页面</th><th>正文</th><th>联系方式</th><th>时间</th><th>会话</th>
      </tr>
    </thead>
    <tbody>
      {"".join(rows)}
    </tbody>
  </table>
  <p class="foot">JSON：<a href="/api/v1/feedback/summary">/api/v1/feedback/summary</a>
    · 访问量：<a href="/api/v1/stats">/api/v1/stats</a></p>
</main>
</body>
</html>
"""


@router.get("/feedback", response_class=HTMLResponse)
def feedback_dashboard():
    return HTMLResponse(_dashboard_html(read_summary()))


@router.get("/feedback/summary")
def feedback_summary():
    return read_summary()


@router.post("/feedback")
async def feedback_submit(request: Request, sid: str = Depends(require_session)):
    try:
        raw = await request.json()
    except Exception:
        raw = None
    kind, body, contact, page = _parse_body(raw)
    if not _allow(sid):
        raise HTTPException(status_code=429, detail="提交过于频繁，请稍后再试")
    return add_feedback(sid, kind, body, contact, page)

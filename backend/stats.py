"""整站 + 功能页访问：PV（每次打开）与 UV（会话去重），JSON 落盘；/stats 为运维展示页。"""
from __future__ import annotations

import json
import os
import re
import tempfile
import threading
import time
from datetime import datetime, timezone, timedelta
from html import escape
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, Request
from fastapi.responses import HTMLResponse

from backend.deps import require_session

router = APIRouter()

_TZ = timezone(timedelta(hours=8), name="Asia/Shanghai")
_LOCK = threading.Lock()
_LAST_HIT: dict[str, float] = {}
_RATE_SEC = 1.0
_ROOT = Path(__file__).resolve().parent.parent
_SID_RE = re.compile(r"^[a-f0-9]{32}$")

PAGE_META: dict[str, str] = {
    "home": "工作台",
    "workload-analysis": "AI负载分析",
    "kv-calculator": "显存计算",
    "vllm-scheduler": "调度仿真",
    "host-analysis": "Host分析",
}


def _now() -> datetime:
    return datetime.now(_TZ)


def _today() -> str:
    return _now().date().isoformat()


def stats_path() -> Path:
    raw = (os.environ.get("PAE_STATS_PATH") or "").strip()
    return Path(raw) if raw else _ROOT / "data" / "pageviews.json"


def _empty_page() -> dict:
    return {
        "pv": 0,
        "today_pv": 0,
        "uv": 0,
        "today_uv": 0,
        "sids": [],
        "today_sids": [],
    }


def _empty(today: str | None = None) -> dict:
    day = today or _today()
    return {
        "pv": 0,
        "today_pv": 0,
        "uv": 0,
        "today_uv": 0,
        "today_date": day,
        "updated_at": _now().isoformat(),
        "site_sids": [],
        "today_site_sids": [],
        "pages": {pid: _empty_page() for pid in PAGE_META},
    }


def _norm_int(v: object) -> int:
    try:
        n = int(v or 0)
    except (TypeError, ValueError):
        return 0
    return n if n >= 0 else 0


def _norm_sids(raw: object) -> list[str]:
    if not isinstance(raw, list):
        return []
    out: list[str] = []
    seen: set[str] = set()
    for item in raw:
        if not isinstance(item, str) or not _SID_RE.fullmatch(item):
            continue
        if item in seen:
            continue
        seen.add(item)
        out.append(item)
    return out


def _normalize_pages(raw_pages: object, today: str, file_day: str) -> dict[str, dict]:
    src = raw_pages if isinstance(raw_pages, dict) else {}
    rolled = file_day != today
    out: dict[str, dict] = {}
    for pid in PAGE_META:
        item = src.get(pid)
        if not isinstance(item, dict):
            item = {}
        sids = _norm_sids(item.get("sids"))
        today_sids = [] if rolled else _norm_sids(item.get("today_sids"))
        uv = _norm_int(item.get("uv"))
        if uv < len(sids):
            uv = len(sids)
        today_uv = 0 if rolled else _norm_int(item.get("today_uv"))
        if not rolled and today_uv < len(today_sids):
            today_uv = len(today_sids)
        out[pid] = {
            "pv": _norm_int(item.get("pv")),
            "today_pv": 0 if rolled else _norm_int(item.get("today_pv")),
            "uv": uv,
            "today_uv": today_uv,
            "sids": sids,
            "today_sids": today_sids,
        }
    return out


def _normalize(raw: object, today: str) -> dict:
    data = raw if isinstance(raw, dict) else {}
    file_day = data.get("today_date") if isinstance(data.get("today_date"), str) else today
    rolled = file_day != today
    day = today if rolled else file_day
    site_sids = _norm_sids(data.get("site_sids"))
    today_site_sids = [] if rolled else _norm_sids(data.get("today_site_sids"))
    uv = _norm_int(data.get("uv"))
    if uv < len(site_sids):
        uv = len(site_sids)
    today_uv = 0 if rolled else _norm_int(data.get("today_uv"))
    if not rolled and today_uv < len(today_site_sids):
        today_uv = len(today_site_sids)
    stamp = data.get("updated_at") if isinstance(data.get("updated_at"), str) else _now().isoformat()
    return {
        "pv": _norm_int(data.get("pv")),
        "today_pv": 0 if rolled else _norm_int(data.get("today_pv")),
        "uv": uv,
        "today_uv": today_uv,
        "today_date": day,
        "updated_at": stamp,
        "site_sids": site_sids,
        "today_site_sids": today_site_sids,
        "pages": _normalize_pages(data.get("pages"), today, file_day),
    }


def _read_unlocked() -> dict:
    today = _today()
    path = stats_path()
    if not path.is_file():
        return _empty(today)
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError, UnicodeDecodeError):
        return _empty(today)
    return _normalize(raw, today)


def _write_unlocked(data: dict) -> None:
    path = stats_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
    fd, tmp = tempfile.mkstemp(prefix=".pageviews.", suffix=".tmp", dir=str(path.parent))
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


def _allow(sid: str, bucket: str) -> bool:
    key = sid + ":" + bucket
    now = time.monotonic()
    last = _LAST_HIT.get(key, 0.0)
    if now - last < _RATE_SEC:
        return False
    _LAST_HIT[key] = now
    if len(_LAST_HIT) > 4096:
        cutoff = now - 60.0
        stale = [k for k, v in _LAST_HIT.items() if v < cutoff]
        for k in stale:
            _LAST_HIT.pop(k, None)
    return True


def _touch_uv(sids: list[str], today_sids: list[str], uv: int, today_uv: int, sid: str) -> tuple[list[str], list[str], int, int, bool]:
    """返回 (sids, today_sids, uv, today_uv, is_new_today)."""
    new_today = False
    if sid not in sids:
        sids = sids + [sid]
        uv = int(uv) + 1
    if sid not in today_sids:
        today_sids = today_sids + [sid]
        today_uv = int(today_uv) + 1
        new_today = True
    return sids, today_sids, uv, today_uv, new_today


def _public_summary(data: dict) -> dict:
    pages = []
    for pid, name in PAGE_META.items():
        item = (data.get("pages") or {}).get(pid) or _empty_page()
        pages.append({
            "id": pid,
            "name": name,
            "pv": int(item.get("pv") or 0),
            "today_pv": int(item.get("today_pv") or 0),
            "uv": int(item.get("uv") or 0),
            "today_uv": int(item.get("today_uv") or 0),
        })
    return {
        "pv": int(data.get("pv") or 0),
        "today_pv": int(data.get("today_pv") or 0),
        "uv": int(data.get("uv") or 0),
        "today_uv": int(data.get("today_uv") or 0),
        "today_date": data.get("today_date"),
        "updated_at": data.get("updated_at"),
        "pages": pages,
    }


def read_summary() -> dict:
    with _LOCK:
        return _public_summary(_read_unlocked())


def increment_site(sid: str) -> dict:
    with _LOCK:
        today = _today()
        data = _read_unlocked()
        if data.get("today_date") != today:
            data["today_pv"] = 0
            data["today_uv"] = 0
            data["today_date"] = today
            data["today_site_sids"] = []
            for pid in PAGE_META:
                data["pages"][pid]["today_pv"] = 0
                data["pages"][pid]["today_uv"] = 0
                data["pages"][pid]["today_sids"] = []
        data["pv"] = int(data["pv"]) + 1
        data["today_pv"] = int(data["today_pv"]) + 1
        site_sids, today_sids, uv, today_uv, _ = _touch_uv(
            list(data.get("site_sids") or []),
            list(data.get("today_site_sids") or []),
            int(data.get("uv") or 0),
            int(data.get("today_uv") or 0),
            sid,
        )
        data["site_sids"] = site_sids
        data["today_site_sids"] = today_sids
        data["uv"] = uv
        data["today_uv"] = today_uv
        data["updated_at"] = _now().isoformat()
        _write_unlocked(data)
        return _public_summary(data)


def increment_page(page: str, sid: str) -> dict:
    with _LOCK:
        today = _today()
        data = _read_unlocked()
        if data.get("today_date") != today:
            data["today_pv"] = 0
            data["today_uv"] = 0
            data["today_date"] = today
            data["today_site_sids"] = []
            for pid in PAGE_META:
                data["pages"][pid]["today_pv"] = 0
                data["pages"][pid]["today_uv"] = 0
                data["pages"][pid]["today_sids"] = []
        slot = data["pages"].setdefault(page, _empty_page())
        slot["pv"] = int(slot.get("pv") or 0) + 1
        slot["today_pv"] = int(slot.get("today_pv") or 0) + 1
        sids, today_sids, uv, today_uv, _ = _touch_uv(
            list(slot.get("sids") or []),
            list(slot.get("today_sids") or []),
            int(slot.get("uv") or 0),
            int(slot.get("today_uv") or 0),
            sid,
        )
        slot["sids"] = sids
        slot["today_sids"] = today_sids
        slot["uv"] = uv
        slot["today_uv"] = today_uv
        data["updated_at"] = _now().isoformat()
        _write_unlocked(data)
        return _public_summary(data)


def _parse_page(body: Any) -> str | None:
    if not isinstance(body, dict):
        return None
    raw = body.get("page")
    if not isinstance(raw, str):
        return None
    page = raw.strip()
    return page if page in PAGE_META else None


def _dashboard_html(data: dict) -> str:
    pages = data.get("pages") or []
    rows = []
    for p in pages:
        rows.append(
            "<tr>"
            f"<td>{escape(str(p.get('name') or p.get('id') or ''))}</td>"
            f"<td class='mono'>{escape(str(p.get('id') or ''))}</td>"
            f"<td class='num'>{int(p.get('uv') or 0):,}</td>"
            f"<td class='num'>{int(p.get('today_uv') or 0):,}</td>"
            f"<td class='num'>{int(p.get('pv') or 0):,}</td>"
            f"<td class='num'>{int(p.get('today_pv') or 0):,}</td>"
            "</tr>"
        )
    if not rows:
        rows.append("<tr><td colspan='6'>暂无功能页数据</td></tr>")
    return f"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>AI可视化负载分析平台 · 访问量</title>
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
  main {{ max-width:880px; margin:40px auto; padding:0 20px 48px; }}
  h1 {{ margin:0 0 6px; font-size:22px; letter-spacing:-.02em; }}
  .sub {{ margin:0 0 22px; color:var(--muted); font-size:13px; }}
  .cards {{
    display:grid; grid-template-columns:repeat(4, 1fr); gap:12px; margin-bottom:18px;
  }}
  .card {{
    background:var(--card); border:1px solid var(--bd); border-radius:14px;
    padding:16px 18px; box-shadow:0 1px 2px rgba(15,23,42,.04);
  }}
  .card .label {{ font-size:12px; color:var(--muted); font-weight:600; letter-spacing:.04em; }}
  .card .value {{ margin-top:6px; font-size:26px; font-weight:700; font-variant-numeric:tabular-nums; }}
  .card .hint {{ margin-top:4px; font-size:11px; color:var(--muted); }}
  table {{
    width:100%; border-collapse:separate; border-spacing:0;
    background:var(--card); border:1px solid var(--bd); border-radius:14px;
    overflow:hidden; box-shadow:0 1px 2px rgba(15,23,42,.04);
  }}
  th, td {{ padding:11px 14px; text-align:left; border-bottom:1px solid var(--bd); font-size:13.5px; }}
  th {{
    background:#f8fafc; color:var(--muted); font-size:12px; font-weight:700;
    letter-spacing:.04em;
  }}
  tr:last-child td {{ border-bottom:0; }}
  td.num, th.num {{ text-align:right; font-variant-numeric:tabular-nums; }}
  td.mono {{ font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:12px; color:var(--muted); }}
  .foot {{ margin-top:14px; font-size:12px; color:var(--muted); }}
  a {{ color:var(--acc); }}
  @media (max-width:720px) {{ .cards {{ grid-template-columns:1fr 1fr; }} }}
</style>
</head>
<body>
<main>
  <h1>AI可视化负载分析平台 · 访问量</h1>
  <p class="sub">访客按浏览器会话去重（同会话刷新不加访客）。打开次数每次刷新都会加。北京时间日历日 · 更新于 {escape(str(data.get("updated_at") or "—"))}</p>
  <div class="cards">
    <div class="card"><div class="label">累计访客</div><div class="value">{int(data.get("uv") or 0):,}</div><div class="hint">去重</div></div>
    <div class="card"><div class="label">今日访客</div><div class="value">{int(data.get("today_uv") or 0):,}</div><div class="hint">去重</div></div>
    <div class="card"><div class="label">累计打开</div><div class="value">{int(data.get("pv") or 0):,}</div><div class="hint">含刷新</div></div>
    <div class="card"><div class="label">今日打开</div><div class="value">{int(data.get("today_pv") or 0):,}</div><div class="hint">含刷新</div></div>
  </div>
  <table>
    <thead>
      <tr>
        <th>功能</th><th>页面 id</th>
        <th class="num">累计访客</th><th class="num">今日访客</th>
        <th class="num">累计打开</th><th class="num">今日打开</th>
      </tr>
    </thead>
    <tbody>
      {"".join(rows)}
    </tbody>
  </table>
  <p class="foot">JSON：<a href="/api/v1/stats/summary">/api/v1/stats/summary</a>
    · 日期 {escape(str(data.get("today_date") or "—"))}</p>
</main>
</body>
</html>
"""


@router.get("/stats", response_class=HTMLResponse)
def stats_dashboard():
    return HTMLResponse(_dashboard_html(read_summary()))


@router.get("/stats/summary")
def stats_summary():
    return read_summary()


@router.post("/stats/pageview")
async def stats_pageview(request: Request, sid: str = Depends(require_session)):
    try:
        body = await request.json()
    except Exception:
        body = None
    page = _parse_page(body)
    if page:
        if not _allow(sid, "page:" + page):
            return read_summary()
        return increment_page(page, sid)
    if not _allow(sid, "site"):
        return read_summary()
    return increment_site(sid)

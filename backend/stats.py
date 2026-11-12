"""整站 + 功能页访问：PV（每次打开）与 UV（会话去重），JSON 落盘；/stats 为运维展示页。

访客是人/天：会话号在标签页里，跨日算新访客。用户是人：浏览器本地的用户号，
首次出现同时计入累计用户、本月新增和今日新增；已知用户号不再增加。
累计、本月、今日都记账。没有月份字段的旧数据整段算作一个自然月；
之后每个自然月的计数写入 months，跨月后旧月份留在文件里。上线前的月份没有用户量。
"""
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
_MONTH_RE = re.compile(r"^\d{4}-\d{2}$")

PAGE_META: dict[str, str] = {
    "home": "工作台",
    "workload-analysis": "AI负载分析",
    "kv-calculator": "显存计算",
    "vllm-scheduler": "调度仿真",
    "host-analysis": "Host分析",
    "vllm-model-visualize": "模型结构分析",
    "community-daily": "社区日报",
    "guide": "使用说明和案例",
}


def _now() -> datetime:
    return datetime.now(_TZ)


def _today() -> str:
    return _now().date().isoformat()


def _this_month() -> str:
    return _now().strftime("%Y-%m")


def _month_of(day: str) -> str:
    if isinstance(day, str) and len(day) >= 7 and _MONTH_RE.fullmatch(day[:7]):
        return day[:7]
    return _this_month()


def _valid_month(value: object) -> bool:
    return isinstance(value, str) and bool(_MONTH_RE.fullmatch(value))


def stats_path() -> Path:
    raw = (os.environ.get("PAE_STATS_PATH") or "").strip()
    return Path(raw) if raw else _ROOT / "data" / "pageviews.json"


def _empty_page() -> dict:
    return {
        "pv": 0,
        "today_pv": 0,
        "month_pv": 0,
        "uv": 0,
        "today_uv": 0,
        "month_uv": 0,
        "sids": [],
        "today_sids": [],
        "month_sids": [],
    }


def _empty(today: str | None = None) -> dict:
    day = today or _today()
    return {
        "pv": 0,
        "today_pv": 0,
        "uv": 0,
        "today_uv": 0,
        "today_date": day,
        "month": _month_of(day),
        "month_pv": 0,
        "month_uv": 0,
        "updated_at": _now().isoformat(),
        "site_sids": [],
        "today_site_sids": [],
        "month_site_sids": [],
        "user_ids": [],
        "users": 0,
        "month_new": 0,
        "today_new": 0,
        "months": {},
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


def _page_counts(item: dict, *, legacy: bool, rolled_day: bool) -> dict:
    sids = _norm_sids(item.get("sids"))
    today_sids = [] if rolled_day else _norm_sids(item.get("today_sids"))
    pv = _norm_int(item.get("pv"))
    today_pv = 0 if rolled_day else _norm_int(item.get("today_pv"))
    uv = _norm_int(item.get("uv"))
    if uv < len(sids):
        uv = len(sids)
    today_uv = 0 if rolled_day else _norm_int(item.get("today_uv"))
    if not rolled_day and today_uv < len(today_sids):
        today_uv = len(today_sids)
    if legacy:
        month_sids = list(sids)
        month_pv = pv
        month_uv = uv
    else:
        month_sids = _norm_sids(item.get("month_sids"))
        month_pv = _norm_int(item.get("month_pv"))
        month_uv = _norm_int(item.get("month_uv"))
        if month_uv < len(month_sids):
            month_uv = len(month_sids)
    return {
        "pv": pv,
        "today_pv": today_pv,
        "month_pv": month_pv,
        "uv": uv,
        "today_uv": today_uv,
        "month_uv": month_uv,
        "sids": sids,
        "today_sids": today_sids,
        "month_sids": month_sids,
    }


def _normalize_stored_months(raw: object) -> dict[str, dict]:
    src = raw if isinstance(raw, dict) else {}
    out: dict[str, dict] = {}
    for key, item in src.items():
        if not _valid_month(key) or not isinstance(item, dict):
            continue
        raw_pages = item.get("pages") if isinstance(item.get("pages"), dict) else {}
        pages: dict[str, dict] = {}
        for pid in PAGE_META:
            page = raw_pages.get(pid) if isinstance(raw_pages.get(pid), dict) else {}
            pages[pid] = {"pv": _norm_int(page.get("pv")), "uv": _norm_int(page.get("uv"))}
        out[str(key)] = {
            "pv": _norm_int(item.get("pv")),
            "uv": _norm_int(item.get("uv")),
            "new": _norm_int(item.get("new")),
            "users": _norm_int(item.get("users")),
            "pages": pages,
        }
    return out


def _open_month_snapshot(data: dict) -> dict:
    src = data.get("pages") if isinstance(data.get("pages"), dict) else {}
    pages: dict[str, dict] = {}
    for pid in PAGE_META:
        item = src.get(pid) if isinstance(src.get(pid), dict) else {}
        pages[pid] = {
            "pv": _norm_int(item.get("month_pv")),
            "uv": _norm_int(item.get("month_uv")),
        }
    return {
        "pv": _norm_int(data.get("month_pv")),
        "uv": _norm_int(data.get("month_uv")),
        "new": _norm_int(data.get("month_new")),
        "users": _norm_int(data.get("users")),
        "pages": pages,
    }


def _reset_open_month(data: dict, month: str) -> None:
    data["month"] = month
    data["month_pv"] = 0
    data["month_uv"] = 0
    data["month_new"] = 0
    data["month_site_sids"] = []
    pages = data.setdefault("pages", {})
    for pid in PAGE_META:
        slot = pages.setdefault(pid, _empty_page())
        slot["month_pv"] = 0
        slot["month_uv"] = 0
        slot["month_sids"] = []


def _roll_month(data: dict, month: str) -> bool:
    """跨月时把未关闭月份的计数写入 months，再从零开始。返回是否跨了月。"""
    months = data.setdefault("months", {})
    if data.get("month") == month:
        months[month] = _open_month_snapshot(data)
        return False
    if _valid_month(data.get("month")):
        months[data["month"]] = _open_month_snapshot(data)
    _reset_open_month(data, month)
    months[month] = _open_month_snapshot(data)
    return True


def _sync_open_month(data: dict) -> None:
    key = data.get("month")
    if not _valid_month(key):
        return
    data.setdefault("months", {})[key] = _open_month_snapshot(data)


def _roll_day(data: dict, today: str) -> bool:
    if data.get("today_date") == today:
        return False
    data["today_pv"] = 0
    data["today_uv"] = 0
    data["today_new"] = 0
    data["today_date"] = today
    data["today_site_sids"] = []
    pages = data.setdefault("pages", {})
    for pid in PAGE_META:
        slot = pages.setdefault(pid, _empty_page())
        slot["today_pv"] = 0
        slot["today_uv"] = 0
        slot["today_sids"] = []
    return True


def _normalize(raw: object, today: str) -> tuple[dict, bool]:
    data = raw if isinstance(raw, dict) else {}
    file_day = data.get("today_date") if isinstance(data.get("today_date"), str) else today
    rolled = file_day != today
    day = today if rolled else file_day
    legacy = not _valid_month(data.get("month"))
    current_month = _month_of(today)
    site_sids = _norm_sids(data.get("site_sids"))
    today_site_sids = [] if rolled else _norm_sids(data.get("today_site_sids"))
    pv = _norm_int(data.get("pv"))
    today_pv = 0 if rolled else _norm_int(data.get("today_pv"))
    uv = _norm_int(data.get("uv"))
    if uv < len(site_sids):
        uv = len(site_sids)
    today_uv = 0 if rolled else _norm_int(data.get("today_uv"))
    if not rolled and today_uv < len(today_site_sids):
        today_uv = len(today_site_sids)
    user_ids = _norm_sids(data.get("user_ids"))
    users = _norm_int(data.get("users"))
    if users < len(user_ids):
        users = len(user_ids)
    month_new = 0 if legacy else _norm_int(data.get("month_new"))
    today_new = 0 if rolled else _norm_int(data.get("today_new"))
    if legacy:
        # 旧文件没有月份：整段累计算作 today_date 所在的那一个月。
        month = _month_of(file_day)
        month_pv = pv
        month_uv = uv
        month_sids = list(site_sids)
    else:
        month = str(data.get("month"))
        month_pv = _norm_int(data.get("month_pv"))
        month_sids = _norm_sids(data.get("month_site_sids"))
        month_uv = _norm_int(data.get("month_uv"))
        if month_uv < len(month_sids):
            month_uv = len(month_sids)
    src_pages = data.get("pages") if isinstance(data.get("pages"), dict) else {}
    pages: dict[str, dict] = {}
    for pid in PAGE_META:
        item = src_pages.get(pid) if isinstance(src_pages.get(pid), dict) else {}
        pages[pid] = _page_counts(item, legacy=legacy, rolled_day=rolled)
    stored_months = _normalize_stored_months(data.get("months"))
    original_current = json.loads(json.dumps(stored_months.get(current_month))) if current_month in stored_months else None
    stamp = data.get("updated_at") if isinstance(data.get("updated_at"), str) else _now().isoformat()
    out = {
        "pv": pv,
        "today_pv": today_pv,
        "uv": uv,
        "today_uv": today_uv,
        "today_date": day,
        "month": month,
        "month_pv": month_pv,
        "month_uv": month_uv,
        "updated_at": stamp,
        "site_sids": site_sids,
        "today_site_sids": today_site_sids,
        "month_site_sids": month_sids,
        "user_ids": user_ids,
        "users": users,
        "month_new": month_new,
        "today_new": today_new,
        "months": stored_months,
        "pages": pages,
    }
    month_rolled = _roll_month(out, current_month)
    snap = out["months"].get(current_month)
    dirty = legacy or rolled or month_rolled or snap != original_current
    return out, dirty


def _read_unlocked() -> dict:
    today = _today()
    path = stats_path()
    if not path.is_file():
        return _empty(today)
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError, UnicodeDecodeError):
        return _empty(today)
    data, dirty = _normalize(raw, today)
    if dirty:
        _write_unlocked(data)
    return data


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


def _bump_sid(sids: list[str], count: int, sid: str) -> tuple[list[str], int]:
    if sid not in sids:
        return sids + [sid], int(count) + 1
    return sids, int(count)


def _public_months(data: dict) -> list[dict]:
    months = data.get("months") if isinstance(data.get("months"), dict) else {}
    open_key = data.get("month") if _valid_month(data.get("month")) else None
    keys = set(months)
    if open_key:
        keys.add(open_key)
    out: list[dict] = []
    for key in sorted(keys, reverse=True):
        if key == open_key:
            bucket_pages = []
            for pid, name in PAGE_META.items():
                item = (data.get("pages") or {}).get(pid) or {}
                bucket_pages.append({
                    "id": pid,
                    "name": name,
                    "pv": int(item.get("month_pv") or 0),
                    "uv": int(item.get("month_uv") or 0),
                })
            out.append({
                "month": key,
                "pv": int(data.get("month_pv") or 0),
                "uv": int(data.get("month_uv") or 0),
                "new": int(data.get("month_new") or 0),
                "users": int(data.get("users") or 0),
                "pages": bucket_pages,
            })
            continue
        bucket = months.get(key) if isinstance(months.get(key), dict) else {}
        raw_pages = bucket.get("pages") if isinstance(bucket.get("pages"), dict) else {}
        bucket_pages = []
        for pid, name in PAGE_META.items():
            item = raw_pages.get(pid) if isinstance(raw_pages.get(pid), dict) else {}
            bucket_pages.append({
                "id": pid,
                "name": name,
                "pv": int(item.get("pv") or 0),
                "uv": int(item.get("uv") or 0),
            })
        out.append({
            "month": key,
            "pv": int(bucket.get("pv") or 0),
            "uv": int(bucket.get("uv") or 0),
            "new": int(bucket.get("new") or 0),
            "users": int(bucket.get("users") or 0),
            "pages": bucket_pages,
        })
    return out


def _public_summary(data: dict) -> dict:
    pages = []
    for pid, name in PAGE_META.items():
        item = (data.get("pages") or {}).get(pid) or _empty_page()
        pages.append({
            "id": pid,
            "name": name,
            "pv": int(item.get("pv") or 0),
            "today_pv": int(item.get("today_pv") or 0),
            "month_pv": int(item.get("month_pv") or 0),
            "uv": int(item.get("uv") or 0),
            "today_uv": int(item.get("today_uv") or 0),
            "month_uv": int(item.get("month_uv") or 0),
        })
    return {
        "pv": int(data.get("pv") or 0),
        "today_pv": int(data.get("today_pv") or 0),
        "month_pv": int(data.get("month_pv") or 0),
        "uv": int(data.get("uv") or 0),
        "today_uv": int(data.get("today_uv") or 0),
        "month_uv": int(data.get("month_uv") or 0),
        "users": int(data.get("users") or 0),
        "month_new": int(data.get("month_new") or 0),
        "today_new": int(data.get("today_new") or 0),
        "today_date": data.get("today_date"),
        "month": data.get("month"),
        "updated_at": data.get("updated_at"),
        "pages": pages,
        "months": _public_months(data),
    }


def read_summary() -> dict:
    with _LOCK:
        return _public_summary(_read_unlocked())


def _bump_user(data: dict, uid: str | None) -> None:
    if not isinstance(uid, str) or not _SID_RE.fullmatch(uid):
        return
    ids = list(data.get("user_ids") or [])
    if uid in ids:
        return
    data["user_ids"] = ids + [uid]
    data["users"] = int(data.get("users") or 0) + 1
    data["month_new"] = int(data.get("month_new") or 0) + 1
    data["today_new"] = int(data.get("today_new") or 0) + 1


def increment_site(sid: str, uid: str | None = None) -> dict:
    with _LOCK:
        today = _today()
        data = _read_unlocked()
        _roll_day(data, today)
        _roll_month(data, _month_of(today))
        data["pv"] = int(data["pv"]) + 1
        data["today_pv"] = int(data["today_pv"]) + 1
        data["month_pv"] = int(data.get("month_pv") or 0) + 1
        data["site_sids"], data["uv"] = _bump_sid(
            list(data.get("site_sids") or []), int(data.get("uv") or 0), sid,
        )
        data["today_site_sids"], data["today_uv"] = _bump_sid(
            list(data.get("today_site_sids") or []), int(data.get("today_uv") or 0), sid,
        )
        data["month_site_sids"], data["month_uv"] = _bump_sid(
            list(data.get("month_site_sids") or []), int(data.get("month_uv") or 0), sid,
        )
        _bump_user(data, uid)
        data["updated_at"] = _now().isoformat()
        _sync_open_month(data)
        _write_unlocked(data)
        return _public_summary(data)


def increment_page(page: str, sid: str) -> dict:
    with _LOCK:
        today = _today()
        data = _read_unlocked()
        _roll_day(data, today)
        _roll_month(data, _month_of(today))
        slot = data["pages"].setdefault(page, _empty_page())
        slot["pv"] = int(slot.get("pv") or 0) + 1
        slot["today_pv"] = int(slot.get("today_pv") or 0) + 1
        slot["month_pv"] = int(slot.get("month_pv") or 0) + 1
        slot["sids"], slot["uv"] = _bump_sid(
            list(slot.get("sids") or []), int(slot.get("uv") or 0), sid,
        )
        slot["today_sids"], slot["today_uv"] = _bump_sid(
            list(slot.get("today_sids") or []), int(slot.get("today_uv") or 0), sid,
        )
        slot["month_sids"], slot["month_uv"] = _bump_sid(
            list(slot.get("month_sids") or []), int(slot.get("month_uv") or 0), sid,
        )
        data["updated_at"] = _now().isoformat()
        _sync_open_month(data)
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
            f"<td class='num'>{int(p.get('month_uv') or 0):,}</td>"
            f"<td class='num'>{int(p.get('today_uv') or 0):,}</td>"
            f"<td class='num'>{int(p.get('pv') or 0):,}</td>"
            f"<td class='num'>{int(p.get('month_pv') or 0):,}</td>"
            f"<td class='num'>{int(p.get('today_pv') or 0):,}</td>"
            "</tr>"
        )
    if not rows:
        rows.append("<tr><td colspan='8'>暂无功能页数据</td></tr>")
    month_rows = []
    for item in data.get("months") or []:
        month_rows.append(
            "<tr>"
            f"<td>{escape(str(item.get('month') or ''))}</td>"
            f"<td class='num'>{int(item.get('uv') or 0):,}</td>"
            f"<td class='num'>{int(item.get('pv') or 0):,}</td>"
            f"<td class='num'>{int(item.get('new') or 0):,}</td>"
            f"<td class='num'>{int(item.get('users') or 0):,}</td>"
            "</tr>"
        )
    if not month_rows:
        month_rows.append("<tr><td colspan='5'>暂无月份数据</td></tr>")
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
  main {{ max-width:1040px; margin:40px auto; padding:0 20px 48px; }}
  h1 {{ margin:0 0 6px; font-size:22px; letter-spacing:-.02em; }}
  h2 {{ margin:22px 0 10px; font-size:15px; letter-spacing:-.01em; }}
  .sub {{ margin:0 0 22px; color:var(--muted); font-size:13px; }}
  .cards {{
    display:grid; grid-template-columns:repeat(3, 1fr); gap:12px; margin-bottom:18px;
  }}
  .card {{
    background:var(--card); border:1px solid var(--bd); border-radius:14px;
    padding:16px 18px; box-shadow:0 1px 2px rgba(15,23,42,.04);
  }}
  .card .label {{ font-size:12px; color:var(--muted); font-weight:600; letter-spacing:.04em; }}
  .card .value {{ margin-top:6px; font-size:26px; font-weight:700; font-variant-numeric:tabular-nums; }}
  .card .hint {{ margin-top:4px; font-size:11px; color:var(--muted); }}
  table {{
    width:100%; border-collapse:separate; border-spacing:0; margin-bottom:8px;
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
  <p class="sub">访客按浏览器会话去重，单位是人/天（同会话刷新不加访客）。用户按浏览器去重，单位是人（同一浏览器只在第一次出现时计入）。打开次数每次刷新都会加。北京时间自然月与日历日 · 更新于 {escape(str(data.get("updated_at") or "—"))}</p>
  <div class="cards">
    <div class="card"><div class="label">累计访客（人/天）</div><div class="value">{int(data.get("uv") or 0):,}</div><div class="hint">会话去重</div></div>
    <div class="card"><div class="label">本月访客（人/天）</div><div class="value">{int(data.get("month_uv") or 0):,}</div><div class="hint">会话去重</div></div>
    <div class="card"><div class="label">今日访客（人/天）</div><div class="value">{int(data.get("today_uv") or 0):,}</div><div class="hint">会话去重</div></div>
    <div class="card"><div class="label">累计用户（人）</div><div class="value">{int(data.get("users") or 0):,}</div><div class="hint">浏览器去重</div></div>
    <div class="card"><div class="label">今日新增（人）</div><div class="value">{int(data.get("today_new") or 0):,}</div><div class="hint">首次出现</div></div>
    <div class="card"><div class="label">累计打开</div><div class="value">{int(data.get("pv") or 0):,}</div><div class="hint">含刷新</div></div>
    <div class="card"><div class="label">本月打开</div><div class="value">{int(data.get("month_pv") or 0):,}</div><div class="hint">含刷新</div></div>
    <div class="card"><div class="label">今日打开</div><div class="value">{int(data.get("today_pv") or 0):,}</div><div class="hint">含刷新</div></div>
  </div>
  <table>
    <thead>
      <tr>
        <th>功能</th><th>页面 id</th>
        <th class="num">累计访客（人/天）</th><th class="num">本月访客（人/天）</th><th class="num">今日访客（人/天）</th>
        <th class="num">累计打开</th><th class="num">本月打开</th><th class="num">今日打开</th>
      </tr>
    </thead>
    <tbody>
      {"".join(rows)}
    </tbody>
  </table>
  <h2>每月</h2>
  <table>
    <thead>
      <tr>
        <th>月份</th>
        <th class="num">访客（人/天）</th>
        <th class="num">打开</th>
        <th class="num">新增用户（人）</th>
        <th class="num">累计用户（人）</th>
      </tr>
    </thead>
    <tbody>
      {"".join(month_rows)}
    </tbody>
  </table>
  <p class="foot">JSON：<a href="/api/v1/stats/summary">/api/v1/stats/summary</a>
    · 日期 {escape(str(data.get("today_date") or "—"))}
    · 月份 {escape(str(data.get("month") or "—"))}</p>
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
    return increment_site(sid, request.headers.get("X-PAE-User"))

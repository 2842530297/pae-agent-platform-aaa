"""整站 PV：累计 + 今日（Asia/Shanghai 日历日），JSON 落盘。"""
from __future__ import annotations

import json
import os
import tempfile
import threading
import time
from datetime import datetime, timezone, timedelta
from pathlib import Path

from fastapi import APIRouter, Depends

from backend.deps import require_session

router = APIRouter()

_TZ = timezone(timedelta(hours=8), name="Asia/Shanghai")
_LOCK = threading.Lock()
_LAST_HIT: dict[str, float] = {}
_RATE_SEC = 1.0
_ROOT = Path(__file__).resolve().parent.parent


def _now() -> datetime:
    return datetime.now(_TZ)


def _today() -> str:
    return _now().date().isoformat()


def stats_path() -> Path:
    raw = (os.environ.get("PAE_STATS_PATH") or "").strip()
    return Path(raw) if raw else _ROOT / "data" / "pageviews.json"


def _empty(today: str | None = None) -> dict:
    day = today or _today()
    return {"pv": 0, "today_pv": 0, "today_date": day, "updated_at": _now().isoformat()}


def _normalize(raw: object, today: str) -> dict:
    data = raw if isinstance(raw, dict) else {}
    try:
        pv = int(data.get("pv") or 0)
    except (TypeError, ValueError):
        pv = 0
    try:
        today_pv = int(data.get("today_pv") or 0)
    except (TypeError, ValueError):
        today_pv = 0
    day = data.get("today_date") if isinstance(data.get("today_date"), str) else today
    if pv < 0:
        pv = 0
    if today_pv < 0:
        today_pv = 0
    if day != today:
        today_pv = 0
        day = today
    stamp = data.get("updated_at") if isinstance(data.get("updated_at"), str) else _now().isoformat()
    return {"pv": pv, "today_pv": today_pv, "today_date": day, "updated_at": stamp}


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


def _allow(sid: str) -> bool:
    now = time.monotonic()
    last = _LAST_HIT.get(sid, 0.0)
    if now - last < _RATE_SEC:
        return False
    _LAST_HIT[sid] = now
    if len(_LAST_HIT) > 4096:
        cutoff = now - 60.0
        stale = [k for k, v in _LAST_HIT.items() if v < cutoff]
        for k in stale:
            _LAST_HIT.pop(k, None)
    return True


def read_summary() -> dict:
    with _LOCK:
        return _read_unlocked()


def increment() -> dict:
    with _LOCK:
        today = _today()
        data = _read_unlocked()
        data["pv"] = int(data["pv"]) + 1
        if data.get("today_date") != today:
            data["today_pv"] = 1
            data["today_date"] = today
        else:
            data["today_pv"] = int(data["today_pv"]) + 1
        data["updated_at"] = _now().isoformat()
        _write_unlocked(data)
        return data


@router.get("/stats/summary")
def stats_summary():
    return read_summary()


@router.post("/stats/pageview")
def stats_pageview(sid: str = Depends(require_session)):
    if not _allow(sid):
        return read_summary()
    return increment()

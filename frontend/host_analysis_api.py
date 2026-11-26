"""Upload + parse host CPU traces; cache only the parsed table, never the raw trace."""
from __future__ import annotations

import asyncio
import json
import os
import secrets
import sys
import tempfile
import time
from pathlib import Path

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, JSONResponse

HERE = Path(__file__).resolve().parent
TOOLS = HERE / "host-analysis" / "tools"
if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

from table_io import compact_result, is_table_file, load_table, write_csv, write_xlsx  # noqa: E402
from trace_analyzer import analyze_path  # noqa: E402

router = APIRouter()

MAX_BYTES = 2 * 1024 * 1024 * 1024
MAX_TABLE_BYTES = 80 * 1024 * 1024
CHUNK = 8 * 1024 * 1024
REJECT_SUFFIX = {".doc", ".docx", ".pdf", ".png", ".jpg", ".jpeg", ".gif", ".webp"}


def cache_dir() -> Path:
    raw = (os.environ.get("PAE_HOST_CACHE_DIR") or "").strip()
    if raw:
        return Path(raw)
    root = (os.environ.get("PAE_DATA_DIR") or "/opt/atomgit").strip()
    return Path(root) / "host-analysis-cache"
CACHE_TTL = 12 * 3600
CACHE_MAX = 24


def _gc_cache() -> None:
    cache_dir().mkdir(parents=True, exist_ok=True)
    now = time.time()
    items = []
    for path in cache_dir().glob("*.json"):
        try:
            age = now - path.stat().st_mtime
        except OSError:
            continue
        if age > CACHE_TTL:
            _unlink_cache(path.stem)
        else:
            items.append((path.stat().st_mtime, path.stem))
    items.sort()
    while len(items) > CACHE_MAX:
        _unlink_cache(items.pop(0)[1])


def _unlink_cache(cid: str) -> None:
    for suffix in (".json", ".csv", ".xlsx"):
        try:
            (cache_dir() / f"{cid}{suffix}").unlink()
        except OSError:
            pass


def _put_result(result: dict) -> str:
    _gc_cache()
    cid = secrets.token_hex(16)
    compact = compact_result(result)
    cache_dir().mkdir(parents=True, exist_ok=True)
    (cache_dir() / f"{cid}.json").write_text(json.dumps(compact, ensure_ascii=False), encoding="utf-8")
    try:
        write_csv(str(cache_dir() / f"{cid}.csv"), compact)
        write_xlsx(str(cache_dir() / f"{cid}.xlsx"), compact)
    except Exception:
        pass
    return cid


def _get_result(cid: str) -> dict:
    if not cid or any(ch in cid for ch in "/\\.") or len(cid) > 64:
        raise HTTPException(status_code=404, detail="缓存不存在")
    path = cache_dir() / f"{cid}.json"
    if not path.is_file():
        raise HTTPException(status_code=404, detail="解析表已过期，请重新导入")
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        raise HTTPException(status_code=404, detail=f"读取解析表失败：{exc}") from exc
    if not isinstance(data, dict):
        raise HTTPException(status_code=404, detail="解析表损坏")
    return data


def _slim(result: dict, cid: str, name: str) -> dict:
    summary = result.get("summary") if isinstance(result.get("summary"), dict) else {}
    return {
        "ok": True,
        "cacheId": cid,
        "file": name,
        "format": result.get("format"),
        "summary": summary,
        "threadCount": len(result.get("threads") or []),
    }


async def _analyze_file(path: Path, name: str, top_n: int):
    n = max(1, min(int(top_n or 10), 50))
    table = is_table_file(name)

    def work():
        if table:
            return load_table(str(path), name)
        return analyze_path(str(path), top_n=n, filename=name)

    try:
        result = await asyncio.to_thread(work)
    except ValueError as exc:
        return JSONResponse({"ok": False, "error": str(exc)}, status_code=400)
    except Exception as exc:
        return JSONResponse({"ok": False, "error": f"解析失败：{exc}"}, status_code=400)
    if not isinstance(result, dict):
        return JSONResponse({"ok": False, "error": "解析结果无效"}, status_code=400)
    result["ok"] = True
    result["file"] = name
    cid = _put_result(result)
    return _slim(result, cid, name)


@router.post("/api/v1/host-analysis/parse")
async def parse_trace(
    file: UploadFile = File(...),
    top_n: int = Form(10),
):
    name = file.filename or "trace"
    lower = name.lower()
    if any(lower.endswith(s) for s in REJECT_SUFFIX):
        raise HTTPException(status_code=400, detail="这是办公/图片文件，不是 CPU trace 或解析表。")
    if lower.endswith((".xls", ".xlsb")):
        raise HTTPException(status_code=400, detail="请另存为 .xlsx 或 .csv 后再导入。")
    table = is_table_file(name)
    suffix = Path(name).suffix if Path(name).suffix else ".trace"
    tmp = tempfile.NamedTemporaryFile(delete=False, suffix=suffix)
    tmp_path = tmp.name
    total = 0
    limit = MAX_TABLE_BYTES if table else MAX_BYTES
    try:
        while True:
            chunk = await file.read(CHUNK)
            if not chunk:
                break
            total += len(chunk)
            if total > limit:
                raise HTTPException(status_code=413, detail="文件过大")
            tmp.write(chunk)
        tmp.close()
        if total == 0:
            raise HTTPException(status_code=400, detail="空文件")
        return await _analyze_file(Path(tmp_path), name, top_n)
    except HTTPException:
        raise
    finally:
        try:
            tmp.close()
        except Exception:
            pass
        try:
            os.unlink(tmp_path)
        except OSError:
            pass


@router.get("/api/v1/host-analysis/latest")
def get_latest_result():
    cache_dir().mkdir(parents=True, exist_ok=True)
    files = [p for p in cache_dir().glob("*.json") if p.is_file()]
    if not files:
        raise HTTPException(status_code=404, detail="还没有解析表，请先在工作台导入")
    files.sort(key=lambda p: p.stat().st_mtime, reverse=True)
    cid = files[0].stem
    data = _get_result(cid)
    return _slim(data, cid, data.get("file") or "")


@router.get("/api/v1/host-analysis/result/{cache_id}")
def get_cached_result(cache_id: str):
    data = _get_result(cache_id)
    data["ok"] = True
    data["cacheId"] = cache_id
    return data


@router.delete("/api/v1/host-analysis/result/{cache_id}")
def delete_cached_result(cache_id: str):
    if not cache_id or any(ch in cache_id for ch in "/\\.") or len(cache_id) > 64:
        raise HTTPException(status_code=404, detail="缓存不存在")
    _unlink_cache(cache_id)
    return {"ok": True}


@router.get("/api/v1/host-analysis/result/{cache_id}/table")
def download_cached_table(cache_id: str, fmt: str = "csv"):
    _get_result(cache_id)
    kind = (fmt or "csv").lower()
    if kind == "xlsx":
        path = cache_dir() / f"{cache_id}.xlsx"
        media = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        filename = "host-analysis.xlsx"
    else:
        path = cache_dir() / f"{cache_id}.csv"
        media = "text/csv"
        filename = "host-analysis.csv"
    if not path.is_file():
        raise HTTPException(status_code=404, detail="表格文件不存在")
    return FileResponse(path, media_type=media, filename=filename)

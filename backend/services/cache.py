from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path
from typing import Any

from backend.config import settings
from backend.db import get_conn


def _now() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def cache_key(agent_type: str, source_path: str, fingerprint: str) -> str:
    return f"{agent_type}|{source_path}|{fingerprint}"


def get_extract(agent_type: str, source_path: str, fingerprint: str) -> dict[str, Any] | None:
    key = cache_key(agent_type, source_path, fingerprint)
    conn = get_conn()
    row = conn.execute(
        "SELECT json_relpath FROM extract_cache WHERE cache_key=?", (key,)
    ).fetchone()
    if not row:
        return None
    path = settings.output_dir / row["json_relpath"]
    if not path.exists():
        conn.execute("DELETE FROM extract_cache WHERE cache_key=?", (key,))
        conn.commit()
        return None
    with open(path, "r", encoding="utf-8") as f:
        data = json.load(f)
    conn.execute("UPDATE extract_cache SET last_hit_at=? WHERE cache_key=?", (_now(), key))
    conn.commit()
    return data


def put_extract(
    agent_type: str,
    source_path: str,
    fingerprint: str,
    format_name: str,
    data: dict[str, Any],
) -> str:
    rel = Path("cache") / f"{agent_type}_{fingerprint}.json"
    dest = settings.output_dir / rel
    dest.parent.mkdir(parents=True, exist_ok=True)
    with open(dest, "w", encoding="utf-8") as f:
        json.dump(data, f, ensure_ascii=False)
    key = cache_key(agent_type, source_path, fingerprint)
    now = _now()
    conn = get_conn()
    conn.execute(
        """
        INSERT INTO extract_cache (cache_key, agent_type, source_path, fingerprint, format, json_relpath, created_at, last_hit_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(cache_key) DO UPDATE SET
            format=excluded.format,
            json_relpath=excluded.json_relpath,
            last_hit_at=excluded.last_hit_at
        """,
        (key, agent_type, source_path, fingerprint, format_name, str(rel), now, now),
    )
    conn.commit()
    return str(rel)


def clear_extract_cache() -> int:
    conn = get_conn()
    cur = conn.execute("SELECT json_relpath FROM extract_cache")
    rows = cur.fetchall()
    for row in rows:
        path = settings.output_dir / row["json_relpath"]
        if path.exists():
            path.unlink()
    conn.execute("DELETE FROM extract_cache")
    conn.commit()
    return len(rows)


def insert_job(
    job_id: str,
    agent_type: str,
    mode: str,
    status: str,
    inputs: dict[str, Any],
    summary: dict[str, Any] | None,
    cache_hit: bool,
    error: str | None,
    elapsed_ms: int | None,
    session_id: str = "",
    file_token: str = "",
) -> None:
    conn = get_conn()
    conn.execute(
        """
        INSERT INTO jobs (id, agent_type, mode, status, input_json, summary_json, cache_hit, error, elapsed_ms, created_at, session_id, file_token)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            job_id,
            agent_type,
            mode,
            status,
            json.dumps(inputs, ensure_ascii=False),
            json.dumps(summary, ensure_ascii=False) if summary is not None else None,
            1 if cache_hit else 0,
            error,
            elapsed_ms,
            _now(),
            session_id,
            file_token,
        ),
    )
    conn.commit()


def add_artifacts(job_id: str, artifacts: list[tuple[str, str, str]]) -> None:
    conn = get_conn()
    conn.executemany(
        "INSERT INTO artifacts (job_id, kind, filename, relpath) VALUES (?, ?, ?, ?)",
        [(job_id, k, fn, rel) for k, fn, rel in artifacts],
    )
    conn.commit()


def list_jobs(limit: int = 20, session_id: str | None = None) -> list[dict[str, Any]]:
    conn = get_conn()
    if session_id:
        rows = conn.execute(
            "SELECT * FROM jobs WHERE session_id=? ORDER BY created_at DESC LIMIT ?",
            (session_id, limit),
        ).fetchall()
    else:
        rows = []
    jobs = []
    for row in rows:
        jobs.append(_job_dict(row, include_artifacts=False))
    return jobs


def get_job(job_id: str) -> dict[str, Any] | None:
    conn = get_conn()
    row = conn.execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone()
    if not row:
        return None
    return _job_dict(row, include_artifacts=True)


def list_recent_paths(agent_type: str | None = None, limit: int = 12) -> list[str]:
    conn = get_conn()
    if agent_type:
        rows = conn.execute(
            "SELECT input_json FROM jobs WHERE agent_type=? AND status='success' ORDER BY created_at DESC LIMIT 40",
            (agent_type,),
        ).fetchall()
    else:
        rows = conn.execute(
            "SELECT input_json FROM jobs WHERE status='success' ORDER BY created_at DESC LIMIT 40"
        ).fetchall()
    seen: list[str] = []
    for row in rows:
        try:
            payload = json.loads(row["input_json"] or "{}")
        except json.JSONDecodeError:
            continue
        for key in ("data_path", "path_a", "path_b"):
            val = payload.get(key)
            if val and val not in seen:
                seen.append(val)
        if len(seen) >= limit:
            break
    return seen[:limit]


def _job_dict(row, include_artifacts: bool) -> dict[str, Any]:
    item = {
        "id": row["id"],
        "agent_type": row["agent_type"],
        "mode": row["mode"],
        "status": row["status"],
        "inputs": json.loads(row["input_json"] or "{}"),
        "summary": json.loads(row["summary_json"]) if row["summary_json"] else None,
        "cache_hit": bool(row["cache_hit"]),
        "error": row["error"],
        "elapsed_ms": row["elapsed_ms"],
        "created_at": row["created_at"],
        "session_id": row["session_id"] if "session_id" in row.keys() else "",
        "file_token": row["file_token"] if "file_token" in row.keys() else "",
        "artifacts": [],
    }
    if include_artifacts:
        arts = get_conn().execute(
            "SELECT kind, filename, relpath FROM artifacts WHERE job_id=?", (row["id"],)
        ).fetchall()
        item["artifacts"] = [
            {"kind": a["kind"], "filename": a["filename"], "relpath": a["relpath"]}
            for a in arts
        ]
    return item


def delete_job_files(job_id: str) -> None:
    job_dir = settings.output_dir / "jobs" / job_id
    if job_dir.exists():
        import shutil

        shutil.rmtree(job_dir, ignore_errors=True)


def wipe_session(session_id: str) -> int:
    if not session_id:
        return 0
    conn = get_conn()
    rows = conn.execute("SELECT id FROM jobs WHERE session_id=?", (session_id,)).fetchall()
    for row in rows:
        delete_job_files(row["id"])
        conn.execute("DELETE FROM artifacts WHERE job_id=?", (row["id"],))
    conn.execute("DELETE FROM jobs WHERE session_id=?", (session_id,))
    conn.commit()
    from backend.services.io_utils import remove_session_uploads

    remove_session_uploads(session_id)
    return len(rows)


def purge_expired_jobs(ttl_seconds: int | None = None) -> int:
    from datetime import datetime, timedelta

    ttl = settings.job_ttl_seconds if ttl_seconds is None else ttl_seconds
    cutoff = (datetime.now() - timedelta(seconds=ttl)).strftime("%Y-%m-%d %H:%M:%S")
    conn = get_conn()
    rows = conn.execute("SELECT id, session_id FROM jobs WHERE created_at < ?", (cutoff,)).fetchall()
    removed = 0
    for row in rows:
        delete_job_files(row["id"])
        conn.execute("DELETE FROM artifacts WHERE job_id=?", (row["id"],))
        conn.execute("DELETE FROM jobs WHERE id=?", (row["id"],))
        removed += 1
    conn.commit()
    return removed

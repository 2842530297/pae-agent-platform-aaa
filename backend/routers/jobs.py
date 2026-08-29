from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query

from backend.deps import require_session
from backend.services import cache

router = APIRouter()


def _public_job(job: dict, include_token: bool) -> dict:
    token = job.get("file_token") or ""
    artifacts = []
    for art in job.get("artifacts") or []:
        item = dict(art)
        if include_token and token:
            item["url"] = f"/api/v1/files/{job['id']}/{art['filename']}?k={token}"
        artifacts.append(item)
    return {
        "id": job["id"],
        "agent_type": job["agent_type"],
        "mode": job["mode"],
        "status": job["status"],
        "summary": job.get("summary"),
        "cache_hit": job.get("cache_hit"),
        "error": job.get("error"),
        "elapsed_ms": job.get("elapsed_ms"),
        "created_at": job.get("created_at"),
        "artifacts": artifacts,
    }


@router.get("/jobs")
def list_jobs(
    limit: int = Query(default=20, ge=1, le=100),
    session_id: str = Depends(require_session),
):
    items = cache.list_jobs(limit=limit, session_id=session_id)
    return {"items": [_public_job(j, include_token=False) for j in items]}


@router.get("/jobs/{job_id}")
def get_job(job_id: str, session_id: str = Depends(require_session)):
    job = cache.get_job(job_id)
    if not job or job.get("session_id") != session_id:
        raise HTTPException(status_code=404, detail="任务不存在")
    return _public_job(job, include_token=True)


@router.delete("/session")
def wipe_my_data(session_id: str = Depends(require_session)):
    n = cache.wipe_session(session_id)
    return {"cleared": n}


@router.get("/paths/recent")
def recent_paths(session_id: str = Depends(require_session)):
    return {"items": []}


@router.delete("/cache")
def clear_cache(session_id: str = Depends(require_session)):
    n = cache.wipe_session(session_id)
    return {"cleared": n}

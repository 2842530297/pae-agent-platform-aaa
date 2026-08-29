from __future__ import annotations

import secrets
from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse

from backend.config import settings
from backend.services import cache

router = APIRouter()


@router.get("/files/{job_id}/{filename}")
def get_file(job_id: str, filename: str, k: str = "", download: int = 0):
    job = cache.get_job(job_id)
    token = (job or {}).get("file_token") or ""
    if not job or not k or not token or len(k) != len(token) or not secrets.compare_digest(k, token):
        raise HTTPException(status_code=404, detail="文件不存在")
    match = next((a for a in job["artifacts"] if a["filename"] == filename), None)
    if not match:
        raise HTTPException(status_code=404, detail="文件不存在")
    path = (settings.output_dir / match["relpath"]).resolve()
    try:
        path.relative_to(settings.output_dir.resolve())
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="非法文件路径") from exc
    if not path.exists():
        raise HTTPException(status_code=404, detail="文件已丢失")
    is_html = filename.endswith(".html")
    media = "text/html; charset=utf-8" if is_html else None
    # iframe preview needs inline; clicking 「下载」 must still get attachment afterwards
    if download:
        disposition = "attachment"
    elif is_html:
        disposition = "inline"
    else:
        disposition = "attachment"
    return FileResponse(
        path,
        filename=filename,
        media_type=media,
        content_disposition_type=disposition,
    )

from __future__ import annotations

from pathlib import Path
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, UploadFile

from backend.agents.base import AgentError
from backend.config import settings
from backend.deps import require_session
from backend.services.io_utils import extract_archive, purge_stale_uploads, remove_staging_tree

router = APIRouter()
CHUNK = 1024 * 1024


def _suffix(filename: str) -> str:
    parts = Path(filename).suffixes
    if len(parts) >= 2 and "".join(parts[-2:]).lower() == ".tar.gz":
        return ".tar.gz"
    return (parts[-1] if parts else ".bin").lower()


@router.post("/uploads")
async def upload_archive(file: UploadFile, session_id: str = Depends(require_session)):
    if not file.filename:
        raise HTTPException(status_code=400, detail="未选择文件")
    staging_id = uuid4().hex
    session_dir = settings.upload_dir / session_id
    session_dir.mkdir(parents=True, exist_ok=True)
    packed = session_dir / f"{staging_id}{_suffix(file.filename)}"
    dest = session_dir / staging_id
    written = 0
    try:
        with packed.open("wb") as out:
            while True:
                chunk = await file.read(CHUNK)
                if not chunk:
                    break
                written += len(chunk)
                if written > settings.max_upload_bytes:
                    raise HTTPException(
                        status_code=413,
                        detail=f"文件超过上限 {settings.max_upload_bytes // (1024 * 1024)} MB，请只打包分析所需目录。",
                    )
                out.write(chunk)
        unpacked = extract_archive(packed, dest)
    except HTTPException:
        remove_staging_tree(dest)
        raise
    except AgentError as exc:
        remove_staging_tree(dest)
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc
    except Exception as exc:
        remove_staging_tree(dest)
        raise HTTPException(status_code=400, detail=f"解压失败：{exc}") from exc
    finally:
        packed.unlink(missing_ok=True)
    return {
        "path": str(unpacked),
        "staging_id": staging_id,
        "filename": file.filename,
        "bytes": written,
    }


@router.delete("/uploads/{staging_id}")
def delete_staging(staging_id: str, session_id: str = Depends(require_session)):
    if not staging_id.isalnum() or len(staging_id) > 64:
        raise HTTPException(status_code=400, detail="无效的上传编号")
    remove_staging_tree(settings.upload_dir / session_id / staging_id)
    return {"ok": True, "staging_id": staging_id}


@router.post("/uploads/purge")
def purge_uploads(session_id: str = Depends(require_session)):
    return {"removed": purge_stale_uploads()}

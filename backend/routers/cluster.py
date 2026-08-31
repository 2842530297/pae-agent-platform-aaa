from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException

from backend.agents.base import AgentError
from backend.agents.runtime import runtime
from backend.deps import require_session
from backend.schemas.models import PathRequest

router = APIRouter()


def _inputs(body: PathRequest, mode: str) -> dict:
    if mode == "compare":
        return {"path_a": body.path_a, "path_b": body.path_b}
    return {"data_path": body.data_path}


@router.post("/cluster/analyze")
def cluster_analyze(body: PathRequest, session_id: str = Depends(require_session)):
    try:
        return runtime.run("cluster-analysis", "single", _inputs(body, "single"), body.force_refresh, session_id=session_id)
    except AgentError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc


@router.post("/cluster/compare")
def cluster_compare(body: PathRequest, session_id: str = Depends(require_session)):
    try:
        return runtime.run("cluster-analysis", "compare", _inputs(body, "compare"), body.force_refresh, session_id=session_id)
    except AgentError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc

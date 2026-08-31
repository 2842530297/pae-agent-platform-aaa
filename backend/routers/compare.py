from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException

from backend.agents.base import AgentError
from backend.agents.runtime import runtime
from backend.deps import require_session
from backend.schemas.models import PathRequest

router = APIRouter()


@router.post("/compare/analyze")
def compare_analyze(body: PathRequest, session_id: str = Depends(require_session)):
    try:
        return runtime.run(
            "compare-analyzer",
            "single",
            {"data_path": body.data_path},
            body.force_refresh,
            session_id=session_id,
        )
    except AgentError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc

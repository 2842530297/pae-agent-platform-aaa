from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException

from backend.agents.base import AgentError
from backend.agents.runtime import runtime
from backend.deps import require_session
from backend.registry import registry
from backend.schemas.models import DetectRequest, RunRequest

router = APIRouter()


@router.get("/agents")
def list_agents():
    return {"items": registry.list_specs()}


@router.post("/agents/{agent_id}/detect")
def detect_agent(agent_id: str, body: DetectRequest, session_id: str = Depends(require_session)):
    try:
        return runtime.detect(agent_id, body.mode, body.inputs, session_id=session_id)
    except AgentError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc


@router.post("/agents/{agent_id}/run")
def run_agent(agent_id: str, body: RunRequest, session_id: str = Depends(require_session)):
    try:
        return runtime.run(agent_id, body.mode, body.inputs, body.force_refresh, session_id=session_id)
    except AgentError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.message) from exc

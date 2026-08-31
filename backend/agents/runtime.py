from __future__ import annotations

import secrets
import time
from typing import Any
from uuid import uuid4

from backend.agents.base import AgentError, DetectResult
from backend.config import settings
from backend.registry import registry
from backend.services import cache
from backend.services.io_utils import assert_session_owns_path, cleanup_input_paths


class JobRuntime:
    def detect(self, agent_id: str, mode: str, inputs: dict[str, Any], session_id: str = "") -> dict[str, Any]:
        self._guard_inputs(inputs, session_id)
        agent = registry.get(agent_id)
        if mode not in agent.spec.modes:
            raise AgentError(f"不支持的模式：{mode}")
        result: DetectResult = agent.detect(mode, inputs)
        return {
            "ok": result.ok,
            "format": result.format,
            "message": result.message,
            "found_files": result.found_files,
            "missing_files": result.missing_files,
            "hint": result.hint,
            "suggest_page": result.suggest_page,
            "details": result.details,
        }

    def run(
        self,
        agent_id: str,
        mode: str,
        inputs: dict[str, Any],
        force_refresh: bool = False,
        session_id: str = "",
    ) -> dict[str, Any]:
        del force_refresh
        self._guard_inputs(inputs, session_id)
        agent = registry.get(agent_id)
        if agent.spec.status != "ready":
            raise AgentError(f"「{agent.spec.name}」即将上线，暂不可运行。")
        if mode not in agent.spec.modes:
            raise AgentError(f"不支持的模式：{mode}")

        job_id = uuid4().hex[:12]
        file_token = secrets.token_urlsafe(24)
        started = time.perf_counter()
        job_dir = settings.output_dir / "jobs" / job_id
        job_dir.mkdir(parents=True, exist_ok=True)
        safe_inputs = {"origin": "upload"}

        try:
            targets = agent.fingerprint_paths(mode, inputs)
            extracted = {key: agent.extract(path, inputs) for key, path in targets.items()}
            result = agent.render(mode, extracted, inputs, str(job_dir))
            result.cache_hit = False
            elapsed_ms = int((time.perf_counter() - started) * 1000)
            cache.insert_job(
                job_id,
                agent.spec.id,
                mode,
                "success",
                safe_inputs,
                result.summary,
                False,
                None,
                elapsed_ms,
                session_id=session_id,
                file_token=file_token,
            )
            cache.add_artifacts(
                job_id,
                [(a.kind, a.filename, a.relpath) for a in result.artifacts],
            )
            return {
                "job_id": job_id,
                "agent_type": agent.spec.id,
                "mode": mode,
                "status": "success",
                "cache_hit": False,
                "elapsed_ms": elapsed_ms,
                "summary": result.summary,
                "format": result.format,
                "artifacts": [
                    {
                        "kind": a.kind,
                        "filename": a.filename,
                        "url": f"/api/v1/files/{job_id}/{a.filename}?k={file_token}",
                    }
                    for a in result.artifacts
                ],
            }
        except AgentError as exc:
            elapsed_ms = int((time.perf_counter() - started) * 1000)
            cache.insert_job(
                job_id,
                agent.spec.id,
                mode,
                "failed",
                safe_inputs,
                None,
                False,
                exc.message,
                elapsed_ms,
                session_id=session_id,
                file_token=file_token,
            )
            raise
        except Exception as exc:
            elapsed_ms = int((time.perf_counter() - started) * 1000)
            message = f"分析失败：{exc}"
            cache.insert_job(
                job_id,
                agent.spec.id,
                mode,
                "failed",
                safe_inputs,
                None,
                False,
                message,
                elapsed_ms,
                session_id=session_id,
                file_token=file_token,
            )
            raise AgentError(message, status_code=500) from exc
        finally:
            cleanup_input_paths(inputs)

    @staticmethod
    def _guard_inputs(inputs: dict[str, Any], session_id: str) -> None:
        for key in ("data_path", "path_a", "path_b"):
            raw = inputs.get(key)
            if raw:
                assert_session_owns_path(str(raw), session_id)


runtime = JobRuntime()

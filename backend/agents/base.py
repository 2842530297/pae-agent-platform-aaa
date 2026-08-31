from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any


class AgentError(Exception):
    def __init__(self, message: str, status_code: int = 400):
        super().__init__(message)
        self.message = message
        self.status_code = status_code


@dataclass
class AgentSpec:
    id: str
    name: str
    description: str
    status: str
    modes: list[str]
    page_id: str
    suitable_for: str = ""
    input_schema: dict[str, Any] = field(default_factory=dict)


@dataclass
class Artifact:
    kind: str
    filename: str
    relpath: str


@dataclass
class AgentResult:
    summary: dict[str, Any]
    artifacts: list[Artifact]
    format: str
    cache_hit: bool = False


@dataclass
class DetectResult:
    ok: bool
    format: str
    message: str
    found_files: list[str] = field(default_factory=list)
    missing_files: list[str] = field(default_factory=list)
    hint: str = ""
    suggest_page: str = ""
    details: dict[str, Any] = field(default_factory=dict)


class BaseAgent:
    spec: AgentSpec

    def fingerprint_paths(self, mode: str, inputs: dict[str, Any]) -> dict[str, str]:
        """Return {extract_key: resolved_path} used for cache / extract."""
        raise NotImplementedError

    def fingerprint(self, path: str) -> str:
        raise NotImplementedError

    def detect(self, mode: str, inputs: dict[str, Any]) -> DetectResult:
        raise NotImplementedError

    def extract(self, path: str, inputs: dict[str, Any] | None = None) -> dict[str, Any]:
        raise NotImplementedError

    def render(
        self,
        mode: str,
        extracted: dict[str, dict[str, Any]],
        inputs: dict[str, Any],
        job_dir: str,
    ) -> AgentResult:
        raise NotImplementedError

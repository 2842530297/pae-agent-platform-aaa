from __future__ import annotations

from typing import Any

from backend.agents.base import AgentError, AgentResult, AgentSpec, BaseAgent, DetectResult


class ComingSoonAgent(BaseAgent):
    def __init__(self, spec: AgentSpec):
        self.spec = spec

    def _msg(self) -> str:
        return f"「{self.spec.name}」即将上线，暂不可运行。"

    def fingerprint_paths(self, mode: str, inputs: dict[str, Any]) -> dict[str, str]:
        raise AgentError(self._msg())

    def fingerprint(self, path: str) -> str:
        raise AgentError(self._msg())

    def detect(self, mode: str, inputs: dict[str, Any]) -> DetectResult:
        return DetectResult(
            ok=False,
            format="n/a",
            message=self._msg(),
            hint=self.spec.description,
        )

    def extract(self, path: str, inputs: dict[str, Any] | None = None) -> dict[str, Any]:
        raise AgentError(self._msg())

    def render(self, mode, extracted, inputs, job_dir) -> AgentResult:
        raise AgentError(self._msg())


FAST_SLOW = ComingSoonAgent(
    AgentSpec(
        id="fast-slow-rank",
        name="快慢卡检测",
        description="识别集群中明显偏慢/偏快的 Rank，后续接入 ascend-cluster-fast-slow-rank-detector。",
        status="coming_soon",
        modes=["single"],
        page_id="fast-slow-rank",
        suitable_for="识别集群中明显偏慢或偏快的 Rank",
    )
)

NEW_AGENT = ComingSoonAgent(
    AgentSpec(
        id="new-agent-guide",
        name="接入新 Agent",
        description="实现 BaseAgent、注册到 AgentRegistry、前端加一页即可接入。详见 README。",
        status="coming_soon",
        modes=["single"],
        page_id="new-agent-guide",
        suitable_for="平台开发者扩展新工具",
    )
)

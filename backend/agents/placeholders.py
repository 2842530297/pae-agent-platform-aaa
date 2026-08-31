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
        suitable_for="完整 Profiling 路径 B 的快慢卡诊断",
    )
)

PATH_B = ComingSoonAgent(
    AgentSpec(
        id="path-b",
        name="完整 Profiling",
        description="从原始 *_ascend_pt / PROF_* 走完整 Profiling 流水线，输出 profiling-report。",
        status="coming_soon",
        modes=["single"],
        page_id="path-b",
        suitable_for="原始采集目录，而不是已产出的 cluster_analysis_output",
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

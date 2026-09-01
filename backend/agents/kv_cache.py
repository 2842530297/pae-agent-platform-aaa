from __future__ import annotations

from typing import Any

from backend.agents.base import AgentError, AgentResult, AgentSpec, BaseAgent, DetectResult

EXTERNAL_URL = "https://eco-sphere.github.io/infer-memory-visualizer/"


class KvCacheAgent(BaseAgent):
    spec = AgentSpec(
        id="kv-cache",
        name="显存计算",
        description="推理显存建模：按模型、并行和 KV Cache 估算单卡显存（权重、Cache、激活等）。打开外部 Memory Planner。",
        status="ready",
        modes=["single"],
        page_id="kv-cache",
        suitable_for="规划推理并行与单卡显存占用",
    )

    def fingerprint_paths(self, mode: str, inputs: dict[str, Any]) -> dict[str, str]:
        raise AgentError("显存计算在外部页面完成，无需上传数据。")

    def fingerprint(self, path: str) -> str:
        raise AgentError("显存计算在外部页面完成，无需上传数据。")

    def detect(self, mode: str, inputs: dict[str, Any]) -> DetectResult:
        return DetectResult(
            ok=True,
            format="external",
            message="请打开「显存计算」页中的推理显存建模链接。",
            hint=EXTERNAL_URL,
        )

    def extract(self, path: str, inputs: dict[str, Any] | None = None) -> dict[str, Any]:
        raise AgentError("显存计算在外部页面完成，无需上传数据。")

    def render(self, mode, extracted, inputs, job_dir) -> AgentResult:
        raise AgentError("显存计算在外部页面完成，无需上传数据。")

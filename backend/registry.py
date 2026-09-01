from __future__ import annotations

from backend.agents.base import AgentError, BaseAgent
from backend.agents.cluster_analysis import ClusterAnalysisAgent
from backend.agents.compare import CompareAgent
from backend.agents.dump import DumpAgent
from backend.agents.ibmc import IbmcAgent
from backend.agents.kv_cache import KvCacheAgent
from backend.agents.placeholders import FAST_SLOW, NEW_AGENT

# Old page-oriented ids still resolve to the skill agent.
ALIASES = {
    "cluster": "cluster-analysis",
    "card": "cluster-analysis",
    "compare": "compare-analyzer",
    "dump": "ascend-dump-analyzer",
    "ibmc": "ibmc_analyzer",
}


class AgentRegistry:
    def __init__(self) -> None:
        self._agents: dict[str, BaseAgent] = {}
        for agent in (
            ClusterAnalysisAgent(),
            CompareAgent(),
            DumpAgent(),
            IbmcAgent(),
            KvCacheAgent(),
            FAST_SLOW,
            NEW_AGENT,
        ):
            self.register(agent)

    def register(self, agent: BaseAgent) -> None:
        self._agents[agent.spec.id] = agent

    def get(self, agent_id: str) -> BaseAgent:
        canonical = ALIASES.get(agent_id, agent_id)
        agent = self._agents.get(canonical)
        if not agent:
            raise AgentError(f"未知 Agent：{agent_id}")
        return agent

    def list_specs(self) -> list[dict]:
        items = []
        for agent in self._agents.values():
            spec = agent.spec
            items.append(
                {
                    "id": spec.id,
                    "name": spec.name,
                    "description": spec.description,
                    "status": spec.status,
                    "modes": spec.modes,
                    "page_id": spec.page_id,
                    "suitable_for": spec.suitable_for,
                    "input_schema": spec.input_schema,
                }
            )
        return items


registry = AgentRegistry()

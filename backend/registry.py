from __future__ import annotations

from backend.agents.base import AgentError, BaseAgent
from backend.agents.card import CardAgent
from backend.agents.cluster import ClusterAgent
from backend.agents.placeholders import FAST_SLOW, NEW_AGENT, PATH_B


class AgentRegistry:
    def __init__(self) -> None:
        self._agents: dict[str, BaseAgent] = {}
        for agent in (ClusterAgent(), CardAgent(), FAST_SLOW, PATH_B, NEW_AGENT):
            self.register(agent)

    def register(self, agent: BaseAgent) -> None:
        self._agents[agent.spec.id] = agent

    def get(self, agent_id: str) -> BaseAgent:
        agent = self._agents.get(agent_id)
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

from __future__ import annotations

from pathlib import Path
from typing import Any

from backend.agents.base import AgentError, AgentResult, AgentSpec, BaseAgent, DetectResult
from backend.agents.card import CARD_KEY_FILES, CardAgent
from backend.agents.cluster import CLUSTER_KEY_FILES, ClusterAgent
from backend.services.io_utils import fingerprint_files, list_dir_names, resolve_existing_path
from backend.services.skill_files import find_compare_xlsx, find_dump_json, find_ibmc_root

KIND_CLUSTER = "cluster"
KIND_CARD = "rank"

KIND_ALIASES = {
    "cluster": KIND_CLUSTER,
    "rank": KIND_CARD,
    "card": KIND_CARD,
}


def _norm_kind(raw: Any) -> str | None:
    if raw is None or raw == "":
        return None
    return KIND_ALIASES.get(str(raw).strip().lower())


class ClusterAnalysisAgent(BaseAgent):
    """cluster-analysis skill: cluster and rank profiling, four UI sections."""

    spec = AgentSpec(
        id="cluster-analysis",
        name="集群性能分析",
        description="单集群 / 双集群 / 单卡 / 双卡。上传对应压缩包后识别并生成 HTML 报告。",
        status="ready",
        modes=["single", "compare"],
        page_id="cluster-analysis",
        suitable_for="cluster_analysis_output / cluster_analysis.db，或 *_ascend_pt / PROF_* / ASCEND_PROFILER_OUTPUT",
        input_schema={
            "type": "object",
            "properties": {
                "data_path": {"type": "string"},
                "path_a": {"type": "string"},
                "path_b": {"type": "string"},
                "kind": {"type": "string", "enum": ["cluster", "rank", "card"]},
            },
        },
    )

    def __init__(self) -> None:
        self._cluster = ClusterAgent()
        self._card = CardAgent()

    def fingerprint_paths(self, mode: str, inputs: dict[str, Any]) -> dict[str, str]:
        if mode == "compare":
            return {
                "a": str(resolve_existing_path(inputs.get("path_a", ""))),
                "b": str(resolve_existing_path(inputs.get("path_b", ""))),
            }
        return {"data": str(resolve_existing_path(inputs.get("data_path", "")))}

    def fingerprint(self, path: str) -> str:
        return fingerprint_files(Path(path), CLUSTER_KEY_FILES + CARD_KEY_FILES)

    def detect(self, mode: str, inputs: dict[str, Any]) -> DetectResult:
        want = _norm_kind(inputs.get("kind"))
        targets = self.fingerprint_paths(mode, inputs)
        parts = [self._detect_one(path, key, want) for key, path in targets.items()]
        if mode == "compare":
            bad = [p for p in parts if not p.ok]
            if bad:
                first = bad[0]
                return DetectResult(
                    ok=False,
                    format=first.format,
                    message="比对两侧未能都识别为当前分节所需的数据。",
                    found_files=first.found_files,
                    missing_files=first.missing_files,
                    hint=first.hint,
                    suggest_page=first.suggest_page,
                    details={"sides": [p.__dict__ for p in parts], "kind": want},
                )
            kind_a = (parts[0].details or {}).get("kind")
            kind_b = (parts[1].details or {}).get("kind")
            if kind_a != kind_b:
                return DetectResult(
                    ok=False,
                    format=f"{parts[0].format} vs {parts[1].format}",
                    message="比对两侧不是同一类数据（一侧是集群输出，一侧是 Rank profiling）。",
                    found_files=parts[0].found_files + parts[1].found_files,
                    hint="双集群请两边都用集群输出；双卡请两边都用 Rank 目录。",
                    details={"sides": [p.__dict__ for p in parts]},
                )
            if want and kind_a != want:
                tab = "单集群 / 双集群" if kind_a == KIND_CLUSTER else "单卡 / 双卡"
                return DetectResult(
                    ok=False,
                    format=" + ".join(p.format for p in parts),
                    message=f"当前分节与数据不符，识别结果更适合「{tab}」。",
                    found_files=parts[0].found_files + parts[1].found_files,
                    hint=f"请改用「{tab}」分节。",
                    details={"kind": kind_a, "sides": [p.__dict__ for p in parts]},
                )
            kind_label = "集群输出" if kind_a == KIND_CLUSTER else "Rank profiling"
            return DetectResult(
                ok=True,
                format=" + ".join(p.format for p in parts),
                message=f"两侧均已识别为{kind_label}，可以生成比对报告。差值 = 对比 − 基准。",
                found_files=parts[0].found_files + parts[1].found_files,
                hint="左侧为基准（正常），右侧为对比（异常）。",
                details={"kind": kind_a, "sides": [p.__dict__ for p in parts]},
            )
        return parts[0]

    def _detect_one(self, path: str, label: str, want: str | None) -> DetectResult:
        cluster = self._cluster.detect("single", {"data_path": path})
        card = self._card.detect("single", {"data_path": path})
        if cluster.ok:
            cluster.details = {**(cluster.details or {}), "kind": KIND_CLUSTER}
        if card.ok:
            card.details = {**(card.details or {}), "kind": KIND_CARD}
            card.hint = "已按 Rank profiling 识别。确认后点击「生成报告」。"

        if want == KIND_CLUSTER:
            if cluster.ok:
                cluster.hint = "已按集群输出识别。确认后点击「生成报告」。"
                return cluster
            if card.ok:
                return DetectResult(
                    ok=False,
                    format=card.format,
                    message="当前数据包是 Rank profiling，不是集群输出。",
                    found_files=card.found_files,
                    hint="请改用「单卡」或「双卡」分节。",
                )
            return self._miss(path, cluster, "cluster")
        if want == KIND_CARD:
            if card.ok:
                return card
            if cluster.ok:
                return DetectResult(
                    ok=False,
                    format=cluster.format,
                    message="当前数据包是集群输出，不是 Rank profiling。",
                    found_files=cluster.found_files,
                    hint="请改用「单集群」或「双集群」分节。",
                )
            return self._miss(path, card, "card")

        if cluster.ok:
            cluster.hint = cluster.hint or "已按集群输出识别。确认后点击「生成报告」。"
            return cluster
        if card.ok:
            return card
        return self._miss(path, cluster, "any")

    def _miss(self, path: str, fallback: DetectResult, scope: str) -> DetectResult:
        root = Path(path)
        names = list_dir_names(root)
        xlsx = find_compare_xlsx(root)
        if xlsx:
            return DetectResult(
                ok=False,
                format="unknown",
                message="当前数据包更像 msprof 性能比对 xlsx。",
                found_files=names,
                hint="请改用「性能比对」skill。",
                suggest_page="compare-analyzer",
            )
        dump = find_dump_json(root)
        if dump:
            return DetectResult(
                ok=False,
                format="unknown",
                message="当前数据包更像 Ascend 环境 Dump。",
                found_files=names,
                hint="请改用「环境 Dump」skill。",
                suggest_page="ascend-dump-analyzer",
            )
        ibmc = find_ibmc_root(root)
        if ibmc:
            return DetectResult(
                ok=False,
                format="unknown",
                message="当前数据包更像 iBMC 一键收集日志。",
                found_files=names,
                hint="请改用「IBMC分析」skill。",
                suggest_page="ibmc_analyzer",
            )
        if scope == "cluster":
            missing = ["cluster_analysis.db", "cluster_step_trace_time.csv"]
            hint = "请打包 cluster_analysis_output（含 cluster_analysis.db）。"
        elif scope == "card":
            missing = ["mindstudio_insight_data.db", "kernel_details.csv", "ASCEND_PROFILER_OUTPUT/"]
            hint = "请打包 *_ascend_pt、PROF_* 或 ASCEND_PROFILER_OUTPUT。"
        else:
            missing = [
                "cluster_analysis.db",
                "cluster_step_trace_time.csv",
                "mindstudio_insight_data.db",
                "kernel_details.csv",
                "ASCEND_PROFILER_OUTPUT/",
            ]
            hint = "请打包集群输出或 Rank profiling 目录。"
        return DetectResult(
            ok=False,
            format="unknown",
            message=fallback.message if fallback.message else "未找到当前分节所需文件。",
            found_files=names,
            missing_files=missing,
            hint=hint,
        )

    def extract(self, path: str, inputs: dict[str, Any] | None = None) -> dict[str, Any]:
        want = _norm_kind((inputs or {}).get("kind"))
        if want == KIND_CLUSTER:
            data = self._cluster.extract(path)
            data["_kind"] = KIND_CLUSTER
            return data
        if want == KIND_CARD:
            data = self._card.extract(path)
            data["_kind"] = KIND_CARD
            return data
        try:
            data = self._cluster.extract(path)
            data["_kind"] = KIND_CLUSTER
            return data
        except AgentError:
            data = self._card.extract(path)
            data["_kind"] = KIND_CARD
            return data

    def render(self, mode: str, extracted: dict[str, dict[str, Any]], inputs: dict[str, Any], job_dir: str) -> AgentResult:
        kinds = {key: payload.get("_kind") for key, payload in extracted.items()}
        kind = next(iter(kinds.values()), None)
        want = _norm_kind(inputs.get("kind"))
        if want and kind and want != kind:
            raise AgentError("当前分节与识别到的数据类型不符，请改用对应的单集群 / 双集群 / 单卡 / 双卡分节。")
        if mode == "compare" and len(set(kinds.values())) > 1:
            raise AgentError("比对两侧数据不是同一类（集群输出 vs Rank profiling）。")
        if kind == KIND_CLUSTER:
            return self._cluster.render(mode, extracted, inputs, job_dir)
        if kind == KIND_CARD:
            return self._card.render(mode, extracted, inputs, job_dir)
        raise AgentError("无法判断数据类型，请重新识别后再生成报告。")

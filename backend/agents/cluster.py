from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from backend.agents.base import AgentError, AgentResult, AgentSpec, Artifact, BaseAgent, DetectResult
from backend.services.io_utils import fingerprint_files, list_dir_names, resolve_existing_path
from backend.services.scripts import ensure_scripts_on_path, templates_dir
from backend.services.skill_files import find_compare_xlsx, find_dump_json

CLUSTER_KEY_FILES = [
    "cluster.db",
    "cluster_analysis.db",
    "cluster_analysis_output/cluster.db",
    "cluster_analysis_output/cluster_analysis.db",
    "cluster_step_trace_time.csv",
    "cluster_analysis_output/cluster_step_trace_time.csv",
    "communication_group.json",
    "cluster_analysis_output/communication_group.json",
]

FORMAT_LABELS = {
    "db_old": "旧版 DB（cluster.db）",
    "db_new": "新版 DB（cluster_analysis.db）",
    "text": "TEXT（CSV/JSON）",
    "mixed": "混合（优先使用 DB）",
    "unknown": "无法识别",
}


def _cluster_kpi(data: dict[str, Any]) -> dict[str, Any]:
    ss = data.get("step_summary", {}) or {}
    rs = data.get("rank_summary", {}) or {}
    all_stage = [s.get("avg_stage", 0) or 0 for s in ss.values()]
    all_compute = [s.get("avg_compute", 0) or 0 for s in ss.values()]
    all_comm = [s.get("avg_comm", 0) or 0 for s in ss.values()]
    all_free = [s.get("avg_free", 0) or 0 for s in ss.values()]
    avg_stage = sum(all_stage) / len(all_stage) if all_stage else 0
    avg_compute = sum(all_compute) / len(all_compute) if all_compute else 0
    avg_comm = sum(all_comm) / len(all_comm) if all_comm else 0
    avg_free = sum(all_free) / len(all_free) if all_free else 0
    total = avg_stage if avg_stage else 1
    return {
        "format": data.get("format", "unknown"),
        "rank_count": len(rs),
        "step_count": len(ss),
        "avg_stage_ms": round(avg_stage / 1000.0, 2),
        "compute_ratio": round(avg_compute / total * 100, 1),
        "comm_ratio": round(avg_comm / total * 100, 1),
        "free_ratio": round(avg_free / total * 100, 1),
    }


def _write_md(path: Path, data: dict[str, Any], title: str) -> None:
    kpi = _cluster_kpi(data)
    lines = [
        f"# {title}",
        "",
        f"- 格式: {kpi['format']}",
        f"- Rank 数: {kpi['rank_count']}",
        f"- Step 数: {kpi['step_count']}",
        f"- 平均 Stage: {kpi['avg_stage_ms']} ms",
        f"- 计算/通信/空闲占比: {kpi['compute_ratio']}% / {kpi['comm_ratio']}% / {kpi['free_ratio']}%",
        f"- 空表: {', '.join(data.get('tables_empty') or []) or '无'}",
        "",
    ]
    path.write_text("\n".join(lines), encoding="utf-8")


class ClusterAgent(BaseAgent):
    spec = AgentSpec(
        id="cluster",
        name="集群分析",
        description="单集群全景与双集群比对（正常 vs 异常），生成交互式 HTML 报告。",
        status="ready",
        modes=["single", "compare"],
        page_id="cluster",
        suitable_for="已有 cluster_analysis_output / cluster.db / 集群 TEXT 输出",
        input_schema={
            "type": "object",
            "properties": {
                "data_path": {"type": "string"},
                "path_a": {"type": "string"},
                "path_b": {"type": "string"},
            },
        },
    )

    def fingerprint_paths(self, mode: str, inputs: dict[str, Any]) -> dict[str, str]:
        if mode == "compare":
            return {
                "a": str(resolve_existing_path(inputs.get("path_a", ""))),
                "b": str(resolve_existing_path(inputs.get("path_b", ""))),
            }
        return {"data": str(resolve_existing_path(inputs.get("data_path", "")))}

    def fingerprint(self, path: str) -> str:
        return fingerprint_files(Path(path), CLUSTER_KEY_FILES)

    def detect(self, mode: str, inputs: dict[str, Any]) -> DetectResult:
        ensure_scripts_on_path()
        import cluster_data_extractor as extractor

        targets = self.fingerprint_paths(mode, inputs)
        parts: list[DetectResult] = []
        for key, path in targets.items():
            parts.append(self._detect_one(extractor, Path(path), label=key))
        if mode == "compare":
            bad = [p for p in parts if not p.ok]
            if bad:
                first = bad[0]
                return DetectResult(
                    ok=False,
                    format=first.format,
                    message="比对两侧未能都识别为集群数据。",
                    found_files=first.found_files,
                    missing_files=first.missing_files,
                    hint=first.hint,
                    suggest_page=first.suggest_page,
                    details={"sides": [p.__dict__ for p in parts]},
                )
            return DetectResult(
                ok=True,
                format=" + ".join(p.format for p in parts),
                message="两侧均已识别，可以生成比对报告。差值 = 对比 − 基准。",
                found_files=parts[0].found_files + parts[1].found_files,
                hint="左侧为基准集群（正常），右侧为对比集群（异常）。",
                details={"sides": [p.__dict__ for p in parts]},
            )
        return parts[0]

    def _detect_one(self, extractor, path: Path, label: str) -> DetectResult:
        names = list_dir_names(path)
        fmt = extractor.detect_format(str(path))
        format_id = fmt.get("format", "unknown")
        found = []
        if fmt.get("db_path"):
            found.append(fmt["db_path"])
        if fmt.get("text_dir"):
            found.append(fmt["text_dir"])

        if format_id in ("db_old", "db_new", "text", "mixed"):
            return DetectResult(
                ok=True,
                format=format_id,
                message=f"{'基准' if label == 'a' else '对比' if label == 'b' else '数据'}已识别为 {FORMAT_LABELS.get(format_id, format_id)}，可以生成报告。",
                found_files=found or names,
                hint="确认目录无误后点击「生成报告」。",
            )

        has_ascend = any(
            n.rstrip("/").endswith("_ascend_pt")
            or n.rstrip("/").startswith("PROF_")
            or n.rstrip("/") == "ASCEND_PROFILER_OUTPUT"
            for n in names
        )
        if path.name == "ASCEND_PROFILER_OUTPUT" or (path / "ASCEND_PROFILER_OUTPUT").is_dir() or has_ascend:
            return DetectResult(
                ok=False,
                format="unknown",
                message="当前目录更像单卡 profiling，而不是集群分析结果。",
                found_files=names,
                missing_files=["cluster.db", "cluster_analysis.db", "cluster_step_trace_time.csv"],
                hint="请改用「单卡分析」页，或指到包含 cluster_analysis_output 的目录。",
                suggest_page="card",
            )

        xlsx = find_compare_xlsx(path)
        if xlsx:
            return DetectResult(
                ok=False,
                format="unknown",
                message="当前目录更像 msprof 性能比对 xlsx，而不是集群分析结果。",
                found_files=names,
                missing_files=["cluster.db", "cluster_analysis.db", "cluster_step_trace_time.csv"],
                hint="请改用「性能比对」页。",
                suggest_page="compare",
            )
        dump = find_dump_json(path)
        if dump:
            return DetectResult(
                ok=False,
                format="unknown",
                message="当前目录更像 Ascend 环境 Dump，而不是集群分析结果。",
                found_files=names,
                missing_files=["cluster.db", "cluster_analysis.db", "cluster_step_trace_time.csv"],
                hint="请改用「环境 Dump」页。",
                suggest_page="dump",
            )

        return DetectResult(
            ok=False,
            format="unknown",
            message="未找到集群分析关键文件。",
            found_files=names,
            missing_files=["cluster.db", "cluster_analysis.db", "cluster_step_trace_time.csv"],
            hint="请指向 cluster_analysis_output 目录，或其上一级（同时含 cluster.db / 输出目录）。",
        )

    def extract(self, path: str, inputs: dict[str, Any] | None = None) -> dict[str, Any]:
        ensure_scripts_on_path()
        import cluster_data_extractor as extractor

        data = extractor.extract_all(path)
        data["data_dir"] = path
        if data.get("format") == "unknown":
            raise AgentError(data.get("error") or "无法识别集群数据格式。")
        return data

    def render(self, mode: str, extracted: dict[str, dict[str, Any]], inputs: dict[str, Any], job_dir: str) -> AgentResult:
        ensure_scripts_on_path()
        import generate_cluster_report as reporter

        job_path = Path(job_dir)
        job_path.mkdir(parents=True, exist_ok=True)
        artifacts: list[Artifact] = []

        if mode == "compare":
            data_a = extracted["a"]
            data_b = extracted["b"]
            html_name = "cluster_compare.html"
            html_path = job_path / html_name
            reporter.generate_compare_report(
                data_a,
                data_b,
                str(templates_dir() / "cluster_compare_report.html"),
                str(html_path),
            )
            md_a = job_path / "baseline_summary.md"
            md_b = job_path / "compare_summary.md"
            _write_md(md_a, data_a, "基准集群摘要")
            _write_md(md_b, data_b, "对比集群摘要")
            kpi_a = _cluster_kpi(data_a)
            kpi_b = _cluster_kpi(data_b)
            stage_delta = 0.0
            if kpi_a["avg_stage_ms"]:
                stage_delta = round((kpi_b["avg_stage_ms"] - kpi_a["avg_stage_ms"]) / kpi_a["avg_stage_ms"] * 100, 1)
            summary = {
                "format": f"{kpi_a['format']} vs {kpi_b['format']}",
                "rank_count": f"{kpi_a['rank_count']} → {kpi_b['rank_count']}",
                "step_count": f"{kpi_a['step_count']} → {kpi_b['step_count']}",
                "avg_stage_ms": f"{kpi_a['avg_stage_ms']} → {kpi_b['avg_stage_ms']}",
                "stage_delta_pct": stage_delta,
                "compute_ratio": f"{kpi_a['compute_ratio']}% → {kpi_b['compute_ratio']}%",
                "comm_ratio": f"{kpi_a['comm_ratio']}% → {kpi_b['comm_ratio']}%",
                "free_ratio": f"{kpi_a['free_ratio']}% → {kpi_b['free_ratio']}%",
            }
            artifacts.extend(
                [
                    Artifact("html", html_name, _rel_job(html_path)),
                    Artifact("md", md_a.name, _rel_job(md_a)),
                    Artifact("md", md_b.name, _rel_job(md_b)),
                ]
            )
            return AgentResult(summary=summary, artifacts=artifacts, format=summary["format"])

        data = extracted["data"]
        html_name = "cluster_report.html"
        html_path = job_path / html_name
        reporter.generate_single_report(
            data,
            str(templates_dir() / "cluster_analysis_report.html"),
            str(html_path),
        )
        md_path = job_path / "cluster_summary.md"
        _write_md(md_path, data, "集群分析摘要")
        summary = _cluster_kpi(data)
        artifacts = [
            Artifact("html", html_name, _rel_job(html_path)),
            Artifact("md", md_path.name, _rel_job(md_path)),
        ]
        return AgentResult(summary=summary, artifacts=artifacts, format=str(summary.get("format", "unknown")))


def _rel_job(path: Path) -> str:
    from backend.config import settings

    return str(path.resolve().relative_to(settings.output_dir.resolve()))

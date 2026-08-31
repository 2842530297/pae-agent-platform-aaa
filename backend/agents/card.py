from __future__ import annotations

from collections import OrderedDict
from pathlib import Path
from typing import Any

from backend.agents.base import AgentError, AgentResult, AgentSpec, Artifact, BaseAgent, DetectResult
from backend.services.io_utils import fingerprint_files, list_dir_names, resolve_existing_path
from backend.services.scripts import ensure_scripts_on_path, templates_dir
from backend.services.skill_files import find_compare_xlsx, find_dump_json

CARD_KEY_FILES = [
    "ASCEND_PROFILER_OUTPUT/mindstudio_insight_data.db",
    "mindstudio_insight_data.db",
    "ASCEND_PROFILER_OUTPUT/kernel_details.csv",
    "kernel_details.csv",
    "ASCEND_PROFILER_OUTPUT/step_trace_time.csv",
    "step_trace_time.csv",
]


def _card_kpi(data: dict[str, Any]) -> dict[str, Any]:
    ss = data.get("step_summary", {}) or {}
    stages = []
    for s in ss.values():
        stages.append(float(s.get("stage", s.get("avg_stage", 0)) or 0))
    avg_stage = sum(stages) / len(stages) if stages else 0
    pi = data.get("profiler_info", {}) or {}
    return {
        "format": data.get("format", "unknown"),
        "rank_id": pi.get("rank_id", "?"),
        "step_count": len(ss),
        "kernel_total": data.get("kernel_total_count", len(data.get("kernel_top20", []) or [])),
        "operator_total": data.get("operator_total_count", len(data.get("operator_top20", []) or [])),
        "avg_stage_ms": round(avg_stage / 1000.0, 2),
    }


class CardAgent(BaseAgent):
    spec = AgentSpec(
        id="card",
        name="单卡分析",
        description="单 Rank 算子/Kernel/API 分析，以及双卡比对（HTML + Excel）。",
        status="ready",
        modes=["single", "compare"],
        page_id="card",
        suitable_for="*_ascend_pt / PROF_* / ASCEND_PROFILER_OUTPUT 单卡目录",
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
        return fingerprint_files(Path(path), CARD_KEY_FILES)

    def detect(self, mode: str, inputs: dict[str, Any]) -> DetectResult:
        ensure_scripts_on_path()
        import single_card_extractor as extractor

        targets = self.fingerprint_paths(mode, inputs)
        parts = [self._detect_one(extractor, Path(p), key) for key, p in targets.items()]
        if mode == "compare":
            bad = [p for p in parts if not p.ok]
            if bad:
                first = bad[0]
                return DetectResult(
                    ok=False,
                    format=first.format,
                    message="比对两侧未能都识别为单卡数据。",
                    found_files=first.found_files,
                    missing_files=first.missing_files,
                    hint=first.hint,
                    suggest_page=first.suggest_page,
                    details={"sides": [p.__dict__ for p in parts]},
                )
            return DetectResult(
                ok=True,
                format=" + ".join(p.format for p in parts),
                message="两侧均已识别，可以生成双卡比对报告。",
                found_files=parts[0].found_files + parts[1].found_files,
                hint="左侧为基准 Rank（正常），右侧为对比 Rank。",
                details={"sides": [p.__dict__ for p in parts]},
            )
        return parts[0]

    def _detect_one(self, extractor, path: Path, label: str) -> DetectResult:
        names = list_dir_names(path)
        fmt = extractor.detect_format(str(path))
        format_id = fmt.get("format", "unknown")
        if format_id in ("insight_db", "profiler_db", "text"):
            labels = {
                "insight_db": "Insight DB",
                "profiler_db": "Profiler DB",
                "text": "TEXT CSV",
            }
            return DetectResult(
                ok=True,
                format=format_id,
                message=f"{'基准' if label == 'a' else '对比' if label == 'b' else '数据'}已识别为 {labels[format_id]}，可以生成报告。",
                found_files=names,
                hint="确认 Rank 目录无误后点击「生成报告」。",
            )

        clusterish = any(
            n in ("cluster.db", "cluster_analysis.db", "cluster_step_trace_time.csv", "cluster_analysis_output/")
            for n in names
        ) or (path / "cluster_analysis_output").is_dir() or path.name == "cluster_analysis_output"
        if clusterish:
            return DetectResult(
                ok=False,
                format="unknown",
                message="当前目录更像集群分析结果，而不是单卡 profiling。",
                found_files=names,
                missing_files=["mindstudio_insight_data.db", "kernel_details.csv", "ASCEND_PROFILER_OUTPUT/"],
                hint="请改用「集群分析」页。",
                suggest_page="cluster",
            )

        xlsx = find_compare_xlsx(path)
        if xlsx:
            return DetectResult(
                ok=False,
                format="unknown",
                message="当前目录更像 msprof 性能比对 xlsx，而不是单卡 profiling。",
                found_files=names,
                missing_files=["mindstudio_insight_data.db", "kernel_details.csv", "ASCEND_PROFILER_OUTPUT/"],
                hint="请改用「性能比对」页。",
                suggest_page="compare",
            )
        dump = find_dump_json(path)
        if dump:
            return DetectResult(
                ok=False,
                format="unknown",
                message="当前目录更像 Ascend 环境 Dump，而不是单卡 profiling。",
                found_files=names,
                missing_files=["mindstudio_insight_data.db", "kernel_details.csv", "ASCEND_PROFILER_OUTPUT/"],
                hint="请改用「环境 Dump」页。",
                suggest_page="dump",
            )

        return DetectResult(
            ok=False,
            format="unknown",
            message="未找到单卡 profiling 关键文件。",
            found_files=names,
            missing_files=["mindstudio_insight_data.db", "ascend_pytorch_profiler_*.db", "kernel_details.csv"],
            hint="请指向 *_ascend_pt、PROF_* 或其中的 ASCEND_PROFILER_OUTPUT 目录。",
        )

    def extract(self, path: str, inputs: dict[str, Any] | None = None) -> dict[str, Any]:
        ensure_scripts_on_path()
        import single_card_extractor as extractor

        data = extractor.extract_all(path)
        data["rank_dir"] = path
        if data.get("format") == "unknown":
            raise AgentError(data.get("error") or "无法识别单卡数据格式。")
        return data

    def render(self, mode: str, extracted: dict[str, dict[str, Any]], inputs: dict[str, Any], job_dir: str) -> AgentResult:
        ensure_scripts_on_path()
        import generate_card_report as reporter

        job_path = Path(job_dir)
        job_path.mkdir(parents=True, exist_ok=True)

        if mode == "compare":
            data_a = extracted["a"]
            data_b = extracted["b"]
            html_path = job_path / "card_compare.html"
            reporter.generate_compare_card_report(
                data_a,
                data_b,
                str(templates_dir() / "single_card_compare_report.html"),
                str(html_path),
            )
            xlsx_path = job_path / "card_compare.xlsx"
            self._write_excel(data_a, data_b, xlsx_path)
            kpi_a = _card_kpi(data_a)
            kpi_b = _card_kpi(data_b)
            summary = {
                "format": f"{kpi_a['format']} vs {kpi_b['format']}",
                "rank_id": f"{kpi_a['rank_id']} → {kpi_b['rank_id']}",
                "step_count": f"{kpi_a['step_count']} → {kpi_b['step_count']}",
                "kernel_total": f"{kpi_a['kernel_total']} → {kpi_b['kernel_total']}",
                "avg_stage_ms": f"{kpi_a['avg_stage_ms']} → {kpi_b['avg_stage_ms']}",
            }
            return AgentResult(
                summary=summary,
                artifacts=[
                    Artifact("html", html_path.name, _rel(html_path)),
                    Artifact("xlsx", xlsx_path.name, _rel(xlsx_path)),
                ],
                format=summary["format"],
            )

        data = extracted["data"]
        html_path = job_path / "card_report.html"
        reporter.generate_single_card_report(
            data,
            str(templates_dir() / "single_card_report.html"),
            str(html_path),
        )
        summary = _card_kpi(data)
        return AgentResult(
            summary=summary,
            artifacts=[Artifact("html", html_path.name, _rel(html_path))],
            format=str(summary.get("format", "unknown")),
        )

    def _write_excel(self, data_a: dict[str, Any], data_b: dict[str, Any], dest: Path) -> None:
        ensure_scripts_on_path()
        import generate_card_compare_csv as excel

        sheets = OrderedDict()
        sheets["OverallMetrics"] = excel.build_overall_metrics(data_a, data_b)
        sheets["OperatorCompare"] = excel.build_operator_compare(data_a, data_b)
        sheets["KernelCompare"] = excel.build_kernel_compare(data_a, data_b)
        sheets["ApiCompare"] = excel.build_api_compare(data_a, data_b)
        comm = excel.build_comm_compare(data_a, data_b)
        if comm:
            sheets["CommCompare"] = comm
        if excel.HAS_XLSXWRITER:
            excel.generate_excel(sheets, str(dest))
        else:
            excel.generate_csv(sheets, str(dest.with_suffix(".csv")))


def _rel(path: Path) -> str:
    from backend.config import settings

    return str(path.resolve().relative_to(settings.output_dir.resolve()))

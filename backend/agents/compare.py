from __future__ import annotations

import shutil
from pathlib import Path
from typing import Any

from backend.agents.base import AgentError, AgentResult, AgentSpec, Artifact, BaseAgent, DetectResult
from backend.services.io_utils import fingerprint_files, list_dir_names, resolve_existing_path
from backend.services.scripts import ensure_skill_on_path
from backend.services.skill_files import find_compare_xlsx, find_dump_json, find_ibmc_root


def _rel(path: Path) -> str:
    from backend.config import settings

    return str(path.resolve().relative_to(settings.output_dir.resolve()))


class CompareAgent(BaseAgent):
    spec = AgentSpec(
        id="compare-analyzer",
        name="性能比对",
        description="解析 msprof-analyze 比对 xlsx，生成 HTML 报告与中文表。",
        status="ready",
        modes=["single"],
        page_id="compare-analyzer",
        suitable_for="performance_comparison_result_*.xlsx（打成 zip / tar.gz）",
        input_schema={
            "type": "object",
            "properties": {"data_path": {"type": "string"}},
        },
    )

    def fingerprint_paths(self, mode: str, inputs: dict[str, Any]) -> dict[str, str]:
        del mode
        return {"data": str(resolve_existing_path(inputs.get("data_path", "")))}

    def fingerprint(self, path: str) -> str:
        root = Path(path)
        found = find_compare_xlsx(root)
        if found and found.is_file():
            try:
                rel = str(found.resolve().relative_to(root.resolve()))
            except ValueError:
                rel = found.name
            return fingerprint_files(root if root.is_dir() else found.parent, [rel])
        return fingerprint_files(root if root.is_dir() else root.parent, ["*.xlsx"])

    def detect(self, mode: str, inputs: dict[str, Any]) -> DetectResult:
        del mode
        path = Path(self.fingerprint_paths("single", inputs)["data"])
        names = list_dir_names(path)
        found = find_compare_xlsx(path)
        if found:
            return DetectResult(
                ok=True,
                format="compare_xlsx",
                message=f"已识别比对结果 {found.name}，可以生成报告。",
                found_files=[found.name],
                hint="确认文件无误后点击「生成报告」。",
            )
        dump = find_dump_json(path)
        if dump:
            return DetectResult(
                ok=False,
                format="unknown",
                message="当前数据包更像 Ascend 环境 Dump，而不是性能比对 xlsx。",
                found_files=names,
                missing_files=["performance_comparison_result_*.xlsx"],
                hint="请改用「环境 Dump」skill。",
                suggest_page="ascend-dump-analyzer",
            )
        ibmc = find_ibmc_root(path)
        if ibmc:
            return DetectResult(
                ok=False,
                format="unknown",
                message="当前数据包更像 iBMC 一键收集日志，而不是性能比对 xlsx。",
                found_files=names,
                missing_files=["performance_comparison_result_*.xlsx"],
                hint="请改用「IBMC分析」skill。",
                suggest_page="ibmc_analyzer",
            )
        return DetectResult(
            ok=False,
            format="unknown",
            message="未找到 msprof-analyze 比对 xlsx。",
            found_files=names,
            missing_files=["performance_comparison_result_*.xlsx"],
            hint="请把 compare 输出的 xlsx（可连同所在目录）打成 zip / tar.gz 后上传。",
        )

    def extract(self, path: str, inputs: dict[str, Any] | None = None) -> dict[str, Any]:
        root = Path(path)
        found = find_compare_xlsx(root)
        if not found:
            raise AgentError("未找到比对结果 xlsx。")
        return {"xlsx_path": str(found), "filename": found.name}

    def render(self, mode: str, extracted: dict[str, dict[str, Any]], inputs: dict[str, Any], job_dir: str) -> AgentResult:
        del mode, inputs
        ensure_skill_on_path("compare-analyzer")
        from main_analyzer import analyze

        job_path = Path(job_dir)
        job_path.mkdir(parents=True, exist_ok=True)
        payload = extracted["data"]
        results = analyze(payload["xlsx_path"], str(job_path))
        html_path = job_path / "compare_analysis_report.html"
        json_path = job_path / "compare_analysis_result.json"
        cn_src = job_path / "chinese_xlsx" / "compare_chinese_result.xlsx"
        cn_dest = job_path / "compare_chinese_result.xlsx"
        if cn_src.is_file():
            shutil.copy2(cn_src, cn_dest)

        summary_data = results.get("analysis_summary") or {}
        meta = results.get("metadata") or {}
        om = results.get("overall_metrics") or {}
        e2e = om.get("e2e") or {}
        summary = {
            "format": "compare_xlsx",
            "source": payload.get("filename") or meta.get("source_file") or "",
            "sheet_count": meta.get("total_sheets", 0),
            "available_sheets": len(summary_data.get("available_sheets") or []),
            "unavailable_sheets": len(summary_data.get("unavailable_sheets") or []),
            "improvements": len(summary_data.get("improvements") or []),
            "risks": len(summary_data.get("risks") or []),
            "e2e_ratio": e2e.get("ratio"),
            "overall_trend": om.get("overall_trend", ""),
        }
        artifacts = [Artifact("html", html_path.name, _rel(html_path))]
        if json_path.is_file():
            artifacts.append(Artifact("json", json_path.name, _rel(json_path)))
        if cn_dest.is_file():
            artifacts.append(Artifact("xlsx", cn_dest.name, _rel(cn_dest)))
        return AgentResult(summary=summary, artifacts=artifacts, format="compare_xlsx")

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from backend.agents.base import AgentError, AgentResult, AgentSpec, Artifact, BaseAgent, DetectResult
from backend.services.io_utils import fingerprint_files, list_dir_names, resolve_existing_path
from backend.services.scripts import ensure_skill_on_path
from backend.services.skill_files import (
    IBMC_FP_FILES,
    find_compare_xlsx,
    find_dump_json,
    find_ibmc_root,
    ibmc_parse_root,
)


def _rel(path: Path) -> str:
    from backend.config import settings

    return str(path.resolve().relative_to(settings.output_dir.resolve()))


def _label(label: str) -> str:
    return {"a": "基准", "b": "对比"}.get(label, "数据")


def _found_names(dump_info: Path) -> list[str]:
    names = ["dump_info"] if dump_info.name == "dump_info" else [dump_info.name]
    for child in ("AppDump", "RTOSDump"):
        if (dump_info / child).is_dir():
            names.append(child)
    event = dump_info / "AppDump" / "sensor_alarm" / "current_event.txt"
    if event.is_file():
        names.append("current_event.txt")
    return names


def _summary(data: dict[str, Any]) -> dict[str, Any]:
    health = data.get("health") or {}
    ident = data.get("identity") or {}
    ranks = data.get("ranks") or {}
    vers = data.get("versions") or {}
    counts = health.get("counts") or {}
    ibmc_ver = vers.get("ibmc") or vers.get("ibmc_revision") or ranks.get("ibmc") or ""
    if isinstance(ibmc_ver, str) and len(ibmc_ver) > 48:
        ibmc_ver = ibmc_ver.splitlines()[0][:48]
    return {
        "format": "ibmc_dump",
        "verdict": health.get("verdict") or "",
        "product_sn": ident.get("product_sn") or ranks.get("product_sn") or data.get("machine_tag") or "",
        "ibmc_version": ibmc_ver,
        "npu_count": ranks.get("npu_count"),
        "p0": counts.get("P0", 0),
        "p1": counts.get("P1", 0),
    }


class IbmcAgent(BaseAgent):
    spec = AgentSpec(
        id="ibmc_analyzer",
        name="IBMC分析",
        description="分析华为 iBMC 一键收集 / 带外日志，生成单机诊断或双机对比 HTML 报告。",
        status="ready",
        modes=["single", "compare"],
        page_id="ibmc_analyzer",
        suitable_for="iBMC 一键收集压缩包（含 dump_info/AppDump、RTOSDump）",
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
        root = Path(path)
        found = find_ibmc_root(root)
        if found and found.is_dir():
            return fingerprint_files(found, list(IBMC_FP_FILES))
        return fingerprint_files(root if root.is_dir() else root.parent, ["dump_info"])

    def detect(self, mode: str, inputs: dict[str, Any]) -> DetectResult:
        targets = self.fingerprint_paths(mode, inputs)
        parts = [self._detect_one(Path(p), key) for key, p in targets.items()]
        if mode == "compare":
            bad = [p for p in parts if not p.ok]
            if bad:
                first = bad[0]
                return DetectResult(
                    ok=False,
                    format=first.format,
                    message="比对两侧未能都识别为 iBMC 一键收集日志。",
                    found_files=first.found_files,
                    missing_files=first.missing_files,
                    hint=first.hint,
                    suggest_page=first.suggest_page,
                    details={"sides": [p.__dict__ for p in parts]},
                )
            return DetectResult(
                ok=True,
                format="ibmc_dump + ibmc_dump",
                message="两侧均已识别，可以生成 iBMC 双机对比报告。",
                found_files=parts[0].found_files + parts[1].found_files,
                hint="左侧为基准机器，右侧为对比机器。",
                details={"sides": [p.__dict__ for p in parts]},
            )
        return parts[0]

    def _detect_one(self, path: Path, label: str) -> DetectResult:
        names = list_dir_names(path)
        found = find_ibmc_root(path)
        if found:
            return DetectResult(
                ok=True,
                format="ibmc_dump",
                message=f"{_label(label)}已识别为 iBMC 一键收集日志。",
                found_files=_found_names(found),
                hint="确认文件无误后点击「生成报告」。比对两台机器请用「双机比对」。",
            )
        dump = find_dump_json(path)
        if dump:
            return DetectResult(
                ok=False,
                format="unknown",
                message="当前数据包更像 Ascend 环境 Dump，而不是 iBMC 一键收集。",
                found_files=names,
                missing_files=["dump_info/AppDump", "dump_info/RTOSDump"],
                hint="请改用「环境 Dump」skill。",
                suggest_page="ascend-dump-analyzer",
            )
        xlsx = find_compare_xlsx(path)
        if xlsx:
            return DetectResult(
                ok=False,
                format="unknown",
                message="当前数据包更像性能比对 xlsx，而不是 iBMC 一键收集。",
                found_files=names,
                missing_files=["dump_info/AppDump", "dump_info/RTOSDump"],
                hint="请改用「性能比对」skill。",
                suggest_page="compare-analyzer",
            )
        return DetectResult(
            ok=False,
            format="unknown",
            message="未找到 iBMC 一键收集目录（dump_info）。",
            found_files=names,
            missing_files=["dump_info/AppDump", "dump_info/RTOSDump"],
            hint="请把含 dump_info（AppDump / RTOSDump）的一键收集目录打成 zip / tar.gz。采集在机器侧完成，本平台只做分析。",
        )

    def extract(self, path: str, inputs: dict[str, Any] | None = None) -> dict[str, Any]:
        del inputs
        ensure_skill_on_path("ibmc_analyzer")
        from parse_bmc_collect import parse_one

        root = Path(path)
        found = find_ibmc_root(root)
        if not found:
            raise AgentError("未找到 iBMC 一键收集 dump_info。")
        parse_root = ibmc_parse_root(found)
        data = parse_one(str(parse_root))
        if not isinstance(data, dict):
            raise AgentError("解析 iBMC 日志失败：结果不是对象。")
        return {"root": str(parse_root), "dump_info": str(found), "data": data}

    def render(self, mode: str, extracted: dict[str, dict[str, Any]], inputs: dict[str, Any], job_dir: str) -> AgentResult:
        del inputs
        ensure_skill_on_path("ibmc_analyzer")
        from generate_bmc_report import build_cluster_report, build_single_report

        job_path = Path(job_dir)
        job_path.mkdir(parents=True, exist_ok=True)

        if mode == "compare":
            machine_a = extracted["a"]["data"]
            machine_b = extracted["b"]["data"]
            json_a = job_path / "ibmc_a.json"
            json_b = job_path / "ibmc_b.json"
            json_a.write_text(json.dumps(machine_a, ensure_ascii=False, default=str), encoding="utf-8")
            json_b.write_text(json.dumps(machine_b, ensure_ascii=False, default=str), encoding="utf-8")
            html_path = job_path / "ibmc_compare.html"
            html_path.write_text(build_cluster_report([machine_a, machine_b]), encoding="utf-8")
            sa = _summary(machine_a)
            sb = _summary(machine_b)
            summary = {
                "format": "ibmc_dump vs ibmc_dump",
                "machine_count": 2,
                "verdict": f"{sa.get('verdict') or '?'} → {sb.get('verdict') or '?'}",
                "product_sn": f"{sa.get('product_sn') or '?'} → {sb.get('product_sn') or '?'}",
                "p0": f"{sa.get('p0', 0)} → {sb.get('p0', 0)}",
                "p1": f"{sa.get('p1', 0)} → {sb.get('p1', 0)}",
            }
            return AgentResult(
                summary=summary,
                artifacts=[
                    Artifact("html", html_path.name, _rel(html_path)),
                    Artifact("json", json_a.name, _rel(json_a)),
                    Artifact("json", json_b.name, _rel(json_b)),
                ],
                format=summary["format"],
            )

        payload = extracted["data"]
        data = payload["data"]
        json_path = job_path / "ibmc.json"
        json_path.write_text(json.dumps(data, ensure_ascii=False, default=str), encoding="utf-8")
        html_path = job_path / "ibmc_report.html"
        html_path.write_text(build_single_report(data), encoding="utf-8")
        summary = _summary(data)
        return AgentResult(
            summary=summary,
            artifacts=[
                Artifact("html", html_path.name, _rel(html_path)),
                Artifact("json", json_path.name, _rel(json_path)),
            ],
            format="ibmc_dump",
        )

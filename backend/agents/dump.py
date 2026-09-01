from __future__ import annotations

import json
import shutil
from pathlib import Path
from typing import Any

from backend.agents.base import AgentError, AgentResult, AgentSpec, Artifact, BaseAgent, DetectResult
from backend.agents.dump_html import generate_single_dump_html
from backend.services.io_utils import fingerprint_files, list_dir_names, resolve_existing_path
from backend.services.scripts import ensure_skill_on_path
from backend.services.skill_files import find_compare_xlsx, find_dump_json, find_dump_jsons, find_ibmc_root


def _rel(path: Path) -> str:
    from backend.config import settings

    return str(path.resolve().relative_to(settings.output_dir.resolve()))


def _label(label: str) -> str:
    return {"a": "基准", "b": "对比"}.get(label, "数据")


class DumpAgent(BaseAgent):
    spec = AgentSpec(
        id="ascend-dump-analyzer",
        name="环境 Dump",
        description="分析或比对 Ascend 环境 dump JSON，生成 HTML 报告。采集请在 NPU 服务器上运行脚本。",
        status="ready",
        modes=["single", "compare"],
        page_id="ascend-dump-analyzer",
        suitable_for="msprechecker / msprechecker_dump.py 产出的 dump JSON",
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
        found = find_dump_json(root)
        if found and found.is_file():
            try:
                rel = str(found.resolve().relative_to(root.resolve() if root.is_dir() else found.parent.resolve()))
            except ValueError:
                rel = found.name
            base = root if root.is_dir() else found.parent
            return fingerprint_files(base, [rel])
        return fingerprint_files(root if root.is_dir() else root.parent, ["*.json"])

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
                    message="比对两侧未能都识别为环境 Dump JSON。",
                    found_files=first.found_files,
                    missing_files=first.missing_files,
                    hint=first.hint,
                    suggest_page=first.suggest_page,
                    details={"sides": [p.__dict__ for p in parts]},
                )
            return DetectResult(
                ok=True,
                format="dump_json + dump_json",
                message="两侧均已识别，可以生成环境比对报告。",
                found_files=parts[0].found_files + parts[1].found_files,
                hint="左侧为基准环境，右侧为对比环境。",
                details={"sides": [p.__dict__ for p in parts]},
            )
        return parts[0]

    def _detect_one(self, path: Path, label: str) -> DetectResult:
        names = list_dir_names(path)
        hits = find_dump_jsons(path)
        if hits:
            extra = f" 发现 {len(hits)} 个 dump，将分析 {hits[0].name}。" if len(hits) > 1 else ""
            return DetectResult(
                ok=True,
                format="dump_json",
                message=f"{_label(label)}已识别为环境 Dump JSON。{extra}",
                found_files=[p.name for p in hits[:8]],
                hint="确认文件无误后点击「生成报告」。比对多个 dump 请用「双环境比对」。",
            )
        xlsx = find_compare_xlsx(path)
        if xlsx:
            return DetectResult(
                ok=False,
                format="unknown",
                message="当前数据包更像性能比对 xlsx，而不是环境 Dump。",
                found_files=names,
                missing_files=["msprechecker_dumped.json"],
                hint="请改用「性能比对」skill。",
                suggest_page="compare-analyzer",
            )
        ibmc = find_ibmc_root(path)
        if ibmc:
            return DetectResult(
                ok=False,
                format="unknown",
                message="当前数据包更像 iBMC 一键收集日志，而不是环境 Dump JSON。",
                found_files=names,
                missing_files=["msprechecker_dumped.json"],
                hint="请改用「IBMC分析」skill。",
                suggest_page="ibmc_analyzer",
            )
        return DetectResult(
            ok=False,
            format="unknown",
            message="未找到 Ascend 环境 Dump JSON。",
            found_files=names,
            missing_files=["msprechecker_dumped.json"],
            hint="请把采集得到的 dump JSON 打成 zip / tar.gz。采集脚本需在 NPU 服务器上运行，本平台只做分析。",
        )

    def extract(self, path: str, inputs: dict[str, Any] | None = None) -> dict[str, Any]:
        root = Path(path)
        found = find_dump_json(root)
        if not found:
            raise AgentError("未找到环境 Dump JSON。")
        with found.open("r", encoding="utf-8") as fh:
            data = json.load(fh)
        if not isinstance(data, dict):
            raise AgentError(f"{found.name} 不是有效的 dump 对象。")
        return {"json_path": str(found), "filename": found.name, "data": data}

    def render(self, mode: str, extracted: dict[str, dict[str, Any]], inputs: dict[str, Any], job_dir: str) -> AgentResult:
        del inputs
        ensure_skill_on_path("ascend-dump-analyzer")
        job_path = Path(job_dir)
        job_path.mkdir(parents=True, exist_ok=True)

        if mode == "compare":
            from compare_dumps import DumpComparator, output_html, output_json

            src_a = Path(extracted["a"]["json_path"])
            src_b = Path(extracted["b"]["json_path"])
            copy_a = job_path / "baseline.json"
            copy_b = job_path / "compare.json"
            shutil.copy2(src_a, copy_a)
            shutil.copy2(src_b, copy_b)
            comparator = DumpComparator([str(copy_a), str(copy_b)])
            if not comparator.load_files():
                raise AgentError("比对失败：未能加载两侧 dump JSON。")
            result = comparator.compare()
            html_path = job_path / "dump_compare.html"
            json_path = job_path / "dump_compare.json"
            output_html(result, str(html_path))
            output_json(result, str(json_path))
            meta_a = (extracted["a"].get("data") or {}).get("_meta") or {}
            meta_b = (extracted["b"].get("data") or {}).get("_meta") or {}
            summary = {
                "format": "dump_json vs dump_json",
                "host_a": meta_a.get("hostname") or extracted["a"].get("filename"),
                "host_b": meta_b.get("hostname") or extracted["b"].get("filename"),
                "diff_count": result.get("diff_count"),
                "similarity": result.get("similarity"),
                "total_paths": result.get("total_paths"),
            }
            return AgentResult(
                summary=summary,
                artifacts=[
                    Artifact("html", html_path.name, _rel(html_path)),
                    Artifact("json", json_path.name, _rel(json_path)),
                ],
                format=summary["format"],
            )

        payload = extracted["data"]
        html_path = job_path / "dump_report.html"
        generate_single_dump_html(payload["data"], str(html_path), payload.get("filename") or "")
        json_copy = job_path / "dump.json"
        shutil.copy2(payload["json_path"], json_copy)
        meta = (payload.get("data") or {}).get("_meta") or {}
        data = payload.get("data") or {}
        summary = {
            "format": "dump_json",
            "source": payload.get("filename") or "",
            "hostname": meta.get("hostname") or "",
            "timestamp": meta.get("timestamp") or "",
            "sections": len([k for k in data.keys() if k != "_meta"]),
            "env_count": len(data.get("env") or {}) if isinstance(data.get("env"), dict) else 0,
        }
        return AgentResult(
            summary=summary,
            artifacts=[
                Artifact("html", html_path.name, _rel(html_path)),
                Artifact("json", json_copy.name, _rel(json_copy)),
            ],
            format="dump_json",
        )

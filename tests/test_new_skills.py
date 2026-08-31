#!/usr/bin/env python3
"""Detect/run tests for compare-analyzer and ascend-dump-analyzer agents."""
from __future__ import annotations

import json
import os
import sys
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

_tmp = Path(tempfile.mkdtemp(prefix="pae-skills-"))
os.environ["DATABASE_PATH"] = str(_tmp / "pae.db")
os.environ["OUTPUT_DIR"] = str(_tmp / "outputs")
os.environ["UPLOAD_DIR"] = str(_tmp / "uploads")

from fastapi.testclient import TestClient  # noqa: E402
from openpyxl import Workbook  # noqa: E402

from backend.main import app  # noqa: E402

S1 = {"X-PAE-Session": "e" * 32}
DUMP_A = {
    "_meta": {
        "hostname": "worker-a",
        "timestamp": "2026-08-01 10:00:00",
        "python_version": "3.10.12",
        "duration": 0.12,
    },
    "system": {"cpu": "Kunpeng", "thp": "always"},
    "ascend": {"driver": {"version": "24.1.0"}},
    "env": {"ASCEND_RT_VISIBLE_DEVICES": "0,1", "PATH": "/usr/bin"},
}
DUMP_B = {
    "_meta": {
        "hostname": "worker-b",
        "timestamp": "2026-08-02 11:00:00",
        "python_version": "3.10.12",
        "duration": 0.09,
    },
    "system": {"cpu": "Kunpeng", "thp": "never"},
    "ascend": {"driver": {"version": "25.0.0"}},
    "env": {"ASCEND_RT_VISIBLE_DEVICES": "0", "PATH": "/usr/bin"},
}


def _write_compare_xlsx() -> Path:
    path = _tmp / "performance_comparison_result_mini.xlsx"
    wb = Workbook()
    ws = wb.active
    ws.title = "OverallMetrics"
    ws.append(
        [
            "Index",
            "Base Duration(ms)",
            "Base Ratio",
            "Base Number",
            "Comparison Duration(ms)",
            "Comparison Ratio",
            "Comparison Number",
            "Diff Duration(ms)",
            "Diff Ratio",
        ]
    )
    ws.append(["E2E Time", 100, 1, 1, 120, 1, 1, 20, 1.2])
    ws.append(["Computing Time", 60, 0.6, 1, 70, 0.58, 1, 10, 1.1667])
    ws.append(["Uncovered Communication Time", 20, 0.2, 1, 30, 0.25, 1, 10, 1.5])
    ws.append(["Free Time", 20, 0.2, 1, 20, 0.17, 1, 0, 1.0])
    wb.save(path)
    return path


def _zip_file(src: Path) -> Path:
    dest = _tmp / f"{src.stem}.zip"
    with zipfile.ZipFile(dest, "w") as zf:
        zf.write(src, src.name)
    return dest


def _html_art(body: dict) -> dict:
    return next(a for a in body["artifacts"] if a["kind"] == "html" or str(a.get("filename", "")).endswith(".html"))


def test_compare_and_dump(client: TestClient):
    dump_dir = _tmp / "dump-a"
    dump_dir.mkdir()
    dump_a = dump_dir / "msprechecker_dumped.json"
    dump_a.write_text(json.dumps(DUMP_A, ensure_ascii=False), encoding="utf-8")
    dump_b_dir = _tmp / "dump-b"
    dump_b_dir.mkdir()
    (dump_b_dir / "env.json").write_text(json.dumps(DUMP_B, ensure_ascii=False), encoding="utf-8")
    xlsx = _write_compare_xlsx()
    xlsx_dir = _tmp / "compare-pack"
    xlsx_dir.mkdir()
    (xlsx_dir / xlsx.name).write_bytes(xlsx.read_bytes())

    agents = {a["id"]: a["status"] for a in client.get("/api/v1/agents").json()["items"]}
    assert agents["compare-analyzer"] == "ready"
    assert agents["ascend-dump-analyzer"] == "ready"
    assert agents["cluster-analysis"] == "ready"

    detect_cmp = client.post(
        "/api/v1/agents/compare-analyzer/detect",
        headers=S1,
        json={"mode": "single", "inputs": {"data_path": str(xlsx_dir)}},
    )
    assert detect_cmp.status_code == 200, detect_cmp.text
    assert detect_cmp.json()["ok"] is True

    run_cmp = client.post(
        "/api/v1/agents/compare-analyzer/run",
        headers=S1,
        json={"mode": "single", "inputs": {"data_path": str(xlsx_dir)}},
    )
    assert run_cmp.status_code == 200, run_cmp.text
    cmp_body = run_cmp.json()
    assert cmp_body["status"] == "success"
    assert cmp_body["summary"]["format"] == "compare_xlsx"
    page = client.get(_html_art(cmp_body)["url"])
    assert page.status_code == 200
    assert "text/html" in page.headers.get("content-type", "")
    assert "inline" in page.headers.get("content-disposition", "").lower()

    detect_dump = client.post(
        "/api/v1/agents/ascend-dump-analyzer/detect",
        headers=S1,
        json={"mode": "single", "inputs": {"data_path": str(dump_dir)}},
    )
    assert detect_dump.status_code == 200, detect_dump.text
    assert detect_dump.json()["ok"] is True
    assert detect_dump.json()["format"] == "dump_json"

    run_dump = client.post(
        "/api/v1/agents/ascend-dump-analyzer/run",
        headers=S1,
        json={"mode": "single", "inputs": {"data_path": str(dump_dir)}},
    )
    assert run_dump.status_code == 200, run_dump.text
    dump_body = run_dump.json()
    assert dump_body["summary"]["hostname"] == "worker-a"
    dump_page = client.get(_html_art(dump_body)["url"])
    assert dump_page.status_code == 200
    assert "worker-a" in dump_page.text
    assert "ASCEND_RT_VISIBLE_DEVICES" in dump_page.text

    wrong = client.post(
        "/api/v1/agents/ascend-dump-analyzer/detect",
        headers=S1,
        json={"mode": "single", "inputs": {"data_path": str(xlsx_dir)}},
    )
    assert wrong.status_code == 200
    assert wrong.json()["ok"] is False
    assert wrong.json().get("suggest_page") == "compare-analyzer"

    compare_d = client.post(
        "/api/v1/agents/ascend-dump-analyzer/run",
        headers=S1,
        json={"mode": "compare", "inputs": {"path_a": str(dump_dir), "path_b": str(dump_b_dir)}},
    )
    assert compare_d.status_code == 200, compare_d.text
    cmpd = compare_d.json()
    assert cmpd["summary"]["diff_count"] >= 1
    cmpd_html = client.get(_html_art(cmpd)["url"])
    assert cmpd_html.status_code == 200
    assert "环境对比" in cmpd_html.text or "差异" in cmpd_html.text

    zipped = _zip_file(dump_a)
    uploaded = client.post(
        "/api/v1/uploads",
        headers=S1,
        files={"file": (zipped.name, zipped.read_bytes(), "application/zip")},
    )
    assert uploaded.status_code == 200, uploaded.text
    up = uploaded.json()
    run_up = client.post(
        "/api/v1/agents/ascend-dump-analyzer/run",
        headers=S1,
        json={"mode": "single", "inputs": {"data_path": up["path"]}},
    )
    assert run_up.status_code == 200, run_up.text
    assert run_up.json()["status"] == "success"
    assert not Path(up["path"]).exists()


def main():
    with TestClient(app) as client:
        test_compare_and_dump(client)
    print("new skill agents ok")


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "frontend" / "host-analysis" / "tools"))

from table_io import load_table, result_to_rows, rows_to_result, write_csv, write_xlsx  # noqa: E402
from trace_analyzer import analyze_path  # noqa: E402

FIX = Path(__file__).resolve().parent / "fixtures" / "sample.ftrace"


def test_roundtrip_csv(tmp_path: Path | None = None):
    src = analyze_path(str(FIX), top_n=10)
    out = Path(__file__).resolve().parent / "fixtures" / "_roundtrip.csv"
    try:
        write_csv(str(out), src)
        back = load_table(str(out), "round.csv")
        assert back["threads"][0]["comm"] == "python"
        p100 = next(p for p in back["threads"][0]["pids"] if p["pid"] == 100)
        assert abs(p100["runningUs"] - 29_900) <= 2
        assert "0" in p100["byCpu"]
        assert p100["irqBy"] and p100["irqBy"][0]["name"] == "timer"
    finally:
        if out.exists():
            out.unlink()


def test_roundtrip_xlsx():
    src = analyze_path(str(FIX), top_n=10)
    out = Path(__file__).resolve().parent / "fixtures" / "_roundtrip.xlsx"
    try:
        write_xlsx(str(out), src)
        back = load_table(str(out), "round.xlsx")
        assert back["threads"][0]["comm"] == "python"
        assert len(result_to_rows(back)) >= len(src["threads"])
        p100 = next(p for p in back["threads"][0]["pids"] if p["pid"] == 100)
        assert p100["irqBy"] and p100["irqBy"][0]["name"] == "timer"
        assert abs(p100["irqBy"][0]["us"] - 100) <= 1
        rebuilt = rows_to_result(result_to_rows(src), "x.xlsx", fmt="xlsx")
        assert rebuilt["summary"]["threadCount"] == src["summary"]["threadCount"]
    finally:
        if out.exists():
            out.unlink()


def test_cpu_trace_xlsx():
    src = Path(__file__).resolve().parent / "fixtures" / "cpu_trace_all.host-analysis.xlsx"
    data = load_table(str(src), src.name)
    assert data["format"] == "xlsx"
    summary = data["summary"]
    assert summary["threadCount"] == 553
    assert summary["taskCount"] == 1680
    assert summary["cpuCount"] == 192
    assert any("表格导入" in w for w in summary["warnings"])
    threads = data["threads"]
    assert [t["comm"] for t in threads[:3]] == ["acl_thread", "python3", "VLLM::Worker_TP"]
    assert threads[0]["runningUs"] == 7129517
    assert threads[0]["preemptUs"] == 5982
    py = threads[1]
    assert py["migrations"] == 2062
    assert py["pidCount"] == 318
    worker = threads[2]
    assert worker["migrations"] == 305
    assert worker["preemptUs"] == 7187


if __name__ == "__main__":
    test_roundtrip_csv()
    test_roundtrip_xlsx()
    test_cpu_trace_xlsx()
    print("test_table_io ok")

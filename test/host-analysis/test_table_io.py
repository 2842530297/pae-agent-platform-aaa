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
        assert abs(p100["runningUs"] - 55_000) <= 2
        assert "0" in p100["byCpu"]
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
        rebuilt = rows_to_result(result_to_rows(src), "x.xlsx", fmt="xlsx")
        assert rebuilt["summary"]["threadCount"] == src["summary"]["threadCount"]
    finally:
        if out.exists():
            out.unlink()


if __name__ == "__main__":
    test_roundtrip_csv()
    test_roundtrip_xlsx()
    print("test_table_io ok")

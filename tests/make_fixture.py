#!/usr/bin/env python3
"""Create tiny cluster_analysis.db and single-card TEXT fixtures for API tests."""
from __future__ import annotations

import csv
import json
import sqlite3
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BASE = ROOT / "tests" / "fixtures"

# Same basename as the user's Windows zip (that file is not on this host).
RANK0_DIR = "dp0_pp0_tp0_dcp0_ep0_rank0_2975203_20260610033559857_ascend_pt"
RANK1_DIR = "dp0_pp0_tp0_dcp0_ep0_rank1_2975203_20260610033559857_ascend_pt"
RANK0_ZIP = f"{RANK0_DIR}.zip"
RANK1_ZIP = f"{RANK1_DIR}.zip"


def write_cluster(name: str, stage_base: float) -> Path:
    dest = BASE / name
    dest.mkdir(parents=True, exist_ok=True)
    leftover = dest / "cluster.db"
    if leftover.exists():
        leftover.unlink()
    out = dest / "cluster_analysis_output"
    out.mkdir(parents=True, exist_ok=True)
    db = out / "cluster_analysis.db"
    if db.exists():
        db.unlink()
    conn = sqlite3.connect(db)
    conn.execute(
        """
        CREATE TABLE ClusterStepTraceTime (
            step TEXT,
            type TEXT,
            "index" TEXT,
            computing REAL,
            communication REAL,
            free REAL,
            stage REAL,
            overlapped REAL
        )
        """
    )
    rows = []
    for step in (1, 2, 3):
        for rank in (0, 1, 2, 3):
            compute = 8000 + rank * 100
            comm = 3000 + step * 50
            free = 500
            stage = stage_base + compute + comm + free
            rows.append((str(step), "rank", str(rank), compute, comm, free, stage, 200))
    conn.executemany(
        "INSERT INTO ClusterStepTraceTime VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        rows,
    )
    conn.execute(
        """
        CREATE TABLE CommunicationGroupMapping (
            type TEXT, rank_set TEXT, group_name TEXT, group_id TEXT, pg_name TEXT
        )
        """
    )
    conn.execute(
        "INSERT INTO CommunicationGroupMapping VALUES (?, ?, ?, ?, ?)",
        ("collective", "[0, 1, 2, 3]", "tp", "g1", "tp"),
    )
    conn.commit()
    conn.close()
    return dest


def _write_csv(path: Path, fieldnames: list[str], rows: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(rows)


def write_card(name: str, rank_id: int, stage_extra: float = 0.0) -> Path:
    """Minimal TEXT-format *_ascend_pt tree that detect_format() accepts."""
    dest = BASE / name
    out = dest / "ASCEND_PROFILER_OUTPUT"
    out.mkdir(parents=True, exist_ok=True)
    prof = dest / "PROF_000001_20260610033559885_02975203PNMLDPKP" / "mindstudio_profiler_output"
    prof.mkdir(parents=True, exist_ok=True)

    _write_csv(
        out / "kernel_details.csv",
        ["Name", "Type", "Duration(us)", "Wait Time(us)", "Block Dim", "Step Id"],
        [
            {"Name": "MatMul", "Type": "Cube", "Duration(us)": str(12000 + stage_extra), "Wait Time(us)": "80", "Block Dim": "32", "Step Id": "1"},
            {"Name": "Add", "Type": "Vector", "Duration(us)": "800", "Wait Time(us)": "10", "Block Dim": "8", "Step Id": "1"},
            {"Name": "AllReduce", "Type": "HCCL", "Duration(us)": str(2400 + stage_extra / 2), "Wait Time(us)": "40", "Block Dim": "1", "Step Id": "2"},
        ],
    )
    _write_csv(
        out / "step_trace_time.csv",
        ["Step", "Computing", "Communication", "Free", "Stage", "Overlapped"],
        [
            {"Step": "1", "Computing": str(8000 + stage_extra), "Communication": "2000", "Free": "500", "Stage": str(10500 + stage_extra), "Overlapped": "300"},
            {"Step": "2", "Computing": str(8100 + stage_extra), "Communication": "2100", "Free": "400", "Stage": str(10600 + stage_extra), "Overlapped": "280"},
            {"Step": "3", "Computing": str(7900 + stage_extra), "Communication": "1900", "Free": "450", "Stage": str(10250 + stage_extra), "Overlapped": "260"},
        ],
    )
    _write_csv(
        out / "operator_details.csv",
        ["Name", "Host Total Duration(us)", "Device Total Duration(us)", "Device Self Duration(us)", "Input Shapes"],
        [
            {"Name": "aten::mm", "Host Total Duration(us)": "50", "Device Total Duration(us)": str(12000 + stage_extra), "Device Self Duration(us)": "11800", "Input Shapes": "[4096,4096]"},
            {"Name": "aten::add", "Host Total Duration(us)": "12", "Device Total Duration(us)": "800", "Device Self Duration(us)": "780", "Input Shapes": "[4096]"},
        ],
    )
    _write_csv(
        prof / "api_statistic.csv",
        ["API Name", "Level", "Time(us)", "Count", "Avg(us)", "Min(us)", "Max(us)"],
        [
            {"API Name": "aclnnMatmul", "Level": "acl", "Time(us)": str(11800 + stage_extra), "Count": "12", "Avg(us)": "983", "Min(us)": "900", "Max(us)": "1100"},
            {"API Name": "HCCLAllReduce", "Level": "hccl", "Time(us)": "2400", "Count": "3", "Avg(us)": "800", "Min(us)": "700", "Max(us)": "900"},
        ],
    )
    _write_csv(
        prof / "op_summary.csv",
        ["Op Name", "OP Type", "Task Type", "Task Duration(us)", "Task Wait Time(us)", "Block Dim"],
        [
            {"Op Name": "MatMul", "OP Type": "Cube", "Task Type": "AI_CORE", "Task Duration(us)": str(12000 + stage_extra), "Task Wait Time(us)": "80", "Block Dim": "32"},
            {"Op Name": "Add", "OP Type": "Vector", "Task Type": "AI_VECTOR", "Task Duration(us)": "800", "Task Wait Time(us)": "10", "Block Dim": "8"},
        ],
    )
    (dest / "profiler_info_0.json").write_text(
        json.dumps(
            {
                "rank_id": rank_id,
                "cann_version": "8.0.0",
                "torch_npu_version": "2.1.0",
                "config": {
                    "common_config": {"schedule": {"active": 3, "skip_first": 0}},
                    "experimental_config": {"_profiler_level": "Level1"},
                },
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    (dest / "profiler_metadata.json").write_text(
        json.dumps({"parallel_group_info": {"tp": [0, 1], "dp": [0]}}, ensure_ascii=False),
        encoding="utf-8",
    )
    return dest


def zip_dir(src: Path, dest: Path | None = None) -> Path:
    dest = dest or (BASE / f"{src.name}.zip")
    dest.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(dest, "w", zipfile.ZIP_DEFLATED) as zf:
        for path in src.rglob("*"):
            if path.is_file():
                zf.write(path, path.relative_to(src.parent).as_posix())
    return dest


def main():
    a = write_cluster("mini_cluster_a", 1000)
    b = write_cluster("mini_cluster_b", 8000)
    r0 = write_card(RANK0_DIR, rank_id=0, stage_extra=0)
    r1 = write_card(RANK1_DIR, rank_id=1, stage_extra=4000)
    z0 = zip_dir(r0)
    z1 = zip_dir(r1)
    print(a)
    print(b)
    print(r0)
    print(r1)
    print(z0)
    print(z1)


if __name__ == "__main__":
    main()

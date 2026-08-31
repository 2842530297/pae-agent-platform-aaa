from __future__ import annotations

import json
from pathlib import Path

COMPARE_NAME_HINT = "performance_comparison_result"
COMPARE_SHEET_HINTS = (
    "OverallMetrics",
    "OperatorCompare",
    "CommunicationCompare",
    "ApiCompare",
    "ModuleCompare",
    "KernelCompare",
)
DUMP_MARKERS = {"system", "ascend", "env", "_meta"}
_MAX_PEEK_BYTES = 50 * 1024 * 1024


def _iter_files(root: Path, suffix: str) -> list[Path]:
    if root.is_file():
        return [root] if root.suffix.lower() == suffix else []
    if not root.is_dir():
        return []
    hits: list[Path] = []
    for path in root.rglob(f"*{suffix}"):
        if path.is_file() and not path.name.startswith("~$"):
            hits.append(path)
    return hits


def looks_like_compare_xlsx(path: Path) -> bool:
    if path.suffix.lower() != ".xlsx" or path.name.startswith("~$"):
        return False
    if COMPARE_NAME_HINT in path.name.lower():
        return True
    try:
        from openpyxl import load_workbook

        wb = load_workbook(path, read_only=True, data_only=True)
        names = {str(n).lower() for n in wb.sheetnames}
        wb.close()
    except Exception:
        return False
    return any(hint.lower() in names for hint in COMPARE_SHEET_HINTS)


def find_compare_xlsx(root: Path) -> Path | None:
    files = _iter_files(root, ".xlsx")
    named = [p for p in files if COMPARE_NAME_HINT in p.name.lower()]
    if named:
        return sorted(named, key=lambda p: p.name)[0]
    for path in sorted(files, key=lambda p: p.name):
        if looks_like_compare_xlsx(path):
            return path
    return None


def is_dump_json(path: Path) -> bool:
    if path.suffix.lower() != ".json":
        return False
    try:
        if path.stat().st_size > _MAX_PEEK_BYTES:
            return False
        with path.open("r", encoding="utf-8") as fh:
            data = json.load(fh)
    except Exception:
        return False
    return isinstance(data, dict) and bool(DUMP_MARKERS & set(data.keys()))


def find_dump_jsons(root: Path) -> list[Path]:
    files = _iter_files(root, ".json")
    hits = [p for p in files if is_dump_json(p)]
    hits.sort(key=lambda p: (0 if "dump" in p.name.lower() else 1, p.name.lower()))
    return hits


def find_dump_json(root: Path) -> Path | None:
    hits = find_dump_jsons(root)
    return hits[0] if hits else None

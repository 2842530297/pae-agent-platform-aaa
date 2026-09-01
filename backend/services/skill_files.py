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
IBMC_SUBDIRS = ("AppDump", "RTOSDump")
IBMC_FP_FILES = (
    "AppDump/sensor_alarm/current_event.txt",
    "RTOSDump/versioninfo/app_revision.txt",
    "dump_log",
    "AppDump/BMC/psu_info.txt",
)
_MAX_PEEK_BYTES = 50 * 1024 * 1024
_MAX_IBMC_DEPTH = 6
_MAX_IBMC_DIRS = 400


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


def _is_ibmc_dump_info(path: Path) -> bool:
    if not path.is_dir():
        return False
    try:
        names = {p.name for p in path.iterdir()}
    except OSError:
        return False
    return any(name in names for name in IBMC_SUBDIRS)


def find_ibmc_root(root: Path) -> Path | None:
    """Return the dump_info directory (or equivalent) for an iBMC collect tree.

    Walks at most `_MAX_IBMC_DEPTH` levels / `_MAX_IBMC_DIRS` directories so a
    huge unpack does not become an unbounded rglob.
    """
    if root.is_file():
        root = root.parent
    if not root.is_dir():
        return None
    if _is_ibmc_dump_info(root):
        return root
    nested = root / "dump_info"
    if _is_ibmc_dump_info(nested):
        return nested

    from collections import deque

    queue: deque[tuple[Path, int]] = deque([(root, 0)])
    seen = 0
    while queue:
        cur, depth = queue.popleft()
        if depth >= _MAX_IBMC_DEPTH:
            continue
        try:
            children = list(cur.iterdir())
        except OSError:
            continue
        for child in children:
            if not child.is_dir():
                continue
            seen += 1
            if seen > _MAX_IBMC_DIRS:
                return None
            if child.name == "dump_info" and _is_ibmc_dump_info(child):
                return child
            if _is_ibmc_dump_info(child):
                return child
            queue.append((child, depth + 1))
    return None


def ibmc_parse_root(dump_info: Path) -> Path:
    """Directory to pass to parse_one so machine_tag is the SN folder, not dump_info."""
    return dump_info.parent if dump_info.name == "dump_info" else dump_info

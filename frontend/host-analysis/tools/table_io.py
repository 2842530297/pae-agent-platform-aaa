"""Host 解析结果 ↔ 表格（CSV / xlsx）。不包含原始 trace。"""
from __future__ import annotations

import csv
import io
import zipfile
import xml.etree.ElementTree as ET
from collections import defaultdict
from pathlib import Path
from typing import Any
from xml.sax.saxutils import escape

PID_COLS = [
    "comm", "pid", "cpu",
    "runningUs", "sleepingUs", "runnableUs",
    "preemptUs", "preemptCount", "preemptPct",
    "resourceUs", "resourceCount", "resourcePct",
    "irqUs", "irqCount", "irqPct",
    "switches", "migrations",
]
_ALIASES = {
    "comm": ("comm", "线程", "线程名", "name", "task"),
    "pid": ("pid", "tid"),
    "cpu": ("cpu", "cpu_id", "核"),
    "runningUs": ("runningus", "running_us", "运行时间"),
    "sleepingUs": ("sleepingus", "sleeping_us", "睡眠时间"),
    "runnableUs": ("runnableus", "runnable_us", "可执行时间"),
    "preemptUs": ("preemptus", "preempt_us", "被抢占时间"),
    "preemptCount": ("preemptcount", "preempt_count", "被抢占次数"),
    "preemptPct": ("preemptpct", "preempt_pct", "被抢占百分比"),
    "resourceUs": ("resourceus", "resource_us", "资源等待时间"),
    "resourceCount": ("resourcecount", "resource_count", "资源等待次数"),
    "resourcePct": ("resourcepct", "resource_pct", "资源等待百分比"),
    "irqUs": ("irqus", "irq_us", "被中断时间"),
    "irqCount": ("irqcount", "irq_count", "被中断次数"),
    "irqPct": ("irqpct", "irq_pct", "被中断百分比"),
    "switches": ("switches", "上下文切换次数"),
    "migrations": ("migrations", "cpu 间迁移次数", "迁移次数"),
}
_NS = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
_METRIC_KEYS = (
    "runningUs", "sleepingUs", "runnableUs",
    "preemptUs", "preemptCount", "preemptPct",
    "resourceUs", "resourceCount", "resourcePct",
    "irqUs", "irqCount", "irqPct",
    "switches", "migrations",
)


def compact_result(data: dict[str, Any]) -> dict[str, Any]:
    if not data or not isinstance(data.get("threads"), list):
        return data
    threads = []
    for th in data["threads"]:
        item = {k: v for k, v in th.items() if k != "pids"}
        pids = []
        for p in th.get("pids") or []:
            row = {k: v for k, v in p.items() if k != "preemptBy"}
            pids.append(row)
        item["pids"] = pids
        threads.append(item)
    out = dict(data)
    out["threads"] = threads
    return out


def result_to_rows(data: dict[str, Any]) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for th in data.get("threads") or []:
        comm = th.get("comm") or ""
        for p in th.get("pids") or []:
            base = {c: "" for c in PID_COLS}
            base["comm"] = comm or p.get("comm") or ""
            base["pid"] = p.get("pid")
            base["cpu"] = ""
            for k in _METRIC_KEYS:
                base[k] = p.get(k, 0)
            rows.append(base)
            for cpu, b in (p.get("byCpu") or {}).items():
                extra = dict(base)
                extra["cpu"] = cpu
                for k in _METRIC_KEYS:
                    extra[k] = (b or {}).get(k, 0)
                rows.append(extra)
    return rows


def _norm_header(name: str) -> str:
    return str(name or "").strip().lower().replace(" ", "").replace("-", "_")


def _map_headers(headers: list[str]) -> dict[str, int]:
    found: dict[str, int] = {}
    norms = [_norm_header(h) for h in headers]
    for key, aliases in _ALIASES.items():
        for i, n in enumerate(norms):
            if n in aliases:
                found[key] = i
                break
    return found


def _num(val: Any, default: float = 0.0) -> float:
    if val is None or val == "":
        return default
    try:
        return float(val)
    except (TypeError, ValueError):
        return default


def rows_to_result(rows: list[dict[str, Any]], filename: str, fmt: str = "table") -> dict[str, Any]:
    if not rows:
        raise ValueError("表格是空的")
    groups: dict[str, list[dict[str, Any]]] = defaultdict(list)
    index: dict[tuple[str, int], dict[str, Any]] = {}
    cpus_seen: set[int] = set()
    for r in rows:
        comm = str(r.get("comm") or "unknown")
        pid = int(_num(r.get("pid")))
        key = (comm, pid)
        rec = index.get(key)
        if rec is None:
            rec = {
                "pid": pid, "tid": pid, "comm": comm, "cpus": [], "byCpu": {},
            }
            for k in _METRIC_KEYS:
                rec[k] = 0
            index[key] = rec
            groups[comm].append(rec)
        cpu = r.get("cpu")
        metrics = {k: _num(r.get(k)) for k in _METRIC_KEYS}
        metrics["preemptCount"] = int(metrics["preemptCount"])
        metrics["resourceCount"] = int(metrics["resourceCount"])
        metrics["irqCount"] = int(metrics["irqCount"])
        metrics["switches"] = int(metrics["switches"])
        metrics["migrations"] = int(metrics["migrations"])
        if cpu in (None, "", "all", "ALL"):
            rec.update(metrics)
        else:
            try:
                cpu_i = int(float(cpu))
            except (TypeError, ValueError):
                rec.update(metrics)
                continue
            rec["byCpu"][str(cpu_i)] = metrics
            if cpu_i not in rec["cpus"]:
                rec["cpus"].append(cpu_i)
            cpus_seen.add(cpu_i)
    threads = []
    for comm, pids in groups.items():
        for p in pids:
            p["cpus"] = sorted(p.get("cpus") or [])
        acc = {k: 0.0 for k in _METRIC_KEYS}
        for p in pids:
            for k in _METRIC_KEYS:
                acc[k] += float(p.get(k) or 0)
        run = acc["runningUs"]
        pct = (lambda part: round(100.0 * part / run, 2) if run else 0.0)
        threads.append({
            "comm": comm,
            "runningUs": round(acc["runningUs"], 3),
            "sleepingUs": round(acc["sleepingUs"], 3),
            "runnableUs": round(acc["runnableUs"], 3),
            "preemptUs": round(acc["preemptUs"], 3),
            "preemptCount": int(acc["preemptCount"]),
            "preemptPct": pct(acc["preemptUs"]),
            "resourceUs": round(acc["resourceUs"], 3),
            "resourceCount": int(acc["resourceCount"]),
            "resourcePct": pct(acc["resourceUs"]),
            "irqUs": round(acc["irqUs"], 3),
            "irqCount": int(acc["irqCount"]),
            "irqPct": pct(acc["irqUs"]),
            "switches": int(acc["switches"]),
            "migrations": int(acc["migrations"]),
            "pidCount": len(pids),
            "pids": sorted(pids, key=lambda x: float(x.get("runningUs") or 0), reverse=True),
        })
    threads.sort(key=lambda x: x["runningUs"], reverse=True)
    for i, th in enumerate(threads, start=1):
        th["rank"] = i
    top = threads[:10]
    return {
        "ok": True,
        "format": fmt,
        "file": filename,
        "summary": {
            "durationUs": 0,
            "cpuCount": len(cpus_seen),
            "cpus": sorted(cpus_seen),
            "eventCount": 0,
            "parsedEvents": 0,
            "threadCount": len(threads),
            "taskCount": sum(len(th["pids"]) for th in threads),
            "warnings": ["由表格导入，无原始 trace 事件"],
        },
        "threads": threads,
        "topN": 10,
        "charts": {
            "overview": {
                "labels": [t["comm"] for t in top],
                "running": [t["runningUs"] for t in top],
                "sleeping": [t["sleepingUs"] for t in top],
                "runnable": [t["runnableUs"] for t in top],
            },
            "interrupt": {
                "labels": [t["comm"] for t in top],
                "preempt": [t["preemptUs"] for t in top],
                "resource": [t["resourceUs"] for t in top],
                "irq": [t["irqUs"] for t in top],
            },
        },
    }


def _rows_from_header_matrix(matrix: list[list[str]]) -> list[dict[str, Any]]:
    if not matrix:
        raise ValueError("表格没有内容")
    headers = [str(h or "") for h in matrix[0]]
    found = _map_headers(headers)
    if "comm" not in found or "pid" not in found:
        raise ValueError("表格缺少 comm / pid 列。请使用 Host 分析导出的表，或至少包含 comm、pid、runningUs。")
    out = []
    for raw in matrix[1:]:
        if not raw or not any(str(x).strip() for x in raw):
            continue
        rec: dict[str, Any] = {}
        for key, idx in found.items():
            rec[key] = raw[idx] if idx < len(raw) else ""
        out.append(rec)
    return out


def read_csv_rows(path: str) -> list[dict[str, Any]]:
    text = Path(path).read_bytes()
    if text.startswith(b"\xff\xfe") or text.startswith(b"\xfe\xff"):
        body = text.decode("utf-16")
    else:
        body = text.decode("utf-8-sig")
    reader = csv.reader(io.StringIO(body))
    return _rows_from_header_matrix([list(r) for r in reader])


def write_csv(path: str, data: dict[str, Any]) -> None:
    rows = result_to_rows(data)
    with open(path, "w", encoding="utf-8-sig", newline="") as fh:
        w = csv.DictWriter(fh, fieldnames=PID_COLS, extrasaction="ignore")
        w.writeheader()
        for r in rows:
            w.writerow(r)


def _col_name(i: int) -> str:
    s = ""
    n = i + 1
    while n:
        n, r = divmod(n - 1, 26)
        s = chr(65 + r) + s
    return s


def write_xlsx(path: str, data: dict[str, Any]) -> None:
    rows = result_to_rows(data)
    cells = [PID_COLS] + [[r.get(c, "") for c in PID_COLS] for r in rows]
    sheet_rows = []
    for ri, row in enumerate(cells, start=1):
        parts = []
        for ci, val in enumerate(row):
            ref = f"{_col_name(ci)}{ri}"
            text = escape(str(val if val is not None else ""))
            parts.append(f'<c r="{ref}" t="inlineStr"><is><t>{text}</t></is></c>')
        sheet_rows.append(f'<row r="{ri}">{"".join(parts)}</row>')
    sheet = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
        f'<sheetData>{"".join(sheet_rows)}</sheetData></worksheet>'
    )
    workbook = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
        '<sheets><sheet name="pids" sheetId="1" r:id="rId1"/></sheets></workbook>'
    )
    rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
        "</Relationships>"
    )
    wb_rels = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
        "</Relationships>"
    )
    ctypes = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Default Extension="xml" ContentType="application/xml"/>'
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
        "</Types>"
    )
    with zipfile.ZipFile(path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", ctypes)
        zf.writestr("_rels/.rels", rels)
        zf.writestr("xl/workbook.xml", workbook)
        zf.writestr("xl/_rels/workbook.xml.rels", wb_rels)
        zf.writestr("xl/worksheets/sheet1.xml", sheet)


def _cell_ref_col(ref: str) -> int:
    n = 0
    for ch in ref:
        if ch.isalpha():
            n = n * 26 + (ord(ch.upper()) - 64)
        else:
            break
    return max(n - 1, 0)


def read_xlsx_rows(path: str) -> list[dict[str, Any]]:
    with zipfile.ZipFile(path) as zf:
        names = zf.namelist()
        shared: list[str] = []
        if "xl/sharedStrings.xml" in names:
            root = ET.fromstring(zf.read("xl/sharedStrings.xml"))
            for si in root.findall("m:si", _NS):
                shared.append("".join((t.text or "") for t in si.findall(".//m:t", _NS)))
        sheet_name = next((n for n in names if n.startswith("xl/worksheets/sheet") and n.endswith(".xml")), None)
        if not sheet_name:
            raise ValueError("xlsx 里没有工作表")
        root = ET.fromstring(zf.read(sheet_name))
        matrix: list[list[str]] = []
        for row in root.findall(".//m:sheetData/m:row", _NS):
            cells: dict[int, str] = {}
            for c in row.findall("m:c", _NS):
                ref = c.get("r") or ""
                idx = _cell_ref_col(ref)
                kind = c.get("t")
                if kind == "inlineStr":
                    t = c.find(".//m:t", _NS)
                    val = t.text if t is not None else ""
                else:
                    v = c.find("m:v", _NS)
                    raw = v.text if v is not None else ""
                    val = shared[int(raw)] if kind == "s" and raw.isdigit() else raw
                cells[idx] = val or ""
            if not cells:
                continue
            width = max(cells) + 1
            matrix.append([cells.get(i, "") for i in range(width)])
    return _rows_from_header_matrix(matrix)


def is_table_file(name: str) -> bool:
    lower = (name or "").lower()
    return lower.endswith((".csv", ".xlsx", ".xlsm"))


def load_table(path: str, filename: str) -> dict[str, Any]:
    lower = filename.lower()
    if lower.endswith(".csv"):
        rows = read_csv_rows(path)
        fmt = "csv"
    elif lower.endswith((".xlsx", ".xlsm")):
        rows = read_xlsx_rows(path)
        fmt = "xlsx"
    elif lower.endswith((".xls", ".xlsb")):
        raise ValueError("请另存为 .xlsx 或 .csv 后再导入。")
    else:
        raise ValueError("不是可识别的表格文件")
    return rows_to_result(rows, filename, fmt=fmt)

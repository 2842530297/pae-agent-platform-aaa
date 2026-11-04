#!/usr/bin/env python3
"""Host CPU scheduler trace analyzer.

Parses Linux ftrace / perf script / Chrome-tracing JSON into the Host Analysis
page payload: Top-N threads by on-CPU time, per-TID interrupt/wait metrics,
and per-CPU buckets (`byCpu`) for the Host Analysis page.

Usage:
  python trace_analyzer.py TRACE [--top 10] [--json] [-o out.json]
"""
from __future__ import annotations

import argparse
import gzip
import io
import json
import re
import sys
import zipfile
from collections import defaultdict
from typing import Any, Iterable

US = 1_000_000.0
MAX_EVENTS = 20_000_000
IDLE_COMMS = ("swapper", "<idle>", "idle", "swapper/0", "swapper/1")

FTRACE_RE = re.compile(
    r"^\s*(?P<comm>.*)-(?P<pid>\d+)\s+\[(?P<cpu>\d+)\]\s+"
    r"(?:(?P<flags>[dDhHNsZRp.+\s]{2,6})\s+)?"
    r"(?P<ts>\d+\.\d+):\s+(?P<event>\S+):\s*(?P<args>.*)$"
)
PERF_RE = re.compile(
    r"^\s*(?P<comm>.+?)\s+(?P<pid>\d+)\s+\[(?P<cpu>\d+)\]\s+"
    r"(?P<ts>\d+\.\d+):\s+(?P<event>\S+):\s*(?P<args>.*)$"
)
KV_RE = re.compile(r"([A-Za-z_]+)=([^\s]+)")
SWITCH_SPLIT = re.compile(r"\s*==>\s*")


def _is_idle(comm: str | None, pid: int | None) -> bool:
    if pid == 0:
        return True
    c = (comm or "").strip()
    if not c:
        return False
    low = c.lower()
    if low.startswith("swapper") or low in ("<idle>", "idle"):
        return True
    return False


def _parse_state(raw: str | None) -> str:
    s = (raw or "").strip().strip("\"'")
    if not s:
        return "S"
    if s.startswith(("0x", "0X")) or s.isdigit():
        try:
            n = int(s, 0)
        except ValueError:
            return "S"
        if n == 0:
            return "R"
        if n & 2:
            return "D"
        if n & 1:
            return "S"
        return "S"
    if "D" in s:
        return "D"
    if s.startswith("R"):
        return "R"
    if "S" in s:
        return "S"
    return s[:1] or "S"


def _kv(args: str) -> dict[str, str]:
    out: dict[str, str] = {}
    for m in KV_RE.finditer(args or ""):
        out[m.group(1)] = m.group(2).strip("\"'")
    return out


def _irq_name(args: str, kv: dict[str, str], fallback: str) -> str:
    if kv.get("name"):
        return kv["name"]
    m = re.search(r"\[action=([^\]]+)\]", args or "")
    if m:
        return m.group(1)
    action = (kv.get("action") or "").strip("[]")
    if action:
        return action
    return kv.get("irq") or fallback


def _int(v: Any, default: int = 0) -> int:
    try:
        return int(str(v).split(".")[0])
    except (TypeError, ValueError):
        return default


def _norm_event(name: str) -> str:
    n = (name or "").strip().rstrip(":")
    if ":" in n:
        n = n.split(":")[-1]
    return n


def _decode_bytes(data: bytes) -> bytes:
    if len(data) >= 2 and data[0] == 0x1F and data[1] == 0x8B:
        data = gzip.decompress(data)
    if len(data) >= 4 and data[:2] == b"PK":
        with zipfile.ZipFile(io.BytesIO(data)) as zf:
            names = [
                n
                for n in zf.namelist()
                if not n.endswith("/")
                and not n.startswith("__MACOSX")
                and n.lower().endswith((".txt", ".log", ".json", ".ftrace", ".trace"))
            ]
            if not names:
                names = [n for n in zf.namelist() if not n.endswith("/") and not n.startswith("__MACOSX")]
            if not names:
                raise ValueError("zip 内没有可用的 trace 文件")
            data = zf.read(names[0])
    return data


def _to_text(data: bytes) -> str:
    for enc in ("utf-8", "utf-8-sig"):
        try:
            return data.decode(enc)
        except UnicodeDecodeError:
            continue
    return data.decode("latin-1", errors="replace")


def _looks_json(text: str) -> bool:
    s = text.lstrip("\ufeff \t\r\n")
    return s.startswith("{") or s.startswith("[")


# ---------------------------------------------------------------------------
# Per-task / per-CPU accumulators
# ---------------------------------------------------------------------------

_BUCKET_US = ("running_us", "sleeping_us", "runnable_us", "preempt_us", "resource_us", "irq_us")
_BUCKET_N = ("preempt_count", "resource_count", "irq_count", "switches", "migrations")


def _empty_bucket() -> dict[str, float]:
    b: dict[str, float] = {k: 0.0 for k in _BUCKET_US}
    b.update({k: 0 for k in _BUCKET_N})
    return b


class Task:
    __slots__ = (
        "pid",
        "comm",
        "running_us",
        "sleeping_us",
        "runnable_us",
        "preempt_us",
        "preempt_count",
        "resource_us",
        "resource_count",
        "irq_us",
        "irq_count",
        "switches",
        "migrations",
        "cpus",
        "per_cpu",
        "preempt_by",
        "irq_by",
        "run_since",
        "run_cpu",
        "wait_since",
        "wait_kind",
        "wait_cpu",
        "waiter",
        "last_cpu",
    )

    def __init__(self, pid: int, comm: str):
        self.pid = pid
        self.comm = comm or f"pid-{pid}"
        self.running_us = 0.0
        self.sleeping_us = 0.0
        self.runnable_us = 0.0
        self.preempt_us = 0.0
        self.preempt_count = 0
        self.resource_us = 0.0
        self.resource_count = 0
        self.irq_us = 0.0
        self.irq_count = 0
        self.switches = 0
        self.migrations = 0
        self.cpus: set[int] = set()
        self.per_cpu: dict[int, dict[str, float]] = {}
        self.preempt_by: dict[tuple[str, int], list[float]] = defaultdict(lambda: [0.0, 0.0])
        self.irq_by: dict[str, list[float]] = defaultdict(lambda: [0.0, 0.0])
        self.run_since: float | None = None
        self.run_cpu: int | None = None
        self.wait_since: float | None = None
        self.wait_kind: str | None = None
        self.wait_cpu: int | None = None
        self.waiter: tuple[str, int] | None = None
        self.last_cpu: int | None = None

    def cpu_bucket(self, cpu: int | None) -> dict[str, float] | None:
        if cpu is None:
            return None
        b = self.per_cpu.get(cpu)
        if b is None:
            b = _empty_bucket()
            self.per_cpu[cpu] = b
        return b

    def add_us(self, field: str, amount: float, cpu: int | None) -> None:
        setattr(self, field, getattr(self, field) + amount)
        b = self.cpu_bucket(cpu)
        if b is not None:
            b[field] += amount

    def add_n(self, field: str, n: int, cpu: int | None) -> None:
        setattr(self, field, getattr(self, field) + n)
        b = self.cpu_bucket(cpu)
        if b is not None:
            b[field] += n

    def note_cpu(self, cpu: int) -> None:
        self.cpus.add(cpu)
        if self.last_cpu is not None and self.last_cpu != cpu:
            self.add_n("migrations", 1, cpu)
        self.last_cpu = cpu

    def close_run(self) -> None:
        self.run_since = None
        self.run_cpu = None

    def start_run(self, ts: float, cpu: int | None) -> None:
        self.close_run()
        self.run_since = ts
        self.run_cpu = cpu
        if cpu is not None:
            self.cpus.add(cpu)
            self.last_cpu = cpu

    def close_wait(self, ts: float) -> None:
        if self.wait_since is None or self.wait_kind is None:
            return
        dur = ts - self.wait_since if ts > self.wait_since else 0.0
        kind = self.wait_kind
        cpu = self.wait_cpu
        if kind == "preempt":
            self.add_us("preempt_us", dur, cpu)
            if self.waiter:
                rec = self.preempt_by[self.waiter]
                rec[0] += dur
                rec[1] += 1
        elif kind == "resource":
            self.add_us("resource_us", dur, cpu)
        elif kind == "sleep":
            self.add_us("sleeping_us", dur, cpu)
        elif kind == "runnable":
            self.add_us("runnable_us", dur, cpu)
        self.wait_since = None
        self.wait_kind = None
        self.wait_cpu = None
        self.waiter = None

    def start_wait(
        self,
        ts: float,
        kind: str,
        waiter: tuple[str, int] | None = None,
        cpu: int | None = None,
    ) -> None:
        self.close_wait(ts)
        self.wait_since = ts
        self.wait_kind = kind
        self.waiter = waiter
        self.wait_cpu = cpu if cpu is not None else self.last_cpu


class Engine:
    def __init__(self) -> None:
        self.tasks: dict[int, Task] = {}
        self.cpu_pid: dict[int, int | None] = {}
        self.cpu_irq: dict[int, list[dict[str, Any]]] = defaultdict(list)
        self.cpu_last_ts: dict[int, float] = {}
        self.start_ts: float | None = None
        self.end_ts: float | None = None
        self.event_count = 0
        self.parsed_count = 0
        self.warnings: list[str] = []
        self.format = "unknown"
        self.cpus_seen: set[int] = set()

    def task(self, pid: int, comm: str | None = None) -> Task:
        t = self.tasks.get(pid)
        if t is None:
            t = Task(pid, comm or f"pid-{pid}")
            self.tasks[pid] = t
        elif comm and comm != t.comm and not _is_idle(comm, pid):
            t.comm = comm
        return t

    def stamp(self, ts: float) -> None:
        if self.start_ts is None or ts < self.start_ts:
            self.start_ts = ts
        if self.end_ts is None or ts > self.end_ts:
            self.end_ts = ts

    def advance(self, cpu: int, ts: float) -> None:
        last = self.cpu_last_ts.get(cpu)
        self.cpu_last_ts[cpu] = ts
        if last is None or ts < last:
            return
        dt = ts - last
        if dt <= 0:
            return
        stack = self.cpu_irq.get(cpu)
        if stack:
            stack[-1]["acc"] += dt
            return
        pid = self.cpu_pid.get(cpu)
        if pid is None or _is_idle(None, pid):
            return
        self.task(pid).add_us("running_us", dt, cpu)

    def irq_open(self, cpu: int, ts: float, name: str) -> None:
        self.advance(cpu, ts)
        pid = self.cpu_pid.get(cpu)
        self.cpu_irq[cpu].append({"name": name or "irq", "pid": pid, "acc": 0.0})

    def irq_close(self, cpu: int, ts: float) -> None:
        self.advance(cpu, ts)
        stack = self.cpu_irq.get(cpu)
        if not stack:
            return
        rec = stack.pop()
        pid = rec.get("pid")
        name = rec.get("name") or "irq"
        dur = float(rec.get("acc") or 0.0)
        if pid is None or _is_idle(None, pid):
            return
        t = self.task(pid)
        t.add_n("irq_count", 1, cpu)
        rec_by = t.irq_by[name]
        rec_by[1] += 1
        if dur <= 0:
            return
        t.add_us("irq_us", dur, cpu)
        rec_by[0] += dur

    def sched_switch(
        self,
        ts: float,
        cpu: int,
        prev_pid: int,
        prev_comm: str,
        prev_state: str,
        next_pid: int,
        next_comm: str,
    ) -> None:
        self.advance(cpu, ts)
        self.cpus_seen.add(cpu)
        cur = self.cpu_pid.get(cpu)
        if cur is not None and cur != prev_pid:
            self.task(cur).close_run()

        prev = self.task(prev_pid, prev_comm)
        prev.note_cpu(cpu)
        prev.close_run()
        if not _is_idle(prev_comm, prev_pid):
            prev.add_n("switches", 1, cpu)
            st = _parse_state(prev_state)
            waiter = (next_comm, next_pid) if not _is_idle(next_comm, next_pid) else None
            if st == "R":
                prev.add_n("preempt_count", 1, cpu)
                prev.start_wait(ts, "preempt", waiter, cpu)
            elif st == "D":
                prev.add_n("resource_count", 1, cpu)
                prev.start_wait(ts, "resource", None, cpu)
            else:
                prev.start_wait(ts, "sleep", None, cpu)

        nxt = self.task(next_pid, next_comm)
        nxt.note_cpu(cpu)
        nxt.close_wait(ts)
        nxt.start_run(ts, cpu)
        self.cpu_pid[cpu] = next_pid

    def wakeup(self, ts: float, pid: int, comm: str | None = None) -> None:
        t = self.task(pid, comm)
        if t.run_since is not None:
            return
        if t.wait_kind in ("sleep", "resource", "preempt"):
            t.close_wait(ts)
            t.start_wait(ts, "runnable")
        elif t.wait_kind is None:
            t.start_wait(ts, "runnable")

    def migrate(self, ts: float, pid: int, comm: str | None, orig: int | None, dest: int | None) -> None:
        t = self.task(pid, comm)
        t.add_n("migrations", 1, dest if dest is not None else orig)
        if orig is not None:
            t.cpus.add(orig)
        if dest is not None:
            t.cpus.add(dest)
            t.last_cpu = dest

    def flush(self) -> None:
        return


# ---------------------------------------------------------------------------
# Text parsers
# ---------------------------------------------------------------------------

def _parse_switch_args(args: str) -> dict[str, str] | None:
    parts = SWITCH_SPLIT.split(args, maxsplit=1)
    left = _kv(parts[0] if parts else args)
    right = _kv(parts[1] if len(parts) > 1 else "")
    prev_pid = left.get("prev_pid")
    next_pid = right.get("next_pid") or left.get("next_pid")
    if prev_pid is None or next_pid is None:
        return None
    return {
        "prev_pid": prev_pid,
        "prev_comm": left.get("prev_comm", ""),
        "prev_state": left.get("prev_state", "S"),
        "next_pid": next_pid,
        "next_comm": right.get("next_comm") or left.get("next_comm", ""),
    }


def _feed_event(eng: Engine, ev: str, ts: float, cpu: int, comm: str, pid: int, args: str) -> None:
    eng.stamp(ts)
    eng.parsed_count += 1
    name = _norm_event(ev)
    if name in ("sched_switch", "sched_switch_prev"):
        parsed = _parse_switch_args(args)
        if not parsed:
            return
        eng.sched_switch(
            ts,
            cpu,
            _int(parsed["prev_pid"]),
            parsed["prev_comm"] or comm,
            parsed["prev_state"],
            _int(parsed["next_pid"]),
            parsed["next_comm"],
        )
        return
    if name in ("sched_wakeup", "sched_waking", "sched_wakeup_new"):
        kv = _kv(args)
        eng.wakeup(ts, _int(kv.get("pid", pid)), kv.get("comm") or comm)
        return
    if name == "sched_migrate_task":
        kv = _kv(args)
        eng.migrate(
            ts,
            _int(kv.get("pid", pid)),
            kv.get("comm") or comm,
            _int(kv["orig_cpu"]) if "orig_cpu" in kv else None,
            _int(kv["dest_cpu"]) if "dest_cpu" in kv else None,
        )
        return
    if name in ("irq_handler_entry", "softirq_entry", "nmi_handler_entry"):
        kv = _kv(args)
        eng.irq_open(cpu, ts, _irq_name(args, kv, name))
        return
    if name in ("irq_handler_exit", "softirq_exit", "nmi_handler_exit"):
        eng.irq_close(cpu, ts)
        return
    eng.advance(cpu, ts)


def parse_text(text: str | Iterable[str], eng: Engine) -> None:
    ftrace_hits = 0
    perf_hits = 0
    lines = text.splitlines() if isinstance(text, str) else text
    for i, raw in enumerate(lines):
        if i >= MAX_EVENTS:
            eng.warnings.append(f"事件超过 {MAX_EVENTS} 行，后续已截断")
            break
        line = raw.rstrip("\r\n")
        if not line or line[0] in "#=":
            continue
        eng.event_count += 1
        m = FTRACE_RE.match(line)
        kind = "ftrace"
        if m is None:
            m = PERF_RE.match(line)
            kind = "perf"
        if m is None:
            continue
        if kind == "ftrace":
            ftrace_hits += 1
        else:
            perf_hits += 1
        ts = float(m.group("ts")) * US
        cpu = int(m.group("cpu"))
        pid = int(m.group("pid"))
        comm = (m.group("comm") or "").strip()
        _feed_event(eng, m.group("event"), ts, cpu, comm, pid, m.group("args") or "")
    if ftrace_hits == 0 and perf_hits == 0:
        raise ValueError("无法识别为 Linux ftrace 或 perf script 文本")
    eng.format = "ftrace" if ftrace_hits >= perf_hits else "perf-script"


# ---------------------------------------------------------------------------
# Chrome / Perfetto JSON
# ---------------------------------------------------------------------------

def _iter_json_events(obj: Any) -> Iterable[dict[str, Any]]:
    if isinstance(obj, list):
        for item in obj:
            if isinstance(item, dict):
                yield item
        return
    if not isinstance(obj, dict):
        return
    for key in ("traceEvents", "events", "ftraceEvents"):
        arr = obj.get(key)
        if isinstance(arr, list):
            for item in arr:
                if isinstance(item, dict):
                    yield item
    sys_trace = obj.get("systemTraceEvents")
    if isinstance(sys_trace, str) and sys_trace.strip():
        yield {"_embedded_text": sys_trace}


def _json_ts_to_us(ts: Any) -> float | None:
    try:
        v = float(ts)
    except (TypeError, ValueError):
        return None
    if v > 1e15:  # ns
        return v / 1000.0
    if v > 1e12:  # us already, or ms*1e9 unlikely
        return v / 1000.0 if v > 1e14 else v
    return v  # chrome tracing default: microseconds


def parse_json(text: str, eng: Engine) -> None:
    try:
        obj = json.loads(text)
    except json.JSONDecodeError as exc:
        raise ValueError(f"JSON 无法解析：{exc}") from exc
    if isinstance(obj, dict) and obj.get("ok") and isinstance(obj.get("threads"), list):
        eng.format = "preparsed"
        raise _Preparsed(obj)
    n = 0
    saw_sched = False
    slices: list[tuple[float, float, int, int, str]] = []
    for ev in _iter_json_events(obj):
        embedded = ev.get("_embedded_text")
        if isinstance(embedded, str):
            parse_text(embedded, eng)
            continue
        name = str(ev.get("name") or ev.get("cat") or "")
        args = ev.get("args") if isinstance(ev.get("args"), dict) else {}
        ts = _json_ts_to_us(ev.get("ts") if "ts" in ev else ev.get("timestamp"))
        if ts is None:
            continue
        cpu = _int(ev.get("cpu", args.get("cpu", 0)))
        pid = _int(ev.get("tid", ev.get("pid", args.get("pid", 0))))
        comm = str(args.get("comm") or ev.get("name") or f"pid-{pid}")
        n += 1
        if n > MAX_EVENTS:
            eng.warnings.append(f"JSON 事件超过 {MAX_EVENTS}，后续已截断")
            break
        norm = _norm_event(name)
        if "sched_switch" in norm or norm == "sched_switch":
            saw_sched = True
            prev_state = str(args.get("prev_state", args.get("state", "S")))
            dummy = (
                f"prev_comm={args.get('prev_comm', comm)} prev_pid={args.get('prev_pid', pid)} "
                f"prev_state={prev_state} ==> next_comm={args.get('next_comm', '')} "
                f"next_pid={args.get('next_pid', 0)}"
            )
            _feed_event(eng, "sched_switch", ts, cpu, comm, pid, dummy)
            continue
        if any(k in norm for k in ("sched_wakeup", "sched_waking")):
            saw_sched = True
            dummy = f"comm={args.get('comm', comm)} pid={args.get('pid', pid)}"
            _feed_event(eng, "sched_wakeup", ts, cpu, comm, pid, dummy)
            continue
        if "sched_migrate" in norm:
            saw_sched = True
            dummy = (
                f"comm={args.get('comm', comm)} pid={args.get('pid', pid)} "
                f"orig_cpu={args.get('orig_cpu', args.get('src_cpu', 0))} "
                f"dest_cpu={args.get('dest_cpu', args.get('dst_cpu', cpu))}"
            )
            _feed_event(eng, "sched_migrate_task", ts, cpu, comm, pid, dummy)
            continue
        if any(k in norm for k in ("irq_handler_entry", "softirq_entry")):
            dummy = f"irq={args.get('irq', 0)} name={args.get('name', args.get('action', norm))}"
            _feed_event(eng, "irq_handler_entry", ts, cpu, comm, pid, dummy)
            continue
        if any(k in norm for k in ("irq_handler_exit", "softirq_exit")):
            _feed_event(eng, "irq_handler_exit", ts, cpu, comm, pid, "")
            continue
        ph = str(ev.get("ph") or "")
        dur = ev.get("dur")
        cat = str(ev.get("cat") or "")
        if ph in ("X", "B") and dur not in (None, "") and (
            "cpu" in cat.lower() or "sched" in cat.lower() or "thread" in cat.lower()
        ):
            d = _json_ts_to_us(dur) or 0.0
            slices.append((ts, d, cpu, pid, comm))
    if saw_sched:
        eng.format = "chrome-json"
        return
    if slices:
        eng.format = "chrome-slices"
        eng.warnings.append("JSON 中没有 sched_switch，已按 CPU 切片估算运行时长；打断/睡眠口径不完整")
        for ts, dur, cpu, pid, comm in slices:
            t = eng.task(pid, comm)
            t.note_cpu(cpu)
            t.add_us("running_us", dur, cpu)
            eng.stamp(ts)
            eng.stamp(ts + dur)
            eng.parsed_count += 1
        return
    if eng.parsed_count == 0:
        raise ValueError("JSON 中没有可识别的调度事件（需要 sched_switch 或 CPU 切片）")
    eng.format = "chrome-json"


class _Preparsed(Exception):
    def __init__(self, payload: dict[str, Any]):
        super().__init__("preparsed")
        self.payload = payload


# ---------------------------------------------------------------------------
# Result shaping
# ---------------------------------------------------------------------------

def _pct(part: float, whole: float) -> float:
    if whole <= 0:
        return 0.0
    return round(100.0 * part / whole, 2)


def _metrics_dict(
    running_us: float,
    sleeping_us: float,
    runnable_us: float,
    preempt_us: float,
    preempt_count: float,
    resource_us: float,
    resource_count: float,
    irq_us: float,
    irq_count: float,
    switches: float,
    migrations: float,
) -> dict[str, Any]:
    run = running_us
    return {
        "runningUs": round(running_us, 3),
        "sleepingUs": round(sleeping_us, 3),
        "runnableUs": round(runnable_us, 3),
        "preemptUs": round(preempt_us, 3),
        "preemptCount": int(preempt_count),
        "preemptPct": _pct(preempt_us, run),
        "resourceUs": round(resource_us, 3),
        "resourceCount": int(resource_count),
        "resourcePct": _pct(resource_us, run),
        "irqUs": round(irq_us, 3),
        "irqCount": int(irq_count),
        "irqPct": _pct(irq_us, run),
        "switches": int(switches),
        "migrations": int(migrations),
    }


def _task_row(t: Task) -> dict[str, Any]:
    preempt_by = []
    items = sorted(t.preempt_by.items(), key=lambda kv: kv[1][0], reverse=True)
    for (comm, pid), (us, cnt) in items[:8]:
        if _is_idle(comm, pid):
            continue
        preempt_by.append({
            "comm": comm,
            "pid": pid,
            "us": round(us, 3),
            "count": int(cnt),
        })
    irq_by = []
    irq_items = sorted(t.irq_by.items(), key=lambda kv: kv[1][0], reverse=True)
    for name, (us, cnt) in irq_items[:8]:
        irq_by.append({
            "name": name,
            "us": round(us, 3),
            "count": int(cnt),
        })
    by_cpu: dict[str, Any] = {}
    for cpu, b in t.per_cpu.items():
        by_cpu[str(int(cpu))] = _metrics_dict(
            b["running_us"],
            b["sleeping_us"],
            b["runnable_us"],
            b["preempt_us"],
            b["preempt_count"],
            b["resource_us"],
            b["resource_count"],
            b["irq_us"],
            b["irq_count"],
            b["switches"],
            b["migrations"],
        )
    row = {
        "pid": t.pid,
        "tid": t.pid,
        "comm": t.comm,
        "cpus": sorted(t.cpus),
        "preemptBy": preempt_by,
        "irqBy": irq_by,
        "byCpu": by_cpu,
    }
    row.update(_metrics_dict(
        t.running_us,
        t.sleeping_us,
        t.runnable_us,
        t.preempt_us,
        t.preempt_count,
        t.resource_us,
        t.resource_count,
        t.irq_us,
        t.irq_count,
        t.switches,
        t.migrations,
    ))
    return row


def _sum_rows(rows: list[dict[str, Any]], comm: str) -> dict[str, Any]:
    keys = (
        "runningUs", "sleepingUs", "runnableUs", "preemptUs", "resourceUs", "irqUs",
        "preemptCount", "resourceCount", "irqCount", "switches", "migrations",
    )
    acc = {k: 0.0 for k in keys}
    for r in rows:
        for k in keys:
            acc[k] += float(r.get(k) or 0)
    run = acc["runningUs"]
    return {
        "comm": comm,
        "runningUs": round(acc["runningUs"], 3),
        "sleepingUs": round(acc["sleepingUs"], 3),
        "runnableUs": round(acc["runnableUs"], 3),
        "preemptUs": round(acc["preemptUs"], 3),
        "preemptCount": int(acc["preemptCount"]),
        "preemptPct": _pct(acc["preemptUs"], run),
        "resourceUs": round(acc["resourceUs"], 3),
        "resourceCount": int(acc["resourceCount"]),
        "resourcePct": _pct(acc["resourceUs"], run),
        "irqUs": round(acc["irqUs"], 3),
        "irqCount": int(acc["irqCount"]),
        "irqPct": _pct(acc["irqUs"], run),
        "switches": int(acc["switches"]),
        "migrations": int(acc["migrations"]),
        "pidCount": len(rows),
        "pids": sorted(rows, key=lambda r: r["runningUs"], reverse=True),
    }


def build_result(eng: Engine, filename: str, top_n: int) -> dict[str, Any]:
    eng.flush()
    groups: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for t in eng.tasks.values():
        if _is_idle(t.comm, t.pid):
            continue
        if t.running_us <= 0 and t.preempt_count <= 0 and t.switches <= 0:
            continue
        groups[t.comm].append(_task_row(t))
    threads = [_sum_rows(rows, comm) for comm, rows in groups.items()]
    threads.sort(key=lambda x: x["runningUs"], reverse=True)
    for i, th in enumerate(threads, start=1):
        th["rank"] = i
    top = threads[: max(1, top_n)]
    labels = [th["comm"] for th in top]
    return {
        "ok": True,
        "format": eng.format,
        "file": filename,
        "summary": {
            "durationUs": round((eng.end_ts or 0) - (eng.start_ts or 0), 3),
            "startTs": eng.start_ts,
            "endTs": eng.end_ts,
            "cpuCount": len(eng.cpus_seen) or len({c for t in eng.tasks.values() for c in t.cpus}),
            "cpus": sorted(eng.cpus_seen) or sorted({c for t in eng.tasks.values() for c in t.cpus}),
            "eventCount": eng.event_count or eng.parsed_count,
            "parsedEvents": eng.parsed_count,
            "threadCount": len(threads),
            "taskCount": sum(len(th["pids"]) for th in threads),
            "warnings": eng.warnings,
        },
        "threads": threads,
        "topN": top_n,
        "charts": {
            "overview": {
                "labels": labels,
                "running": [th["runningUs"] for th in top],
                "sleeping": [th["sleepingUs"] for th in top],
                "runnable": [th["runnableUs"] for th in top],
            },
            "interrupt": {
                "labels": labels,
                "preempt": [th["preemptUs"] for th in top],
                "resource": [th["resourceUs"] for th in top],
                "irq": [th["irqUs"] for th in top],
            },
        },
    }


def analyze_text(text: str, filename: str = "trace", top_n: int = 10) -> dict[str, Any]:
    eng = Engine()
    body = text.lstrip("\ufeff")
    try:
        if _looks_json(body):
            parse_json(body, eng)
        else:
            parse_text(body, eng)
    except _Preparsed as prep:
        payload = dict(prep.payload)
        payload["file"] = filename
        payload["ok"] = True
        return payload
    if eng.parsed_count == 0:
        raise ValueError("没有解析到调度事件。请上传 ftrace / perf script / 含 sched_switch 的 Chrome tracing JSON。")
    return build_result(eng, filename, top_n)


def analyze_bytes(data: bytes, filename: str = "trace", top_n: int = 10) -> dict[str, Any]:
    raw = _decode_bytes(data)
    return analyze_text(_to_text(raw), filename=filename, top_n=top_n)


def _is_xlsx(path: str, name: str) -> bool:
    lower = (name or "").lower()
    if lower.endswith((".xlsx", ".xls", ".xlsm", ".xlsb")):
        return True
    try:
        with open(path, "rb") as fh:
            if fh.read(2) != b"PK":
                return False
        with zipfile.ZipFile(path) as zf:
            names = zf.namelist()
    except zipfile.BadZipFile:
        return False
    return any(n == "[Content_Types].xml" or n.startswith("xl/") for n in names)


def analyze_path(path: str, top_n: int = 10, filename: str | None = None) -> dict[str, Any]:
    name = filename or path.replace("\\", "/").rsplit("/", 1)[-1]
    if _is_xlsx(path, name):
        raise ValueError("这是 Excel 表，不是 CPU trace。请选择无扩展名的 cpu_trace_all，或 ftrace / perf script / JSON。")
    with open(path, "rb") as fh:
        magic = fh.read(4)
    if magic[:2] == b"PK":
        with open(path, "rb") as fh:
            return analyze_bytes(fh.read(), filename=name, top_n=top_n)

    def _open_text():
        if magic[:2] == b"\x1f\x8b":
            return gzip.open(path, "rt", encoding="utf-8", errors="replace")
        return open(path, "rt", encoding="utf-8", errors="replace")

    with _open_text() as fh:
        sample = fh.read(512)
        if _looks_json(sample):
            return analyze_text(sample + fh.read(), filename=name, top_n=top_n)
        fh.seek(0)
        eng = Engine()
        parse_text(fh, eng)
    if eng.parsed_count == 0:
        raise ValueError("没有解析到调度事件。请上传 ftrace / perf script / 含 sched_switch 的 Chrome tracing JSON。")
    return build_result(eng, name, top_n)


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description="解析 host CPU scheduler trace")
    p.add_argument("trace", help="ftrace / perf script / Chrome tracing JSON（可 .gz / .zip）")
    p.add_argument("--top", type=int, default=10, help="Top N 线程（按运行时长）")
    p.add_argument("--json", action="store_true", help="打印 JSON")
    p.add_argument("-o", "--output", help="写入 JSON 文件")
    args = p.parse_args(argv)
    try:
        result = analyze_path(args.trace, top_n=max(1, args.top))
    except Exception as exc:
        print(str(exc), file=sys.stderr)
        return 1
    text = json.dumps(result, ensure_ascii=False, indent=2)
    if args.output:
        with open(args.output, "w", encoding="utf-8") as fh:
            fh.write(text)
    if args.json or not args.output:
        sys.stdout.write(text + "\n")
    else:
        s = result.get("summary") or {}
        print(f"format={result.get('format')} threads={s.get('threadCount')} events={s.get('parsedEvents')}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

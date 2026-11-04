#!/usr/bin/env python3
"""Unit tests for host-analysis/tools/trace_analyzer.py."""
from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "frontend" / "host-analysis" / "tools"))

from trace_analyzer import analyze_bytes, analyze_path, analyze_text  # noqa: E402

FIX = Path(__file__).resolve().parent / "fixtures" / "sample.ftrace"
US = 1_000_000.0


def _near(a, b, tol=1.0):
    assert abs(float(a) - float(b)) <= tol, f"{a} != {b} (±{tol})"


def test_ftrace_fixture():
    result = analyze_path(str(FIX), top_n=10)
    assert result["ok"] is True
    assert result["format"] == "ftrace"
    names = [t["comm"] for t in result["threads"]]
    assert names[0] == "python"
    py = result["threads"][0]
    assert py["pidCount"] == 2
    p100 = next(p for p in py["pids"] if p["pid"] == 100)
    # running is exclusive of IRQ (Fantasy-Land advance_time):
    # 10ms + 9.9ms + 10ms = 29.9ms; tail after last event on that CPU is not flushed
    _near(p100["runningUs"], 29_900, 2)
    # preempted until wakeup: 5ms, then runnable until switch-in
    _near(p100["preemptUs"], 5_000, 2)
    assert p100["preemptCount"] == 1
    # D-state until wakeup: 10ms
    _near(p100["resourceUs"], 10_000, 2)
    assert p100["resourceCount"] == 1
    # IRQ 100us (not included in running)
    _near(p100["irqUs"], 100, 1)
    assert p100["irqCount"] == 1
    assert p100["irqBy"] and p100["irqBy"][0]["name"] == "timer"
    _near(p100["irqBy"][0]["us"], 100, 1)
    _near(p100["irqUs"], p100["irqBy"][0]["us"], 1)
    assert p100["migrations"] >= 1
    assert p100["switches"] >= 2
    # runnable: 5ms after preempt wakeup + 5ms after D wakeup
    _near(p100["runnableUs"], 10_000, 2)
    assert "python" in result["charts"]["overview"]["labels"]
    assert "byCpu" in p100
    assert "0" in p100["byCpu"]
    _near(p100["byCpu"]["0"]["runningUs"], 29_900, 2)
    assert 0 in result["summary"]["cpus"] and 1 in result["summary"]["cpus"]
    kw = next(t for t in result["threads"] if t["comm"] == "kworker")
    _near(kw["runningUs"], 10_000, 2)


def test_perf_script():
    text = (
        "            python  100 [000] 1.000000: sched:sched_switch: "
        "prev_comm=python prev_pid=100 prev_prio=120 prev_state=S ==> "
        "next_comm=bash next_pid=7 next_prio=120\n"
        "              bash    7 [000] 1.005000: sched:sched_switch: "
        "prev_comm=bash prev_pid=7 prev_prio=120 prev_state=S ==> "
        "next_comm=swapper/0 next_pid=0 next_prio=120\n"
    )
    result = analyze_text(text, filename="perf.txt", top_n=5)
    assert result["format"] == "perf-script"
    bash = next(t for t in result["threads"] if t["comm"] == "bash")
    _near(bash["runningUs"], 5_000, 2)


def test_chrome_json():
    obj = {
        "traceEvents": [
            {
                "name": "sched_switch",
                "cat": "sched",
                "ph": "i",
                "ts": 0,
                "pid": 1,
                "tid": 1,
                "args": {
                    "prev_comm": "swapper/0",
                    "prev_pid": 0,
                    "prev_state": "R",
                    "next_comm": "worker",
                    "next_pid": 9,
                },
            },
            {
                "name": "sched_switch",
                "cat": "sched",
                "ph": "i",
                "ts": 2000,
                "pid": 9,
                "tid": 9,
                "args": {
                    "prev_comm": "worker",
                    "prev_pid": 9,
                    "prev_state": "S",
                    "next_comm": "swapper/0",
                    "next_pid": 0,
                },
            },
        ]
    }
    result = analyze_text(json.dumps(obj), filename="t.json", top_n=5)
    worker = next(t for t in result["threads"] if t["comm"] == "worker")
    _near(worker["runningUs"], 2000, 1)


def test_nested_and_unclosed_irq():
    text = (
        "          <idle>-0     [000] d...  1.000000: sched_switch: "
        "prev_comm=swapper/0 prev_pid=0 prev_prio=120 prev_state=R ==> "
        "next_comm=worker next_pid=9 next_prio=120\n"
        "          worker-9     [000] d...  1.001000: irq_handler_entry: irq=1 name=timer\n"
        "          worker-9     [000] d...  1.001200: softirq_entry: vec=9 [action=RCU]\n"
        "          worker-9     [000] d...  1.001500: softirq_exit: vec=9 [action=RCU]\n"
        "          worker-9     [000] d...  1.002000: irq_handler_exit: irq=1 ret=handled\n"
        "          worker-9     [000] d...  1.003000: irq_handler_entry: irq=2 name=open\n"
        "          worker-9     [000] d...  1.010000: sched_switch: "
        "prev_comm=worker prev_pid=9 prev_prio=120 prev_state=S ==> "
        "next_comm=swapper/0 next_pid=0 next_prio=120\n"
    )
    result = analyze_text(text, filename="irq.ftrace", top_n=5)
    w = next(t for t in result["threads"] if t["comm"] == "worker")
    p = w["pids"][0]
    # running: 1ms before IRQ + 1ms after nested IRQ = 2ms; unclosed IRQ not flushed
    _near(p["runningUs"], 2_000, 2)
    # nested: timer 700us + RCU 300us = 1000us (not wall-clock 1000+300)
    _near(p["irqUs"], 1_000, 2)
    names = {x["name"]: x for x in p["irqBy"]}
    _near(names["timer"]["us"], 700, 2)
    _near(names["RCU"]["us"], 300, 2)
    assert "open" not in names
    _near(p["irqUs"], names["timer"]["us"] + names["RCU"]["us"], 1)


def test_gzip_roundtrip():
    import gzip

    data = gzip.compress(FIX.read_bytes())
    result = analyze_bytes(data, filename="sample.ftrace.gz", top_n=3)
    assert result["ok"]
    assert result["threads"][0]["comm"] == "python"


def test_reject_garbage():
    try:
        analyze_text("hello world\nnot a trace\n", filename="x.txt")
    except ValueError:
        return
    raise AssertionError("expected ValueError")


def test_extensionless_and_xlsx():
    import tempfile

    data = FIX.read_bytes()
    with tempfile.NamedTemporaryFile(delete=False, suffix="") as tmp:
        tmp.write(data)
        path = tmp.name
    try:
        result = analyze_path(path, top_n=3, filename="cpu_trace_all")
        assert result["ok"]
        assert result["file"] == "cpu_trace_all"
    finally:
        Path(path).unlink(missing_ok=True)
    try:
        analyze_path(str(FIX), filename="cputraceall.xlsx")
    except ValueError as exc:
        assert "Excel" in str(exc)
        return
    raise AssertionError("expected Excel reject")


def main():
    test_ftrace_fixture()
    test_perf_script()
    test_chrome_json()
    test_nested_and_unclosed_irq()
    test_gzip_roundtrip()
    test_reject_garbage()
    test_extensionless_and_xlsx()
    print("host-analysis analyzer ok")


if __name__ == "__main__":
    main()

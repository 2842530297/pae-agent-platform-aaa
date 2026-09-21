#!/usr/bin/env python3
"""Frontend public routes: Gradio 壳 + 静态挂载不得返回 FastAPI {"detail":"Not Found"}."""
from __future__ import annotations

import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from fastapi.testclient import TestClient

from frontend.app import app


def _ok(resp, path: str, *needles: str) -> None:
    body = resp.text or ""
    assert resp.status_code == 200, f"{path} -> {resp.status_code} {body[:240]}"
    assert body.strip() != '{"detail":"Not Found"}', f"{path} 返回 FastAPI 404 JSON"
    for n in needles:
        assert n in body, f"{path} 缺少 {n!r}"


def main() -> None:
    with TestClient(app) as client:
        _ok(client.get("/health"), "/health", '"ok":true', "pae-frontend")

        home = client.get("/")
        # Gradio 把壳 HTML JSON 转义进页面，href 实际是 href=\"#…\"
        _ok(home, "/", "pae-shell", "nav-workload-analysis", "#workload-analysis", "nav-vllm-scheduler", "#vllm-scheduler")
        assert "nav-profiling-ai" not in home.text

        _ok(
            client.get("/shell/shell.js"),
            "/shell/shell.js",
            "'workload-analysis'",
            "/workload-analysis/",
            "frame-workload",
            "frame-kv",
            "frame-scheduler",
            "/kv-calculator/",
            "/vllm-scheduler/",
            "pae-query",
            "/api/v1/stats/pageview",
            "pingPage",
            "homeVisitStats",
            "btnFeedback",
            "/api/v1/feedback",
            "feedbackUI",
        )
        _ok(client.get("/shell/shell.css"), "/shell/shell.css", "#nav-workload-analysis", "home-visit-stats")
        _ok(client.get("/query/core.js"), "/query/core.js", "register", "function")
        _ok(client.get("/query/host.js"), "/query/host.js", "mountProfiling", "pae-query", "scheduler_host", "servicelog_map", "notifyScheduler", "applyGroup")
        _ok(client.get("/query/group.js"), "/query/group.js", "pa:group:list", "pa:g:", "原工作台")
        _ok(client.get("/query/group_host.js"), "/query/group_host.js", "groupBar", "添加数据源", "btnGroupNew", "groupModal")
        _ok(client.get("/query/scheduler_host.js"), "/query/scheduler_host.js", "loadGroup", "parseAisbenchHtml", "source: 'scheduler'", "register('servicelog'")
        _ok(client.get("/query/servicelog_map.js"), "/query/servicelog_map.js", "mapFoundToParams", "contextFromSnapshot")
        _ok(client.get("/query/pipeline.js"), "/query/pipeline.js", "targetsFromScan", "本地目录")
        assert "/query/core.js" in home.text
        assert "/query/host.js" in home.text
        assert "/query/group.js" in home.text
        assert "挂载目录" in home.text
        assert "groupBar" in home.text
        assert "新建数据组" in home.text
        assert "home-group-add" in home.text
        assert "groupCards" in home.text
        assert "groupModal" in home.text
        assert "home-groups-cards" in home.text
        assert "mountPanel" in home.text or "home-import" in home.text
        assert "homeMounts" in home.text
        assert "homeMountSched" in home.text
        assert "dropSchedLog" in home.text
        assert "PD混部" in home.text
        assert "PD分离" in home.text
        assert "dropSchedLogP" in home.text
        assert "dropSchedLogD" in home.text
        assert "dropSchedPlot" in home.text
        assert "dropSchedStats" in home.text
        assert "调度数据" in home.text
        assert "homeVisitStats" in home.text
        assert "home-visit-stats" in home.text
        assert "btnFeedback" in home.text
        assert "意见反馈" in home.text
        assert "feedbackModal" in home.text
        assert "agentRiskModal" in home.text
        assert "知晓风险" in home.text
        assert "agentRiskBlock" in home.text

        stats = client.get("/api/v1/stats/summary")
        assert stats.status_code != 404, stats.text

        from frontend.chat_proxy import router as chat_router
        methods = {}
        for r in chat_router.routes:
            p = getattr(r, "path", None)
            methods.setdefault(p, set()).update(getattr(r, "methods", None) or [])
        assert "GET" in methods.get("/api/v1/stats", set())
        assert "GET" in methods.get("/api/v1/stats/summary", set())
        assert "POST" in methods.get("/api/v1/stats/pageview", set())
        assert "GET" in methods.get("/api/v1/feedback", set())
        assert "POST" in methods.get("/api/v1/feedback", set())
        assert "GET" in methods.get("/api/v1/feedback/summary", set())
        assert client.get("/api/v1/feedback/summary").status_code != 404
        assert client.get("/api/v1/feedback").status_code != 404

        _ok(
            client.get("/workload-analysis/"),
            "/workload-analysis/",
            "pae-embed",
            "AI负载分析",
            "当前数据组未挂载",
            "../query/profiling.js",
        )
        _ok(
            client.get("/workload-analysis/?embed=1&theme=light"),
            "/workload-analysis/?embed=1",
            "pae-embed",
        )
        _ok(client.get("/query/profiling.js"), "/query/profiling.js", "get_hot_ops")
        _ok(client.get("/query/kv_calculator.js"), "/query/kv_calculator.js", "get_context", "estimate", "servicelog")
        _ok(client.get("/query/vllm_scheduler.js"), "/query/vllm_scheduler.js", "get_context", "simulate", "当前数据组未挂载请求分布图")

        _ok(
            client.get("/kv-calculator/"),
            "/kv-calculator/",
            "KV Cache",
            "../query/kv_calculator.js",
        )
        _ok(
            client.get("/kv-calculator/?embed=1&theme=light"),
            "/kv-calculator/?embed=1",
            "KV Cache",
        )
        _ok(
            client.get("/vllm-scheduler/"),
            "/vllm-scheduler/",
            "pae-embed",
            "请求调度",
            "../query/vllm_scheduler.js",
        )
        embed_sched = client.get("/vllm-scheduler/?embed=1&theme=light")
        _ok(
            embed_sched,
            "/vllm-scheduler/?embed=1",
            "pae-embed",
            "当前数据组未挂载 aisbench 请求分布图",
        )
        assert "dropCond" not in embed_sched.text
        assert "导入工况库" not in embed_sched.text
        assert "fileCond" not in embed_sched.text
        standalone = client.get("/vllm-scheduler/")
        assert "dropLog" in standalone.text
        assert "dropPlot" in standalone.text
        assert "dropStats" in standalone.text
        assert "simPrecision" in standalone.text
        assert "PD混部" in standalone.text
        assert "PD分离" in standalone.text
        assert "p_p_dp" in standalone.text
        assert "p_d_tp" in standalone.text
        assert "服务化参数 what-if" not in standalone.text
        assert "dropCond" not in standalone.text
        assert "导入工况库" not in standalone.text

        _ok(client.get("/agent/md.js"), "/agent/md.js")
        _ok(
            client.get("/agent/dist/agent.bundle.js"),
            "/agent/dist/agent.bundle.js",
            "frame-workload",
            "workload-analysis",
            "kv-calculator",
            "get_servicelog_context",
            "vllm-scheduler",
            "profiling",
            "devicePhases",
            "请先新建并选择数据组",
            "意见收集是运维数据",
        )

        cat = client.get("/skills/catalog.json")
        _ok(cat, "/skills/catalog.json", "profiling-query", "kv-calculator", "vllm-scheduler", "#workload-analysis")
        _ok(client.get("/skills/profiling-query/SKILL.md"), "/skills/profiling-query/SKILL.md", "get_hot_ops")
        _ok(client.get("/skills/kv-calculator/SKILL.md"), "/skills/kv-calculator/SKILL.md", "estimate_memory", "get_servicelog_context")
        _ok(client.get("/skills/vllm-scheduler/SKILL.md"), "/skills/vllm-scheduler/SKILL.md", "simulate_scheduler", "pd_mixed.md", "pd_disagg.md")
        _ok(client.get("/skills/vllm-scheduler/references/pd_mixed.md"), "/skills/vllm-scheduler/references/pd_mixed.md", "max-num-seqs", "leftover")
        _ok(client.get("/skills/vllm-scheduler/references/pd_disagg.md"), "/skills/vllm-scheduler/references/pd_disagg.md", "kv_producer", "kv_consumer")

        old = client.get("/profiling-ai/?embed=1&theme=light", follow_redirects=False)
        assert old.status_code == 307, f"/profiling-ai/ -> {old.status_code} {old.text[:200]}"
        loc = old.headers.get("location") or ""
        assert loc.startswith("/workload-analysis/"), loc
        assert "embed=1" in loc

        old_kv = client.get("/kv-app/?embed=1", follow_redirects=False)
        assert old_kv.status_code == 307, f"/kv-app/ -> {old_kv.status_code}"
        assert (old_kv.headers.get("location") or "").startswith("/kv-calculator/")

        print("verify frontend ok")


if __name__ == "__main__":
    main()

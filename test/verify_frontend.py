#!/usr/bin/env python3
"""Frontend public routes: Gradio 壳 + 静态挂载不得返回 FastAPI {"detail":"Not Found"}."""
from __future__ import annotations

import os
import sys
import tempfile
from pathlib import Path

os.environ.setdefault("PAE_DATA_DIR", tempfile.mkdtemp(prefix="pae-data-"))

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
        _ok(home, "/", "pae-shell", "nav-workload-analysis", "#workload-analysis", "nav-vllm-scheduler", "#vllm-scheduler", "nav-host-analysis", "#host-analysis", "nav-community-daily", "#community-daily", "社区日报", "nav-guide", "#guide", "使用说明")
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
            "frame-host",
            "/host-analysis/",
            "frame-guide",
            "/guide/",
            "frame-daily",
            "/community-daily/",
            "'community-daily': { title: '社区日报' }",
            "guide: { title: '使用说明和案例' }",
            ".home-guide-link a",
            "pae-query",
            "/api/v1/stats/pageview",
            "pingPage",
            "homeVisitStats",
            "btnFeedback",
            "/api/v1/feedback",
            "feedbackUI",
            "#pae-nav .nav-btn, .home-grid .home-card",
        )
        _ok(client.get("/shell/shell.css"), "/shell/shell.css", "#nav-workload-analysis", "#nav-host-analysis", "home-visit-stats")
        _ok(client.get("/query/core.js"), "/query/core.js", "register", "function")
        _ok(client.get("/query/host.js"), "/query/host.js", "mountProfiling", "pae-query", "scheduler_host", "servicelog_map", "notifyScheduler", "applyGroup")
        _ok(client.get("/query/group.js"), "/query/group.js", "pa:group:list", "pa:g:", "原工作台")
        _ok(client.get("/query/group_host.js"), "/query/group_host.js", "groupBar", "添加数据源", "btnGroupNew", "groupModal", "Host CPU 文件", "forgetGroup", "ht.clear", "__paeGroupHostApi", "attachApi", "ht.mount", "mountProfiling", "精确选择单个文件", "建议采集时长大于 1 秒", "超过 1GB")
        _ok(client.get("/query/host_host.js"), "/query/host_host.js", "pae-host-trace", "analyzeFile", "本地解析", "showOpenFilePicker", "mount:", "pickHostFile", "fileHostTrace", "paeHostCache", "hostEmbedSrc", "kvDel", "persistLock", "pae-query", "listMounted", "selectGroup", "notifyChips", "ensureStoreP")
        _ok(client.get("/query/scheduler_host.js"), "/query/scheduler_host.js", "loadGroup", "parseAisbenchHtml", "source: 'scheduler'", "register('servicelog'")
        _ok(client.get("/query/servicelog_map.js"), "/query/servicelog_map.js", "mapFoundToParams", "contextFromSnapshot")
        _ok(client.get("/query/pipeline.js"), "/query/pipeline.js", "targetsFromScan", "本地目录")
        assert "query/core.js" in home.text
        assert "query/host.js" in home.text
        assert "query/group.js" in home.text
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
        assert "Host分析" in home.text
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

        _ok(
            client.get("/guide/"),
            "/guide/",
            "使用说明和案例",
            "建数据组",
            "guide-toc",
            "使用场景",
            "一次推理慢在哪一层",
            "这套卡还能放多少 KV",
            "开一个特性之前先看社区怎么写",
            "ASCEND_PROFILER_OUTPUT",
            "知晓风险并继续",
            "guide.css",
            "img/profiling-1.png",
        )
        _ok(
            client.get("/guide/?embed=1&theme=light"),
            "/guide/?embed=1",
            "pae-embed",
            "使用说明",
        )
        guide_css = client.get("/guide/guide.css")
        _ok(guide_css, "/guide/guide.css", ".flow", ".step.is-missing")

        _ok(
            client.get("/community-daily/"),
            "/community-daily/",
            "社区日报",
            "styles.css",
            "features.js",
            "app.js",
            "/api/v1/community-daily/snapshot",
            "vLLM-Ascend 社区洞察看板",
        )
        _ok(
            client.get("/community-daily/?embed=1&theme=light"),
            "/community-daily/?embed=1",
            "pae-embed",
            "社区日报",
        )

        _ok(
            client.get("/host-analysis/"),
            "/host-analysis/",
            "pae-embed",
            "Host 线程",
            "../query/host_analysis.js",
            "不上传到服务器",
            "js/analyzer.js",
            "pctNote",
            "vllm-ascend 线程",
            "hostChips",
            "concludeBox",
            "分析结论",
            "重新分析",
            "../agent/md.js",
            "运行满 10 ms",
        )
        embed_host = client.get("/host-analysis/?embed=1&theme=light")
        _ok(
            embed_host,
            "/host-analysis/?embed=1",
            "pae-embed",
            "当前数据组未挂载 Host CPU 数据",
            "hero-embed",
            "heroProg",
            "js/analyzer.js",
            "不上传到服务器",
        )
        standalone_host = client.get("/host-analysis/")
        _ok(
            standalone_host,
            "/host-analysis/",
            "选择文件",
            "fileDrop",
            "xlsx",
        )
        _ok(
            client.get("/host-analysis/js/app.js"),
            "/host-analysis/js/app.js",
            "analyzeFile",
            "本地解析",
            "getState",
            "pae-host-trace",
            "applyParsed",
            "loadCache",
            "if (dismissed) return false",
            "waitPaint",
            "heroProg",
            "paeHostCache",
            "function fmtField",
            "requestConclude",
            "if (!state.concludeText && !state.concludeBusy) requestConclude(false)",
            "scanBottlenecks",
            "extractSseText",
            "stream: true",
            "paeHostConclude",
            "readableConclude",
            "运行时长",
            "irqBy",
            "主要抢占线程",
            "MIN_RUN_US",
            "paintConclude",
            "线程名称",
            "isKeyConcludeComm",
            "dev[0-7]_sq_task",
            "dev0_sq_task",
            "优化建议",
            "绑核",
            "irqaffinity",
            "profiling-openai/chat/completions",
            "onlyVllm",
            "btnVllmHelp",
            "VLLM_HELP",
            "ZeroMQ",
            "提交队列",
            "hostChips",
            "renderHostChips",
            "listMounted",
            "隐藏常见内核线程",
            "显示全部",
            "isVllmComm",
            "vllmFocusOn",
            "存在性能问题",
            "VLLM_SUB_RE",
            "zmqbg",
            "hccn",
            "npu",
            "WatchdogMonitor",
            "python3",
            "release_thread",
            "CaffeTaskThread",
            "RT_RECYCLE",
            "adx_data_dump",
            "TraceClientRecv",
            "REPORT_RAS",
        )
        _ok(client.get("/query/host_analysis.js"), "/query/host_analysis.js", "get_context", "hostcpu")

        sample = Path(__file__).resolve().parent / "host-analysis" / "fixtures" / "sample.ftrace"
        parsed = client.post(
            "/api/v1/host-analysis/parse",
            files={"file": ("sample.ftrace", sample.read_bytes(), "text/plain")},
            data={"top_n": "10"},
        )
        assert parsed.status_code == 200, parsed.text[:400]
        body = parsed.json()
        assert body.get("ok") is True
        assert body.get("format") == "ftrace"
        assert body.get("cacheId")
        assert "threads" not in body
        cached = client.get("/api/v1/host-analysis/result/" + body["cacheId"])
        assert cached.status_code == 200, cached.text[:400]
        latest = client.get("/api/v1/host-analysis/latest")
        assert latest.status_code == 200, latest.text[:400]
        assert latest.json().get("cacheId") == body["cacheId"]
        assert "threads" not in latest.json()
        cached_body = cached.json()
        assert cached_body["threads"][0]["comm"] == "python"
        table = client.get("/api/v1/host-analysis/result/" + body["cacheId"] + "/table")
        assert table.status_code == 200, table.text[:200]
        assert b"comm" in table.content
        xlsx_bytes = client.get("/api/v1/host-analysis/result/" + body["cacheId"] + "/table?fmt=xlsx")
        assert xlsx_bytes.status_code == 200, xlsx_bytes.text[:200]
        xlsx = client.post(
            "/api/v1/host-analysis/parse",
            files={"file": ("host.xlsx", xlsx_bytes.content, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")},
            data={"top_n": "10"},
        )
        assert xlsx.status_code == 200, xlsx.text[:400]
        assert xlsx.json().get("cacheId")
        xgot = client.get("/api/v1/host-analysis/result/" + xlsx.json()["cacheId"])
        assert xgot.json()["threads"][0]["comm"] == "python"
        gone = client.delete("/api/v1/host-analysis/result/" + body["cacheId"])
        assert gone.status_code == 200, gone.text[:200]
        miss = client.get("/api/v1/host-analysis/result/" + body["cacheId"])
        assert miss.status_code == 404, miss.text[:200]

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
        _ok(
            client.get("/agent/src/main.js"),
            "/agent/src/main.js",
            "get_host_context",
            "host-analysis",
            "paeEnsureHost",
            "search_community_prs",
            "overview.model",
        )

        cat = client.get("/skills/catalog.json")
        _ok(cat, "/skills/catalog.json", "profiling-query", "kv-calculator", "vllm-scheduler", "host-analysis", "community-daily", "search_community_prs", "#workload-analysis")
        _ok(client.get("/skills/profiling-query/SKILL.md"), "/skills/profiling-query/SKILL.md", "get_hot_ops")
        _ok(client.get("/skills/kv-calculator/SKILL.md"), "/skills/kv-calculator/SKILL.md", "estimate_memory", "get_servicelog_context")
        _ok(client.get("/skills/vllm-scheduler/SKILL.md"), "/skills/vllm-scheduler/SKILL.md", "simulate_scheduler", "pd_mixed.md", "pd_disagg.md")
        _ok(client.get("/skills/host-analysis/SKILL.md"), "/skills/host-analysis/SKILL.md", "get_host_context")
        _ok(client.get("/skills/community-daily/SKILL.md"), "/skills/community-daily/SKILL.md", "search_community_prs", "overview.model")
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

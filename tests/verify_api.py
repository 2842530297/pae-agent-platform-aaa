#!/usr/bin/env python3
import os
import tempfile
from pathlib import Path

_tmp = Path(tempfile.mkdtemp(prefix="pae-verify-"))
os.environ["DATABASE_PATH"] = str(_tmp / "pae.db")
os.environ["OUTPUT_DIR"] = str(_tmp / "outputs")
os.environ["UPLOAD_DIR"] = str(_tmp / "uploads")

from fastapi.testclient import TestClient

from backend.main import app

A = "/root/pae-agent-platform/tests/fixtures/mini_cluster_a"
B = "/root/pae-agent-platform/tests/fixtures/mini_cluster_b"
S1 = {"X-PAE-Session": "a" * 32}
S2 = {"X-PAE-Session": "b" * 32}


def main():
    with TestClient(app) as client:
        _run(client)


def _run(client: TestClient):
    h = client.get("/api/v1/health")
    assert h.status_code == 200 and h.json()["ok"], h.text

    assert client.get("/api/v1/jobs").status_code == 401
    assert client.post("/api/v1/agents/cluster-analysis/detect", json={"mode": "single", "inputs": {"data_path": A}}).status_code == 401

    agents = client.get("/api/v1/agents").json()["items"]
    ids = {a["id"]: a["status"] for a in agents}
    assert ids["cluster-analysis"] == "ready"
    assert "profiling-ai" not in ids
    assert ids["compare-analyzer"] == "ready"
    assert ids["ascend-dump-analyzer"] == "ready"
    assert ids["ibmc_analyzer"] == "ready"
    assert ids["kv-cache"] == "ready"
    assert "card" not in ids
    assert "path-b" not in ids
    assert ids["fast-slow-rank"] == "coming_soon"

    assert client.get("/api/v1/profiling-openai/status").status_code == 401
    st = client.get("/api/v1/profiling-openai/status", headers=S1)
    assert st.status_code == 200 and st.json()["configured"] is False, st.text
    no_cfg = client.post("/api/v1/profiling-openai/chat/completions", headers=S1, json={"messages": [{"role": "user", "content": "hi"}]})
    assert no_cfg.status_code == 503, no_cfg.text

    missing = client.post(
        "/api/v1/agents/cluster-analysis/detect",
        headers=S1,
        json={"mode": "single", "inputs": {"data_path": "/tmp/not-a-cluster"}},
    )
    assert missing.status_code == 400
    assert "不存在" in missing.json()["detail"]

    detect = client.post(
        "/api/v1/agents/cluster-analysis/detect",
        headers=S1,
        json={"mode": "single", "inputs": {"data_path": A}},
    )
    assert detect.status_code == 200, detect.text
    assert detect.json()["ok"] is True
    assert detect.json()["format"] == "db"

    run1 = client.post(
        "/api/v1/agents/cluster-analysis/run",
        headers=S1,
        json={"mode": "single", "inputs": {"data_path": A}},
    )
    assert run1.status_code == 200, run1.text
    body1 = run1.json()
    assert body1["status"] == "success"
    assert body1["summary"]["rank_count"] == 4
    assert body1["summary"]["step_count"] == 3
    job_id = body1["job_id"]
    html_art = next(a for a in body1["artifacts"] if a["kind"] == "html")
    html_name = html_art["filename"]
    html_url = html_art["url"]
    assert "?k=" in html_url

    run2 = client.post(
        "/api/v1/agents/cluster-analysis/run",
        headers=S1,
        json={"mode": "single", "inputs": {"data_path": A}},
    )
    assert run2.status_code == 200, run2.text
    assert run2.json()["cache_hit"] is False

    compare = client.post(
        "/api/v1/agents/cluster-analysis/run",
        headers=S1,
        json={"mode": "compare", "inputs": {"path_a": A, "path_b": B}},
    )
    assert compare.status_code == 200, compare.text
    assert compare.json()["summary"]["stage_delta_pct"] > 0

    jobs = client.get("/api/v1/jobs?limit=10", headers=S1).json()["items"]
    assert any(j["id"] == job_id for j in jobs)
    assert all("file_token" not in j for j in jobs)

    other = client.get("/api/v1/jobs?limit=10", headers=S2).json()["items"]
    assert not any(j["id"] == job_id for j in other)

    hidden = client.get(f"/api/v1/jobs/{job_id}", headers=S2)
    assert hidden.status_code == 404

    assert client.get(f"/api/v1/files/{job_id}/{html_name}").status_code == 404
    assert client.get(f"/api/v1/files/{job_id}/{html_name}?k=wrong-token-value-xxxxx").status_code == 404

    f = client.get(html_url)
    assert f.status_code == 200, f.text
    assert "集群性能分析报告" in f.text
    assert "inline" in f.headers.get("content-disposition", "").lower()
    dl = client.get(f"/api/v1/files/{job_id}/{html_name}", params={"k": html_url.split("k=")[-1], "download": "1"})
    assert dl.status_code == 200
    assert "attachment" in dl.headers.get("content-disposition", "").lower()
    assert dl.content == f.content

    via_alias = client.post(
        "/api/v1/agents/cluster/detect",
        headers=S1,
        json={"mode": "single", "inputs": {"data_path": A}},
    )
    assert via_alias.status_code == 200
    assert via_alias.json()["ok"] is True

    empty = _tmp / "empty-pack"
    empty.mkdir()
    tmp = client.post(
        "/api/v1/agents/cluster-analysis/detect",
        headers=S1,
        json={"mode": "single", "inputs": {"data_path": str(empty)}},
    )
    assert tmp.status_code == 200
    assert tmp.json()["ok"] is False
    assert "cluster_analysis.db" in " ".join(tmp.json().get("missing_files") or [])

    wiped = client.delete("/api/v1/session", headers=S1)
    assert wiped.status_code == 200, wiped.text
    assert client.get("/api/v1/jobs?limit=10", headers=S1).json()["items"] == []
    assert client.get(html_url).status_code == 404

    print("verify ok")
    print("cache disabled", body1["cache_hit"], "second", run2.json()["cache_hit"])
    print("compare stage_delta_pct", compare.json()["summary"]["stage_delta_pct"])
    print("job", job_id, html_name)


if __name__ == "__main__":
    main()

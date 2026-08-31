#!/usr/bin/env python3
"""Complete single-card profiling tests (detect / run / upload zip / inline HTML / in-page preview).

The user zip on Windows:

    C:\\Users\\24591\\Downloads\\profiling\\dp0_pp0_tp0_dcp0_ep0_rank0_2975203_20260610033559857_ascend_pt.zip

is not available on this Linux host. Tests use a miniature TEXT fixture with the same
rank-directory name (ASCEND_PROFILER_OUTPUT/kernel_details.csv + step_trace_time.csv +
profiler_info_0.json + PROF_*/mindstudio_profiler_output). That is the format
single_card_extractor.detect_format() accepts as "text".
"""
from __future__ import annotations

import os
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from tests.make_fixture import RANK0_DIR, RANK1_DIR, write_card, zip_dir  # noqa: E402

_tmp = Path(tempfile.mkdtemp(prefix="pae-card-"))
os.environ["DATABASE_PATH"] = str(_tmp / "pae.db")
os.environ["OUTPUT_DIR"] = str(_tmp / "outputs")
os.environ["UPLOAD_DIR"] = str(_tmp / "uploads")
os.environ["API_BASE_URL"] = "http://testserver"
os.environ["PUBLIC_API_URL"] = "http://testserver"

from fastapi.testclient import TestClient  # noqa: E402

from backend.main import app  # noqa: E402
from backend.services.io_utils import extract_archive  # noqa: E402

S1 = {"X-PAE-Session": "c" * 32}
S2 = {"X-PAE-Session": "d" * 32}


def _ensure_scripts_path():
    scripts = ROOT / "skills" / "cluster-analysis" / "scripts"
    if str(scripts) not in sys.path:
        sys.path.insert(0, str(scripts))


def setup_fixtures() -> tuple[Path, Path, Path, Path]:
    rank0 = write_card(RANK0_DIR, rank_id=0, stage_extra=0)
    rank1 = write_card(RANK1_DIR, rank_id=1, stage_extra=4000)
    zip0 = zip_dir(rank0)
    zip1 = zip_dir(rank1)
    return rank0, rank1, zip0, zip1


def test_extractor_text_format(rank0: Path):
    _ensure_scripts_path()
    import single_card_extractor as extractor

    fmt = extractor.detect_format(str(rank0))
    assert fmt["format"] == "text", fmt
    data = extractor.extract_all(str(rank0))
    assert data["format"] == "text"
    assert data["profiler_info"]["rank_id"] == 0
    assert len(data["step_summary"]) == 3
    assert data["kernel_total_count"] == 3
    assert data["operator_total_count"] == 2
    assert data["api_top20"]
    assert any(k["name"] == "MatMul" for k in data["kernel_top20"])


def test_zip_roundtrip(rank0: Path, zip0: Path):
    dest = _tmp / "unpacked-zip"
    dest.mkdir(parents=True, exist_ok=True)
    unpacked = extract_archive(zip0, dest)
    assert unpacked.name == RANK0_DIR
    assert (unpacked / "ASCEND_PROFILER_OUTPUT" / "kernel_details.csv").is_file()


def _html_art(body: dict) -> dict:
    return next(a for a in body["artifacts"] if a["kind"] == "html" or str(a.get("filename", "")).endswith(".html"))


def test_api_card_detect_run_preview(client: TestClient, rank0: Path, rank1: Path, zip0: Path):
    missing = client.post(
        "/api/v1/agents/cluster-analysis/detect",
        headers=S1,
        json={"mode": "single", "inputs": {"data_path": "/tmp/not-a-card"}},
    )
    assert missing.status_code == 400

    cluster_dir = ROOT / "tests" / "fixtures" / "mini_cluster_a"
    if cluster_dir.is_dir():
        cluster_hit = client.post(
            "/api/v1/agents/cluster-analysis/detect",
            headers=S1,
            json={"mode": "single", "inputs": {"data_path": str(cluster_dir)}},
        )
        assert cluster_hit.status_code == 200
        assert cluster_hit.json()["ok"] is True

    detect = client.post(
        "/api/v1/agents/cluster-analysis/detect",
        headers=S1,
        json={"mode": "single", "inputs": {"data_path": str(rank0)}},
    )
    assert detect.status_code == 200, detect.text
    body = detect.json()
    assert body["ok"] is True
    assert body["format"] == "text"

    run1 = client.post(
        "/api/v1/agents/cluster-analysis/run",
        headers=S1,
        json={"mode": "single", "inputs": {"data_path": str(rank0)}},
    )
    assert run1.status_code == 200, run1.text
    result = run1.json()
    assert result["status"] == "success"
    assert result["summary"]["rank_id"] == 0
    assert result["summary"]["step_count"] == 3
    assert result["summary"]["kernel_total"] == 3
    job_id = result["job_id"]
    html_art = _html_art(result)
    html_name = html_art["filename"]
    html_url = html_art["url"]
    assert html_name == "card_report.html"
    assert "?k=" in html_url

    assert client.get(f"/api/v1/files/{job_id}/{html_name}").status_code == 404
    assert client.get(f"/api/v1/files/{job_id}/{html_name}?k=wrong-token-value-xxxxx").status_code == 404
    hidden = client.get(f"/api/v1/jobs/{job_id}", headers=S2)
    assert hidden.status_code == 404

    page = client.get(html_url)
    assert page.status_code == 200, page.text
    ctype = page.headers.get("content-type", "")
    disp = page.headers.get("content-disposition", "")
    assert "text/html" in ctype
    assert "inline" in disp.lower()
    assert "attachment" not in disp.lower()
    assert "单卡性能分析报告" in page.text
    assert "Rank 0" in page.text
    assert "MatMul" in page.text

    dl = client.get(f"/api/v1/files/{job_id}/{html_name}", params={"k": html_url.split("k=")[-1], "download": "1"})
    assert dl.status_code == 200, dl.text
    assert "attachment" in dl.headers.get("content-disposition", "").lower()
    assert dl.content == page.content

    from frontend.pages.helpers import report_iframe

    preview = report_iframe(job_id, result.get("artifacts") or [])
    assert "srcdoc=" not in preview
    assert "/pae-files/" in preview
    assert "download=1" in preview
    assert "localhost:8000" not in preview
    assert "pae-report-preview" in preview
    assert "展开更多预览高度" in preview

    compare = client.post(
        "/api/v1/agents/cluster-analysis/run",
        headers=S1,
        json={"mode": "compare", "inputs": {"path_a": str(rank0), "path_b": str(rank1)}},
    )
    assert compare.status_code == 200, compare.text
    cmp_body = compare.json()
    assert cmp_body["status"] == "success"
    cmp_html = client.get(_html_art(cmp_body)["url"])
    assert cmp_html.status_code == 200
    assert "双卡" in cmp_html.text
    assert "inline" in cmp_html.headers.get("content-disposition", "").lower()

    uploaded = client.post(
        "/api/v1/uploads",
        headers=S1,
        files={"file": (zip0.name, zip0.read_bytes(), "application/zip")},
    )
    assert uploaded.status_code == 200, uploaded.text
    up = uploaded.json()
    assert RANK0_DIR in up["path"]
    detect_up = client.post(
        "/api/v1/agents/cluster-analysis/detect",
        headers=S1,
        json={"mode": "single", "inputs": {"data_path": up["path"]}},
    )
    assert detect_up.status_code == 200, detect_up.text
    assert detect_up.json()["ok"] is True
    run_up = client.post(
        "/api/v1/agents/cluster-analysis/run",
        headers=S1,
        json={"mode": "single", "inputs": {"data_path": up["path"]}},
    )
    assert run_up.status_code == 200, run_up.text
    assert run_up.json()["status"] == "success"
    assert "单卡性能分析报告" in client.get(_html_art(run_up.json())["url"]).text
    # source zip is deleted after run
    assert not Path(up["path"]).exists()

    other_jobs = client.get("/api/v1/jobs?limit=20", headers=S2).json()["items"]
    assert not any(j["id"] == job_id for j in other_jobs)

    wiped = client.delete("/api/v1/session", headers=S1)
    assert wiped.status_code == 200, wiped.text
    assert client.get(html_url).status_code == 404


def main():
    from tests.make_fixture import write_cluster

    write_cluster("mini_cluster_a", 1000)
    rank0, rank1, zip0, zip1 = setup_fixtures()
    test_extractor_text_format(rank0)
    test_zip_roundtrip(rank0, zip0)
    with TestClient(app) as client:
        test_api_card_detect_run_preview(client, rank0, rank1, zip0)
    print("card report tests ok")
    print("rank0", rank0)
    print("zip0", zip0)
    print("zip1", zip1)


if __name__ == "__main__":
    main()

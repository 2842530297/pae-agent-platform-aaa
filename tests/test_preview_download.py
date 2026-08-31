#!/usr/bin/env python3
"""Preview must not break HTML download.

User flow that previously failed:
  1. Generate a single-card report
  2. Open the in-page preview (iframe, may take a moment to paint)
  3. Click 「下载 card_report.html」 — must still return the file as an attachment

Root cause covered here:
  - Preview used to embed the whole HTML (srcdoc) via Gradio, while download
    pointed at PUBLIC_API_URL (localhost:8000) which the browser cannot reach.
  - HTML was always Content-Disposition: inline, so even a reachable URL would
    open as a page instead of downloading.
  - After preview GET, the file token / artifact must still work for download GET.

The Windows zip
  C:\\Users\\24591\\Downloads\\profiling\\dp0_pp0_tp0_dcp0_ep0_rank0_2975203_20260610033559857_ascend_pt.zip
is not on this host; tests use the same-named TEXT fixture zip.
"""
from __future__ import annotations

import os
import sys
import tempfile
from pathlib import Path
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

_tmp = Path(tempfile.mkdtemp(prefix="pae-preview-dl-"))
os.environ["DATABASE_PATH"] = str(_tmp / "pae.db")
os.environ["OUTPUT_DIR"] = str(_tmp / "outputs")
os.environ["UPLOAD_DIR"] = str(_tmp / "uploads")
os.environ["API_BASE_URL"] = "http://testserver"
os.environ["PUBLIC_API_URL"] = "http://localhost:8000"

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from backend.main import app as backend_app  # noqa: E402
from frontend.file_proxy import local_file_url  # noqa: E402
from frontend.pages.helpers import report_iframe  # noqa: E402
from tests.make_fixture import RANK0_DIR, RANK1_DIR, write_card, write_cluster, zip_dir  # noqa: E402
import frontend.file_proxy as file_proxy  # noqa: E402

S1 = {"X-PAE-Session": "e" * 32}
S2 = {"X-PAE-Session": "f" * 32}


def _token(url: str) -> str:
    return (parse_qs(urlparse(url).query).get("k") or [""])[0]


def _html_art(body: dict) -> dict:
    return next(a for a in body["artifacts"] if a.get("kind") == "html" or str(a.get("filename", "")).endswith(".html"))


def _assert_preview_then_download(client: TestClient, html_url: str, title: str, filename: str):
    """Iframe-style GET (inline) must not consume the file; download GET must follow."""
    preview = client.get(html_url)
    assert preview.status_code == 200, preview.text
    assert "text/html" in preview.headers.get("content-type", "")
    assert "inline" in preview.headers.get("content-disposition", "").lower()
    assert "attachment" not in preview.headers.get("content-disposition", "").lower()
    assert title in preview.text
    body_after_preview = preview.content

    parsed = urlparse(html_url)
    download = client.get(parsed.path, params={"k": _token(html_url), "download": "1"})
    assert download.status_code == 200, download.text
    disp = download.headers.get("content-disposition", "").lower()
    assert "attachment" in disp, disp
    assert filename.lower() in disp
    assert title in download.text
    assert download.content == body_after_preview

    preview2 = client.get(html_url)
    assert preview2.status_code == 200
    assert preview2.content == body_after_preview
    download2 = client.get(parsed.path, params={"k": _token(html_url), "download": "1"})
    assert download2.status_code == 200
    assert "attachment" in download2.headers.get("content-disposition", "").lower()
    assert download2.content == body_after_preview


def test_local_file_url_ignores_localhost_public_api():
    rel = "/api/v1/files/abc123def456/card_report.html?k=token-value"
    preview = local_file_url(rel)
    download = local_file_url(rel, download=True)
    abs_local = local_file_url("http://localhost:8000" + rel)
    assert preview == "/pae-files/abc123def456/card_report.html?k=token-value"
    assert download == "/pae-files/abc123def456/card_report.html?k=token-value&download=1"
    assert abs_local == preview
    assert "localhost" not in preview
    assert "8000" not in preview


def test_report_iframe_uses_proxy_not_srcdoc():
    artifacts = [
        {
            "kind": "html",
            "filename": "card_report.html",
            "url": "/api/v1/files/abc123def456/card_report.html?k=tok",
        },
        {
            "kind": "xlsx",
            "filename": "card_compare.xlsx",
            "url": "/api/v1/files/abc123def456/card_compare.xlsx?k=tok",
        },
    ]
    html = report_iframe("abc123def456", artifacts)
    assert 'src="/pae-files/abc123def456/card_report.html?k=tok"' in html
    assert "srcdoc=" not in html
    assert "localhost" not in html
    assert "download=1" in html
    assert "download='card_report.html'" in html
    assert "download='card_compare.xlsx'" in html
    assert "pae-report-wait" in html
    assert "报告加载中" in html


def test_end_to_end_preview_then_download():
    write_cluster("mini_cluster_a", 1000)
    rank0 = write_card(RANK0_DIR, rank_id=0, stage_extra=0)
    rank1 = write_card(RANK1_DIR, rank_id=1, stage_extra=4000)
    zip0 = zip_dir(rank0)

    with TestClient(backend_app) as backend:
        file_proxy.backend_get = lambda path, params: backend.get(path, params=params)
        proxy_app = FastAPI()
        proxy_app.include_router(file_proxy.router)
        try:
            _run_with_clients(backend, TestClient(proxy_app), rank0, rank1, zip0)
        finally:
            file_proxy.backend_get = None


def _run_with_clients(backend: TestClient, proxy: TestClient, rank0: Path, rank1: Path, zip0: Path):
    run = backend.post(
        "/api/v1/agents/cluster-analysis/run",
        headers=S1,
        json={"mode": "single", "inputs": {"data_path": str(rank0)}},
    )
    assert run.status_code == 200, run.text
    result = run.json()
    assert result["status"] == "success"
    html_art = _html_art(result)
    job_id = result["job_id"]
    html_url = html_art["url"]
    filename = html_art["filename"]
    token = _token(html_url)

    _assert_preview_then_download(backend, html_url, "单卡性能分析报告", filename)

    markup = report_iframe(job_id, result.get("artifacts") or [])
    assert "srcdoc=" not in markup
    assert f"/pae-files/{job_id}/{filename}?k={token}" in markup
    assert "localhost:8000" not in markup
    assert "download=1" in markup

    prev = proxy.get(f"/pae-files/{job_id}/{filename}", params={"k": token})
    assert prev.status_code == 200, prev.text
    assert "inline" in prev.headers.get("content-disposition", "").lower()
    assert "单卡性能分析报告" in prev.text

    dl = proxy.get(f"/pae-files/{job_id}/{filename}", params={"k": token, "download": "1"})
    assert dl.status_code == 200, dl.text
    assert "attachment" in dl.headers.get("content-disposition", "").lower()
    assert "单卡性能分析报告" in dl.text
    assert dl.content == prev.content

    dl2 = proxy.get(f"/pae-files/{job_id}/{filename}", params={"k": token, "download": "1"})
    assert dl2.status_code == 200
    assert dl2.content == prev.content

    assert proxy.get(f"/pae-files/{job_id}/{filename}").status_code == 404
    assert proxy.get(f"/pae-files/{job_id}/{filename}", params={"k": "wrong-token-value-xxxxx"}).status_code == 404
    assert proxy.get(f"/pae-files/{job_id}/{filename}", params={"k": token, "download": "1"}).status_code == 200

    uploaded = backend.post(
        "/api/v1/uploads",
        headers=S1,
        files={"file": (zip0.name, zip0.read_bytes(), "application/zip")},
    )
    assert uploaded.status_code == 200, uploaded.text
    path = uploaded.json()["path"]
    detect = backend.post(
        "/api/v1/agents/cluster-analysis/detect",
        headers=S1,
        json={"mode": "single", "inputs": {"data_path": path}},
    )
    assert detect.json()["ok"] is True
    run_up = backend.post(
        "/api/v1/agents/cluster-analysis/run",
        headers=S1,
        json={"mode": "single", "inputs": {"data_path": path}},
    )
    assert run_up.status_code == 200, run_up.text
    up_art = _html_art(run_up.json())
    _assert_preview_then_download(backend, up_art["url"], "单卡性能分析报告", up_art["filename"])
    up_token = _token(up_art["url"])
    up_job = run_up.json()["job_id"]
    assert proxy.get(f"/pae-files/{up_job}/{up_art['filename']}", params={"k": up_token, "download": "1"}).status_code == 200

    compare = backend.post(
        "/api/v1/agents/cluster-analysis/run",
        headers=S1,
        json={"mode": "compare", "inputs": {"path_a": str(rank0), "path_b": str(rank1)}},
    )
    assert compare.status_code == 200, compare.text
    cmp = compare.json()
    cmp_html = _html_art(cmp)
    _assert_preview_then_download(backend, cmp_html["url"], "双卡", cmp_html["filename"])
    xlsx = next(a for a in cmp["artifacts"] if str(a.get("filename", "")).endswith(".xlsx"))
    xlsx_resp = backend.get(xlsx["url"])
    assert xlsx_resp.status_code == 200
    assert "attachment" in xlsx_resp.headers.get("content-disposition", "").lower()
    xlsx_proxy = proxy.get(
        local_file_url(xlsx["url"], download=True).split("?")[0],
        params={"k": _token(xlsx["url"]), "download": "1"},
    )
    assert xlsx_proxy.status_code == 200
    assert "attachment" in xlsx_proxy.headers.get("content-disposition", "").lower()

    hidden = proxy.get(f"/pae-files/{job_id}/{filename}", params={"k": token, "download": "1"})
    assert hidden.status_code == 200
    other = backend.get(f"/api/v1/jobs/{job_id}", headers=S2)
    assert other.status_code == 404

    wiped = backend.delete("/api/v1/session", headers=S1)
    assert wiped.status_code == 200
    assert backend.get(html_url).status_code == 404
    assert proxy.get(f"/pae-files/{job_id}/{filename}", params={"k": token, "download": "1"}).status_code == 404


def main():
    test_local_file_url_ignores_localhost_public_api()
    test_report_iframe_uses_proxy_not_srcdoc()
    test_end_to_end_preview_then_download()
    print("preview+download tests ok")


if __name__ == "__main__":
    main()

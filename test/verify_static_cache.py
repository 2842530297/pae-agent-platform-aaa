#!/usr/bin/env python3
"""Hash cache: HTML stamped with ?h=, matching asset requests are immutable."""
from __future__ import annotations

import hashlib
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from fastapi.testclient import TestClient

from frontend.static_cache import HASH_LEN, HTML_NO_STORE, IMMUTABLE, NO_CACHE, QUERY_KEY, StaticCache, file_digest
from frontend.app import AGENT, GUIDE, HOSTAPP, KVAPP, QUERY, SCHEDAPP, SHELL, WORKLOAD, app


def _cc(resp) -> str:
    return (resp.headers.get("cache-control") or "").lower()


def main() -> None:
    cache = StaticCache(
        [
            ("/shell", SHELL),
            ("/agent", AGENT),
            ("/query", QUERY),
            ("/workload-analysis", WORKLOAD),
            ("/kv-calculator", KVAPP),
            ("/vllm-scheduler", SCHEDAPP),
            ("/host-analysis", HOSTAPP),
            ("/guide", GUIDE),
        ]
    )
    assert cache.digest_for("/shell/shell.js")
    assert cache.digest_for("/agent/dist/agent.bundle.js")
    assert cache.digest_for("/query/core.js")
    assert cache.digest_for("/query/host.js")
    assert cache.digest_for("/query/group.js")
    assert cache.digest_for("/query/group_host.js")
    assert cache.digest_for("/query/scheduler_host.js")
    assert cache.digest_for("/query/servicelog_map.js")
    assert cache.digest_for("/query/pipeline.js")
    assert cache.digest_for("/query/profiling.js")
    assert cache.digest_for("/query/kv_calculator.js")
    assert cache.digest_for("/query/vllm_scheduler.js")
    assert cache.digest_for("/workload-analysis/js/main.js")
    assert cache.digest_for("/kv-calculator/js/app.js")
    assert cache.digest_for("/vllm-scheduler/js/app.js")
    assert cache.digest_for("/host-analysis/js/app.js")
    assert cache.digest_for("/guide/guide.css")
    assert cache.digest_for("/query/host_analysis.js")
    assert cache.digest_for("/agent/src/main.js") is None

    html = cache.rewrite_html(
        '<script src="js/main.js?v=2"></script><script src="/agent/md.js?v=2"></script>',
        "/workload-analysis/",
    )
    qh = cache.digest_for("/workload-analysis/js/main.js")
    mh = cache.digest_for("/agent/md.js")
    assert f"js/main.js?{QUERY_KEY}={qh}" in html, html
    assert f"/agent/md.js?{QUERY_KEY}={mh}" in html, html
    assert "v=2" not in html

    shell = SHELL / "shell.js"
    digest = file_digest(shell)
    assert len(digest) == HASH_LEN
    assert cache.cache_control("/shell/shell.js", digest, html=False) == IMMUTABLE
    assert cache.cache_control("/shell/shell.js", "0" * HASH_LEN, html=False) == NO_CACHE
    assert cache.cache_control("/shell/shell.js", None, html=False) == NO_CACHE
    assert cache.cache_control("/workload-analysis/", None, html=True) == HTML_NO_STORE

    with TestClient(app) as client:
        home = client.get("/")
        assert home.status_code == 200
        assert f"shell/shell.js?{QUERY_KEY}=" in home.text, home.text[:800]
        assert f"query/core.js?{QUERY_KEY}=" in home.text, home.text[:800]
        assert f"query/host.js?{QUERY_KEY}=" in home.text, home.text[:800]
        assert f"query/group.js?{QUERY_KEY}=" in home.text, home.text[:800]
        assert f"query/group_host.js?{QUERY_KEY}=" in home.text, home.text[:800]
        assert f"agent/dist/agent.bundle.js?{QUERY_KEY}=" in home.text
        assert 'rel="manifest"' not in home.text
        for font in (
            "ui-sans-serif/ui-sans-serif-Regular.woff2",
            "ui-sans-serif/ui-sans-serif-Bold.woff2",
            "system-ui/system-ui-Regular.woff2",
            "system-ui/system-ui-Bold.woff2",
        ):
            got = client.get("/static/fonts/" + font)
            assert got.status_code == 200, font
            assert got.headers["content-type"].startswith("font/woff2")
            assert got.content[:4] == b"wOF2"
        assert "manifest.json" not in home.text
        assert "paeAppRoot" in home.text
        assert "https://huggingface.co" in home.text
        assert "nativePost=window.postMessage.bind(window)" in home.text
        assert "Window.prototype.postMessage" not in home.text
        assert "online-ascendvis" in home.text
        assert "<base" not in home.text

        prefixed = client.get("/", headers={"cookie": "pae_public_path=%2Fonline-ascendvis%2Fdemo"})
        assert prefixed.status_code == 200
        assert 'rel="manifest"' not in prefixed.text
        assert "/online-ascendvis/demo/assets/" in prefixed.text
        assert "/online-ascendvis/demo/shell/shell.css?" in prefixed.text
        assert "http://testserver/online-ascendvis/demo" in prefixed.text
        assert "window.stop()" not in prefixed.text

        evil = client.get("/", headers={"cookie": "pae_public_path=https%3A%2F%2Fevil.example"})
        assert 'rel="manifest"' not in evil.text
        assert "evil.example" not in evil.text

        bare = client.get("/online-ascendvis/demo", follow_redirects=False)
        assert bare.status_code == 301
        assert bare.headers["location"] == "/online-ascendvis/demo/"

        passed = client.get("/online-ascendvis/demo/shell/shell.js")
        assert passed.status_code == 200
        assert "appUrl" in passed.text

        legacy = client.get("/online-ascendvis/demo/profiling-ai", follow_redirects=False)
        assert legacy.status_code == 307
        assert legacy.headers["location"] == "/online-ascendvis/demo/workload-analysis/"

        page = client.get("/workload-analysis/")
        assert page.status_code == 200
        assert "no-cache" in _cc(page)
        assert f"js/main.js?{QUERY_KEY}=" in page.text
        assert f"../query/profiling.js?{QUERY_KEY}=" in page.text
        assert "js/query.js" not in page.text
        assert "js/main.js?v=2" not in page.text

        kv = client.get("/kv-calculator/")
        assert kv.status_code == 200
        assert f"js/app.js?{QUERY_KEY}=" in kv.text
        assert f"../query/kv_calculator.js?{QUERY_KEY}=" in kv.text

        sched = client.get("/vllm-scheduler/")
        assert sched.status_code == 200
        assert f"js/app.js?{QUERY_KEY}=" in sched.text
        assert f"../query/vllm_scheduler.js?{QUERY_KEY}=" in sched.text

        host = client.get("/host-analysis/")
        assert host.status_code == 200
        assert "no-store" in _cc(host)
        assert "etag" not in {k.lower() for k in host.headers}
        assert f"js/app.js?{QUERY_KEY}=" in host.text
        assert f"../agent/md.js?{QUERY_KEY}=" in host.text
        assert f"../query/host_analysis.js?{QUERY_KEY}=" in host.text
        stale_html = client.get(
            "/host-analysis/?embed=1&theme=light",
            headers={"If-None-Match": host.headers.get("etag") or 'W/"stale"', "If-Modified-Since": "Thu, 01 Jan 2020 00:00:00 GMT"},
        )
        assert stale_html.status_code == 200
        assert f"js/app.js?{QUERY_KEY}=" in stale_html.text
        app_h = cache.digest_for("/host-analysis/js/app.js")
        assert f"js/app.js?{QUERY_KEY}={app_h}" in stale_html.text

        guide = client.get("/guide/")
        assert guide.status_code == 200
        assert "no-store" in _cc(guide)
        guide_h = cache.digest_for("/guide/guide.css")
        assert f"guide.css?{QUERY_KEY}={guide_h}" in guide.text

        hashed = cache.url("/shell/shell.js")
        hit = client.get(hashed)
        assert hit.status_code == 200
        assert "immutable" in _cc(hit), hit.headers
        assert "31536000" in _cc(hit)

        stale = client.get("/shell/shell.js?h=" + ("a" * HASH_LEN))
        assert stale.status_code == 200
        assert "immutable" not in _cc(stale)
        assert "no-cache" in _cc(stale)

        raw = client.get("/shell/shell.js")
        assert raw.status_code == 200
        assert "no-cache" in _cc(raw)

        expected = hashlib.sha256((SHELL / "shell.js").read_bytes()).hexdigest()[:HASH_LEN]
        assert f"h={expected}" in hashed

    print("verify static cache ok")


if __name__ == "__main__":
    main()

#!/usr/bin/env python3
import json
import os
import sys
import tempfile
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

_TZ = timezone(timedelta(hours=8))
_STATS = Path(tempfile.mkdtemp()) / "pageviews.json"
_FEEDBACK = Path(tempfile.mkdtemp()) / "feedback.json"
os.environ["PAE_STATS_PATH"] = str(_STATS)
os.environ["PAE_FEEDBACK_PATH"] = str(_FEEDBACK)

from fastapi.testclient import TestClient

from backend.main import app

S1 = {"X-PAE-Session": "a" * 32}
S2 = {"X-PAE-Session": "b" * 32}
S3 = {"X-PAE-Session": "c" * 32}
S4 = {"X-PAE-Session": "d" * 32}


def main():
    with TestClient(app) as client:
        h = client.get("/api/v1/health")
        assert h.status_code == 200 and h.json()["ok"], h.text

        st = client.get("/api/v1/profiling-openai/status")
        assert st.status_code == 200 and st.json()["configured"] is False, st.text
        st2 = client.get("/api/v1/profiling-openai/status", headers=S1)
        assert st2.status_code == 200 and st2.json()["configured"] is False, st2.text

        no_cfg = client.post(
            "/api/v1/profiling-openai/chat/completions",
            headers=S1,
            json={"messages": [{"role": "user", "content": "hi"}]},
        )
        assert no_cfg.status_code == 503, no_cfg.text

        assert client.get("/api/v1/skills").status_code == 404
        assert client.get("/api/v1/agents").status_code == 404
        assert client.post("/api/v1/skills/invoke", headers=S1, json={"name": "skill_detect"}).status_code == 404

        summary = client.get("/api/v1/stats/summary")
        assert summary.status_code == 200, summary.text
        empty = summary.json()
        assert empty["pv"] == 0 and empty["today_pv"] == 0, empty
        assert empty.get("uv") == 0 and empty.get("today_uv") == 0, empty
        assert "today_date" in empty and "updated_at" in empty
        assert isinstance(empty.get("pages"), list) and len(empty["pages"]) == 4, empty
        assert empty["pages"][0]["id"] == "home" and empty["pages"][0]["pv"] == 0

        dash = client.get("/api/v1/stats")
        assert dash.status_code == 200, dash.text
        assert "text/html" in (dash.headers.get("content-type") or "")
        assert "AI可视化负载分析平台 · 访问量" in dash.text
        assert "累计访客" in dash.text
        assert "AI负载分析" in dash.text

        assert client.post("/api/v1/stats/pageview").status_code == 401
        one = client.post("/api/v1/stats/pageview", headers=S1)
        assert one.status_code == 200, one.text
        body = one.json()
        assert body["pv"] == 1 and body["today_pv"] == 1, body
        assert body["uv"] == 1 and body["today_uv"] == 1, body

        time.sleep(1.05)
        # 同会话再次打开：打开次数 +1，访客不去重加一
        one_again = client.post("/api/v1/stats/pageview", headers=S1)
        assert one_again.status_code == 200, one_again.text
        body = one_again.json()
        assert body["pv"] == 2 and body["today_pv"] == 2, body
        assert body["uv"] == 1 and body["today_uv"] == 1, body

        two = client.post("/api/v1/stats/pageview", headers=S2)
        assert two.status_code == 200, two.text
        body = two.json()
        assert body["pv"] == 3 and body["today_pv"] == 3, body
        assert body["uv"] == 2 and body["today_uv"] == 2, body

        page = client.post(
            "/api/v1/stats/pageview",
            headers=S1,
            json={"page": "kv-calculator"},
        )
        assert page.status_code == 200, page.text
        body = page.json()
        assert body["pv"] == 3, body  # 功能页不计整站打开
        assert body["uv"] == 2, body
        pages = {p["id"]: p for p in body["pages"]}
        assert pages["kv-calculator"]["pv"] == 1 and pages["kv-calculator"]["uv"] == 1, body

        time.sleep(1.05)
        page_again = client.post(
            "/api/v1/stats/pageview",
            headers=S1,
            json={"page": "kv-calculator"},
        )
        body = page_again.json()
        pages = {p["id"]: p for p in body["pages"]}
        assert pages["kv-calculator"]["pv"] == 2 and pages["kv-calculator"]["uv"] == 1, body

        bad_page = client.post(
            "/api/v1/stats/pageview",
            headers=S4,
            json={"page": "not-a-page"},
        )
        assert bad_page.status_code == 200, bad_page.text
        assert bad_page.json()["pv"] == 4, bad_page.text
        assert bad_page.json()["uv"] == 3, bad_page.text

        yesterday = (datetime.now(_TZ).date() - timedelta(days=1)).isoformat()
        _STATS.write_text(
            json.dumps({
                "pv": 10,
                "today_pv": 9,
                "uv": 5,
                "today_uv": 4,
                "today_date": yesterday,
                "updated_at": "old",
                "site_sids": ["a" * 32, "b" * 32],
                "today_site_sids": ["a" * 32],
                "pages": {
                    "home": {"pv": 4, "today_pv": 3, "uv": 2, "today_uv": 2, "sids": ["a" * 32], "today_sids": ["a" * 32]},
                    "kv-calculator": {"pv": 2, "today_pv": 2, "uv": 1, "today_uv": 1, "sids": ["b" * 32], "today_sids": ["b" * 32]},
                },
            }),
            encoding="utf-8",
        )
        rolled = client.post("/api/v1/stats/pageview", headers=S3)
        assert rolled.status_code == 200, rolled.text
        body = rolled.json()
        assert body["pv"] == 11, body
        assert body["today_pv"] == 1, body
        assert body["uv"] == 6, body  # 历史 uv=5；S3 为新 sid → +1
        assert body["today_uv"] == 1, body
        assert body["today_date"] == datetime.now(_TZ).date().isoformat(), body
        pages = {p["id"]: p for p in body["pages"]}
        assert pages["home"]["pv"] == 4 and pages["home"]["today_pv"] == 0, body
        assert pages["home"]["today_uv"] == 0, body
        assert pages["kv-calculator"]["pv"] == 2 and pages["kv-calculator"]["today_pv"] == 0, body

        fb_empty = client.get("/api/v1/feedback/summary")
        assert fb_empty.status_code == 200, fb_empty.text
        assert fb_empty.json()["total"] == 0 and fb_empty.json()["items"] == [], fb_empty.text

        dash_fb = client.get("/api/v1/feedback")
        assert dash_fb.status_code == 200, dash_fb.text
        assert "text/html" in (dash_fb.headers.get("content-type") or "")
        assert "意见收集" in dash_fb.text

        assert client.post("/api/v1/feedback", json={"kind": "problem", "body": "x"}).status_code == 401
        bad_kind = client.post(
            "/api/v1/feedback",
            headers=S1,
            json={"kind": "other", "body": "hello"},
        )
        assert bad_kind.status_code == 400, bad_kind.text

        ok_fb = client.post(
            "/api/v1/feedback",
            headers=S1,
            json={
                "kind": "suggestion",
                "body": "希望增加导出",
                "contact": "a@b.c",
                "page": "home",
            },
        )
        assert ok_fb.status_code == 200, ok_fb.text
        fb_body = ok_fb.json()
        assert fb_body["ok"] is True and fb_body["total"] == 1, fb_body
        assert fb_body["item"]["kind"] == "suggestion", fb_body
        assert fb_body["item"]["body"] == "希望增加导出", fb_body
        assert "sid" not in fb_body["item"], fb_body

        limited = client.post(
            "/api/v1/feedback",
            headers=S1,
            json={"kind": "problem", "body": "again"},
        )
        assert limited.status_code == 429, limited.text

        other = client.post(
            "/api/v1/feedback",
            headers=S2,
            json={"kind": "problem", "body": "另一个会话", "page": "not-a-page"},
        )
        assert other.status_code == 200, other.text
        assert other.json()["item"]["page"] == "unknown", other.text

        listed = client.get("/api/v1/feedback/summary").json()
        assert listed["total"] == 2, listed
        assert listed["items"][0]["body"] == "另一个会话", listed
        assert "sid_short" in listed["items"][0], listed

        print("verify ok")


if __name__ == "__main__":
    main()

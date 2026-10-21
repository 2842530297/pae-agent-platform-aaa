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
        assert empty.get("month_pv") == 0 and empty.get("month_uv") == 0, empty
        assert empty.get("month") == datetime.now(_TZ).strftime("%Y-%m"), empty
        assert isinstance(empty.get("months"), list) and empty["months"], empty
        assert empty["months"][0]["month"] == empty["month"], empty
        assert empty["months"][0]["pv"] == 0 and empty["months"][0]["uv"] == 0, empty
        assert "today_date" in empty and "updated_at" in empty
        assert isinstance(empty.get("pages"), list) and len(empty["pages"]) == 5, empty
        assert empty["pages"][0]["id"] == "home" and empty["pages"][0]["pv"] == 0
        assert empty["pages"][0]["month_pv"] == 0 and empty["pages"][0]["month_uv"] == 0, empty

        dash = client.get("/api/v1/stats")
        assert dash.status_code == 200, dash.text
        assert "text/html" in (dash.headers.get("content-type") or "")
        assert "AI可视化负载分析平台 · 访问量" in dash.text
        assert "累计访客" in dash.text
        assert "本月访客" in dash.text
        assert "每月" in dash.text
        assert "AI负载分析" in dash.text

        assert client.post("/api/v1/stats/pageview").status_code == 401
        one = client.post("/api/v1/stats/pageview", headers=S1)
        assert one.status_code == 200, one.text
        body = one.json()
        assert body["pv"] == 1 and body["today_pv"] == 1, body
        assert body["uv"] == 1 and body["today_uv"] == 1, body
        assert body["month_pv"] == 1 and body["month_uv"] == 1, body

        time.sleep(1.05)
        # 同会话再次打开：打开次数 +1，访客不去重加一
        one_again = client.post("/api/v1/stats/pageview", headers=S1)
        assert one_again.status_code == 200, one_again.text
        body = one_again.json()
        assert body["pv"] == 2 and body["today_pv"] == 2, body
        assert body["uv"] == 1 and body["today_uv"] == 1, body
        assert body["month_pv"] == 2 and body["month_uv"] == 1, body

        two = client.post("/api/v1/stats/pageview", headers=S2)
        assert two.status_code == 200, two.text
        body = two.json()
        assert body["pv"] == 3 and body["today_pv"] == 3, body
        assert body["uv"] == 2 and body["today_uv"] == 2, body
        assert body["month_pv"] == 3 and body["month_uv"] == 2, body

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
        assert pages["kv-calculator"]["month_pv"] == 1 and pages["kv-calculator"]["month_uv"] == 1, body
        assert body["month_pv"] == 3, body  # 功能页不计整站本月打开

        time.sleep(1.05)
        page_again = client.post(
            "/api/v1/stats/pageview",
            headers=S1,
            json={"page": "kv-calculator"},
        )
        body = page_again.json()
        pages = {p["id"]: p for p in body["pages"]}
        assert pages["kv-calculator"]["pv"] == 2 and pages["kv-calculator"]["uv"] == 1, body
        assert pages["kv-calculator"]["month_pv"] == 2 and pages["kv-calculator"]["month_uv"] == 1, body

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
        stored_months = {m["month"]: m for m in body["months"]}
        if yesterday[:7] == body["month"]:
            assert body["month_pv"] == 11 and body["month_uv"] == 6, body
            assert pages["home"]["month_pv"] == 4, body
            assert stored_months[body["month"]]["pv"] == 11, body
        else:
            assert body["month_pv"] == 1 and body["month_uv"] == 1, body
            old = stored_months[yesterday[:7]]
            assert old["pv"] == 10 and old["uv"] == 5, old
            old_pages = {p["id"]: p for p in old["pages"]}
            assert old_pages["home"]["pv"] == 4 and old_pages["home"]["uv"] == 2, old
            assert pages["home"]["month_pv"] == 0, body

        # 没有月份字段的旧数据整段算作一个月，并写回文件。
        legacy_day = datetime.now(_TZ).date().isoformat()
        _STATS.write_text(
            json.dumps({
                "pv": 7,
                "today_pv": 2,
                "uv": 3,
                "today_uv": 1,
                "today_date": legacy_day,
                "updated_at": "legacy",
                "site_sids": ["a" * 32],
                "today_site_sids": ["a" * 32],
                "pages": {
                    "home": {"pv": 5, "today_pv": 2, "uv": 2, "today_uv": 1, "sids": ["a" * 32], "today_sids": ["a" * 32]},
                },
            }),
            encoding="utf-8",
        )
        legacy = client.get("/api/v1/stats/summary")
        assert legacy.status_code == 200, legacy.text
        body = legacy.json()
        assert body["pv"] == 7 and body["uv"] == 3, body
        assert body["month"] == legacy_day[:7], body
        assert body["month_pv"] == 7 and body["month_uv"] == 3, body
        pages = {p["id"]: p for p in body["pages"]}
        assert pages["home"]["month_pv"] == 5 and pages["home"]["month_uv"] == 2, body
        on_disk = json.loads(_STATS.read_text(encoding="utf-8"))
        assert on_disk["month"] == legacy_day[:7], on_disk
        assert on_disk["months"][legacy_day[:7]]["pv"] == 7, on_disk["months"]
        assert on_disk["months"][legacy_day[:7]]["uv"] == 3, on_disk["months"]
        assert "sids" not in on_disk["months"][legacy_day[:7]], on_disk["months"]

        # 已有月份跨月后保留，新月份从这次访问开始计。
        prev_day = datetime.now(_TZ).date().replace(day=1) - timedelta(days=1)
        prev_month = prev_day.strftime("%Y-%m")
        _STATS.write_text(
            json.dumps({
                "pv": 8,
                "today_pv": 2,
                "uv": 3,
                "today_uv": 1,
                "today_date": prev_day.isoformat(),
                "month": prev_month,
                "month_pv": 8,
                "month_uv": 3,
                "updated_at": "old-month",
                "site_sids": ["a" * 32, "b" * 32],
                "today_site_sids": ["a" * 32],
                "month_site_sids": ["a" * 32, "b" * 32],
                "months": {
                    prev_month: {
                        "pv": 8,
                        "uv": 3,
                        "pages": {"home": {"pv": 4, "uv": 2}},
                    },
                },
                "pages": {
                    "home": {
                        "pv": 4, "today_pv": 1, "month_pv": 4,
                        "uv": 2, "today_uv": 1, "month_uv": 2,
                        "sids": ["a" * 32], "today_sids": ["a" * 32], "month_sids": ["a" * 32],
                    },
                },
            }),
            encoding="utf-8",
        )
        rolled_month = client.post("/api/v1/stats/pageview", headers={"X-PAE-Session": "e" * 32})
        assert rolled_month.status_code == 200, rolled_month.text
        body = rolled_month.json()
        cur_month = datetime.now(_TZ).strftime("%Y-%m")
        assert body["month"] == cur_month, body
        assert body["pv"] == 9 and body["uv"] == 4, body
        assert body["today_pv"] == 1 and body["today_uv"] == 1, body
        assert body["month_pv"] == 1 and body["month_uv"] == 1, body
        stored_months = {m["month"]: m for m in body["months"]}
        assert stored_months[prev_month]["pv"] == 8 and stored_months[prev_month]["uv"] == 3, stored_months
        assert stored_months[cur_month]["pv"] == 1 and stored_months[cur_month]["uv"] == 1, stored_months
        old_pages = {p["id"]: p for p in stored_months[prev_month]["pages"]}
        assert old_pages["home"]["pv"] == 4 and old_pages["home"]["uv"] == 2, old_pages
        pages = {p["id"]: p for p in body["pages"]}
        assert pages["home"]["pv"] == 4 and pages["home"]["month_pv"] == 0, body
        on_disk = json.loads(_STATS.read_text(encoding="utf-8"))
        assert on_disk["months"][prev_month]["pv"] == 8, on_disk["months"]
        assert on_disk["months"][cur_month]["pv"] == 1, on_disk["months"]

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

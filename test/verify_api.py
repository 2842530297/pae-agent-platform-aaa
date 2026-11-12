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
        assert empty.get("users") == 0 and empty.get("month_new") == 0 and empty.get("today_new") == 0, empty
        assert empty["months"][0]["new"] == 0 and empty["months"][0]["users"] == 0, empty
        assert "today_date" in empty and "updated_at" in empty
        assert isinstance(empty.get("pages"), list) and len(empty["pages"]) == 8, empty
        assert empty["pages"][0]["id"] == "home" and empty["pages"][0]["pv"] == 0
        assert empty["pages"][0]["month_pv"] == 0 and empty["pages"][0]["month_uv"] == 0, empty

        dash = client.get("/api/v1/stats")
        assert dash.status_code == 200, dash.text
        assert "text/html" in (dash.headers.get("content-type") or "")
        assert "AI可视化负载分析平台 · 访问量" in dash.text
        assert "累计访客" in dash.text
        assert "本月访客" in dash.text
        assert "人/天" in dash.text
        assert "累计用户（人）" in dash.text
        assert "今日新增（人）" in dash.text
        assert "新增用户（人）" in dash.text
        assert "每月" in dash.text
        assert "AI负载分析" in dash.text
        assert "模型结构分析" in dash.text
        assert "社区日报" in dash.text
        assert "使用说明和案例" in dash.text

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
        assert body["users"] == 0 and body["month_new"] == 0 and body["today_new"] == 0, body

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

        model_page = client.post(
            "/api/v1/stats/pageview",
            headers=S1,
            json={"page": "vllm-model-visualize"},
        )
        assert model_page.status_code == 200, model_page.text
        body = model_page.json()
        assert body["pv"] == 3, body
        pages = {p["id"]: p for p in body["pages"]}
        assert pages["vllm-model-visualize"]["pv"] == 1 and pages["vllm-model-visualize"]["uv"] == 1, body
        assert pages["community-daily"]["pv"] == 0 and pages["guide"]["pv"] == 0, body

        daily_page = client.post(
            "/api/v1/stats/pageview",
            headers=S2,
            json={"page": "community-daily"},
        )
        guide_page = client.post(
            "/api/v1/stats/pageview",
            headers=S2,
            json={"page": "guide"},
        )
        assert daily_page.status_code == 200 and guide_page.status_code == 200
        body = guide_page.json()
        assert body["pv"] == 3, body
        pages = {p["id"]: p for p in body["pages"]}
        assert pages["community-daily"]["pv"] == 1 and pages["community-daily"]["uv"] == 1, body
        assert pages["guide"]["pv"] == 1 and pages["guide"]["uv"] == 1, body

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
        assert stored_months[prev_month]["new"] == 0 and stored_months[prev_month]["users"] == 0, stored_months
        assert stored_months[cur_month]["pv"] == 1 and stored_months[cur_month]["uv"] == 1, stored_months
        old_pages = {p["id"]: p for p in stored_months[prev_month]["pages"]}
        assert old_pages["home"]["pv"] == 4 and old_pages["home"]["uv"] == 2, old_pages
        pages = {p["id"]: p for p in body["pages"]}
        assert pages["home"]["pv"] == 4 and pages["home"]["month_pv"] == 0, body
        on_disk = json.loads(_STATS.read_text(encoding="utf-8"))
        assert on_disk["months"][prev_month]["pv"] == 8, on_disk["months"]
        assert on_disk["months"][cur_month]["pv"] == 1, on_disk["months"]

        # 用户号与会话号分开。没有用户号只记人天。
        U1 = "1" * 32
        U2 = "2" * 32
        before_users = client.get("/api/v1/stats/summary").json()
        assert before_users["users"] == 0 and before_users["today_new"] == 0, before_users
        fresh = client.post(
            "/api/v1/stats/pageview",
            headers={"X-PAE-Session": "f" * 32, "X-PAE-User": U1},
        )
        assert fresh.status_code == 200, fresh.text
        body = fresh.json()
        assert body["uv"] == before_users["uv"] + 1, body
        assert body["users"] == 1 and body["month_new"] == 1 and body["today_new"] == 1, body
        months = {m["month"]: m for m in body["months"]}
        assert months[body["month"]]["new"] == 1 and months[body["month"]]["users"] == 1, body
        on_disk = json.loads(_STATS.read_text(encoding="utf-8"))
        assert U1 in on_disk["user_ids"] and U1 not in on_disk["site_sids"], on_disk

        time.sleep(1.05)
        again = client.post(
            "/api/v1/stats/pageview",
            headers={"X-PAE-Session": "f" * 32, "X-PAE-User": U1},
        )
        body = again.json()
        assert body["uv"] == before_users["uv"] + 1, body
        assert body["users"] == 1 and body["month_new"] == 1 and body["today_new"] == 1, body

        second = client.post(
            "/api/v1/stats/pageview",
            headers={"X-PAE-Session": "0" * 32, "X-PAE-User": U2},
        )
        body = second.json()
        assert body["users"] == 2 and body["month_new"] == 2 and body["today_new"] == 2, body
        assert body["uv"] == before_users["uv"] + 2, body

        page_user = client.post(
            "/api/v1/stats/pageview",
            headers={"X-PAE-Session": "6" * 32, "X-PAE-User": "3" * 32},
            json={"page": "home"},
        )
        assert page_user.json()["users"] == 2, page_user.text
        bad_uid = client.post(
            "/api/v1/stats/pageview",
            headers={"X-PAE-Session": "7" * 32, "X-PAE-User": "not-a-user"},
        )
        assert bad_uid.json()["users"] == 2 and bad_uid.json()["uv"] == before_users["uv"] + 3, bad_uid.text

        # 跨日只清今日新增。旧用户号不再算今日新增，本月新增保留。
        yday = (datetime.now(_TZ).date() - timedelta(days=1)).isoformat()
        cur_month = datetime.now(_TZ).strftime("%Y-%m")
        kept = json.loads(_STATS.read_text(encoding="utf-8"))
        kept["today_date"] = yday
        kept["today_new"] = 2
        kept["month"] = cur_month
        kept["month_new"] = 2
        _STATS.write_text(json.dumps(kept), encoding="utf-8")
        day_old = client.post(
            "/api/v1/stats/pageview",
            headers={"X-PAE-Session": "8" * 32, "X-PAE-User": U1},
        )
        body = day_old.json()
        assert body["today_new"] == 0 and body["users"] == 2, body
        assert body["month_new"] == 2, body
        assert body["today_uv"] == 1, body

        # 跨月后旧用户不计入新月份的新增；新用户计入。上月留下当时的新增和累计。
        prev_day = datetime.now(_TZ).date().replace(day=1) - timedelta(days=1)
        prev_month = prev_day.strftime("%Y-%m")
        snap = json.loads(_STATS.read_text(encoding="utf-8"))
        snap["today_date"] = prev_day.isoformat()
        snap["month"] = prev_month
        snap["month_new"] = 2
        snap["today_new"] = 2
        snap["users"] = 2
        snap["user_ids"] = [U1, U2]
        snap["month_pv"] = int(snap.get("pv") or 0)
        snap["month_uv"] = int(snap.get("uv") or 0)
        snap.setdefault("months", {})[prev_month] = {
            "pv": snap["month_pv"],
            "uv": snap["month_uv"],
            "new": 2,
            "users": 2,
            "pages": {},
        }
        _STATS.write_text(json.dumps(snap), encoding="utf-8")
        month_old = client.post(
            "/api/v1/stats/pageview",
            headers={"X-PAE-Session": "9" * 32, "X-PAE-User": U1},
        )
        body = month_old.json()
        assert body["month"] == cur_month, body
        assert body["users"] == 2 and body["month_new"] == 0 and body["today_new"] == 0, body
        stored_months = {m["month"]: m for m in body["months"]}
        assert stored_months[prev_month]["new"] == 2 and stored_months[prev_month]["users"] == 2, stored_months
        assert stored_months[cur_month]["new"] == 0 and stored_months[cur_month]["users"] == 2, stored_months
        U4 = "4" * 32
        month_new = client.post(
            "/api/v1/stats/pageview",
            headers={"X-PAE-Session": "5" * 32, "X-PAE-User": U4},
        )
        body = month_new.json()
        assert body["users"] == 3 and body["month_new"] == 1 and body["today_new"] == 1, body
        stored_months = {m["month"]: m for m in body["months"]}
        assert stored_months[prev_month]["new"] == 2 and stored_months[prev_month]["users"] == 2, stored_months
        assert stored_months[cur_month]["new"] == 1 and stored_months[cur_month]["users"] == 3, stored_months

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

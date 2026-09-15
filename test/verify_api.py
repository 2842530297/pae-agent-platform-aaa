#!/usr/bin/env python3
import json
import os
import sys
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

_TZ = timezone(timedelta(hours=8))
_STATS = Path(tempfile.mkdtemp()) / "pageviews.json"
os.environ["PAE_STATS_PATH"] = str(_STATS)

from fastapi.testclient import TestClient

from backend.main import app

S1 = {"X-PAE-Session": "a" * 32}
S2 = {"X-PAE-Session": "b" * 32}
S3 = {"X-PAE-Session": "c" * 32}


def main():
    with TestClient(app) as client:
        h = client.get("/api/v1/health")
        assert h.status_code == 200 and h.json()["ok"], h.text

        assert client.get("/api/v1/profiling-openai/status").status_code == 401
        st = client.get("/api/v1/profiling-openai/status", headers=S1)
        assert st.status_code == 200 and st.json()["configured"] is False, st.text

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
        assert "today_date" in empty and "updated_at" in empty

        assert client.post("/api/v1/stats/pageview").status_code == 401
        one = client.post("/api/v1/stats/pageview", headers=S1)
        assert one.status_code == 200, one.text
        body = one.json()
        assert body["pv"] == 1 and body["today_pv"] == 1, body

        two = client.post("/api/v1/stats/pageview", headers=S2)
        assert two.status_code == 200, two.text
        body = two.json()
        assert body["pv"] == 2 and body["today_pv"] == 2, body

        yesterday = (datetime.now(_TZ).date() - timedelta(days=1)).isoformat()
        _STATS.write_text(
            json.dumps({"pv": 10, "today_pv": 9, "today_date": yesterday, "updated_at": "old"}),
            encoding="utf-8",
        )
        rolled = client.post("/api/v1/stats/pageview", headers=S3)
        assert rolled.status_code == 200, rolled.text
        body = rolled.json()
        assert body["pv"] == 11, body
        assert body["today_pv"] == 1, body
        assert body["today_date"] == datetime.now(_TZ).date().isoformat(), body

        print("verify ok")


if __name__ == "__main__":
    main()

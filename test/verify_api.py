#!/usr/bin/env python3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from fastapi.testclient import TestClient

from backend.main import app

S1 = {"X-PAE-Session": "a" * 32}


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

        print("verify ok")


if __name__ == "__main__":
    main()

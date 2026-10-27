#!/usr/bin/env python3
"""社区日报 PR 查询：模型、特性、交集、含糊名字和时间窗口。"""
import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from fastapi.testclient import TestClient

from frontend.community_prs import load_features, query_prs
import frontend.app as appmod

FEATURES = ROOT / "frontend" / "community-daily" / "features.js"
STATE = {
    "generatedAt": "2026-10-22T23:00:15.146Z",
    "today": {"day": "2026-10-23"},
    "history": {
        "groups": [
            {
                "id": "glm-5.2",
                "name": "GLM-5.2",
                "family": "GLM",
                "days": [
                    {
                        "day": "2026-10-23",
                        "items": [
                            {
                                "kind": "pr",
                                "number": 10,
                                "title": "[feat] MTP for GLM",
                                "titleZh": "GLM 的多 Token 预测",
                                "url": "https://example/10",
                                "mergedAt": "2026-10-23",
                                "progressAction": "merged",
                            },
                            {"kind": "issue", "number": 3, "title": "mtp issue", "url": "https://example/i3"},
                            {
                                "kind": "pr",
                                "number": 20,
                                "title": "[perf] raise throughput",
                                "titleZh": "提升吞吐",
                                "url": "https://example/20",
                                "mergedAt": "2026-10-23",
                                "progressAction": "merged",
                            },
                        ],
                    },
                    {
                        "day": "2026-09-01",
                        "items": [
                            {
                                "kind": "pr",
                                "number": 1,
                                "title": "old mtp",
                                "titleZh": "",
                                "url": "https://example/1",
                                "progressAction": "merged",
                                "mergedAt": "2026-09-01",
                            }
                        ],
                    },
                ],
            },
            {
                "id": "glm51",
                "name": "GLM5.1",
                "family": "GLM",
                "days": [
                    {
                        "day": "2026-10-22",
                        "items": [
                            {
                                "kind": "pr",
                                "number": 11,
                                "title": "graph mode",
                                "titleZh": "图模式",
                                "url": "https://example/11",
                                "progressAction": "open",
                            }
                        ],
                    }
                ],
            },
            {
                "id": "qwen3.5",
                "name": "Qwen3.5",
                "family": "Qwen",
                "days": [
                    {
                        "day": "2026-10-20",
                        "items": [
                            {
                                "kind": "pr",
                                "number": 12,
                                "title": "w8a8 quant",
                                "titleZh": "量化",
                                "url": "https://example/12",
                                "mergedAt": "2026-10-20",
                                "progressAction": "merged",
                            }
                        ],
                    }
                ],
            },
        ]
    },
}


def main() -> None:
    features = load_features(FEATURES)
    ids = {item.id for item in features}
    calls = FEATURES.read_text(encoding="utf-8").count('feature("')
    assert len(features) == calls and "mtp" in ids and "quant" in ids and "graph" in ids, ids

    status, body = query_prs(STATE, model="GLM5.2", features=features)
    assert status == 200 and [item["number"] for item in body["items"]] == [20, 10], body
    by_number = {item["number"]: item for item in body["items"]}
    assert by_number[10]["categoryName"] == "功能", body
    assert any(item["id"] == "mtp" for item in by_number[10]["features"]), body
    assert by_number[20]["category"] == "performance" and by_number[20]["categoryName"] == "性能", body
    assert body["items"][0]["merged"] is True and body["matched"]["model"]["id"] == "glm-5.2", body
    assert body["window"]["start"] == "2026-09-24" and body["window"]["end"] == "2026-10-23", body
    assert body["window"]["days"] == 30, body

    status, body = query_prs(STATE, model="GLM", features=features)
    assert status == 200 and body["ambiguous"] is True and body["items"] == [], body
    assert {item["id"] for item in body["candidates"]} == {"glm-5.2", "glm51"}, body

    status, body = query_prs(STATE, feature="mtp", features=features)
    assert [item["number"] for item in body["items"]] == [10], body
    assert body["matched"]["feature"]["id"] == "mtp", body

    status, body = query_prs(STATE, model="Qwen3.5-27B", feature="quant", features=features)
    assert [item["number"] for item in body["items"]] == [12], body

    status, body = query_prs(STATE, model="Qwen3.5-27B", feature="mtp", features=features)
    assert body["items"] == [] and body["ambiguous"] is False, body

    status, body = query_prs(STATE, model="GLM5.2", feature="graph", features=features)
    assert body["items"] == [], body

    status, body = query_prs(STATE, model="GLM5.2", feature="Performance", features=features)
    assert body["ambiguous"] is False and body["candidates"] == [], body
    assert body["matched"]["category"] == "performance" and body["matched"]["feature"] is None, body
    assert [item["number"] for item in body["items"]] == [20], body

    status, body = query_prs(STATE, model="GLM5.2", category="性能", features=features)
    assert [item["number"] for item in body["items"]] == [20], body
    assert [item["number"] for item in body["relatedFeatures"]] == [10], body
    assert body["relatedFeatures"][0]["categoryName"] == "功能", body

    status, body = query_prs(STATE, features=features)
    assert status == 400 and body["error"], body

    appmod._snapshot_cache["at"] = time.monotonic()
    appmod._snapshot_cache["body"] = json.dumps(STATE).encode()
    with TestClient(appmod.create_app()) as client:
        missing = client.get("/api/v1/community-daily/prs")
        assert missing.status_code == 400, missing.text
        hit = client.get("/api/v1/community-daily/prs", params={"model": "GLM5.2", "feature": "mtp"})
        assert hit.status_code == 200, hit.text
        assert [item["number"] for item in hit.json()["items"]] == [10], hit.text
        fuzzy = client.get("/api/v1/community-daily/prs", params={"model": "GLM"})
        assert fuzzy.status_code == 200 and fuzzy.json()["ambiguous"] is True, fuzzy.text
        perf = client.get("/api/v1/community-daily/prs", params={"model": "GLM5.2", "category": "performance"})
        assert perf.status_code == 200 and [item["number"] for item in perf.json()["items"]] == [20], perf.text
        assert [item["number"] for item in perf.json()["relatedFeatures"]] == [10], perf.text

    print("community prs ok")


if __name__ == "__main__":
    main()

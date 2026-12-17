#!/usr/bin/env python3
"""网页联动中继：配对、组绑定、上下文版本、定位命令回执与隔离。"""
from __future__ import annotations

import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from fastapi import FastAPI
from fastapi.testclient import TestClient

import frontend.web_link as web_link


def _client() -> TestClient:
    app = FastAPI()
    app.include_router(web_link.create_router())
    return TestClient(app)


def _new_session(client: TestClient) -> dict:
    resp = client.post("/api/v1/web-link/sessions")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    return body["session"]


def _claim(client: TestClient, code: str, name: str = "test-agent") -> dict:
    resp = client.post("/api/v1/web-link/claim", json={"code": code, "agent_name": name})
    assert resp.status_code == 200, resp.text
    return resp.json()


def _context(group_id: str, **selection) -> dict:
    sel = {"kind": "pass", "passIdx": 0, "chunkK": 1}
    sel.update(selection)
    return {
        "group_id": group_id,
        "group_name": "组 " + group_id,
        "ready": True,
        "dataset_id": "ds-" + group_id,
        "dataset_label": "示例数据",
        "form": "whole",
        "model": "GLM5.1",
        "selection": sel,
        "card": {"index": 0, "rank": {"dp": 0, "pp": 0, "tp": 0, "dcp": 0, "ep": 0, "rn": 0}},
        "selection_label": "chunk 1",
        "layer_count": 2,
        "rank_count": 1,
    }


def test_claim_then_context_and_used_code_is_invalid() -> None:
    web_link.reset_store()
    client = _client()
    session = _new_session(client)
    sid = session["session_id"]
    browser = {"X-PAE-Link-Token": session["browser_token"]}

    first = client.post(
        f"/api/v1/web-link/sessions/{sid}/poll",
        headers=browser,
        json={"client_version": 1, "context": _context("web-a")},
    )
    assert first.status_code == 200, first.text
    assert first.json()["paired"] is False
    assert first.json()["pending_command"] is None

    claim = _claim(client, session["pair_code"])
    assert claim["session_id"] == sid
    agent = {"X-PAE-Link-Token": claim["agent_token"]}
    second = client.post(f"/api/v1/web-link/sessions/{sid}/poll", headers=browser, json={"client_version": 1})
    assert second.json()["paired"] is True

    again = client.post("/api/v1/web-link/claim", json={"code": session["pair_code"], "agent_name": "x"})
    assert again.status_code == 404
    assert again.json()["error"]["code"] == "pair_code_invalid"

    state = client.get(f"/api/v1/web-link/sessions/{sid}/state", headers=agent)
    assert state.status_code == 200, state.text
    data = state.json()
    assert data["status"] == "connected"
    assert data["selection_version"] == 1
    assert data["context"]["group_id"] == "web-a"
    assert data["agent_name"] == "test-agent"
    assert "browser_token" not in state.text and "agent_token" not in state.text

    bad = client.get(f"/api/v1/web-link/sessions/{sid}/state", headers={"X-PAE-Link-Token": "bad"})
    assert bad.status_code == 401
    assert bad.json()["error"]["code"] == "unauthorized"


def test_regenerate_pair_code_keeps_connection_and_binding_until_replacement() -> None:
    web_link.reset_store()
    client = _client()
    session = _new_session(client)
    sid = session["session_id"]
    browser = {"X-PAE-Link-Token": session["browser_token"]}
    url = f"/api/v1/web-link/sessions/{sid}"
    assert client.post(f"{url}/poll", headers=browser, json={"client_version": 1, "context": _context("web-a")}).status_code == 200
    old_claim = _claim(client, session["pair_code"], name="old-agent")
    old_agent = {"X-PAE-Link-Token": old_claim["agent_token"]}

    generated = client.post(f"{url}/pair-code", headers=browser, json={})
    assert generated.status_code == 200, generated.text
    first_code = generated.json()["pair_code"]
    assert first_code and first_code != session["pair_code"]
    assert generated.json()["pair_expires_at"] > time.time()
    assert "agent_token" not in generated.text and "browser_token" not in generated.text
    assert client.post("/api/v1/web-link/claim", json={"code": session["pair_code"]}).status_code == 404

    still_old = client.get(f"{url}/state", headers=old_agent)
    assert still_old.status_code == 200, still_old.text
    assert still_old.json()["context"]["group_id"] == "web-a"
    bound = client.post(f"{url}/bind", headers=old_agent, json={"local_group": "local-a"})
    assert bound.status_code == 200, bound.text
    polled = client.post(f"{url}/poll", headers=browser, json={"client_version": 1}).json()
    assert polled["paired"] is True and polled["agent_name"] == "old-agent"
    assert polled["pair_code"] == first_code
    assert polled["pair_expires_at"] == generated.json()["pair_expires_at"]
    assert polled["binding"]["local_group"] == "local-a"

    second = client.post(f"{url}/pair-code", headers=browser, json={})
    assert second.status_code == 200, second.text
    second_code = second.json()["pair_code"]
    assert second_code and second_code != first_code
    assert client.post("/api/v1/web-link/claim", json={"code": first_code}).status_code == 404
    still_bound = client.get(f"{url}/state", headers=old_agent)
    assert still_bound.status_code == 200 and still_bound.json()["binding"]["local_group"] == "local-a"
    assert client.post(f"{url}/pair-code", headers={"X-PAE-Link-Token": "bad"}, json={}).status_code == 401

    new_claim = _claim(client, second_code, name="new-agent")
    assert new_claim["agent_token"] != old_claim["agent_token"]
    assert client.get(f"{url}/state", headers=old_agent).status_code == 401
    new_agent = {"X-PAE-Link-Token": new_claim["agent_token"]}
    replaced = client.get(f"{url}/state", headers=new_agent)
    assert replaced.status_code == 200, replaced.text
    assert replaced.json()["agent_name"] == "new-agent"
    assert replaced.json()["binding"]["local_group"] == "local-a"
    assert replaced.json()["context"]["group_id"] == "web-a"
    assert client.post("/api/v1/web-link/claim", json={"code": second_code}).status_code == 404
    after_claim = client.post(f"{url}/poll", headers=browser, json={"client_version": 1}).json()
    assert after_claim["paired"] is True
    assert after_claim["agent_name"] == "new-agent"
    assert after_claim["pair_code"] is None
    assert after_claim["binding"]["local_group"] == "local-a"


def test_regenerate_pair_code_is_scoped_to_one_session() -> None:
    web_link.reset_store()
    client = _client()
    one = _new_session(client)
    two = _new_session(client)
    one_url = f"/api/v1/web-link/sessions/{one['session_id']}"
    two_url = f"/api/v1/web-link/sessions/{two['session_id']}"
    one_browser = {"X-PAE-Link-Token": one["browser_token"]}
    two_browser = {"X-PAE-Link-Token": two["browser_token"]}
    assert client.post(f"{one_url}/poll", headers=one_browser, json={"client_version": 1, "context": _context("web-a")}).status_code == 200
    assert client.post(f"{two_url}/poll", headers=two_browser, json={"client_version": 1, "context": _context("web-b")}).status_code == 200
    one_agent = {"X-PAE-Link-Token": _claim(client, one["pair_code"])["agent_token"]}
    two_agent = {"X-PAE-Link-Token": _claim(client, two["pair_code"], name="two-agent")["agent_token"]}

    generated = client.post(f"{one_url}/pair-code", headers=one_browser, json={})
    assert generated.status_code == 200, generated.text
    assert client.post(f"{one_url}/pair-code", headers=two_browser, json={}).status_code == 401
    two_state = client.get(f"{two_url}/state", headers=two_agent)
    assert two_state.status_code == 200 and two_state.json()["context"]["group_id"] == "web-b"
    assert two_state.json()["agent_name"] == "two-agent"
    two_poll = client.post(f"{two_url}/poll", headers=two_browser, json={"client_version": 1}).json()
    assert two_poll["paired"] is True and two_poll["agent_name"] == "two-agent" and two_poll["pair_code"] is None
    one_state = client.get(f"{one_url}/state", headers=one_agent)
    assert one_state.status_code == 200 and one_state.json()["agent_name"] == "test-agent"


def test_binding_requires_current_web_group_and_is_session_scoped() -> None:
    web_link.reset_store()
    client = _client()
    one = _new_session(client)
    two = _new_session(client)
    one_browser = {"X-PAE-Link-Token": one["browser_token"]}
    two_browser = {"X-PAE-Link-Token": two["browser_token"]}
    client.post(
        f"/api/v1/web-link/sessions/{one['session_id']}/poll",
        headers=one_browser,
        json={"client_version": 1, "context": _context("web-a")},
    )
    client.post(
        f"/api/v1/web-link/sessions/{two['session_id']}/poll",
        headers=two_browser,
        json={"client_version": 1, "context": _context("web-b")},
    )
    one_agent = {"X-PAE-Link-Token": _claim(client, one["pair_code"])["agent_token"]}
    two_agent = {"X-PAE-Link-Token": _claim(client, two["pair_code"])["agent_token"]}

    wrong = client.post(
        f"/api/v1/web-link/sessions/{one['session_id']}/bind",
        headers=one_agent,
        json={"web_group_id": "web-z", "local_group": "local-a"},
    )
    assert wrong.status_code == 409
    assert wrong.json()["error"]["code"] == "group_mismatch"

    bound = client.post(
        f"/api/v1/web-link/sessions/{one['session_id']}/bind",
        headers=one_agent,
        json={"web_group_id": "web-a", "local_group": "local-a"},
    )
    assert bound.status_code == 200, bound.text
    assert bound.json()["binding"]["local_group"] == "local-a"

    state_two = client.get(f"/api/v1/web-link/sessions/{two['session_id']}/state", headers=two_agent).json()
    assert state_two["binding"] is None
    assert state_two["bindings"] == []

    switched = client.post(
        f"/api/v1/web-link/sessions/{one['session_id']}/poll",
        headers=one_browser,
        json={"client_version": 2, "context": _context("web-b")},
    )
    assert switched.status_code == 200
    state_one = client.get(f"/api/v1/web-link/sessions/{one['session_id']}/state", headers=one_agent).json()
    assert state_one["context"]["group_id"] == "web-b"
    assert state_one["binding"] is None
    assert [item["web_group_id"] for item in state_one["bindings"]] == ["web-a"]


def test_locate_requires_current_version_and_ack_updates_selection() -> None:
    web_link.reset_store()
    client = _client()
    session = _new_session(client)
    sid = session["session_id"]
    browser = {"X-PAE-Link-Token": session["browser_token"]}
    client.post(
        f"/api/v1/web-link/sessions/{sid}/poll",
        headers=browser,
        json={"client_version": 2, "context": _context("web-a")},
    )
    agent = {"X-PAE-Link-Token": _claim(client, session["pair_code"])["agent_token"]}
    client.post(
        f"/api/v1/web-link/sessions/{sid}/bind",
        headers=agent,
        json={"web_group_id": "web-a", "local_group": "local-a"},
    )

    stale = client.post(
        f"/api/v1/web-link/sessions/{sid}/locate",
        headers=agent,
        json={"expected_version": 1, "target": {"op": "MatMul"}},
    )
    assert stale.status_code == 409
    assert stale.json()["error"]["code"] == "stale_selection"
    assert stale.json()["error"]["details"]["current_version"] == 2

    created = client.post(
        f"/api/v1/web-link/sessions/{sid}/locate",
        headers=agent,
        json={"expected_version": 2, "target": {"card": {"index": 0}, "chunkK": 2, "op": "MatMul"}},
    )
    assert created.status_code == 200, created.text
    request_id = created.json()["request_id"]

    polled = client.post(
        f"/api/v1/web-link/sessions/{sid}/poll",
        headers=browser,
        json={"client_version": 2},
    ).json()
    command = polled["pending_command"]
    assert command["request_id"] == request_id
    assert command["expected_version"] == 2
    assert command["target"]["chunkK"] == 2

    pending = client.get(f"/api/v1/web-link/sessions/{sid}/commands/{request_id}", headers=agent).json()
    assert pending["status"] == "pending"

    changed = _context("web-a", chunkK=2, passIdx=3)
    ack = client.post(
        f"/api/v1/web-link/sessions/{sid}/commands/{request_id}/ack",
        headers=browser,
        json={"ok": True, "client_version": 3, "context": changed},
    )
    assert ack.status_code == 200, ack.text
    done = client.get(f"/api/v1/web-link/sessions/{sid}/commands/{request_id}", headers=agent).json()
    assert done["status"] == "done"
    assert done["result"]["ok"] is True
    state = client.get(f"/api/v1/web-link/sessions/{sid}/state", headers=agent).json()
    assert state["selection_version"] == 3
    assert state["context"]["selection"]["chunkK"] == 2

    second_ack = client.post(
        f"/api/v1/web-link/sessions/{sid}/commands/{request_id}/ack",
        headers=browser,
        json={"ok": True, "client_version": 3, "context": changed},
    )
    assert second_ack.status_code == 409
    assert second_ack.json()["error"]["code"] == "already_acked"

    old_again = client.post(
        f"/api/v1/web-link/sessions/{sid}/locate",
        headers=agent,
        json={"expected_version": 2, "target": {"op": "MatMul"}},
    )
    assert old_again.status_code == 409
    assert old_again.json()["error"]["code"] == "stale_selection"


def test_rejected_ack_keeps_new_selection_and_returns_target_error() -> None:
    web_link.reset_store()
    client = _client()
    session = _new_session(client)
    sid = session["session_id"]
    browser = {"X-PAE-Link-Token": session["browser_token"]}
    client.post(
        f"/api/v1/web-link/sessions/{sid}/poll",
        headers=browser,
        json={"client_version": 4, "context": _context("web-a")},
    )
    agent = {"X-PAE-Link-Token": _claim(client, session["pair_code"])["agent_token"]}
    created = client.post(
        f"/api/v1/web-link/sessions/{sid}/locate",
        headers=agent,
        json={"expected_version": 4, "target": {"chunkK": 9}},
    )
    request_id = created.json()["request_id"]
    client.post(f"/api/v1/web-link/sessions/{sid}/poll", headers=browser, json={"client_version": 4})

    ack = client.post(
        f"/api/v1/web-link/sessions/{sid}/commands/{request_id}/ack",
        headers=browser,
        json={
            "ok": False,
            "code": "target_missing",
            "message": "网页当前数据集中没有这个 chunk",
            "client_version": 5,
            "context": _context("web-a", chunkK=1),
        },
    )
    assert ack.status_code == 200, ack.text
    done = client.get(f"/api/v1/web-link/sessions/{sid}/commands/{request_id}", headers=agent).json()
    assert done["result"] == {"ok": False, "code": "target_missing", "message": "网页当前数据集中没有这个 chunk"}
    state = client.get(f"/api/v1/web-link/sessions/{sid}/state", headers=agent).json()
    assert state["selection_version"] == 5
    assert state["context"]["selection"]["chunkK"] == 1


def test_disconnected_browser_rejects_locate_and_reconnect_restores() -> None:
    web_link.reset_store(browser_timeout_s=0.05, command_timeout_s=0.2)
    client = _client()
    session = _new_session(client)
    sid = session["session_id"]
    browser = {"X-PAE-Link-Token": session["browser_token"]}
    client.post(
        f"/api/v1/web-link/sessions/{sid}/poll",
        headers=browser,
        json={"client_version": 1, "context": _context("web-a")},
    )
    agent = {"X-PAE-Link-Token": _claim(client, session["pair_code"])["agent_token"]}
    time.sleep(0.1)
    offline = client.post(
        f"/api/v1/web-link/sessions/{sid}/locate",
        headers=agent,
        json={"expected_version": 1, "target": {"op": "MatMul"}},
    )
    assert offline.status_code == 409
    assert offline.json()["error"]["code"] == "web_disconnected"

    client.post(f"/api/v1/web-link/sessions/{sid}/poll", headers=browser, json={"client_version": 1})
    created = client.post(
        f"/api/v1/web-link/sessions/{sid}/locate",
        headers=agent,
        json={"expected_version": 1, "target": {"op": "MatMul"}},
    )
    assert created.status_code == 200, created.text


def test_context_drops_unknown_fields_and_rejects_oversize_body() -> None:
    web_link.reset_store()
    client = _client()
    session = _new_session(client)
    sid = session["session_id"]
    browser = {"X-PAE-Link-Token": session["browser_token"]}
    raw = _context("web-a")
    raw["raw_trace"] = "SECRET RAW TRACE"
    raw["card"]["kernels"] = ["SECRET"]
    raw["selection"]["raw_rows"] = [[1, 2, 3]]
    polled = client.post(
        f"/api/v1/web-link/sessions/{sid}/poll",
        headers=browser,
        json={"client_version": 1, "context": raw},
    )
    assert polled.status_code == 200, polled.text
    assert "SECRET" not in polled.text
    state = client.get(f"/api/v1/web-link/sessions/{sid}/state", headers=browser).json()
    assert "raw_trace" not in state["context"]
    assert "kernels" not in state["context"]["card"]
    assert "raw_rows" not in state["context"]["selection"]

    huge = client.post(
        f"/api/v1/web-link/sessions/{sid}/poll",
        headers=browser,
        json={"client_version": 2, "context": {"group_id": "web-a", "group_name": "x" * 40000}},
    )
    assert huge.status_code in (400, 413)
    assert huge.json()["ok"] is False


def test_context_keeps_whitelisted_page_state_and_bounded_actions() -> None:
    web_link.reset_store()
    client = _client()
    session = _new_session(client)
    sid = session["session_id"]
    browser = {"X-PAE-Link-Token": session["browser_token"]}
    raw = _context("web-a")
    raw["page"] = {"id": "workload-analysis", "title": "伪造标题", "route": "#workload-analysis"}
    raw["page_state"] = {
        "ready": True,
        "dataset_id": "ds-web-a",
        "selection": {"kind": "chunk", "chunkK": 1, "raw_rows": [[1, 2]]},
        "raw_trace": "SECRET RAW TRACE",
        "path": "C:\\secret\\trace.csv",
    }
    raw["recent_actions"] = [
        {
            "kind": "navigate",
            "at": 1700000000000 + index,
            "page_id": "workload-analysis",
            "title": "伪造标题",
            "summary": "动作 %d" % index,
            "token": "SECRET",
        }
        for index in range(10)
    ] + [
        {"kind": "unknown_kind", "at": 1700000000000, "page_id": "workload-analysis", "summary": "x"},
        {"kind": "navigate", "at": 1700000000000, "page_id": "evil-page", "summary": "x"},
    ]
    polled = client.post(
        f"/api/v1/web-link/sessions/{sid}/poll",
        headers=browser,
        json={"client_version": 1, "context": raw},
    )
    assert polled.status_code == 200, polled.text
    assert "SECRET" not in polled.text
    state = client.get(f"/api/v1/web-link/sessions/{sid}/state", headers=browser).json()
    context = state["context"]
    assert context["page"] == {
        "id": "workload-analysis",
        "title": "AI负载分析",
        "route": "#workload-analysis",
    }
    assert context["page_state"]["selection"] == {"kind": "chunk", "chunkK": 1}
    assert "raw_trace" not in context["page_state"]
    assert "path" not in context["page_state"]
    actions = context["recent_actions"]
    assert len(actions) == 8
    assert [item["summary"] for item in actions] == ["动作 %d" % index for index in range(2, 10)]
    assert all(item["title"] == "AI负载分析" for item in actions)
    assert all("token" not in item for item in actions)

    unknown = _context("web-a")
    unknown["page"] = {"id": "evil-page", "title": "x", "route": "#evil-page"}
    unknown["page_state"] = {"ready": True, "secret": "SECRET"}
    second = client.post(
        f"/api/v1/web-link/sessions/{sid}/poll",
        headers=browser,
        json={"client_version": 2, "context": unknown},
    )
    assert second.status_code == 200, second.text
    state = client.get(f"/api/v1/web-link/sessions/{sid}/state", headers=browser).json()
    assert "page" not in state["context"]
    assert "page_state" not in state["context"]
    assert "SECRET" not in second.text


def test_context_keeps_whitelisted_param_action_changes() -> None:
    web_link.reset_store()
    client = _client()
    session = _new_session(client)
    sid = session["session_id"]
    browser = {"X-PAE-Link-Token": session["browser_token"]}
    raw = _context("web-a")
    raw["recent_actions"] = [
        {
            "kind": "scheduler_params",
            "at": 1700000000000,
            "page_id": "vllm-scheduler",
            "summary": "修改调度参数",
            "changes": [
                {"key": "mnbt", "before": 4096, "after": 8192, "extra": "SECRET"},
                {"key": "chunked", "before": False, "after": True},
                {"key": "p_parallel.tp", "before": 1, "after": 2},
                {"key": "policy", "before": "fcfs", "after": "srf"},
                {"key": "mml", "before": 8192, "after": 4096},
                {"key": "mns", "before": 1, "after": 2},
            ],
        },
        {
            "kind": "memory_params",
            "at": 1700000000001,
            "page_id": "kv-calculator",
            "summary": "修改显存参数",
            "changes": [
                {"key": "input_len", "before": 2048, "after": 4096},
                {"key": "evil", "before": "SECRET", "after": "SECRET"},
                {"key": "model", "before": {"nested": 1}, "after": 2},
            ],
        },
        {
            "kind": "navigate",
            "at": 1700000000002,
            "page_id": "home",
            "summary": "切换页面",
            "changes": [{"key": "mnbt", "before": 1, "after": 2}],
        },
    ]
    polled = client.post(
        f"/api/v1/web-link/sessions/{sid}/poll",
        headers=browser,
        json={"client_version": 1, "context": raw},
    )
    assert polled.status_code == 200, polled.text
    assert "SECRET" not in polled.text
    state = client.get(f"/api/v1/web-link/sessions/{sid}/state", headers=browser).json()
    actions = state["context"]["recent_actions"]
    assert [item["kind"] for item in actions] == ["scheduler_params", "memory_params", "navigate"]
    assert actions[0]["changes"] == [
        {"key": "mnbt", "before": 4096, "after": 8192},
        {"key": "chunked", "before": False, "after": True},
        {"key": "p_parallel.tp", "before": 1, "after": 2},
        {"key": "policy", "before": "fcfs", "after": "srf"},
        {"key": "mml", "before": 8192, "after": 4096},
    ]
    assert actions[1]["changes"] == [{"key": "input_len", "before": 2048, "after": 4096}]
    assert "changes" not in actions[2]


def test_command_is_visible_only_to_its_session_browser() -> None:
    web_link.reset_store()
    client = _client()
    one = _new_session(client)
    two = _new_session(client)
    one_browser = {"X-PAE-Link-Token": one["browser_token"]}
    two_browser = {"X-PAE-Link-Token": two["browser_token"]}
    client.post(
        f"/api/v1/web-link/sessions/{one['session_id']}/poll",
        headers=one_browser,
        json={"client_version": 1, "context": _context("web-a")},
    )
    one_agent = {"X-PAE-Link-Token": _claim(client, one["pair_code"])["agent_token"]}
    client.post(
        f"/api/v1/web-link/sessions/{one['session_id']}/locate",
        headers=one_agent,
        json={"expected_version": 1, "target": {"op": "MatMul"}},
    )
    other = client.post(
        f"/api/v1/web-link/sessions/{two['session_id']}/poll",
        headers=two_browser,
        json={"client_version": 1, "context": _context("web-b")},
    ).json()
    assert other["pending_command"] is None
    assert other["selection_version"] == 1


def test_locate_target_keeps_selection_kind_and_dataset_identity() -> None:
    web_link.reset_store()
    client = _client()
    session = _new_session(client)
    sid = session["session_id"]
    browser = {"X-PAE-Link-Token": session["browser_token"]}
    client.post(
        f"/api/v1/web-link/sessions/{sid}/poll",
        headers=browser,
        json={"client_version": 1, "context": _context("web-a")},
    )
    agent = {"X-PAE-Link-Token": _claim(client, session["pair_code"])["agent_token"]}
    target = {
        "kind": "layer",
        "datasetId": "ds-web-a",
        "card": {"index": 0, "label": "tp1·ep1·rank0"},
        "passIdx": 4,
        "chunkK": 2,
        "layerJ": 7,
        "layer": 7,
        "w0": 12,
        "op": "MatMul",
        "raw_rows": [[1, 2, 3]],
        "not_allowed": "SECRET",
    }
    created = client.post(
        f"/api/v1/web-link/sessions/{sid}/locate",
        headers=agent,
        json={"expected_version": 1, "target": target},
    )
    assert created.status_code == 200, created.text
    request_id = created.json()["request_id"]
    polled = client.post(
        f"/api/v1/web-link/sessions/{sid}/poll",
        headers=browser,
        json={"client_version": 1},
    ).json()
    kept = polled["pending_command"]["target"]
    assert kept["kind"] == "layer"
    assert kept["datasetId"] == "ds-web-a"
    assert kept["layerJ"] == 7 and kept["layer"] == 7
    assert kept["chunkK"] == 2 and kept["w0"] == 12
    assert "raw_rows" not in kept and "not_allowed" not in kept


def test_stale_ack_redelivers_command_instead_of_leaving_it_pending_forever() -> None:
    web_link.reset_store()
    client = _client()
    session = _new_session(client)
    sid = session["session_id"]
    browser = {"X-PAE-Link-Token": session["browser_token"]}
    client.post(
        f"/api/v1/web-link/sessions/{sid}/poll",
        headers=browser,
        json={"client_version": 3, "context": _context("web-a")},
    )
    agent = {"X-PAE-Link-Token": _claim(client, session["pair_code"])["agent_token"]}
    created = client.post(
        f"/api/v1/web-link/sessions/{sid}/locate",
        headers=agent,
        json={"expected_version": 3, "target": {"kind": "pass", "passIdx": 1}},
    )
    request_id = created.json()["request_id"]
    first = client.post(f"/api/v1/web-link/sessions/{sid}/poll", headers=browser, json={"client_version": 3}).json()
    assert first["pending_command"]["request_id"] == request_id

    stale = client.post(
        f"/api/v1/web-link/sessions/{sid}/commands/{request_id}/ack",
        headers=browser,
        json={"ok": True, "client_version": 2, "context": _context("web-a")},
    )
    assert stale.status_code == 409
    assert stale.json()["error"]["code"] == "stale_client_version"
    pending = client.get(f"/api/v1/web-link/sessions/{sid}/commands/{request_id}", headers=agent).json()
    assert pending["status"] == "pending"
    again = client.post(f"/api/v1/web-link/sessions/{sid}/poll", headers=browser, json={"client_version": 3}).json()
    assert again["pending_command"]["request_id"] == request_id


def _mcp(status: str, local_group: str, registered: bool = True, **extra) -> dict:
    data = {"status": status, "local_group": local_group, "registered": registered}
    data.update(extra)
    return data


def test_context_mcp_summary_is_whitelisted_and_drops_secrets() -> None:
    web_link.reset_store()
    client = _client()
    session = _new_session(client)
    sid = session["session_id"]
    browser = {"X-PAE-Link-Token": session["browser_token"]}
    context = _context("gweb1")
    context["mcp"] = _mcp(
        "ready",
        "gweb1",
        registered=True,
        root_id="root-1",
        root_name="测试根",
        error="x" * 500,
        secret_token="SECRET",
    )
    client.post(
        f"/api/v1/web-link/sessions/{sid}/poll",
        headers=browser,
        json={"client_version": 1, "context": context},
    )
    state = client.get(f"/api/v1/web-link/sessions/{sid}/state", headers=browser).json()
    summary = state["context"]["mcp"]
    assert summary["status"] == "ready"
    assert summary["local_group"] == "gweb1"
    assert summary["registered"] is True
    assert summary["root_id"] == "root-1"
    assert len(summary["error"]) <= 200
    assert "SECRET" not in state["context"]["mcp"]
    assert "secret_token" not in state["context"]["mcp"]


def test_auto_binding_only_for_ready_registered_matching_group() -> None:
    web_link.reset_store()
    client = _client()
    session = _new_session(client)
    sid = session["session_id"]
    browser = {"X-PAE-Link-Token": session["browser_token"]}
    agent = {"X-PAE-Link-Token": _claim(client, session["pair_code"])["agent_token"]}
    cases = [
        (_mcp("needs_auth", "gweb1"), None),
        (_mcp("ready", "gweb1", registered=False), None),
        (_mcp("ready", "gother", registered=True), None),
        (_mcp("ready", "gweb1", registered=True, root_id="root-1", root_name="根"), "gweb1"),
    ]
    version = 0
    for summary, expected_local in cases:
        version += 1
        context = _context("gweb1")
        context["mcp"] = summary
        polled = client.post(
            f"/api/v1/web-link/sessions/{sid}/poll",
            headers=browser,
            json={"client_version": version, "context": context},
        )
        assert polled.status_code == 200, polled.text
        state = client.get(f"/api/v1/web-link/sessions/{sid}/state", headers=agent).json()
        if expected_local is None:
            assert state["binding"] is None
        else:
            assert state["binding"]["local_group"] == expected_local
            assert state["binding"]["source"] == "auto"
            assert state["binding"]["root_id"] == "root-1"
        assert state["bindings"] == ([state["binding"]] if expected_local else [])


def test_auto_binding_does_not_override_manual_and_is_removed_on_failure() -> None:
    web_link.reset_store()
    client = _client()
    session = _new_session(client)
    sid = session["session_id"]
    browser = {"X-PAE-Link-Token": session["browser_token"]}
    agent = {"X-PAE-Link-Token": _claim(client, session["pair_code"])["agent_token"]}
    context = _context("gweb1")
    context["mcp"] = _mcp("ready", "gweb1")
    client.post(
        f"/api/v1/web-link/sessions/{sid}/poll",
        headers=browser,
        json={"client_version": 1, "context": context},
    )
    manual = client.post(
        f"/api/v1/web-link/sessions/{sid}/bind",
        headers=agent,
        json={"web_group_id": "gweb1", "local_group": "local-manual"},
    )
    assert manual.status_code == 200, manual.text
    assert manual.json()["binding"]["source"] == "manual"

    context2 = _context("gweb1")
    context2["mcp"] = _mcp("failed", "gweb1", registered=False, error="复制失败")
    client.post(
        f"/api/v1/web-link/sessions/{sid}/poll",
        headers=browser,
        json={"client_version": 2, "context": context2},
    )
    state = client.get(f"/api/v1/web-link/sessions/{sid}/state", headers=agent).json()
    assert state["binding"]["local_group"] == "local-manual"
    assert state["binding"]["source"] == "manual"


def test_auto_binding_removed_when_group_switches_to_unready() -> None:
    web_link.reset_store()
    client = _client()
    session = _new_session(client)
    sid = session["session_id"]
    browser = {"X-PAE-Link-Token": session["browser_token"]}
    agent = {"X-PAE-Link-Token": _claim(client, session["pair_code"])["agent_token"]}
    context = _context("gweb1")
    context["mcp"] = _mcp("ready", "gweb1")
    client.post(
        f"/api/v1/web-link/sessions/{sid}/poll",
        headers=browser,
        json={"client_version": 1, "context": context},
    )
    assert client.get(f"/api/v1/web-link/sessions/{sid}/state", headers=agent).json()["binding"]["source"] == "auto"
    context2 = _context("gweb2")
    context2["mcp"] = _mcp("needs_root", "gweb2")
    client.post(
        f"/api/v1/web-link/sessions/{sid}/poll",
        headers=browser,
        json={"client_version": 2, "context": context2},
    )
    state = client.get(f"/api/v1/web-link/sessions/{sid}/state", headers=agent).json()
    assert state["binding"] is None
    assert [item["web_group_id"] for item in state["bindings"]] == ["gweb1"]
    assert state["bindings"][0]["source"] == "auto"


def test_switching_data_root_revokes_old_pairing_bindings_and_commands() -> None:
    web_link.reset_store()
    client = _client()
    session = _new_session(client)
    url = f"/api/v1/web-link/sessions/{session['session_id']}"
    browser = {"X-PAE-Link-Token": session["browser_token"]}
    context = _context("gweb1")
    context["mcp"] = _mcp("ready", "gweb1", root_id="root-1")
    assert client.post(f"{url}/poll", headers=browser, json={"client_version": 1, "context": context}).status_code == 200
    agent = {"X-PAE-Link-Token": _claim(client, session["pair_code"])["agent_token"]}
    assert client.post(f"{url}/bind", headers=agent, json={"local_group": "old-group"}).status_code == 200
    queued = client.post(f"{url}/locate", headers=agent, json={"expected_version": 1, "target": {"kind": "file"}})
    assert queued.status_code == 200, queued.text

    context["mcp"] = _mcp("registering", "gweb1", registered=False)
    assert client.post(f"{url}/poll", headers=browser, json={"client_version": 2, "context": context}).json()["paired"]
    context["mcp"] = _mcp("registering", "gweb1", registered=False, root_id="root-2")
    changed = client.post(f"{url}/poll", headers=browser, json={"client_version": 3, "context": context}).json()
    assert client.get(f"{url}/state", headers=agent).status_code == 401
    assert changed["paired"] is False and changed["binding"] is None and changed["pending_command"] is None
    assert changed["pair_code"] and changed["pair_code"] != session["pair_code"]
    assert client.post("/api/v1/web-link/claim", json={"code": session["pair_code"]}).status_code == 404

    wrong_root = client.post("/api/v1/web-link/claim", json={"code": changed["pair_code"], "root_id": "root-1"})
    assert wrong_root.status_code == 409 and wrong_root.json()["error"]["code"] == "web_root_mismatch"
    new_claim = client.post("/api/v1/web-link/claim", json={"code": changed["pair_code"], "root_id": "root-2"})
    assert new_claim.status_code == 200, new_claim.text
    new_agent = {"X-PAE-Link-Token": new_claim.json()["agent_token"]}
    context["mcp"] = _mcp("ready", "gweb1", root_id="root-2")
    registered = client.post(f"{url}/poll", headers=browser, json={"client_version": 4, "context": context}).json()
    assert registered["paired"] and registered["binding"]["root_id"] == "root-2"
    state = client.get(f"{url}/state", headers=new_agent).json()
    assert state["bindings"] == [registered["binding"]]
    command_id = queued.json()["request_id"]
    assert client.get(f"{url}/commands/{command_id}", headers=new_agent).status_code == 404


def _workbench_context(group_id: str, page_id: str, version: int = 1) -> dict:
    context = _context(group_id)
    context["page"] = {"id": page_id, "title": page_id, "route": "#" + page_id}
    context["page_state"] = {"ready": True}
    context["workbench"] = {
        "ready": True,
        "groups": [
            {
                "id": group_id,
                "name": "数据组 " + group_id,
                "sources": [
                    {"type": "log", "name": "log2.log"},
                    {"type": "plot", "name": "gsm8kdataset_plot.html"},
                    {"type": "host", "name": "sample.ftrace"},
                    {"type": "evil", "name": "C:/secret/path.txt"},
                ],
                "mcp": _mcp("needs_root", group_id, registered=False),
            },
            {
                "id": "gweb-2",
                "name": "数据组 gweb-2",
                "sources": [{"type": "stats", "name": "aisbench.log"}],
                "mcp": _mcp("ready", "gweb-2", root_id="root-1"),
            },
        ],
    }
    return context


def test_context_keeps_workbench_mounts_without_local_root() -> None:
    web_link.reset_store()
    client = _client()
    session = _new_session(client)
    sid = session["session_id"]
    browser = {"X-PAE-Link-Token": session["browser_token"]}
    client.post(
        f"/api/v1/web-link/sessions/{sid}/poll",
        headers=browser,
        json={"client_version": 1, "context": _workbench_context("web-a", "vllm-scheduler")},
    )
    agent = {"X-PAE-Link-Token": _claim(client, session["pair_code"])["agent_token"]}
    state_response = client.get(f"/api/v1/web-link/sessions/{sid}/state", headers=agent)
    state = state_response.json()
    wb = state["context"]["workbench"]
    assert wb["ready"] is True
    assert len(wb["groups"]) == 2
    group = wb["groups"][0]
    assert group["id"] == "web-a"
    assert group["name"] == "数据组 web-a"
    types = [(item["type"], item["name"]) for item in group["sources"]]
    assert ("log", "log2.log") in types
    assert ("plot", "gsm8kdataset_plot.html") in types
    assert ("host", "sample.ftrace") in types
    assert ("evil", "C:/secret/path.txt") not in types, "非白名单源类型必须丢弃"
    assert group["mcp"]["status"] == "needs_root"
    assert group["mcp"]["registered"] is False
    second = wb["groups"][1]
    assert second["sources"] == [{"type": "stats", "name": "aisbench.log"}]
    assert second["mcp"]["status"] == "ready"
    assert "log2.log" in state_response.text and "gsm8kdataset_plot.html" in state_response.text
    assert "C:/secret" not in state_response.text and "sample.ftrace" in state_response.text


def test_apply_params_lifecycle_keeps_exact_value_and_rejects_stale_or_group_switch() -> None:
    web_link.reset_store()
    client = _client()
    session = _new_session(client)
    sid = session["session_id"]
    browser = {"X-PAE-Link-Token": session["browser_token"]}
    context = _workbench_context("web-a", "vllm-scheduler")
    context["page_state"] = {
        "ready": True, "dataset": "4096_128", "pd_mode": "colocated",
        "params": {"mnbt": 8192, "mns": 256, "client_c": 64, "mode": "closed"},
        "metrics": {"ttft_mean": 1.2},
    }
    assert client.post(
        f"/api/v1/web-link/sessions/{sid}/poll",
        headers=browser,
        json={"client_version": 2, "context": context},
    ).status_code == 200
    agent = {"X-PAE-Link-Token": _claim(client, session["pair_code"])["agent_token"]}

    stale = client.post(
        f"/api/v1/web-link/sessions/{sid}/apply",
        headers=agent,
        json={"kind": "scheduler_params", "expected_version": 1, "params": {"mnbt": 8888}},
    )
    assert stale.status_code == 409
    assert stale.json()["error"]["code"] == "stale_selection"

    group_switch = client.post(
        f"/api/v1/web-link/sessions/{sid}/apply",
        headers=agent,
        json={
            "kind": "scheduler_params", "expected_version": 2,
            "expected_group_id": "web-z", "params": {"mnbt": 8888},
        },
    )
    assert group_switch.status_code == 409
    assert group_switch.json()["error"]["code"] == "group_mismatch"
    assert group_switch.json()["error"]["details"]["current_group_id"] == "web-a"

    created = client.post(
        f"/api/v1/web-link/sessions/{sid}/apply",
        headers=agent,
        json={
            "kind": "scheduler_params", "expected_version": 2,
            "expected_group_id": "web-a",
            "params": {"mnbt": 8888, "client_c": 64, "mode": "closed"},
        },
    )
    assert created.status_code == 200, created.text
    request_id = created.json()["request_id"]
    assert created.json()["kind"] == "scheduler_params"
    assert created.json()["web_group_id"] == "web-a"

    polled = client.post(
        f"/api/v1/web-link/sessions/{sid}/poll",
        headers=browser,
        json={"client_version": 2},
    ).json()
    command = polled["pending_command"]
    assert command["request_id"] == request_id
    assert command["kind"] == "scheduler_params"
    assert command["params"]["mnbt"] == 8888
    assert command["params"]["mode"] == "closed"
    assert command["expected_group_id"] == "web-a"
    assert command["target"] is None

    receipt = {
        "ready": True,
        "params": {"mnbt": 8888, "mns": 256, "client_c": 64, "mode": "closed", "kv_tokens": 1000000},
        "metrics": {"done": 512, "preempts": 3, "ttft_mean": 0.42, "ttft_p90": 0.9, "tpot_mean": 0.03},
        "dataset": "4096_128",
        "pd_mode": "colocated",
        "precision": "scheduler",
        "error": None,
    }
    ack = client.post(
        f"/api/v1/web-link/sessions/{sid}/commands/{request_id}/ack",
        headers=browser,
        json={"client_version": 3, "context": context, "ok": True, "applied": receipt},
    )
    assert ack.status_code == 200, ack.text
    assert ack.json()["status"] == "done"

    done_response = client.get(f"/api/v1/web-link/sessions/{sid}/commands/{request_id}", headers=agent)
    done = done_response.json()
    assert done["status"] == "done"
    assert done["result"]["ok"] is True
    applied = done["result"]["applied"]
    assert applied["params"]["mnbt"] == 8888, "精确值不能被滑块步长舍入"
    assert applied["metrics"]["done"] == 512
    assert applied["metrics"]["preempts"] == 3
    assert applied["metrics"]["ttft_mean"] == 0.42
    assert applied["precision"] == "scheduler"
    assert session["browser_token"] not in done_response.text
    assert agent["X-PAE-Link-Token"] not in done_response.text


def test_apply_params_cleans_params_and_keeps_page_rejected_ack() -> None:
    web_link.reset_store()
    client = _client()
    session = _new_session(client)
    sid = session["session_id"]
    browser = {"X-PAE-Link-Token": session["browser_token"]}
    context = _workbench_context("web-a", "vllm-scheduler")
    assert client.post(
        f"/api/v1/web-link/sessions/{sid}/poll",
        headers=browser,
        json={"client_version": 1, "context": context},
    ).status_code == 200
    agent = {"X-PAE-Link-Token": _claim(client, session["pair_code"])["agent_token"]}

    bad_kind = client.post(
        f"/api/v1/web-link/sessions/{sid}/apply",
        headers=agent,
        json={"kind": "delete_everything", "expected_version": 1, "params": {}},
    )
    assert bad_kind.status_code == 400 and bad_kind.json()["error"]["code"] == "invalid_kind"

    empty = client.post(
        f"/api/v1/web-link/sessions/{sid}/apply",
        headers=agent,
        json={"kind": "scheduler_params", "expected_version": 1, "params": {"exec": "rm -rf"}},
    )
    assert empty.status_code == 400 and empty.json()["error"]["code"] == "invalid_params"

    only_unknown = client.post(
        f"/api/v1/web-link/sessions/{sid}/apply",
        headers=agent,
        json={"kind": "memory_params", "expected_version": 1, "params": {"mnbt": 8888}},
    )
    assert only_unknown.status_code == 400 and only_unknown.json()["error"]["code"] == "invalid_params"

    valid = client.post(
        f"/api/v1/web-link/sessions/{sid}/apply",
        headers=agent,
        json={
            "kind": "memory_params", "expected_version": 1,
            "expected_group_id": "web-a",
            "params": {"model": "Qwen3-32B", "tp": 2, "num_npus": 2},
        },
    )
    assert valid.status_code == 200, valid.text
    request_id = valid.json()["request_id"]

    # 点号键并入并行嵌套（scheduler 域）
    nested = client.post(
        f"/api/v1/web-link/sessions/{sid}/apply",
        headers=agent,
        json={
            "kind": "scheduler_params", "expected_version": 1,
            "expected_group_id": "web-a",
            "params": {"mnbt": 4096, "p_parallel.dp": 1, "p_parallel.tp": 2, "d_parallel.tp": 2},
        },
    )
    assert nested.status_code == 200, nested.text
    nested_id = nested.json()["request_id"]

    polled = client.post(
        f"/api/v1/web-link/sessions/{sid}/poll",
        headers=browser,
        json={"client_version": 1},
    ).json()
    command = polled["pending_command"]
    assert command["request_id"] == request_id
    assert command["kind"] == "memory_params"
    assert command["params"]["model"] == "Qwen3-32B"
    assert command["params"]["tp"] == 2 and command["params"]["num_npus"] == 2

    # 页面拒绝（如不在目标页）：回执带 ok:false + code，命令状态 done 但 result.ok=False
    rejected = client.post(
        f"/api/v1/web-link/sessions/{sid}/commands/{request_id}/ack",
        headers=browser,
        json={
            "client_version": 2, "context": context,
            "ok": False, "code": "page_not_ready", "message": "网页不在显存计算页",
        },
    )
    assert rejected.status_code == 200, rejected.text
    done = client.get(f"/api/v1/web-link/sessions/{sid}/commands/{request_id}", headers=agent).json()
    assert done["result"]["ok"] is False
    assert done["result"]["code"] == "page_not_ready"
    assert done["result"]["message"] == "网页不在显存计算页"

    polled2 = client.post(
        f"/api/v1/web-link/sessions/{sid}/poll",
        headers=browser,
        json={"client_version": 3, "context": context},
    ).json()
    nested_command = polled2["pending_command"]
    assert nested_command["request_id"] == nested_id
    assert nested_command["kind"] == "scheduler_params"
    assert nested_command["params"]["p_parallel"] == {"dp": 1, "tp": 2}
    assert nested_command["params"]["d_parallel"] == {"tp": 2}
    assert "p_parallel.dp" not in nested_command["params"]


def test_unpaired_mode_requires_explicit_switch_and_adopts_online_session() -> None:
    import os

    web_link.reset_store()
    client = _client()
    session = _new_session(client)
    sid = session["session_id"]
    browser = {"X-PAE-Link-Token": session["browser_token"]}
    client.post(
        f"/api/v1/web-link/sessions/{sid}/poll",
        headers=browser,
        json={"client_version": 1, "context": _context("web-a")},
    )

    os.environ.pop("PAE_WEB_LINK_ALLOW_UNPAIRED", None)
    disabled = client.get("/api/v1/web-link/sessions")
    assert disabled.status_code == 403
    assert disabled.json()["error"]["code"] == "unpaired_disabled"
    assert client.post(f"/api/v1/web-link/sessions/{sid}/adopt").status_code == 403

    os.environ["PAE_WEB_LINK_ALLOW_UNPAIRED"] = "1"
    try:
        listed = client.get("/api/v1/web-link/sessions")
        assert listed.status_code == 200, listed.text
        summaries = listed.json()["sessions"]
        assert any(item["session_id"] == sid for item in summaries), summaries
        # 摘要只含元数据，不含浏览器/agent 令牌
        assert session["browser_token"] not in listed.text
        assert "agent_token" not in listed.text

        adopted = client.post(f"/api/v1/web-link/sessions/{sid}/adopt")
        assert adopted.status_code == 200, adopted.text
        token = adopted.json()["agent_token"]
        assert token and token not in listed.text
        agent = {"X-PAE-Link-Token": token}
        state = client.get(f"/api/v1/web-link/sessions/{sid}/state", headers=agent)
        assert state.status_code == 200, state.text
        assert state.json()["context"]["group_id"] == "web-a"
        assert state.json()["agent_name"] == "pae-mcp-local"
        # 接管后可直接下发指令
        created = client.post(
            f"/api/v1/web-link/sessions/{sid}/locate",
            headers=agent,
            json={"expected_version": 1, "target": {"kind": "pass", "passIdx": 0}},
        )
        assert created.status_code == 200, created.text
    finally:
        os.environ.pop("PAE_WEB_LINK_ALLOW_UNPAIRED", None)


if __name__ == "__main__":
    checks = [
        test_claim_then_context_and_used_code_is_invalid,
        test_regenerate_pair_code_keeps_connection_and_binding_until_replacement,
        test_regenerate_pair_code_is_scoped_to_one_session,
        test_binding_requires_current_web_group_and_is_session_scoped,
        test_locate_requires_current_version_and_ack_updates_selection,
        test_rejected_ack_keeps_new_selection_and_returns_target_error,
        test_disconnected_browser_rejects_locate_and_reconnect_restores,
        test_context_drops_unknown_fields_and_rejects_oversize_body,
        test_context_keeps_whitelisted_page_state_and_bounded_actions,
        test_context_keeps_whitelisted_param_action_changes,
        test_command_is_visible_only_to_its_session_browser,
        test_locate_target_keeps_selection_kind_and_dataset_identity,
        test_stale_ack_redelivers_command_instead_of_leaving_it_pending_forever,
        test_context_mcp_summary_is_whitelisted_and_drops_secrets,
        test_auto_binding_only_for_ready_registered_matching_group,
        test_auto_binding_does_not_override_manual_and_is_removed_on_failure,
        test_auto_binding_removed_when_group_switches_to_unready,
        test_switching_data_root_revokes_old_pairing_bindings_and_commands,
        test_context_keeps_workbench_mounts_without_local_root,
        test_apply_params_lifecycle_keeps_exact_value_and_rejects_stale_or_group_switch,
        test_apply_params_cleans_params_and_keeps_page_rejected_ack,
        test_unpaired_mode_requires_explicit_switch_and_adopts_online_session,
    ]
    for check in checks:
        check()
    print(f"web_link relay tests passed: {len(checks)}")

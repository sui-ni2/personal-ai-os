from __future__ import annotations

import asyncio
import json
from pathlib import Path
from time import monotonic, sleep

import pytest
from fastapi.testclient import TestClient

from personal_ai_os.governance import GovernanceService
from personal_ai_os.main import create_app
from personal_ai_os.studio_v2_db import StudioV2Database, V2_MIGRATIONS
from personal_ai_os.studio_v2_orchestration import StudioOrchestrationEngine
from personal_ai_os.studio_v2_service import StudioNotFoundError, StudioV2Service
from test_studio_v2_persistence import _csrf_headers

BASE = "/api/v2/studio"


class _StructuredProvider:
    id = "openai"
    models = ("openai-test",)
    configured = True

    def __init__(self, *, private_secret="", think=True, slow=False, gate=None):
        self.calls = []
        self.private_secret = private_secret
        self.think = think
        self.slow = slow
        self.gate = gate

    def describe(self):
        return {"id": self.id, "configured": True, "models": list(self.models)}

    async def stream(self, messages, model):
        self.calls.append((model, messages[0].content, json.loads(messages[1].content)))
        payload = self.calls[-1][2]
        if self.slow and len(self.calls) > 1:
            await asyncio.sleep(0.5)
        if "roster" in payload:
            yield json.dumps({
                "tasks": [{"bot_id": item["id"], "brief": f"检查 {item['name']}", "done_when": "给出一条依据"}
                          for item in payload["roster"]],
                "gate": self.gate,
            })
            return
        prefix = "<think>hidden chain of thought</think>" if self.think else ""
        secret = self.private_secret
        yield f"{prefix}公开交付：{secret}；@Claude 请注意不要递归触发"


def _settle(client, run_id, *, until=("completed", "awaiting_approval", "max_turns_reached", "aborted", "failed")):
    deadline = monotonic() + 8.0
    while monotonic() < deadline:
        run = client.get(f"{BASE}/runs/{run_id}").json()
        if run["status"] in until:
            return run
        sleep(0.03)
    raise AssertionError(f"Run {run_id} did not reach {until}")


def _bootstrap(client):
    return {item["engine_id"]: item for item in client.post(f"{BASE}/bootstrap").json()["bots"]}


def test_v2_to_v3_upgrade_preserves_old_groups_as_mention_and_legacy_messages(tmp_path: Path):
    db_path = tmp_path / "v2.db"
    db = StudioV2Database(db_path)
    with db.connect() as conn:
        for _, sql in V2_MIGRATIONS[:2]:
            conn.executescript(sql)
        conn.execute("CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)")
        conn.executemany("INSERT INTO schema_migrations VALUES (?, 'old')", [(1,), (2,)])
        conn.execute("INSERT INTO v2_bots(id,tenant_id,owner_actor_id,name,name_normalized,engine_id,model_label,created_at,updated_at) VALUES ('b1',?,?,'Bot 1','bot 1','gpt','GPT','now','now')", (db.tenant_id, db.owner_actor_id))
        conn.execute("INSERT INTO v2_bots(id,tenant_id,owner_actor_id,name,name_normalized,engine_id,model_label,created_at,updated_at) VALUES ('b2',?,?,'Bot 2','bot 2','claude','Claude','now','now')", (db.tenant_id, db.owner_actor_id))
        conn.execute("INSERT INTO v2_conversations VALUES ('g1',?,?,'group','Legacy Group',NULL,'now','now')", (db.tenant_id, db.owner_actor_id))
        conn.execute("INSERT INTO v2_conversation_members VALUES ('g1','b1',?,?,0,'now')", (db.tenant_id, db.owner_actor_id))
        conn.execute("INSERT INTO v2_conversation_members VALUES ('g1','b2',?,?,1,'now')", (db.tenant_id, db.owner_actor_id))
        conn.execute("INSERT INTO v2_messages(id,conversation_id,tenant_id,owner_actor_id,author_kind,author_bot_id,text,created_at) VALUES ('m1','g1',?,?,'bot','b1','Legacy text','now')", (db.tenant_id, db.owner_actor_id))
    db.migrate()
    db.migrate()
    assert len(list(tmp_path.glob("v2.db.backup-before-v3-*"))) == 1
    svc = StudioV2Service(db, data_dir=tmp_path)
    msg = svc.list_messages("g1")[0]
    assert msg.thread_kind == "main" and msg.visibility == "primary" and msg.run_id is None
    assert StudioOrchestrationEngine(svc).get_group("g1").mode == "mention"


def test_coordinator_pipeline_mentions_privacy_redaction_and_budget_guard(runtime):
    secret = "PRIVATE_DO_NOT_LEAK_PROMPT"
    stub = _StructuredProvider(private_secret=secret)
    runtime.providers._providers["openai"] = stub
    with TestClient(create_app(runtime=runtime)) as client:
        bots = _bootstrap(client)
        headers = _csrf_headers(client)
        client.patch(f"{BASE}/bots/{bots['claude']['id']}", json={"private_prompt": secret, "expected_updated_at": bots["claude"]["updated_at"]})
        group = client.post(f"{BASE}/groups", json={"name": "协作小组", "member_bot_ids": [bots["gpt"]["id"], bots["claude"]["id"], bots["deepseek"]["id"]]}).json()
        assert client.get(f"{BASE}/conversations/{group['id']}/orchestration").json()["mode"] == "coordinator"

        # Coordinator mode with explicit provider stub.
        started = client.post(f"{BASE}/conversations/{group['id']}/runs", json={"text": "制定接口重构方案", "idempotency_key": "coord-run-1"})
        assert started.status_code == 201, started.text
        assert client.post(f"{BASE}/conversations/{group['id']}/runs", json={"text": "制定接口重构方案", "idempotency_key": "coord-run-1"}).json()["idempotent_replay"] is True
        run = _settle(client, started.json()["run"]["id"])
        assert run["status"] == "completed" and run["current_turn"] == 4
        assert all(secret not in json.dumps(call[2], ensure_ascii=False) for call in stub.calls if "roster" in call[2])
        all_msgs = client.get(f"{BASE}/conversations/{group['id']}/messages").json()
        primary_msgs = client.get(f"{BASE}/conversations/{group['id']}/messages?include_threads=false").json()
        thread_msgs = client.get(f"{BASE}/conversations/{group['id']}/messages?thread_root_id={started.json()['user_message']['id']}").json()
        assert len(thread_msgs) == 3 and all(item["visibility"] == "thread_collapsed" for item in thread_msgs)
        assert len(primary_msgs) == 2 and primary_msgs[-1]["visibility"] == "primary"
        assert all(secret not in item["text"] and "hidden chain of thought" not in item["text"] for item in all_msgs)
        assert client.get(f"{BASE}/conversations/{group['id']}/runs/active").json() is None

        # Explicit @ mention overrides default mode and does not recurse on model "@Claude" output.
        mention_run = client.post(f"{BASE}/conversations/{group['id']}/runs", json={"text": "只让执行专员回应", "mentioned_bot_ids": [bots["deepseek"]["id"]]})
        settled_mention = _settle(client, mention_run.json()["run"]["id"])
        assert settled_mention["mode"] == "mention" and settled_mention["current_turn"] == 1

        # Pipeline mode passes sequential context and concludes on primary stream.
        client.put(f"{BASE}/conversations/{group['id']}/orchestration", json={"mode": "pipeline", "pipeline_bot_ids": [bots["claude"]["id"], bots["deepseek"]["id"]]})
        pipe_run = client.post(f"{BASE}/conversations/{group['id']}/runs", json={"text": "按流水线交付"})
        settled_pipe = _settle(client, pipe_run.json()["run"]["id"])
        assert settled_pipe["status"] == "completed" and settled_pipe["current_turn"] == 2
        pipe_threads = client.get(f"{BASE}/conversations/{group['id']}/messages?thread_root_id={pipe_run.json()['user_message']['id']}").json()
        assert len(pipe_threads) == 1

        # SSE whitelist check.
        events = [line for line in client.get(f"{BASE}/runs/{run['id']}/events").text.splitlines() if line.startswith("data: ")]
        assert events and all(json.loads(line[6:])["type"] in {"run.state", "turn.state", "message.delta", "message.committed", "approval.requested", "approval.resolved"} for line in events)

        # Governance budget block stops provider run.
        GovernanceService(runtime.database).set_budget_policy({"scope_type": "project", "scope_id": "general", "period": "daily", "limit_tokens": 1, "warn_percent": 50, "hard_limit": True})
        blocked = _settle(client, client.post(f"{BASE}/conversations/{group['id']}/runs", json={"text": "超预算调用"}).json()["run"]["id"])
        assert blocked["status"] == "failed" and "预算" in blocked["status_text"]

        # Tenant isolation check.
        raw_db = runtime.settings.data_dir / "studio_v2.db"
        stranger = StudioOrchestrationEngine(StudioV2Service(StudioV2Database(raw_db, tenant_id="other"), data_dir=runtime.settings.data_dir))
        with pytest.raises(StudioNotFoundError):
            stranger.get(run["id"])
        assert headers["x-personal-ai-os-csrf"]


def test_local_fallback_turn_limit_stop_and_typed_approvals(runtime_factory):
    runtime_no_key = runtime_factory()
    runtime_no_key.providers._providers.clear()
    with TestClient(create_app(runtime=runtime_no_key)) as client:
        bots = _bootstrap(client)
        headers = _csrf_headers(client)
        group = client.post(f"{BASE}/groups", json={"name": "本地演示群", "member_bot_ids": [bots["gpt"]["id"], bots["claude"]["id"], bots["deepseek"]["id"]]}).json()

        # Hard turn cap stops cleanly at max_turns=2 without extra model rounds.
        capped = client.post(f"{BASE}/conversations/{group['id']}/runs", json={"text": "受限轮次测试", "max_turns": 2}).json()["run"]
        settled_cap = _settle(client, capped["id"])
        assert settled_cap["status"] == "max_turns_reached" and settled_cap["current_turn"] == 2

        # Tool approval: ask -> pause -> approved executes once and completes; deny skips execution.
        dm = bots["claude"]["dm_conversation_id"]
        client.put(f"{BASE}/bots/{bots['claude']['id']}/tool-policies", json={"policies": [{"source": "builtin", "tool_name": "system.echo"}]}, headers=headers)
        ask_run = client.post(f"{BASE}/conversations/{dm}/runs", json={"text": "回显一次", "tool_request": {"source": "builtin", "tool_name": "system.echo", "arguments": {"message": "safe-echo"}}}, headers=headers)
        assert ask_run.status_code == 201
        paused = _settle(client, ask_run.json()["run"]["id"])
        assert paused["status"] == "awaiting_approval" and paused["pending_approval_id"]
        assert client.post(f"{BASE}/approvals/{paused['pending_approval_id']}/decide", json={"decision": "approved"}).status_code == 403
        assert client.post(f"{BASE}/approvals/{paused['pending_approval_id']}/decide", json={"decision": "approved"}, headers=headers).status_code == 200
        resumed = _settle(client, paused["id"])
        assert resumed["status"] == "completed"
        assert "内置只读参考工具已完成" in client.get(f"{BASE}/conversations/{dm}/messages").json()[-1]["text"]

        # Proposal red-line gate: deferred stops the run cleanly.
        gate_run = client.post(f"{BASE}/conversations/{group['id']}/runs", json={"text": "需要外发确认", "proposal_gate": "external_write"}).json()["run"]
        paused_gate = _settle(client, gate_run["id"])
        assert paused_gate["status"] == "awaiting_approval"
        client.post(f"{BASE}/approvals/{paused_gate['pending_approval_id']}/decide", json={"decision": "deferred"}, headers=headers)
        assert _settle(client, gate_run["id"])["status"] == "aborted"

        # Stop button aborts active run idempotently.
        slow_run = client.post(f"{BASE}/conversations/{group['id']}/runs", json={"text": "中途停止协作"}).json()["run"]
        stopped = client.post(f"{BASE}/runs/{slow_run['id']}/stop").json()
        assert stopped["status"] == "aborted"
        assert client.post(f"{BASE}/runs/{slow_run['id']}/stop").json()["status"] == "aborted"


def test_vision_image_forwarding_and_dm_autotitle(runtime):
    seen_images = []

    class _VisionProvider(_StructuredProvider):
        async def stream(self, messages, model):
            seen_images.append([(img.media_type, img.data_base64, img.name) for img in messages[1].images])
            async for chunk in super().stream(messages, model):
                yield chunk

    runtime.providers._providers["openai"] = _VisionProvider(think=False)
    with TestClient(create_app(runtime=runtime)) as client:
        bots = _bootstrap(client)
        png_bytes = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x02\x00\x00\x00\x90wS\xde"
        media = client.post(f"{BASE}/media", content=png_bytes, headers={"Content-Type": "image/png"}).json()

        thread = client.post(f"{BASE}/bots/{bots['gpt']['id']}/conversations", json={}).json()
        assert thread["name"] == "新对话"

        started = client.post(
            f"{BASE}/conversations/{thread['id']}/runs",
            json={
                "text": "帮我看下这张界面截图的层次重点",
                "attachments": [{"name": "instant.png", "kind": "screenshot", "media_id": media["id"]}],
            },
        )
        assert started.status_code == 201
        settled = _settle(client, started.json()["run"]["id"])
        assert settled["status"] == "completed"
        assert len(seen_images) == 1 and seen_images[0][0][0] == "image/png"
        assert client.get(f"{BASE}/conversations/{thread['id']}").json()["name"] == "帮我看下这张界面截图的层次重点"

        # A marker remains useful as text metadata but never supplies pixels.
        marked = client.post(
            f"{BASE}/conversations/{thread['id']}/runs",
            json={"text": "只记录这个位置", "attachments": [{"name": "画面标记-1200", "kind": "screenshot"}]},
        )
        assert marked.status_code == 201
        assert _settle(client, marked.json()["run"]["id"])["status"] == "completed"
        assert len(seen_images) == 2 and seen_images[1] == []
        assert runtime.providers._providers["openai"].calls[-1][2]["attachments"] == [
            {"name": "画面标记-1200", "kind": "screenshot", "has_image": False}
        ]

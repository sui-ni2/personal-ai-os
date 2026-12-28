"""Studio must not turn a clipped or unfinished provider answer into a completed handoff."""
import json

import httpx
import pytest
from personal_ai_os_providers import OpenAIAdapter

from test_studio_v2_orchestration import BASE, _bootstrap, _settle


def _install_adapter(runtime, monkeypatch, chunks, finish):
    calls = []
    def handler(request):
        calls.append(request.method)
        frames = [{"choices": [{"delta": {"content": chunk}}]} for chunk in chunks]
        if finish:
            frames.append({"choices": [{"delta": {}, "finish_reason": finish}]})
        wire = "".join(f"data: {json.dumps(frame)}\n\n" for frame in frames)
        return httpx.Response(200, text=wire + ("data: [DONE]\n\n" if finish else ""))

    monkeypatch.setitem(runtime.providers._providers, "openai", OpenAIAdapter(
        "synthetic", ("openai-test",), transport=httpx.MockTransport(handler), retry_base_seconds=0))
    return calls


@pytest.mark.parametrize(("chunks", "finish", "completed"), [
    (("short note",), "stop", True),
    (("甲" * 7999, "乙"), "stop", True),
    (("short note",), "length", False),
    (("A" * 8000,), "length", False),
    (("A" * 8000,), "content_filter", False),
    (("A" * 8000,), None, False),
    (("A" * 8001,), "stop", False),
    (("A" * 8000, "乙" * 4), "stop", False),
], ids=["ordinary", "exact-normal-stop", "short-token-limit", "exact-token-limit",
        "exact-content-filter", "exact-missing-terminal", "one-oversize-delta", "overflow-next-delta"])
def test_studio_does_not_commit_unconfirmed_or_clipped_results(client, runtime, monkeypatch, chunks, finish, completed):
    calls = _install_adapter(runtime, monkeypatch, chunks, finish)
    room = _bootstrap(client)["gpt"]["dm_conversation_id"]
    start = client.post(f"{BASE}/conversations/{room}/runs", json={"text": "Write the complete synthetic note."})
    assert start.status_code == 201
    run = _settle(client, start.json()["run"]["id"])
    messages = client.get(f"{BASE}/conversations/{room}/messages").json()
    events = [json.loads(line[6:]) for line in client.get(f"{BASE}/runs/{run['id']}/events").text.splitlines()
              if line.startswith("data: ")]
    usage, = client.get("/api/usage?project_id=general").json()["items"]
    turn, = run["turns"]
    assert calls == ["POST"]
    assert (run["status"], turn["status"], usage["status"]) == (
        ("completed", "completed", "succeeded") if completed else ("failed", "failed", "failed"))
    assert usage["output_tokens"] == sum(len(c.encode()) for c in chunks) // 4
    assert [m["author_kind"] for m in messages] == (["user", "bot"] if completed else ["user"])
    assert [e["type"] for e in events].count("message.committed") == int(completed)
    if completed:
        assert messages[-1]["text"] == "".join(chunks)
    else:
        assert turn["result_message_id"] is None
        assert not any(e["type"] == "message.delta" for e in events)


def test_truncated_pipeline_step_never_dispatches_the_next_partner(client, runtime, monkeypatch):
    calls = _install_adapter(runtime, monkeypatch, ("A" * 8000,), "length")
    bots = _bootstrap(client)
    members = [bots["claude"]["id"], bots["deepseek"]["id"]]
    group = client.post(f"{BASE}/groups", json={"name": "Test handoff", "member_bot_ids": members}).json()
    room = f"{BASE}/conversations/{group['id']}"
    assert client.put(room + "/orchestration", json={"mode": "pipeline", "pipeline_bot_ids": members}).status_code == 200
    start = client.post(room + "/runs", json={"text": "Pass a complete note to the second partner."})
    assert start.status_code == 201
    run = _settle(client, start.json()["run"]["id"])
    assert (run["status"], run["current_turn"], calls) == ("failed", 1, ["POST"])
    assert [m["author_kind"] for m in client.get(room + "/messages").json()] == ["user"]

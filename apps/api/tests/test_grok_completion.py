from __future__ import annotations

import json

import httpx
import pytest
from personal_ai_os_core import Message, MessageRole
from personal_ai_os_providers import GrokAdapter, ProviderError, ProviderToolCall, ProviderTool

MODEL = "grok-test"
SENTINEL = "synthetic-private-provider-detail"


def _stream_body(terminal: str, partial: bool = True) -> str:
    frames = [{"type": "response.created", "response": {"status": "in_progress"}}]
    if partial:
        frames.append({"type": "response.output_text.delta", "delta": "partial text"})
    if terminal != "eof":
        frames.append({
            "type": f"response.{terminal}",
            "response": {
                "status": terminal,
                "incomplete_details": {"reason": SENTINEL},
            },
        })
    return "".join(f"data: {json.dumps(frame)}\n\n" for frame in frames)


def _adapter(terminal: str, *, partial: bool = True):
    requests = []

    def handler(request: httpx.Request) -> httpx.Response:
        requests.append(json.loads(request.content))
        return httpx.Response(200, text=_stream_body(terminal, partial), request=request)

    return GrokAdapter("synthetic-test-key", (MODEL,), retry_base_seconds=0,
                       transport=httpx.MockTransport(handler)), requests


@pytest.mark.asyncio
@pytest.mark.parametrize("tool_followup", [False, True])
@pytest.mark.parametrize("partial", [False, True])
async def test_incomplete_stream_is_nonretryable_and_redacted(tool_followup, partial):
    adapter, requests = _adapter("incomplete", partial=partial)
    messages = [Message(id="m", conversation_id="c", role=MessageRole.USER, content="test")]
    stream = (adapter.stream_after_tool(messages, MODEL, ProviderToolCall("call", "system.echo", {}), {"ok": True})
              if tool_followup else adapter.stream(messages, MODEL))
    deltas = []
    with pytest.raises(ProviderError) as error:
        async for delta in stream:
            deltas.append(delta)
    assert error.value.code == "response_incomplete"
    assert error.value.retryable is False
    assert SENTINEL not in str(error.value)
    assert deltas == (["partial text"] if partial else [])
    assert len(requests) == 1


@pytest.mark.parametrize("terminal", ["completed", "incomplete", "failed", "eof"])
def test_chat_completion_and_settings_boundary(client, runtime, monkeypatch, terminal):
    adapter, requests = _adapter(terminal)
    monkeypatch.setitem(runtime.providers._providers, "grok", adapter)
    runtime.database.set_setting("routing_policy", "FALLBACK_ALLOWED")
    runtime.database.set_setting("fallback_provider", "anthropic")
    runtime.database.set_setting("fallback_model", "anthropic-test")
    assert client.put("/api/budgets", json={
        "scope_type": "project", "scope_id": "general", "period": "daily",
        "limit_tokens": 1000000, "hard_limit": True,
    }).status_code == 200
    result = client.post("/api/chat/stream", json={
        "provider": "grok", "model": MODEL, "project_id": "general",
        "content": "test completion", "allow_fallback": True,
    })
    assert result.status_code == 200
    events = [json.loads(line[6:]) for line in result.text.splitlines() if line.startswith("data: ")]
    assert "partial text" in result.text
    assert "event: routing" not in result.text
    assert SENTINEL not in result.text
    assert len(requests) == 1
    conversation_id = events[-1]["payload"]["conversation_id"]
    messages = client.get(f"/api/conversations/{conversation_id}/messages").json()["items"]
    is_success = terminal == "completed"
    assert events[-1]["status"] == ("succeeded" if is_success else "failed")
    assert ("event: error" in result.text) == (not is_success)
    if terminal == "incomplete":
        assert '"code": "response_incomplete"' in result.text
    assert [m["role"] for m in messages] == (["user", "assistant"] if is_success else ["user"])
    with runtime.database.connect() as connection:
        assert connection.execute("SELECT status FROM execution_runs").fetchone()[0] == ("completed" if is_success else "failed")
        assert connection.execute("SELECT status FROM budget_reservations").fetchone()[0] == ("committed" if is_success else "released")
    check = client.post("/api/providers/grok/check")
    assert check.status_code == 200
    assert check.json()["status"] == ("connected" if is_success else "error")
    assert SENTINEL not in check.text
    assert len(requests) == 2


@pytest.mark.asyncio
@pytest.mark.parametrize("status", ["incomplete", "completed"])
async def test_tool_plan_rejects_explicit_incomplete_response(status):
    calls = []

    def handler(request):
        calls.append(request)
        return httpx.Response(200, json={
            "status": status,
            "incomplete_details": {"reason": SENTINEL},
            "output": [{"type": "function_call", "name": "system_echo", "call_id": "call", "arguments": "{}"}],
        }, request=request)
    adapter = GrokAdapter("synthetic-test-key", (MODEL,), retry_base_seconds=0,
                          transport=httpx.MockTransport(handler))
    messages = [Message(id="m", conversation_id="c", role=MessageRole.USER, content="test")]
    tool = ProviderTool("system.echo", "echo", {"type": "object"})
    if status == "incomplete":
        with pytest.raises(ProviderError) as error:
            await adapter.request_tool(messages, MODEL, tool)
        assert error.value.code == "response_incomplete"
        assert error.value.retryable is False
        assert SENTINEL not in str(error.value)
    else:
        assert (await adapter.request_tool(messages, MODEL, tool)).name == "system.echo"
    assert len(calls) == 1

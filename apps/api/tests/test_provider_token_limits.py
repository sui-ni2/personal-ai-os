from __future__ import annotations

import json

import httpx
import pytest
from personal_ai_os_core import Message, MessageRole
from personal_ai_os_providers import AnthropicAdapter, CompatibleAdapter, OpenAIAdapter, ProviderError, ProviderTool, ProviderToolCall


CASES = [("openai", "length"), ("compatible", "length"),
         ("anthropic", "max_tokens"), ("anthropic", "model_context_window_exceeded")]


def adapter_for(provider, handler):
    cls = {"openai": OpenAIAdapter, "compatible": CompatibleAdapter, "anthropic": AnthropicAdapter}[provider]
    kwargs = {"endpoint": "https://synthetic.invalid/v1/chat/completions"} if provider == "compatible" else {}
    return cls("synthetic-test-key", (f"{provider}-test",), transport=httpx.MockTransport(handler), retry_base_seconds=0, **kwargs)


def frames(provider, reason, partial=True):
    if provider == "anthropic":
        chunks = ([{"type": "content_block_delta", "delta": {"type": "text_delta", "text": "partial"}}] if partial else [])
        chunks += [{"type": "message_delta", "delta": {"stop_reason": reason}}, {"type": "message_stop"}]
        return "".join(f"data: {json.dumps(chunk)}\n\n" for chunk in chunks)
    chunks = ([{"choices": [{"delta": {"content": "partial"}, "finish_reason": None}]}] if partial else [])
    chunks += [{"choices": [{"delta": {}, "finish_reason": reason}]}, {"choices": [], "usage": {"total_tokens": 10}}]
    return "".join(f"data: {json.dumps(chunk)}\n\n" for chunk in chunks) + "data: [DONE]\n\n"


@pytest.mark.asyncio
@pytest.mark.parametrize("provider,reason", CASES)
@pytest.mark.parametrize("followup", [False, True])
@pytest.mark.parametrize("partial", [False, True])
async def test_explicit_token_limit_never_succeeds_or_retries(provider, reason, followup, partial):
    requests = []
    def handler(request):
        requests.append(request)
        return httpx.Response(200, text=frames(provider, reason, partial))
    adapter = adapter_for(provider, handler)
    message = [Message(id="m", conversation_id="c", role=MessageRole.USER, content="test")]
    model = f"{provider}-test"
    stream = adapter.stream_after_tool(message, model, ProviderToolCall("call", "system.echo", {}), {"ok": True}) if followup else adapter.stream(message, model)
    deltas = []
    with pytest.raises(ProviderError) as error:
        async for item in stream:
            deltas.append(item)
    assert error.value.code == "response_incomplete"
    assert not error.value.retryable
    assert deltas == (["partial"] if partial else [])
    assert len(requests) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize("provider,reason", [("openai", "stop"), ("compatible", None), ("anthropic", "end_turn"), ("anthropic", "stop_sequence")])
async def test_normal_completion_still_works(provider, reason):
    adapter = adapter_for(provider, lambda _: httpx.Response(200, text=frames(provider, reason)))
    message = [Message(id="m", conversation_id="c", role=MessageRole.USER, content="test")]
    assert [item async for item in adapter.stream(message, f"{provider}-test")] == ["partial"]


@pytest.mark.asyncio
@pytest.mark.parametrize("provider,reason", CASES + [("openai", "tool_calls"), ("compatible", None), ("anthropic", "tool_use")])
async def test_tool_plan_never_accepts_explicit_token_limit(provider, reason):
    requests = []
    def handler(request):
        requests.append(request)
        if provider == "anthropic":
            body = {"stop_reason": reason, "content": [{"type": "tool_use", "id": "call", "name": "system_echo", "input": {}}]}
        else:
            body = {"choices": [{"finish_reason": reason, "message": {"tool_calls": [{"id": "call", "function": {"name": "system_echo", "arguments": "{}"}}]}}]}
        return httpx.Response(200, json=body)
    adapter = adapter_for(provider, handler)
    message = [Message(id="m", conversation_id="c", role=MessageRole.USER, content="test")]
    tool = ProviderTool("system.echo", "echo", {"type": "object"})
    if (provider, reason) in CASES:
        with pytest.raises(ProviderError) as error:
            await adapter.request_tool(message, f"{provider}-test", tool)
        assert error.value.code == "response_incomplete"
        assert not error.value.retryable
    else:
        assert (await adapter.request_tool(message, f"{provider}-test", tool)).name == "system.echo"
    assert len(requests) == 1


@pytest.mark.parametrize("provider,reason", [("openai", "length"), ("anthropic", "max_tokens"), ("openai", "stop"), ("anthropic", "end_turn")])
def test_chat_and_connection_check_token_limit(client, runtime, monkeypatch, provider, reason):
    requests = []
    def handler(request):
        requests.append(request)
        return httpx.Response(200, text=frames(provider, reason))
    monkeypatch.setitem(runtime.providers._providers, provider, adapter_for(provider, handler))
    runtime.database.set_setting("routing_policy", "FALLBACK_ALLOWED")
    runtime.database.set_setting("fallback_provider", "anthropic" if provider == "openai" else "openai")
    runtime.database.set_setting("fallback_model", "anthropic-test" if provider == "openai" else "openai-test")
    assert client.put("/api/budgets", json={"scope_type":"project", "scope_id":"general", "period":"daily", "limit_tokens":1000000,"hard_limit":True}).status_code == 200
    result = client.post("/api/chat/stream", json={"provider":provider, "model":f"{provider}-test", "project_id":"general", "content":"test", "allow_fallback":True})
    assert result.status_code == 200
    events = [json.loads(line[6:]) for line in result.text.splitlines() if line.startswith("data: ")]
    success = reason in {"stop", "end_turn"}
    assert events[-1]["status"] == ("succeeded" if success else "failed")
    assert "event: routing" not in result.text
    assert ("event: error" in result.text) == (not success)
    if not success:
        assert '"code": "response_incomplete"' in result.text
    conversation_id = events[-1]["payload"]["conversation_id"]
    messages = client.get(f"/api/conversations/{conversation_id}/messages").json()["items"]
    assert [m["role"] for m in messages] == (["user", "assistant"] if success else ["user"])
    with runtime.database.connect() as conn:
        assert conn.execute("SELECT status FROM execution_runs").fetchone()[0] == ("completed" if success else "failed")
        assert conn.execute("SELECT status FROM budget_reservations").fetchone()[0] == ("committed" if success else "released")
    assert client.post(f"/api/providers/{provider}/check").json()["status"] == ("connected" if success else "error")
    assert len(requests) == 2


@pytest.mark.parametrize("provider", ["openai", "compatible"])
@pytest.mark.parametrize("partial", [False, True])
def test_filtered_chat_does_not_commit_or_fall_back(client, runtime, monkeypatch, provider, partial):
    requests = []

    def respond(request):
        requests.append(request)
        return httpx.Response(200, text=frames(provider, "content_filter", partial))

    monkeypatch.setitem(runtime.providers._providers, provider, adapter_for(provider, respond))
    runtime.database.set_setting("routing_policy", "FALLBACK_ALLOWED")
    runtime.database.set_setting("fallback_provider", "anthropic")
    runtime.database.set_setting("fallback_model", "anthropic-test")
    result = client.post("/api/chat/stream", json={
        "provider": provider, "model": f"{provider}-test", "project_id": "general",
        "content": "A synthetic example", "allow_fallback": True,
    })
    assert result.status_code == 200
    events = [json.loads(line[6:]) for line in result.text.splitlines() if line.startswith("data: ")]
    assert events[-1]["status"] == "failed"
    errors = [e["payload"] for e in events if e["type"] == "error"]
    assert [(e["code"], e["retryable"]) for e in errors] == [("content_filtered", False)]
    assert not any(e["type"] == "routing" for e in events)
    cid = events[-1]["payload"]["conversation_id"]
    assert [m["role"] for m in client.get(f"/api/conversations/{cid}/messages").json()["items"]] == ["user"]
    assert client.post(f"/api/providers/{provider}/check").json()["status"] == "error"
    assert len(requests) == 2


@pytest.mark.asyncio
@pytest.mark.parametrize("provider", ["openai", "compatible"])
async def test_explicitly_filtered_tool_choice_is_not_actionable(provider):
    async def respond(request):
        return httpx.Response(200, json={"choices": [{
            "finish_reason": "content_filter",
            "message": {"tool_calls": [{"id": "synthetic", "function": {
                "name": "system_echo", "arguments": "{}",
            }}]},
        }]})
    adapter = adapter_for(provider, respond)
    message = [Message(id="m", conversation_id="c", role=MessageRole.USER, content="test")]
    with pytest.raises(ProviderError) as error:
        await adapter.request_tool(message, f"{provider}-test", ProviderTool("system.echo", "echo", {"type": "object"}))
    assert error.value.code == "content_filtered"
    assert not error.value.retryable

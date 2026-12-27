"""Reconcile estimated chat usage with the provider and text the app actually saw."""
import json

import pytest
from personal_ai_os_providers import ProviderTimeout

from personal_ai_os.chat import stream_chat
from personal_ai_os.schemas import ChatRequest


CHAT = {"provider": "openai", "model": "openai-test", "project_id": "general", "content": "Synthetic usage example."}
PARTS = ("This is ", "part.")


def event(raw):
    return json.loads(raw.split("\ndata: ", 1)[1])


def configure(client, runtime, monkeypatch, *, fallback, parts, fail):
    saved = client.put("/api/budgets", json={
        "scope_type": "project", "scope_id": "general", "period": "daily", "limit_tokens": 10000,
    })
    assert saved.status_code == 200
    calls = []

    async def stream(_messages, model):
        calls.append(model)
        if fallback and model == "openai-test":
            raise ProviderTimeout("Primary unavailable", code="timeout", retryable=True)
        for part in parts:
            yield part
        if fail:
            raise ProviderTimeout("Stream interrupted", code="timeout", retryable=True)

    if fallback:
        assert client.put("/api/routing", json={
            "policy": "FALLBACK_ALLOWED", "fallback_provider": "anthropic", "fallback_model": "anthropic-test",
        }).status_code == 200
    for provider in ("openai", "anthropic"):
        monkeypatch.setattr(runtime.providers.get(provider), "stream", stream)
    return calls


@pytest.mark.parametrize(("fallback", "parts", "fail"), [
    (False, (), True), (False, PARTS, False), (True, PARTS, False),
    (False, PARTS, True), (True, PARTS, True), (True, (), True),
])
def test_terminal_usage_matches_active_service_and_observed_text(client, runtime, monkeypatch, fallback, parts, fail):
    calls = configure(client, runtime, monkeypatch, fallback=fallback, parts=parts, fail=fail)
    result = client.post("/api/chat/stream", json=CHAT)
    assert result.status_code == 200
    events = [event(raw) for raw in result.text.strip().split("\n\n")]
    assert [e["payload"]["delta"] for e in events if e["type"] == "message"] == list(parts)
    assert events[-1]["type"] == "done"
    assert events[-1]["status"] == ("failed" if fail else "succeeded")
    provider = "anthropic" if fallback else "openai"
    assert calls == (["openai-test", "anthropic-test"] if fallback else ["openai-test"])
    (usage,) = client.get("/api/usage?project_id=general").json()["items"]
    (policy,) = client.get("/api/budgets?project_id=general").json()["policies"]
    assert usage["input_tokens"] == events[0]["payload"]["approximate_context_tokens"]
    assert (usage["requests"], usage["status"], usage["token_precision"], usage["cost_usd"]) == (
        1, "interrupted" if fail else "completed", "ESTIMATED", None,
    )
    assert (usage["provider"], usage["model"], usage["output_tokens"]) == (
        provider, f"{provider}-test", 4 if parts else 0,
    )
    assert (policy["used_tokens"], policy["reserved_tokens"]) == (usage["input_tokens"] + usage["output_tokens"], 0)
    if fail:
        (error,) = [e for e in events if e["type"] == "error"]
        assert error["payload"]["provider"] == provider
        conv = client.get(f"/api/conversations/{error['conversation_id']}/messages").json()["items"]
        assert [message["role"] for message in conv] == ["user"]


@pytest.mark.asyncio
@pytest.mark.parametrize(("stop_at", "provider", "tokens"), [
    ("context", "openai", 0), ("routing", "openai", 0), ("message", "anthropic", 2),
])
async def test_closed_stream_only_counts_dispatched_route_and_emitted_text(client, runtime, monkeypatch, stop_at, provider, tokens):
    calls = configure(client, runtime, monkeypatch, fallback=True, parts=PARTS, fail=False)
    stream = stream_chat(runtime, ChatRequest(**CHAT))
    async for raw in stream:
        if event(raw)["type"] == stop_at:
            break
    await stream.aclose()
    assert calls == {"context": [], "routing": ["openai-test"], "message": ["openai-test", "anthropic-test"]}[stop_at]
    (usage,) = client.get("/api/usage?project_id=general").json()["items"]
    assert (usage["provider"], usage["model"], usage["output_tokens"], usage["status"]) == (
        provider, f"{provider}-test", tokens, "cancelled",
    )
    assert (usage["input_tokens"] == 0) == (stop_at == "context")
    (policy,) = client.get("/api/budgets?project_id=general").json()["policies"]
    assert (policy["used_tokens"], policy["reserved_tokens"]) == (usage["input_tokens"] + tokens, 0)


def test_blocked_preflight_keeps_previous_fallback_usage_unchanged(client, runtime, monkeypatch):
    calls = configure(client, runtime, monkeypatch, fallback=True, parts=PARTS, fail=True)
    for _ in range(2):
        response = client.post("/api/chat/stream", json=CHAT)
        assert "event: routing" in response.text and "event: error" in response.text
    (usage,) = client.get("/api/usage?project_id=general").json()["items"]
    assert (usage["requests"], usage["provider"], usage["output_tokens"]) == (2, "anthropic", 8)
    assert client.put("/api/budgets", json={
        "scope_type": "project", "scope_id": "general", "period": "daily", "limit_tokens": 1,
    }).status_code == 200
    denied = client.post("/api/chat/stream", json=CHAT)
    assert "budget_hard_limit" in denied.text
    assert client.get("/api/usage?project_id=general").json()["items"] == [usage]
    assert calls == ["openai-test", "anthropic-test"] * 2

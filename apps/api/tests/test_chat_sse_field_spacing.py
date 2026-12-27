"""An SSE data field may omit the space after its colon, even within one response."""
import json

import httpx
import pytest
from personal_ai_os_providers import AnthropicAdapter, CompatibleAdapter, OpenAIAdapter


def wire(provider, style):
    first, second = "Answer: ", "not yet."
    if provider == "anthropic":
        def delta(text):
            return {"type": "content_block_delta", "delta": {"type": "text_delta", "text": text}}
        end = json.dumps({"type": "message_stop"})
        limit = {"type": "message_delta", "delta": {"stop_reason": "max_tokens"}}
    else:
        def delta(text):
            return {"choices": [{"delta": {"content": text}}]}
        end = "[DONE]"
        limit = {"choices": [{"delta": {}, "finish_reason": "length"}]}

    fields = [(json.dumps(delta(first)), style != "compact"),
              (json.dumps(delta(second)), style == "spaced")]
    if style == "limited":
        fields.append((json.dumps(limit), False))
    fields.append((end, style != "compact"))
    return ": heartbeat\r\n\r\n" + "".join(
        "data:" + (" " if spaced else "") + value + "\r\n\r\n" for value, spaced in fields
    )


@pytest.mark.parametrize("provider", ["openai", "compatible", "anthropic"])
@pytest.mark.parametrize("style", ["spaced", "mixed", "compact", "limited"])
def test_chat_does_not_drop_compact_sse_data(client, runtime, monkeypatch, provider, style):
    requests = []

    def respond(request):
        requests.append(request)
        return httpx.Response(200, headers={"Content-Type": "text/event-stream"}, text=wire(provider, style))

    adapter = {"openai": OpenAIAdapter, "compatible": CompatibleAdapter, "anthropic": AnthropicAdapter}[provider]
    model = f"{provider}-test"
    service = adapter("synthetic", (model,), max_retries=0, endpoint="https://synthetic.invalid/chat", transport=httpx.MockTransport(respond))
    monkeypatch.setitem(runtime.providers._providers, provider, service)
    response = client.post("/api/chat/stream", json={
        "provider": provider, "model": model, "project_id": "general", "content": "Synthetic example.",
    })
    assert response.status_code == 200
    events = [json.loads(line[6:]) for line in response.text.splitlines() if line.startswith("data: ")]
    terminal = events[-1]
    assert terminal["type"] == "done"
    assert [e["payload"]["delta"] for e in events if e["type"] == "message"] == ["Answer: ", "not yet."]
    history = client.get(f"/api/conversations/{terminal['conversation_id']}/messages").json()["items"]
    if style == "limited":
        assert terminal["status"] == "failed"
        assert [e["payload"]["code"] for e in events if e["type"] == "error"] == ["response_incomplete"]
        assert [m["role"] for m in history] == ["user"]
    else:
        assert terminal["status"] == "succeeded"
        assert [(m["role"], m["content"]) for m in history] == [
            ("user", "Synthetic example."), ("assistant", "Answer: not yet."),
        ]
    assert len(requests) == 1

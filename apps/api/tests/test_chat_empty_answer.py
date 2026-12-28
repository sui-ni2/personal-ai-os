"""A transport terminator is not, by itself, an answer to a text chat."""
import json

import httpx
import pytest
from personal_ai_os_providers import AnthropicAdapter, GrokAdapter, OpenAIAdapter

CHAT = {"project_id": "general", "content": "Synthetic text request."}


def frames(*items):
    return "".join("data: " + (item if isinstance(item, str) else json.dumps(item)) + "\n\n" for item in items)


def openai(*deltas, reason="stop"):
    return frames(*({"choices": [{"delta": d}]} for d in deltas),
                  {"choices": [{"delta": {}, "finish_reason": reason}]},
                  {"choices": [], "usage": {"total_tokens": 10}}, "[DONE]")


def anthropic(*texts, reason="end_turn"):
    return frames(*({"type": "content_block_delta", "delta": {"type": "text_delta", "text": t}} for t in texts),
                  {"type": "message_delta", "delta": {"stop_reason": reason}}, {"type": "message_stop"})


def grok(*items):
    return frames(*items, {"type": "response.completed"})


@pytest.mark.parametrize(("pid", "wire", "answer", "error"), [
    ("openai", openai(), None, "empty_response"),
    ("openai", openai({"content":" \n"}, {"content":"\t"}), None, "empty_response"),
    ("anthropic", anthropic(), None, "empty_response"),
    ("grok", grok(), None, "empty_response"),
    ("openai", openai({"content":"  "}, {"content":"{}"}, {"content":"\n"}), "  {}\n", None),
    ("anthropic", anthropic("I cannot help with that."), "I cannot help with that.", None),
    ("openai", openai({"refusal":"I cannot help."}), "I cannot help.", None),
    ("grok", grok({"type": "response.refusal.delta", "delta": "I cannot help."}), "I cannot help.", None),
    ("anthropic", anthropic(reason="refusal"), None, "response_refused"),
    ("openai", openai(reason="content_filter"), None, "content_filtered"),
    ("openai", openai(reason="length"), None, "response_incomplete"),
], ids=("openai-empty","only-whitespace","anthropic-empty","grok-empty","formatted-json","refusal-as-text",
        "openai-refusal-field","responses-refusal-delta","explicit-refusal","filter","token-limit"))
def test_chat_final_text(client, runtime, monkeypatch, pid, wire, answer, error):
    calls = []
    def respond(req):
        calls.append(req.method)
        return httpx.Response(200, text=wire)
    model = pid + "-test"
    adapter = {"openai": OpenAIAdapter, "grok": GrokAdapter, "anthropic": AnthropicAdapter}[pid](
        "synthetic", (model,), transport=httpx.MockTransport(respond), retry_base_seconds=0)
    monkeypatch.setitem(runtime.providers._providers, pid, adapter)
    alt = "openai" if pid == "anthropic" else "anthropic"
    assert client.put("/api/routing", json={"policy": "FALLBACK_ALLOWED", "fallback_provider": alt,
                                            "fallback_model": alt + "-test"}).status_code == 200
    assert client.put("/api/budgets", json={"scope_type":"project", "scope_id":"general", "period":"daily",
                                             "limit_tokens":10000}).status_code == 200
    reply = client.post("/api/chat/stream", json={**CHAT, "provider":pid, "model":model, "allow_fallback":True})
    assert reply.status_code == 200
    events = [json.loads(x[6:]) for x in reply.text.splitlines() if x.startswith("data: ")]
    done = events[-1]
    cid = done["conversation_id"]
    messages = client.get(f"/api/conversations/{cid}/messages").json()["items"]
    receipt = client.get("/api/executions/" + done["payload"]["execution_id"]).json()
    usage, = client.get("/api/usage?project_id=general").json()["items"]
    budget, = client.get("/api/budgets?project_id=general").json()["policies"]
    errors = [(e["payload"]["code"], e["payload"]["retryable"]) for e in events if e["type"] == "error"]
    actual = (done["type"], done["status"], [m["role"] for m in messages], receipt["status"], usage["status"], errors)
    assert actual == (("done", "failed", ["user"], "failed", "failed", [(error, False)]) if error else
                      ("done", "succeeded", ["user","assistant"], "completed", "completed", []))
    assert budget["reserved_tokens"] == 0 and budget["used_tokens"] == usage["input_tokens"] + usage["output_tokens"]
    if error == "empty_response" and not any(e["type"] == "message" for e in events):
        assert usage["output_tokens"] == 0
    if answer is not None:
        assert messages[-1]["content"] == answer
    assert not any(e["type"] == "routing" for e in events) and calls == ["POST"]


def test_tool_result_without_final_prose_is_not_an_empty_text_turn(client, runtime, monkeypatch):
    async def no_prose(*args):
        if False:
            yield ""
    monkeypatch.setattr(runtime.providers.get("openai"), "stream_after_tool", no_prose)
    response = client.post("/api/chat/stream", json={**CHAT, "provider":"openai", "model":"openai-test",
                          "tool":{"name":"system.echo", "arguments":{"message":"example"}}})
    events = [json.loads(x[6:]) for x in response.text.splitlines() if x.startswith("data: ")]
    assert [e["type"] for e in events].count("tool_result") == 1
    assert events[-1]["status"] == "succeeded"
    cid = events[-1]["conversation_id"]
    result = client.get(f"/api/conversations/{cid}/messages").json()["items"][-1]
    assert result["tool_refs"] == ["system.echo"]

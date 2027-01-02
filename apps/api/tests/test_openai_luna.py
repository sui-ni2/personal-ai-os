"""Native Chat Completions wire contracts. Synthetic transport only."""
import json
from pathlib import Path
from unittest.mock import patch

import httpx
import pytest
from fastapi.testclient import TestClient

from personal_ai_os.config import Settings
from personal_ai_os.main import create_app
from personal_ai_os_core import Message, MessageRole
from personal_ai_os_providers import CompatibleAdapter, OllamaAdapter, OpenAIAdapter, ProviderError, ProviderTool

LUNA = "gpt-6-luna"
OLD = "gpt-4.1-mini"
SCHEMA = {"type": "object", "properties": {"message": {"type": "string"}}, "required": ["message"], "additionalProperties": False}
TOOL = ProviderTool("system.echo", "Echo.", SCHEMA)
HISTORY = [Message(id="s", conversation_id="c", role=MessageRole.SYSTEM, content="Use confirmed inputs."),
           Message(id="u", conversation_id="c", role=MessageRole.USER, content="Hello.")]


def adapter(provider, model, handler):
    opts = {"transport": httpx.MockTransport(handler), "max_retries": 0}
    if provider == "compatible":
        return CompatibleAdapter("synthetic", (model,), endpoint="https://gateway.invalid/chat/completions", **opts)
    if provider == "ollama":
        return OllamaAdapter(True, (model,), **opts)
    return OpenAIAdapter("synthetic", (model,), **opts)


def response_call(name="system_echo", reason="tool_calls"):
    return {"choices": [{"finish_reason": reason, "message": {"tool_calls": [
        {"id": "call-1", "type": "function", "function": {"name": name, "arguments": '{"message":"Hi"}'}}]}}]}


def sse(reason="stop", done=True):
    return ('data: {"choices":[{"delta":{"content":"OK"}}]}\n\n' +
            f'data: {json.dumps({"choices": [{"delta": {}, "finish_reason": reason}]})}\n\n' +
            ("data: [DONE]\n\n" if done else ""))


@pytest.mark.asyncio
@pytest.mark.parametrize("provider,model", [("openai", LUNA), ("openai", "gpt-5.1"), ("openai", OLD),
                                            ("openai", LUNA+"-custom"), ("compatible", LUNA), ("ollama", LUNA)])
async def test_chat_tool_and_followup_wire(provider, model):
    native = (provider, model) == ("openai", LUNA)
    sent = []
    def handle(req):
        assert req.method == "POST"
        if provider == "openai":
            assert str(req.url) == "https://api.openai.com/v1/chat/completions"
        body = json.loads(req.content)
        sent.append(body)
        return httpx.Response(200, text=sse()) if body["stream"] else httpx.Response(200, json=response_call())

    service = adapter(provider, model, handle)
    assert [part async for part in service.stream(HISTORY, model)] == ["OK"]
    call = await service.request_tool(HISTORY, model, TOOL)
    assert (call.name, call.arguments) == ("system.echo", {"message": "Hi"})
    assert [part async for part in service.stream_after_tool(HISTORY, model, call, {"ok": True})] == ["OK"]
    history = [{"role": "system", "content": HISTORY[0].content},
               {"role": "user", "content": HISTORY[1].content}]
    assert sent[0] == {"model": model, "messages": history, "stream": True}
    assert sent[1] == {"model": model, "messages": history, "stream": False, "tools": [
        {"type": "function", "function": {"name": "system_echo", "description": "Echo.", "parameters": SCHEMA, "strict": True}}],
        "tool_choice": "required", **({"reasoning_effort": "none"} if native else {})}
    assert sent[2] == {"model": model, "stream": True, "messages": [*history,
        {"role": "assistant", "content": None, "tool_calls": [
            {"id": "call-1", "type": "function", "function": {"name": "system_echo", "arguments": json.dumps(call.arguments)}}]},
        {"role": "tool", "tool_call_id": "call-1", "content": json.dumps({"ok": True})}],
        **({"reasoning_effort": "none"} if native else {})}


@pytest.mark.asyncio
@pytest.mark.parametrize("scenario,code", [("name", "invalid_tool_call"), ("length", "response_incomplete"),
                                            ("filter", "content_filtered"), ("eof", "stream_interrupted")])
async def test_luna_preserves_faults(scenario, code):
    count = 0
    def handle(req):
        nonlocal count
        count += 1
        if scenario in ("name", "length"):
            return httpx.Response(200, json=response_call(name="not_offered" if scenario == "name" else "system_echo",
                                                         reason="length" if scenario == "length" else "tool_calls"))
        return httpx.Response(200, text=sse("content_filter" if scenario == "filter" else None, done=scenario != "eof"))
    service = adapter("openai", LUNA, handle)
    with pytest.raises(ProviderError) as exc:
        if scenario in ("name", "length"):
            await service.request_tool(HISTORY, LUNA, TOOL)
        else:
            _ = [part async for part in service.stream(HISTORY, LUNA)]
    assert exc.value.code == code
    assert count == 1


def test_compose_forwards_openai_model_list_with_application_default(tmp_path):
    root = Path(__file__).resolve().parents[3]
    with patch.dict("os.environ", {"PERSONAL_AI_OS_DATA_DIR": str(tmp_path)}, clear=True):
        default = ",".join(Settings.from_env().openai_models)
    # A missing variable uses the application default; an explicitly empty
    # list is preserved, just as Settings.from_env does outside Docker.
    expected = f'PERSONAL_AI_OS_OPENAI_MODELS: "${{PERSONAL_AI_OS_OPENAI_MODELS-{default}}}"'
    assert expected in (root / "compose.yaml").read_text(encoding="utf-8")


def test_saved_explicit_openai_model_not_migrated(tmp_path):
    base = {"PERSONAL_AI_OS_DATA_DIR": str(tmp_path)}
    old_snapshot = OLD + "-2025-04-14"
    with patch.dict("os.environ", {**base, "PERSONAL_AI_OS_OPENAI_MODELS": f"custom-first,{old_snapshot}"}, clear=True):
        with TestClient(create_app(), base_url="http://localhost") as client:
            catalog = client.get("/api/providers").json()["items"]
            assert next(row for row in catalog if row["id"] == "openai")["models"] == ["custom-first", old_snapshot]
            assert client.patch("/api/settings", json={"default_provider": "openai", "default_model": old_snapshot}).status_code == 200
    with patch.dict("os.environ", base, clear=True):
        with TestClient(create_app(), base_url="http://localhost") as client:
            catalog = client.get("/api/providers").json()["items"]
            assert next(row for row in catalog if row["id"] == "openai")["models"] == ["gpt-5.1", LUNA]
            assert client.get("/api/settings").json()["default_model"] == old_snapshot


@pytest.mark.parametrize("failure", [None, "length", "eof"])
def test_luna_full_reference_tool_journey(client, runtime, monkeypatch, failure):
    """Real app → native provider → synthetic HTTP, real local allowlisted system.echo."""
    sent = []
    def handle(req):
        body = json.loads(req.content)
        sent.append(body)
        # Reference protocol oracle, NOT OpenAI's live service.
        if body.get("reasoning_effort") != "none":
            return httpx.Response(400, json={"error": {"type": "invalid_request_error"}})
        if not body["stream"]:
            return httpx.Response(200, json=response_call())
        return httpx.Response(200, text=sse("length" if failure == "length" else "stop", done=failure != "eof"))

    monkeypatch.setitem(runtime.providers._providers, "openai", adapter("openai", LUNA, handle))
    r = client.post("/api/chat/stream", json={"project_id": "general", "provider": "openai", "model": LUNA,
                     "content": "Synthetic reference tool check", "tool": {"name": "system.echo", "arguments": {"message": "Hi"}}})
    assert r.status_code == 200
    events = [json.loads(line[6:]) for line in r.text.splitlines() if line.startswith("data: ")]
    assert [body["stream"] for body in sent] == [False, True]
    assert sent[1]["messages"][-1]["tool_call_id"] == "call-1"
    assert events[-1]["status"] == ("failed" if failure else "succeeded")
    conversation = events[-1]["payload"]["conversation_id"]
    messages = client.get(f"/api/conversations/{conversation}/messages").json()["items"]
    assert [msg["role"] for msg in messages] == (["user"] if failure else ["user", "assistant"])
    if not failure:
        assert messages[-1]["content"] == "OK"


@pytest.mark.asyncio
async def test_luna_plain_image_keeps_messages_and_no_reasoning_override():
    from personal_ai_os_core import MessageImage

    seen = []
    def handle(req):
        seen.append(json.loads(req.content))
        return httpx.Response(200, text=sse())
    # A synthetic 1x1 PNG, not a user attachment.
    png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVQIHWP4DwQACfsD/WFBtfIAAAAASUVORK5CYII="
    image = MessageImage(media_type="image/png", data_base64=png)
    message = Message(id="u", conversation_id="c", role=MessageRole.USER, content="Pixel", images=[image])
    service = adapter("openai", LUNA, handle)
    assert [part async for part in service.stream([HISTORY[0], message], LUNA)] == ["OK"]
    assert seen == [{"model": LUNA, "stream": True, "messages": [
        {"role": "system", "content": HISTORY[0].content},
        {"role": "user", "content": [{"type": "text", "text": "Pixel"}, {"type": "image_url",
         "image_url": {"url": f"data:image/png;base64,{png}"}}]}]}]

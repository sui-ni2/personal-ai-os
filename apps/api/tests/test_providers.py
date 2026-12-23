from __future__ import annotations

import json

import httpx
import pytest
from personal_ai_os.config import _compatible_endpoint
from personal_ai_os_core import Message, MessageImage, MessageRole
from personal_ai_os_providers import (
    AnthropicAdapter,
    CompatibleAdapter,
    GrokAdapter,
    OllamaAdapter,
    OpenAIAdapter,
    ProviderNotConfigured,
    ProviderRateLimited,
    ProviderStreamInterrupted,
    ProviderTool,
    ProviderToolCall,
)
from personal_ai_os_providers.grok import DEFAULT_GROK_ENDPOINT


def _messages() -> list[Message]:
    return [Message(id="message-1", conversation_id="conversation-1", role=MessageRole.USER, content="Echo hello.")]


def _tool() -> ProviderTool:
    return ProviderTool(
        name="system.echo",
        description="Echo a message.",
        input_schema={"type": "object", "properties": {"message": {"type": "string"}}, "required": ["message"]},
    )


@pytest.mark.asyncio
async def test_openai_retries_rate_limit_and_parses_stream() -> None:
    attempts = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            return httpx.Response(429, request=request)
        body = 'data: {"choices":[{"delta":{"content":"recovered"}}]}\n\ndata: [DONE]\n\n'
        return httpx.Response(200, text=body, request=request)

    adapter = OpenAIAdapter(
        "test-key", ("test-model",), max_retries=1, retry_base_seconds=0,
        transport=httpx.MockTransport(handler), endpoint="https://test.openai.local/messages",
    )
    assert [item async for item in adapter.stream(_messages(), "test-model")] == ["recovered"]
    assert attempts == 2


@pytest.mark.asyncio
async def test_openai_normalizes_rate_limit_after_retry_budget() -> None:
    adapter = OpenAIAdapter(
        "test-key", ("test-model",), max_retries=0,
        transport=httpx.MockTransport(lambda request: httpx.Response(429, request=request)),
        endpoint="https://test.openai.local/messages",
    )
    with pytest.raises(ProviderRateLimited) as error:
        _ = [item async for item in adapter.stream(_messages(), "test-model")]
    assert error.value.code == "rate_limited"
    assert error.value.retryable is True




@pytest.mark.asyncio
@pytest.mark.parametrize("usage_before_text", [False, True])
async def test_openai_accepts_usage_only_stream_chunk(usage_before_text: bool) -> None:
    text_chunk = {"choices": [{"delta": {"content": "hello"}}]}
    usage_chunk = {"choices": [], "usage": {"prompt_tokens": 2, "completion_tokens": 1}}
    chunks = [usage_chunk, text_chunk] if usage_before_text else [text_chunk, usage_chunk]
    body = "".join(f"data: {json.dumps(chunk)}\n\n" for chunk in chunks)
    body += "data: [DONE]\n\n"
    attempts = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        return httpx.Response(200, text=body, request=request)

    adapter = OpenAIAdapter(
        "test-key", ("test-model",), max_retries=1, retry_base_seconds=0,
        transport=httpx.MockTransport(handler),
        endpoint="https://test.openai.local/messages",
    )
    assert [chunk async for chunk in adapter.stream(_messages(), "test-model")] == ["hello"]
    assert attempts == 1


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "malformed",
    [
        "not-json",
        "[]",
        "{}",
        '{"choices":null}',
        '{"choices":[]}',
        '{"choices":[null]}',
        '{"choices":[{"delta":null}]}',
        '{"choices":[{"delta":{"content":123}}]}',
    ],
)
async def test_openai_malformed_stream_is_normalized(malformed: str) -> None:
    adapter = OpenAIAdapter(
        "test-key", ("test-model",), max_retries=0,
        transport=httpx.MockTransport(
            lambda request: httpx.Response(
                200, text=f"data: {malformed}\n\ndata: [DONE]\n\n", request=request
            )
        ),
        endpoint="https://test.openai.local/messages",
    )
    with pytest.raises(ProviderStreamInterrupted) as error:
        _ = [chunk async for chunk in adapter.stream(_messages(), "test-model")]
    assert error.value.code == "stream_interrupted"
    assert error.value.retryable is True


@pytest.mark.asyncio
async def test_openai_retries_malformed_stream_only_before_output() -> None:
    attempts = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            return httpx.Response(200, text='data: {"choices":[]}\n\n', request=request)
        return httpx.Response(
            200,
            text='data: {"choices":[{"delta":{"content":"recovered"}}]}\n\ndata: [DONE]\n\n',
            request=request,
        )

    adapter = OpenAIAdapter(
        "test-key", ("test-model",), max_retries=1, retry_base_seconds=0,
        transport=httpx.MockTransport(handler),
        endpoint="https://test.openai.local/messages",
    )
    assert [chunk async for chunk in adapter.stream(_messages(), "test-model")] == ["recovered"]
    assert attempts == 2


@pytest.mark.asyncio
async def test_openai_never_retries_malformed_stream_after_output() -> None:
    attempts = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        return httpx.Response(
            200,
            text='data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'
            'data: {"choices":[]}\n\n',
            request=request,
        )

    adapter = OpenAIAdapter(
        "test-key", ("test-model",), max_retries=2, retry_base_seconds=0,
        transport=httpx.MockTransport(handler),
        endpoint="https://test.openai.local/messages",
    )
    emitted: list[str] = []
    with pytest.raises(ProviderStreamInterrupted) as error:
        async for chunk in adapter.stream(_messages(), "test-model"):
            emitted.append(chunk)
    assert emitted == ["partial"]
    assert attempts == 1
    assert error.value.retryable is False

@pytest.mark.asyncio
async def test_openai_detects_partial_stream_interruption() -> None:
    body = 'data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'
    adapter = OpenAIAdapter(
        "test-key", ("test-model",),
        transport=httpx.MockTransport(lambda request: httpx.Response(200, text=body, request=request)),
        endpoint="https://test.openai.local/messages",
    )
    with pytest.raises(ProviderStreamInterrupted):
        _ = [item async for item in adapter.stream(_messages(), "test-model")]


@pytest.mark.asyncio
async def test_ollama_is_fail_closed_until_explicitly_enabled() -> None:
    adapter = OllamaAdapter(
        False,
        ("smollm2:135m-instruct-q2_K",),
        endpoint="http://ollama.test/v1/chat/completions",
    )
    assert adapter.configured is False
    with pytest.raises(ProviderNotConfigured):
        _ = [
            item
            async for item in adapter.stream(_messages(), "smollm2:135m-instruct-q2_K")
        ]


@pytest.mark.asyncio
async def test_ollama_uses_openai_compatible_stream_without_credentials() -> None:
    captured: dict[str, object] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["url"] = str(request.url)
        captured["authorization"] = request.headers.get("Authorization")
        captured["body"] = json.loads(request.content)
        body = 'data: {"choices":[{"delta":{"content":"local-ok"}}]}\n\ndata: [DONE]\n\n'
        return httpx.Response(200, text=body, request=request)

    model = "smollm2:135m-instruct-q2_K"
    adapter = OllamaAdapter(
        True,
        (model,),
        transport=httpx.MockTransport(handler),
        endpoint="http://ollama.test/v1/chat/completions",
    )
    assert [item async for item in adapter.stream(_messages(), model)] == ["local-ok"]
    assert adapter.configured is True
    assert captured["url"] == "http://ollama.test/v1/chat/completions"
    assert captured["authorization"] is None
    assert captured["body"] == {
        "model": model,
        "messages": [{"role": "user", "content": "Echo hello."}],
        "stream": True,
    }


@pytest.mark.asyncio
async def test_provider_tool_call_parsing_for_openai_ollama_and_anthropic() -> None:
    openai_payload = {
        "choices": [{"message": {"tool_calls": [{"id": "call-openai", "function": {"name": "system_echo", "arguments": json.dumps({"message": "hello"})}}]}}]
    }
    openai = OpenAIAdapter(
        "test-key", ("test-model",),
        transport=httpx.MockTransport(lambda request: httpx.Response(200, json=openai_payload, request=request)),
        endpoint="https://test.openai.local/messages",
    )
    openai_call = await openai.request_tool(_messages(), "test-model", _tool())
    assert openai_call.name == "system.echo"
    assert openai_call.arguments == {"message": "hello"}

    ollama_payload = {
        "choices": [{"message": {"tool_calls": [{"function": {"name": "system_echo", "arguments": {"message": "hello"}}}]}}]
    }
    ollama = OllamaAdapter(
        True,
        ("test-model",),
        transport=httpx.MockTransport(lambda request: httpx.Response(200, json=ollama_payload, request=request)),
        endpoint="http://ollama.test/v1/chat/completions",
    )
    ollama_call = await ollama.request_tool(_messages(), "test-model", _tool())
    assert ollama_call.name == "system.echo"
    assert ollama_call.arguments == {"message": "hello"}

    anthropic_payload = {"content": [{"type": "tool_use", "id": "call-anthropic", "name": "system_echo", "input": {"message": "hello"}}]}
    anthropic = AnthropicAdapter(
        "test-key", ("test-model",),
        transport=httpx.MockTransport(lambda request: httpx.Response(200, json=anthropic_payload, request=request)),
        endpoint="https://test.anthropic.local/messages",
    )
    anthropic_call = await anthropic.request_tool(_messages(), "test-model", _tool())
    assert anthropic_call.name == "system.echo"
    assert anthropic_call.arguments == {"message": "hello"}

    grok_payload = {
        "output": [
            {
                "type": "function_call",
                "call_id": "call-grok",
                "name": "system_echo",
                "arguments": json.dumps({"message": "hello"}),
            }
        ]
    }
    grok_request: dict[str, object] = {}

    def grok_handler(request: httpx.Request) -> httpx.Response:
        grok_request.update(json.loads(request.content))
        return httpx.Response(200, json=grok_payload, request=request)

    grok = GrokAdapter(
        "test-key", ("test-model",),
        transport=httpx.MockTransport(grok_handler),
        endpoint="https://test.grok.local/messages",
    )
    grok_call = await grok.request_tool(_messages(), "test-model", _tool())
    assert grok_call.name == "system.echo"
    assert grok_call.arguments == {"message": "hello"}
    assert grok_call.id == "call-grok"
    assert grok_request["tools"] == [
        {
            "type": "function",
            "name": "system_echo",
            "description": "Echo a message.",
            "parameters": {
                "type": "object",
                "properties": {"message": {"type": "string"}},
                "required": ["message"],
            },
        }
    ]
    assert grok_request["tool_choice"] == "required"
    assert grok_request["store"] is False


@pytest.mark.asyncio
async def test_provider_followup_uses_native_tool_result_protocol() -> None:
    captured: list[dict[str, object]] = []

    def openai_handler(request: httpx.Request) -> httpx.Response:
        captured.append(json.loads(request.content))
        body = 'data: {"choices":[{"delta":{"content":"done"}}]}\n\ndata: [DONE]\n\n'
        return httpx.Response(200, text=body, request=request)

    call = ProviderToolCall(
        id="call-1", name="system.echo", arguments={"message": "hello"}
    )
    openai = OpenAIAdapter(
        "test-key", ("test-model",), transport=httpx.MockTransport(openai_handler),
        endpoint="https://test.openai.local/messages",
    )
    assert [
        item
        async for item in openai.stream_after_tool(
            _messages(), "test-model", call, {"content": [{"text": "hello"}]}
        )
    ] == ["done"]
    openai_messages = captured.pop()["messages"]
    assert openai_messages[-2]["tool_calls"][0]["function"]["name"] == "system_echo"
    assert openai_messages[-1]["role"] == "tool"

    def anthropic_handler(request: httpx.Request) -> httpx.Response:
        captured.append(json.loads(request.content))
        body = 'data: {"type":"content_block_delta","delta":{"text":"done"}}\n\ndata: {"type":"message_stop"}\n\n'
        return httpx.Response(200, text=body, request=request)

    anthropic = AnthropicAdapter(
        "test-key", ("test-model",), transport=httpx.MockTransport(anthropic_handler),
        endpoint="https://test.anthropic.local/messages",
    )
    assert [
        item
        async for item in anthropic.stream_after_tool(
            _messages(), "test-model", call, {"content": [{"text": "hello"}]}
        )
    ] == ["done"]
    anthropic_messages = captured.pop()["messages"]
    assert anthropic_messages[-2]["content"][0]["name"] == "system_echo"
    assert anthropic_messages[-1]["content"][0]["type"] == "tool_result"


@pytest.mark.asyncio
async def test_multimodal_images_serialize_for_openai_compatible_and_anthropic() -> None:
    captured: list[dict[str, object]] = []
    vision_msg = [
        Message(
            id="vision-1",
            conversation_id="conv-1",
            role=MessageRole.USER,
            content="Analyze this screen.",
            images=[
                MessageImage(
                    media_type="image/png",
                    data_base64="iVBORw0KGgo=",
                    name="screen.png",
                )
            ],
        )
    ]

    def openai_handler(request: httpx.Request) -> httpx.Response:
        captured.append(json.loads(request.content))
        body = 'data: {"choices":[{"delta":{"content":"seen"}}]}\n\ndata: [DONE]\n\n'
        return httpx.Response(200, text=body, request=request)

    unconfigured_compatible = CompatibleAdapter("test-key", ("deepseek-chat",), endpoint=None)
    assert unconfigured_compatible.configured is False

    compatible = CompatibleAdapter(
        "test-key",
        ("gpt-4o",),
        transport=httpx.MockTransport(openai_handler),
        endpoint="https://relay.example.test/v1/chat/completions",
    )
    assert compatible.configured is True
    assert [c async for c in compatible.stream(vision_msg, "gpt-4o")] == ["seen"]
    compat_payload = captured.pop()["messages"][0]
    assert compat_payload["content"] == [
        {"type": "text", "text": "Analyze this screen."},
        {"type": "image_url", "image_url": {"url": "data:image/png;base64,iVBORw0KGgo="}},
    ]

    def anthropic_handler(request: httpx.Request) -> httpx.Response:
        captured.append(json.loads(request.content))
        body = 'data: {"type":"content_block_delta","delta":{"text":"seen"}}\n\ndata: {"type":"message_stop"}\n\n'
        return httpx.Response(200, text=body, request=request)

    anthropic = AnthropicAdapter(
        "test-key",
        ("claude-sonnet-4-5",),
        transport=httpx.MockTransport(anthropic_handler),
        endpoint="https://test.anthropic.local/messages",
    )
    assert [c async for c in anthropic.stream(vision_msg, "claude-sonnet-4-5")] == ["seen"]
    anth_payload = captured.pop()["messages"][0]
    assert anth_payload["content"] == [
        {
            "type": "image",
            "source": {"type": "base64", "media_type": "image/png", "data": "iVBORw0KGgo="},
        },
        {"type": "text", "text": "Analyze this screen."},
    ]


def test_compatible_endpoint_security_policy() -> None:
    assert _compatible_endpoint("https://api.deepseek.com/v1/chat/completions/") == "https://api.deepseek.com/v1/chat/completions"
    assert _compatible_endpoint("http://127.0.0.1:8080/v1/chat/completions") == "http://127.0.0.1:8080/v1/chat/completions"
    assert _compatible_endpoint("http://localhost:8000/v1/chat/completions") == "http://localhost:8000/v1/chat/completions"
    for bad in (
        "http://api.deepseek.com/v1/chat/completions",
        "https://192.168.1.10/v1/chat/completions",
        "http://169.254.169.254/v1/chat/completions",
        "https://api.deepseek.com/v1/responses",
        "https://user:pass@api.deepseek.com/v1/chat/completions",
    ):
        with pytest.raises(RuntimeError):
            _compatible_endpoint(bad)


@pytest.mark.asyncio
async def test_grok_is_fail_closed_until_an_api_key_is_configured() -> None:
    adapter = GrokAdapter(None, ("grok-4.7",))
    assert adapter.configured is False
    assert adapter.describe() == {"id": "grok", "configured": False, "models": ["grok-4.7"]}
    with pytest.raises(ProviderNotConfigured, match="Grok is not configured"):
        _ = [item async for item in adapter.stream(_messages(), "grok-4.7")]


def _grok_stream_body(*deltas: str, include_reasoning: bool = False) -> str:
    frames = [
        'event: response.created\ndata: {"type":"response.created","response":{"status":"in_progress"}}\n\n',
    ]
    if include_reasoning:
        frames.append(
            'event: response.reasoning_summary_text.delta\n'
            'data: {"type":"response.reasoning_summary_text.delta","delta":"thinking"}\n\n'
        )
    for delta in deltas:
        frames.append(
            "event: response.output_text.delta\n"
            f'data: {{"type":"response.output_text.delta","delta":{json.dumps(delta)}}}\n\n'
        )
    frames.append(
        'event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed"}}\n\n'
    )
    return "".join(frames)


@pytest.mark.asyncio
async def test_grok_uses_official_responses_endpoint_bearer_auth_and_stream() -> None:
    captured: dict[str, object] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["url"] = str(request.url)
        captured["authorization"] = request.headers.get("Authorization")
        captured["body"] = json.loads(request.content)
        return httpx.Response(200, text=_grok_stream_body("grok-ok", include_reasoning=True), request=request)

    adapter = GrokAdapter(
        "xai-test-key",
        ("grok-4.7",),
        transport=httpx.MockTransport(handler),
    )
    assert adapter.configured is True
    assert adapter._timeout_seconds == 900
    assert [item async for item in adapter.stream(_messages(), "grok-4.7")] == ["grok-ok"]
    assert captured["url"] == DEFAULT_GROK_ENDPOINT
    assert captured["authorization"] == "Bearer xai-test-key"
    assert captured["body"] == {
        "model": "grok-4.7",
        "input": [{"role": "user", "content": "Echo hello."}],
        "stream": True,
        "store": False,
        "include": ["reasoning.encrypted_content"],
    }
    assert "xai-test-key" not in json.dumps(adapter.describe())


@pytest.mark.asyncio
async def test_grok_followup_uses_responses_tool_result_protocol() -> None:
    captured: dict[str, object] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["body"] = json.loads(request.content)
        return httpx.Response(200, text=_grok_stream_body("done"), request=request)

    call = ProviderToolCall(id="call-1", name="system.echo", arguments={"message": "hello"})
    adapter = GrokAdapter(
        "test-key",
        ("grok-4.7",),
        transport=httpx.MockTransport(handler),
        endpoint="https://test.grok.local/messages",
    )
    assert [
        item
        async for item in adapter.stream_after_tool(
            _messages(), "grok-4.7", call, {"content": [{"text": "hello"}]}
        )
    ] == ["done"]
    followup_input = captured["body"]["input"]
    assert followup_input[-2] == {
        "type": "function_call",
        "call_id": "call-1",
        "name": "system_echo",
        "arguments": json.dumps({"message": "hello"}, ensure_ascii=False),
    }
    assert followup_input[-1]["type"] == "function_call_output"
    assert followup_input[-1]["call_id"] == "call-1"
    assert captured["body"]["store"] is False


@pytest.mark.asyncio
async def test_grok_retries_rate_limit_and_serializes_images() -> None:
    attempts = 0
    captured: dict[str, object] = {}
    vision_msg = [
        Message(
            id="vision-1",
            conversation_id="conv-1",
            role=MessageRole.USER,
            content="Analyze this screen.",
            images=[
                MessageImage(
                    media_type="image/png",
                    data_base64="iVBORw0KGgo=",
                    name="screen.png",
                )
            ],
        )
    ]

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        captured["body"] = json.loads(request.content)
        if attempts == 1:
            return httpx.Response(429, request=request)
        return httpx.Response(200, text=_grok_stream_body("seen"), request=request)

    adapter = GrokAdapter(
        "test-key",
        ("grok-4.7",),
        max_retries=1,
        retry_base_seconds=0,
        transport=httpx.MockTransport(handler),
    )
    assert [item async for item in adapter.stream(vision_msg, "grok-4.7")] == ["seen"]
    assert attempts == 2
    assert captured["body"]["input"][0]["content"] == [
        {"type": "input_text", "text": "Analyze this screen."},
        {"type": "input_image", "image_url": "data:image/png;base64,iVBORw0KGgo="},
    ]


def test_grok_settings_from_env_keep_openai_as_the_default_provider(
    monkeypatch: pytest.MonkeyPatch, tmp_path
) -> None:
    from personal_ai_os.config import Settings
    from personal_ai_os.runtime import create_runtime

    monkeypatch.setenv("PERSONAL_AI_OS_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("PERSONAL_AI_OS_GROK_API_KEY", "secret-grok-key-must-not-leak")
    monkeypatch.setenv("PERSONAL_AI_OS_GROK_MODELS", "grok-4.7,grok-4.6")
    monkeypatch.delenv("PERSONAL_AI_OS_DEFAULT_PROVIDER", raising=False)
    monkeypatch.delenv("PERSONAL_AI_OS_DEFAULT_MODEL", raising=False)
    settings = Settings.from_env()
    assert settings.default_provider == "openai"
    assert settings.default_model == "gpt-5.1"
    assert settings.grok_api_key == "secret-grok-key-must-not-leak"
    assert settings.grok_models == ("grok-4.7", "grok-4.6")
    assert settings.provider_timeout_seconds == 90
    assert settings.grok_timeout_seconds == 900
    assert "secret-grok-key-must-not-leak" not in repr(settings)

    runtime = create_runtime(settings)
    described = {item["id"]: item for item in runtime.providers.describe()}
    assert described["grok"] == {
        "id": "grok",
        "configured": True,
        "models": ["grok-4.7", "grok-4.6"],
    }
    assert "secret-grok-key-must-not-leak" not in json.dumps(runtime.providers.describe())
    assert runtime.providers.get("openai").id == "openai"

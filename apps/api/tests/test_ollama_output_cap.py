from __future__ import annotations

import json
from pathlib import Path

import httpx
import pytest
from personal_ai_os_core import Message, MessageRole
from personal_ai_os_providers import OllamaAdapter


@pytest.mark.asyncio
async def test_ollama_optional_output_cap_is_sent_without_changing_default_behavior() -> None:
    captured: dict[str, object] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured.update(json.loads(request.content))
        body = 'data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n'
        return httpx.Response(200, text=body, request=request)

    model = "smollm2:135m-instruct-q2_K"
    adapter = OllamaAdapter(
        True,
        (model,),
        max_output_tokens=16,
        endpoint="http://ollama.test/v1/chat/completions",
        transport=httpx.MockTransport(handler),
    )
    messages = [
        Message(
            id="message-1",
            conversation_id="conversation-1",
            role=MessageRole.USER,
            content="Reply briefly.",
        )
    ]

    assert [item async for item in adapter.stream(messages, model)] == ["ok"]
    assert captured["max_tokens"] == 16


def test_release_workflow_keeps_the_cpu_verified_local_smoke_profile() -> None:
    # The full gate exercises a noisy 135M model twice, including after an API
    # restart. Changing any member of this fixture requires a new real CPU run;
    # HTTP 200 alone is not proof that generation ended naturally.
    workflow = (Path(__file__).resolve().parents[3] / ".github/workflows/release-provider-smoke.yml").read_text()
    for setting in (
        "PERSONAL_AI_OS_OLLAMA_SMOKE_BASE: smollm2:135m-instruct-q8_0",
        "PERSONAL_AI_OS_OLLAMA_MODELS: paos-ci-smollm2:q8-fixed",
        'PERSONAL_AI_OS_OLLAMA_MAX_OUTPUT_TOKENS: "512"',
        "PARAMETER temperature 0",
        "PARAMETER seed 42",
        'ollama pull "$PERSONAL_AI_OS_OLLAMA_SMOKE_BASE"',
        'ollama create "$PERSONAL_AI_OS_OLLAMA_MODELS" -f "$RUNNER_TEMP/smoke.Modelfile"',
    ):
        assert setting in workflow, f"Release smoke fixture drift: {setting}"

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator
from typing import Any

import httpx
from personal_ai_os_core import Message

from .base import (
    ProviderError,
    ProviderNotConfigured,
    ProviderStreamInterrupted,
    ProviderTimeout,
    ProviderTool,
    ProviderToolCall,
    error_for_status,
    provider_tool_name,
    retry_pause,
    validate_model,
)


class OpenAIAdapter:
    id = "openai"
    provider_name = "OpenAI"

    def __init__(
        self,
        api_key: str | None,
        models: tuple[str, ...],
        timeout_seconds: float = 90,
        max_retries: int = 2,
        retry_base_seconds: float = 0.25,
        *,
        endpoint: str = "https://api.openai.com/v1/chat/completions",
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._api_key = api_key
        self.models = models
        self._timeout_seconds = timeout_seconds
        self._max_retries = max_retries
        self._retry_base_seconds = retry_base_seconds
        self._endpoint = endpoint
        self._transport = transport

    @property
    def configured(self) -> bool:
        return bool(self._api_key)

    def describe(self) -> dict[str, object]:
        return {"id": self.id, "configured": self.configured, "models": list(self.models)}

    def _headers(self) -> dict[str, str]:
        return {"Authorization": f"Bearer {self._api_key}", "Content-Type": "application/json"}

    def _native_luna(self, model: str) -> bool:
        # Compatible/Local gateways share this adapter, but own their model IDs.
        return self.id == "openai" and model == "gpt-6-luna"

    def _messages(self, messages: list[Message]) -> list[dict[str, Any]]:
        formatted: list[dict[str, Any]] = []
        for message in messages:
            if not message.images:
                formatted.append({"role": message.role.value, "content": message.content})
                continue
            parts: list[dict[str, Any]] = [{"type": "text", "text": message.content}]
            for image in message.images:
                parts.append(
                    {
                        "type": "image_url",
                        "image_url": {"url": f"data:{image.media_type};base64,{image.data_base64}"},
                    }
                )
            formatted.append({"role": message.role.value, "content": parts})
        return formatted

    async def request_tool(
        self, messages: list[Message], model: str, tool: ProviderTool
    ) -> ProviderToolCall:
        self._validate(model)
        safe_tool_name = provider_tool_name(tool.name)
        payload = {
            "model": model,
            "messages": self._messages(messages),
            "tools": [
                {
                    "type": "function",
                    "function": {
                        "name": safe_tool_name,
                        "description": tool.description,
                        "parameters": tool.input_schema,
                        "strict": True,
                    },
                }
            ],
            "tool_choice": "required",
            "stream": False,
        }
        if self._native_luna(model):
            # Luna supports Chat Completions function calls only without reasoning.
            payload["reasoning_effort"] = "none"
        item = await self._post_json(payload)
        try:
            choice = item["choices"][0]
            if not isinstance(choice, dict):
                raise TypeError
            self._check_finish_reason(choice.get("finish_reason"))
            call = choice["message"]["tool_calls"][0]
            raw_arguments = call["function"]["arguments"]
            arguments = json.loads(raw_arguments) if isinstance(raw_arguments, str) else raw_arguments
            if not isinstance(arguments, dict):
                raise TypeError
            if str(call["function"]["name"]) != safe_tool_name:
                raise TypeError
            return ProviderToolCall(
                id=str(call.get("id") or f"{self.id}-tool-call"),
                name=tool.name,
                arguments=arguments,
            )
        except (KeyError, IndexError, TypeError, json.JSONDecodeError) as exc:
            raise ProviderError(
                f"{self.provider_name} returned an invalid tool call",
                code="invalid_tool_call",
            ) from exc

    async def _post_json(self, payload: dict[str, Any]) -> dict[str, Any]:
        for attempt in range(self._max_retries + 1):
            try:
                async with httpx.AsyncClient(
                    timeout=httpx.Timeout(self._timeout_seconds),
                    transport=self._transport,
                    follow_redirects=False,
                    trust_env=False,
                ) as client:
                    response = await client.post(
                        self._endpoint, headers=self._headers(), json=payload
                    )
                if response.is_redirect:
                    raise ProviderError(
                        f"{self.provider_name} returned an unexpected redirect",
                        code="unexpected_redirect",
                        retryable=False,
                    )
                if response.is_error:
                    raise error_for_status(self.provider_name, response.status_code)
                item = response.json()
                if not isinstance(item, dict):
                    raise ValueError
                return item
            except ProviderError as exc:
                if not exc.retryable or attempt >= self._max_retries:
                    raise
            except httpx.TimeoutException as exc:
                if attempt >= self._max_retries:
                    raise ProviderTimeout(
                        f"{self.provider_name} request timed out",
                        code="timeout",
                        retryable=True,
                    ) from exc
            except (httpx.HTTPError, ValueError) as exc:
                if attempt >= self._max_retries:
                    raise ProviderError(
                        f"{self.provider_name} request failed",
                        code="network_error",
                        retryable=True,
                    ) from exc
            await retry_pause(attempt, self._retry_base_seconds)
        raise AssertionError("retry loop exhausted")

    async def stream(self, messages: list[Message], model: str) -> AsyncIterator[str]:
        self._validate(model)
        payload = {"model": model, "messages": self._messages(messages), "stream": True}
        async for chunk in self._stream_payload(payload):
            yield chunk

    async def stream_after_tool(
        self,
        messages: list[Message],
        model: str,
        call: ProviderToolCall,
        result: dict[str, Any],
    ) -> AsyncIterator[str]:
        self._validate(model)
        safe_name = provider_tool_name(call.name)
        followup_messages: list[dict[str, Any]] = list(self._messages(messages))
        followup_messages.extend(
            [
                {
                    "role": "assistant",
                    "content": None,
                    "tool_calls": [
                        {
                            "id": call.id,
                            "type": "function",
                            "function": {
                                "name": safe_name,
                                "arguments": json.dumps(call.arguments, ensure_ascii=False),
                            },
                        }
                    ],
                },
                {
                    "role": "tool",
                    "tool_call_id": call.id,
                    "content": json.dumps(result, ensure_ascii=False),
                },
            ]
        )
        payload = {"model": model, "messages": followup_messages, "stream": True}
        if self._native_luna(model):
            payload["reasoning_effort"] = "none"
        async for chunk in self._stream_payload(payload):
            yield chunk

    async def _stream_payload(self, payload: dict[str, Any]) -> AsyncIterator[str]:
        for attempt in range(self._max_retries + 1):
            emitted = False
            completed = False
            try:
                async with httpx.AsyncClient(
                    timeout=httpx.Timeout(self._timeout_seconds),
                    transport=self._transport,
                    follow_redirects=False,
                    trust_env=False,
                ) as client:
                    async with client.stream(
                        "POST", self._endpoint, headers=self._headers(), json=payload
                    ) as response:
                        if response.is_redirect:
                            raise ProviderError(
                                f"{self.provider_name} returned an unexpected redirect",
                                code="unexpected_redirect",
                                retryable=False,
                            )
                        if response.is_error:
                            raise error_for_status(self.provider_name, response.status_code)
                        async for line in response.aiter_lines():
                            if not line.startswith("data:"):
                                continue
                            data = line[5:].removeprefix(" ")
                            if data == "[DONE]":
                                completed = True
                                break
                            item = json.loads(data)
                            if not isinstance(item, dict):
                                raise ValueError("invalid stream event")
                            choices = item.get("choices")
                            if not isinstance(choices, list):
                                raise ValueError("invalid stream choices")
                            if not choices:
                                # OpenAI-compatible usage summaries have no text choice.
                                if not isinstance(item.get("usage"), dict):
                                    raise ValueError("empty choices without usage")
                                continue
                            choice = choices[0]
                            if not isinstance(choice, dict):
                                raise ValueError("invalid stream choice")
                            self._check_finish_reason(choice.get("finish_reason"))
                            delta = choice.get("delta", {})
                            if not isinstance(delta, dict):
                                raise ValueError("invalid stream delta")
                            for field in ("content", "refusal"):
                                content = delta.get(field)
                                if content is not None and not isinstance(content, str):
                                    raise ValueError("invalid stream content")
                                if content:
                                    emitted = True
                                    yield content
                if not completed:
                    raise ProviderStreamInterrupted(
                        f"{self.provider_name} stream ended before completion",
                        code="stream_interrupted",
                        retryable=not emitted,
                    )
                return
            except asyncio.CancelledError:
                raise
            except ProviderError as exc:
                if emitted or not exc.retryable or attempt >= self._max_retries:
                    raise
            except httpx.TimeoutException as exc:
                if emitted or attempt >= self._max_retries:
                    raise ProviderTimeout(
                        f"{self.provider_name} stream timed out",
                        code="timeout",
                        retryable=not emitted,
                    ) from exc
            except (httpx.HTTPError, ValueError) as exc:
                if emitted or attempt >= self._max_retries:
                    raise ProviderStreamInterrupted(
                        f"{self.provider_name} stream was interrupted",
                        code="stream_interrupted",
                        retryable=not emitted,
                    ) from exc
            await retry_pause(attempt, self._retry_base_seconds)

    def _check_finish_reason(self, reason: object) -> None:
        if reason == "length":
            raise ProviderError(
                f"{self.provider_name} returned an incomplete response (token limit)",
                code="response_incomplete",
                retryable=False,
            )
        if reason == "content_filter":
            raise ProviderError(
                f"{self.provider_name} filtered the response",
                code="content_filtered",
                retryable=False,
            )

    def _validate(self, model: str) -> None:
        if not self._api_key:
            raise ProviderNotConfigured(
                f"{self.provider_name} is not configured on the server"
            )
        validate_model(model, self.models)


class CompatibleAdapter(OpenAIAdapter):
    """Generic OpenAI-compatible gateway (OneAPI, NewAPI, DeepSeek, OpenRouter, LM Studio)."""

    id = "compatible"
    provider_name = "Compatible Gateway"

    def __init__(
        self,
        api_key: str | None,
        models: tuple[str, ...],
        timeout_seconds: float = 90,
        max_retries: int = 2,
        retry_base_seconds: float = 0.25,
        *,
        endpoint: str | None = None,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        super().__init__(
            api_key,
            models,
            timeout_seconds,
            max_retries,
            retry_base_seconds,
            endpoint=endpoint or "",
            transport=transport,
        )

    @property
    def configured(self) -> bool:
        return bool(self._api_key and self._endpoint)

    def _validate(self, model: str) -> None:
        if not self.configured:
            raise ProviderNotConfigured(
                f"{self.provider_name} is not configured on the server"
            )
        validate_model(model, self.models)

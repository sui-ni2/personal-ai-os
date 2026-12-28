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


DEFAULT_GROK_ENDPOINT = "https://api.grok.com/v1/responses"
DEFAULT_GROK_TIMEOUT_SECONDS = 900.0
_STREAM_FAILURE_EVENTS = {"response.failed", "error"}


class GrokAdapter:
    """Grok (xAI) inference through the official Responses API."""

    id = "grok"
    provider_name = "Grok"

    def __init__(
        self,
        api_key: str | None,
        models: tuple[str, ...],
        timeout_seconds: float = DEFAULT_GROK_TIMEOUT_SECONDS,
        max_retries: int = 2,
        retry_base_seconds: float = 0.25,
        *,
        endpoint: str = DEFAULT_GROK_ENDPOINT,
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

    def _input(self, messages: list[Message]) -> list[dict[str, Any]]:
        formatted: list[dict[str, Any]] = []
        for message in messages:
            if not message.images:
                formatted.append({"role": message.role.value, "content": message.content})
                continue
            parts: list[dict[str, Any]] = [{"type": "input_text", "text": message.content}]
            for image in message.images:
                parts.append(
                    {
                        "type": "input_image",
                        "image_url": f"data:{image.media_type};base64,{image.data_base64}",
                    }
                )
            formatted.append({"role": message.role.value, "content": parts})
        return formatted

    def _base_payload(self, messages: list[Message], model: str, *, stream: bool) -> dict[str, Any]:
        # store=false keeps conversation history on this server. The previous
        # Chat Completions adapter was also stateless; the Responses API default
        # would otherwise retain prompts and outputs on xAI for 30 days.
        return {
            "model": model,
            "input": self._input(messages),
            "stream": stream,
            "store": False,
            "include": ["reasoning.encrypted_content"],
        }

    async def request_tool(
        self, messages: list[Message], model: str, tool: ProviderTool
    ) -> ProviderToolCall:
        self._validate(model)
        safe_tool_name = provider_tool_name(tool.name)
        payload = self._base_payload(messages, model, stream=False)
        payload["tools"] = [
            {
                "type": "function",
                "name": safe_tool_name,
                "description": tool.description,
                "parameters": tool.input_schema,
            }
        ]
        payload["tool_choice"] = "required"
        item = await self._post_json(payload)
        try:
            call = next(
                value
                for value in item["output"]
                if isinstance(value, dict) and value.get("type") == "function_call"
            )
            raw_arguments = call["arguments"]
            arguments = json.loads(raw_arguments) if isinstance(raw_arguments, str) else raw_arguments
            if not isinstance(arguments, dict):
                raise TypeError
            if str(call["name"]) != safe_tool_name:
                raise TypeError
            return ProviderToolCall(
                id=str(call.get("call_id") or call.get("id") or f"{self.id}-tool-call"),
                name=tool.name,
                arguments=arguments,
            )
        except (KeyError, StopIteration, TypeError, json.JSONDecodeError) as exc:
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
                if item.get("status") == "incomplete":
                    raise self._incomplete_response_error()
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
        payload = self._base_payload(messages, model, stream=True)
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
        followup_input = list(self._input(messages))
        followup_input.extend(
            [
                {
                    "type": "function_call",
                    "call_id": call.id,
                    "name": safe_name,
                    "arguments": json.dumps(call.arguments, ensure_ascii=False),
                },
                {
                    "type": "function_call_output",
                    "call_id": call.id,
                    "output": json.dumps(result, ensure_ascii=False),
                },
            ]
        )
        payload = {
            "model": model,
            "input": followup_input,
            "stream": True,
            "store": False,
            "include": ["reasoning.encrypted_content"],
        }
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
                            data = _sse_data(line)
                            if data is None:
                                continue
                            item = json.loads(data)
                            if not isinstance(item, dict):
                                raise ValueError("invalid stream event")
                            event_type = item.get("type")
                            if event_type in _STREAM_FAILURE_EVENTS:
                                raise ProviderError(
                                    f"{self.provider_name} stream failed",
                                    code="upstream_http_error",
                                    retryable=not emitted,
                                )
                            if event_type == "response.incomplete":
                                raise self._incomplete_response_error()
                            if event_type == "response.completed":
                                completed = True
                                break
                            if event_type not in {"response.output_text.delta", "response.refusal.delta"}:
                                continue
                            content = item.get("delta")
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
            except (httpx.HTTPError, ValueError, json.JSONDecodeError) as exc:
                if emitted or attempt >= self._max_retries:
                    raise ProviderStreamInterrupted(
                        f"{self.provider_name} stream was interrupted",
                        code="stream_interrupted",
                        retryable=not emitted,
                    ) from exc
            await retry_pause(attempt, self._retry_base_seconds)

    def _incomplete_response_error(self) -> ProviderError:
        # Do not expose upstream details or automatically resend a response
        # that the provider explicitly reported as incomplete.
        return ProviderError(
            f"{self.provider_name} returned an incomplete response",
            code="response_incomplete",
            retryable=False,
        )

    def _validate(self, model: str) -> None:
        if not self._api_key:
            raise ProviderNotConfigured(
                f"{self.provider_name} is not configured on the server"
            )
        validate_model(model, self.models)


def _sse_data(line: str) -> str | None:
    if not line.startswith("data:"):
        return None
    data = line[5:].lstrip()
    if not data or data == "[DONE]":
        return None
    return data

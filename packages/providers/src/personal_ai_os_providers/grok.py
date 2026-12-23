from __future__ import annotations

import httpx

from .openai import OpenAIAdapter


DEFAULT_GROK_ENDPOINT = "https://api.grok.com/v1/chat/completions"


class GrokAdapter(OpenAIAdapter):
    """Grok (xAI) inference through the official OpenAI-compatible chat-completions API."""

    id = "grok"
    provider_name = "Grok"

    def __init__(
        self,
        api_key: str | None,
        models: tuple[str, ...],
        timeout_seconds: float = 90,
        max_retries: int = 2,
        retry_base_seconds: float = 0.25,
        *,
        endpoint: str = DEFAULT_GROK_ENDPOINT,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        super().__init__(
            api_key,
            models,
            timeout_seconds,
            max_retries,
            retry_base_seconds,
            endpoint=endpoint,
            transport=transport,
        )

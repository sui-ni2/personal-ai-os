from __future__ import annotations

import importlib.util
import json
from pathlib import Path

import httpx
import pytest

ROOT = Path(__file__).resolve().parents[3]
SPEC = importlib.util.spec_from_file_location("release_provider_smoke", ROOT / "scripts" / "release-provider-smoke.py")
assert SPEC is not None and SPEC.loader is not None
smoke = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(smoke)


@pytest.mark.parametrize(("provider", "server_timeout"), [("openai", 15), ("grok", 90)])
def test_smoke_connection_check_allows_server_deadline(monkeypatch, provider, server_timeout):
    # Use the real smoke runner and HTTPX request extensions. All responses are
    # synthetic; no credential, network connection, or model call is used.
    real_client = httpx.Client
    enabled = False
    reads = []
    model = "synthetic-test-model"
    chat_count = 0

    def start_api(env):
        nonlocal enabled
        enabled = bool(env.get(smoke.PROVIDER_SECRET_ENV[provider]))
        return object(), "http://smoke.test"

    def handler(request):
        nonlocal chat_count
        path = request.url.path
        if path == "/health":
            data = {"status": "ok", "version": "0.4.0"}
        elif path == "/api/providers":
            data = {"items": [{"id": provider, "configured": enabled, "models": [model]}]}
        elif path == "/api/settings":
            data = {"secrets": {"storage": "environment", "values_exposed": False},
                    "default_provider": provider, "default_model": model}
        elif path == f"/api/providers/{provider}/check":
            read = request.extensions["timeout"]["read"]
            reads.append(read)
            assert read > server_timeout
            data = {"status": "connected"}
        elif path == "/api/chat/stream":
            chat_count += 1
            event = {"type": "done", "status": "succeeded", "payload": {"conversation_id": "synthetic"}}
            return httpx.Response(200, text=f"data: {json.dumps(event)}\n\n", request=request)
        elif path == "/api/conversations/synthetic":
            data = {"messages": [
                {"role": role, "content": "synthetic"}
                for _ in range(chat_count) for role in ["user", "assistant"]
            ]}
        else:
            pytest.fail(f"Unexpected smoke path: {path}")
        return httpx.Response(200, json=data, request=request)

    monkeypatch.setattr(smoke, "_start_api", start_api)
    monkeypatch.setattr(smoke, "_stop_api", lambda _: None)
    monkeypatch.setattr(smoke.httpx, "Client",
                        lambda **kwargs: real_client(transport=httpx.MockTransport(handler), **kwargs))
    for name in smoke.ALL_SECRET_ENV:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv(smoke.PROVIDER_SECRET_ENV[provider], "synthetic-placeholder")
    smoke.run(provider, model)
    assert len(reads) == 1
    assert chat_count == 2

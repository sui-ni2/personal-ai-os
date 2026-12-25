from __future__ import annotations

from dataclasses import replace
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from personal_ai_os.config import Settings, _ollama_endpoint, _realtime_endpoint
from personal_ai_os.main import create_app
from personal_ai_os_providers import AnthropicAdapter, GrokAdapter, OllamaAdapter, OpenAIAdapter, ProviderError


_ERASE_PAYLOAD = {"confirmation": "ERASE_CORE_DATA", "export_acknowledged": True}


def _csrf_headers(client: TestClient, *, origin: str | None = None) -> dict[str, str]:
    if not client.cookies.get("personal_ai_os_csrf"):
        client.get("/api/auth/status")
    token = client.cookies.get("personal_ai_os_csrf")
    assert token
    return {
        "origin": origin or str(client.base_url).rstrip("/"),
        "sec-fetch-site": "same-origin",
        "x-personal-ai-os-csrf": token,
    }


def test_trusted_host_blocks_dns_rebinding_for_core_data_routes(client: TestClient) -> None:
    exported = client.get("/api/data/core-export", headers={"host": "attacker.example"})
    assert exported.status_code == 400

    erased = client.post(
        "/api/data/core-erase",
        headers={"host": "attacker.example"},
        json=_ERASE_PAYLOAD,
    )
    assert erased.status_code == 400


def test_core_erase_requires_server_issued_csrf_and_trusted_origin(client: TestClient) -> None:
    denied = client.post("/api/data/core-erase", json=_ERASE_PAYLOAD)
    assert denied.status_code == 403

    cross_origin = client.post(
        "/api/data/core-erase",
        headers=_csrf_headers(client, origin="http://attacker.example"),
        json=_ERASE_PAYLOAD,
    )
    assert cross_origin.status_code == 403

    erased = client.post(
        "/api/data/core-erase",
        headers=_csrf_headers(client),
        json=_ERASE_PAYLOAD,
    )
    assert erased.status_code == 200
    assert erased.json()["status"] == "core_data_erased"


def test_malformed_csrf_token_is_rejected_without_server_error(client: TestClient) -> None:
    client.cookies.set("personal_ai_os_csrf", "bad")
    response = client.post(
        "/api/data/core-erase",
        headers={
            "origin": str(client.base_url).rstrip("/"),
            "sec-fetch-site": "same-origin",
            "x-personal-ai-os-csrf": "bad",
        },
        json=_ERASE_PAYLOAD,
    )
    assert response.status_code == 403


def test_csrf_status_never_reflects_a_caller_supplied_cookie(client: TestClient) -> None:
    client.cookies.set("personal_ai_os_csrf", "attacker-controlled-token-value-123456")
    response = client.get("/api/auth/status")
    set_cookie = response.headers["set-cookie"]
    issued = set_cookie.split("personal_ai_os_csrf=", 1)[1].split(";", 1)[0]
    assert response.status_code == 200
    assert issued
    assert issued != "attacker-controlled-token-value-123456"
    assert "samesite=strict" in response.headers["set-cookie"].lower()


def test_untrusted_forwarded_proto_cannot_set_secure_cookie(runtime) -> None:
    runtime.settings = replace(
        runtime.settings,
        auth_required=True,
        access_password="correct horse battery staple",
        session_secret="test-session-secret-that-is-at-least-32-characters",
    )
    app = create_app(runtime=runtime)

    with TestClient(app, base_url="http://testserver") as client:
        response = client.post(
            "/api/auth/login",
            headers={"x-forwarded-proto": "https"},
            json={"password": "correct horse battery staple"},
        )
        assert response.status_code == 200
        assert "secure" not in response.headers["set-cookie"].lower()

    with TestClient(app, base_url="https://testserver") as client:
        response = client.post(
            "/api/auth/login",
            json={"password": "correct horse battery staple"},
        )
        assert response.status_code == 200
        assert "secure" in response.headers["set-cookie"].lower()


def test_release_provider_smoke_verifies_pinned_ollama_archive() -> None:
    workflow = (
        Path(__file__).resolve().parents[3]
        / ".github"
        / "workflows"
        / "release-provider-smoke.yml"
    ).read_text(encoding="utf-8")
    assert "curl -fsSL https://ollama.com/install.sh |" not in workflow
    assert "sha256sum --check --strict" in workflow
    assert "tar --zstd -xf" in workflow
    assert "f7d6bdbcf71b83aa8670c4e7dc4b6936c0952fcf8b114eaf6a11cbadb9684214" in workflow


def test_allowed_hosts_configuration_rejects_wildcards(monkeypatch, tmp_path) -> None:
    monkeypatch.setenv("PERSONAL_AI_OS_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("PERSONAL_AI_OS_REQUIRE_AUTH", "false")
    monkeypatch.setenv("PERSONAL_AI_OS_ALLOWED_HOSTS", "*")
    with pytest.raises(RuntimeError, match="exact host names"):
        Settings.from_env()


def test_docker_deployment_does_not_trust_all_forwarded_headers() -> None:
    root = Path(__file__).resolve().parents[3]
    dockerfile = (root / "Dockerfile").read_text(encoding="utf-8")
    compose = (root / "compose.yaml").read_text(encoding="utf-8")
    env_example = (root / ".env.example").read_text(encoding="utf-8")

    assert "--forwarded-allow-ips=*" not in dockerfile
    assert '"--proxy-headers"' in dockerfile
    assert 'FORWARDED_ALLOW_IPS: "${FORWARDED_ALLOW_IPS:-127.0.0.1}"' in compose
    assert 'PERSONAL_AI_OS_ALLOWED_HOSTS: "${PERSONAL_AI_OS_ALLOWED_HOSTS:-localhost,127.0.0.1}"' in compose
    assert 'PERSONAL_AI_OS_MCP_HTTP_ALLOWED_TARGETS: "${PERSONAL_AI_OS_MCP_HTTP_ALLOWED_TARGETS:-}"' in compose
    assert 'PERSONAL_AI_OS_REQUIRE_AUTH: "${PERSONAL_AI_OS_REQUIRE_AUTH:-false}"' in compose
    assert 'PERSONAL_AI_OS_ACCESS_PASSWORD: "${PERSONAL_AI_OS_ACCESS_PASSWORD:-}"' in compose
    assert 'PERSONAL_AI_OS_SESSION_SECRET: "${PERSONAL_AI_OS_SESSION_SECRET:-}"' in compose
    assert 'PERSONAL_AI_OS_ACCESS_SESSION_HOURS: "${PERSONAL_AI_OS_ACCESS_SESSION_HOURS:-168}"' in compose
    assert 'PERSONAL_AI_OS_CORS_ORIGINS: "${PERSONAL_AI_OS_CORS_ORIGINS:-http://localhost:3000}"' in compose
    assert "FORWARDED_ALLOW_IPS=127.0.0.1" in env_example
    assert "PERSONAL_AI_OS_ALLOWED_HOSTS=localhost,127.0.0.1" in env_example



@pytest.mark.parametrize(
    "host",
    ["localhost", "LOCALHOST.", "127.0.0.1", "[::1]", "[::ffff:127.0.0.1]"],
)
def test_loopback_endpoint_policy(host) -> None:
    with pytest.raises(RuntimeError, match="public host"):
        _realtime_endpoint(f"https://{host}/v1/realtime/calls")
    endpoint = f"http://{host}:11434/v1/chat/completions"
    assert _ollama_endpoint(endpoint) == endpoint


@pytest.mark.parametrize(
    "host",
    [
        "169.254.169.254", "[::ffff:169.254.169.254]", "[fe80::1]", "10.0.0.8",
        "[::ffff:10.0.0.8]", "172.16.0.8", "192.168.0.8", "[fc00::1]",
        "0.0.0.0", "[::]", "239.1.1.1", "[ff02::1]", "[::ffff:224.0.0.1]",
        "240.0.0.1", "100.64.0.1", "[fe80::1%25zone]",
    ],
)
def test_endpoint_validation_rejects_prohibited_ip_categories(host) -> None:
    with pytest.raises(RuntimeError, match="public host"):
        _realtime_endpoint(f"https://{host}/v1/realtime/calls")
    with pytest.raises(RuntimeError, match="prohibited"):
        _ollama_endpoint(f"http://{host}/v1/chat/completions")


@pytest.mark.parametrize("host", ["1.1.1.1", "[2606:4700:4700::1111]", "gateway.example.test"])
def test_endpoint_validation_keeps_public_literals_and_configured_names(host) -> None:
    realtime = f"https://{host}/v1/realtime/calls"
    ollama = f"https://{host}/v1/chat/completions"
    assert _realtime_endpoint(realtime + "/") == realtime
    assert _ollama_endpoint(ollama + "/") == ollama


@pytest.mark.asyncio
@pytest.mark.parametrize("adapter_type", [OpenAIAdapter, AnthropicAdapter, GrokAdapter, OllamaAdapter])
@pytest.mark.parametrize("streaming", [False, True])
async def test_provider_rejects_redirect_without_retry(adapter_type, streaming, monkeypatch) -> None:
    original_client = httpx.AsyncClient
    requests = []

    def upstream(request):
        requests.append(request.url.host)
        return httpx.Response(302, headers={"Location": "https://other.example.test/"})

    def client_factory(**kwargs):
        assert kwargs["trust_env"] is False
        assert kwargs["follow_redirects"] is False
        return original_client(**kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", client_factory)
    adapter = adapter_type(
        True if adapter_type is OllamaAdapter else "synthetic-test-value",
        ("test-model",),
        endpoint="https://upstream.example.test/",
        transport=httpx.MockTransport(upstream),
        max_retries=2,
        retry_base_seconds=0,
    )
    with pytest.raises(ProviderError) as exc:
        if streaming:
            async for _ in adapter._stream_payload({}):
                pytest.fail("A redirect must not yield output")
        else:
            await adapter._post_json({})
    assert exc.value.code == "unexpected_redirect"
    assert exc.value.retryable is False
    assert requests == ["upstream.example.test"]


def test_realtime_rejects_upstream_redirect(runtime, monkeypatch) -> None:
    runtime.settings = replace(runtime.settings, realtime_api_key="synthetic-test-value")
    original_client = httpx.AsyncClient
    requests = []

    def upstream(request):
        requests.append(request.url)
        return httpx.Response(302, headers={"Location": "https://other.example.test/"})

    def client_factory(**kwargs):
        assert kwargs["trust_env"] is False
        assert kwargs["follow_redirects"] is False
        return original_client(transport=httpx.MockTransport(upstream), **kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", client_factory)
    with TestClient(create_app(runtime=runtime)) as client:
        response = client.post(
            "/api/realtime/session", content="v=0", headers={"content-type": "application/sdp"}
        )
    assert response.status_code == 502
    assert "unexpected redirect" in response.json()["detail"]
    assert len(requests) == 1

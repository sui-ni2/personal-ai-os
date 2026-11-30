from __future__ import annotations

from dataclasses import replace
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from personal_ai_os.config import Settings
from personal_ai_os.main import create_app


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

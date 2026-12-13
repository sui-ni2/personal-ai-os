from __future__ import annotations

import ipaddress
import socket
import time

import httpx
import pytest
from personal_ai_os_mcp import (
    ConnectorDefinition,
    ConnectorRegistry,
    ConnectorTransport,
    MCPInvocationError,
)
from personal_ai_os_mcp.transports import HTTPMCPTransport, _resolve_endpoint


def _connector(endpoint: str) -> ConnectorDefinition:
    return ConnectorDefinition(
        id="test-connector",
        name="Test connector",
        transport=ConnectorTransport.HTTP,
        endpoint=endpoint,
    )


def _dns_record(address: str, port: int = 443):
    parsed = ipaddress.ip_address(address)
    family = socket.AF_INET6 if parsed.version == 6 else socket.AF_INET
    return [(family, socket.SOCK_STREAM, socket.IPPROTO_TCP, "", (address, port))]


def test_http_mcp_requires_an_exact_host_port_allowlist() -> None:
    registry = ConnectorRegistry(http_allowed_targets=("127.0.0.1:8765",))
    registry.validate(_connector("http://127.0.0.1:8765/mcp"))

    with pytest.raises(MCPInvocationError, match="not explicitly allowlisted"):
        registry.validate(_connector("http://127.0.0.1:8766/mcp"))


def test_cleartext_http_is_restricted_to_allowlisted_loopback_ip() -> None:
    registry = ConnectorRegistry(http_allowed_targets=("mcp.example:80",))
    with pytest.raises(MCPInvocationError, match="loopback IPs"):
        registry.validate(_connector("http://mcp.example:80/mcp"))


@pytest.mark.asyncio
async def test_hostname_resolution_rejects_loopback_and_private_addresses(monkeypatch) -> None:
    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        lambda host, port, **kwargs: _dns_record("127.0.0.1", port),
    )
    with pytest.raises(MCPInvocationError, match="non-public address"):
        await _resolve_endpoint("https://mcp.example/mcp")


@pytest.mark.asyncio
async def test_hostname_resolution_rejects_mixed_public_and_private_answers(monkeypatch) -> None:
    def mixed_answers(host, port, **kwargs):
        return _dns_record("1.1.1.1", port) + _dns_record("10.0.0.7", port)

    monkeypatch.setattr(socket, "getaddrinfo", mixed_answers)
    with pytest.raises(MCPInvocationError, match="non-public address"):
        await _resolve_endpoint("https://mcp.example/mcp")


@pytest.mark.asyncio
async def test_http_transport_pins_dns_and_preserves_host_and_tls_sni(monkeypatch) -> None:
    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        lambda host, port, **kwargs: _dns_record("1.1.1.1", port),
    )

    captured: dict[str, object] = {}

    class FakeResponse:
        def raise_for_status(self) -> None:
            return None

        def json(self) -> dict[str, object]:
            return {"jsonrpc": "2.0", "result": {"tools": []}}

    class FakeTransport:
        pass

    class FakeAsyncClient:
        def __init__(self, **kwargs) -> None:
            captured["client_options"] = kwargs

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_args) -> None:
            return None

        def build_request(self, method, url, *, json, headers):
            request = httpx.Request(method, url, json=json, headers=headers)
            captured["request"] = request
            return request

        async def send(self, request):
            captured["sent_request"] = request
            return FakeResponse()

    monkeypatch.setattr(
        "personal_ai_os_mcp.transports.httpx.AsyncHTTPTransport",
        lambda **kwargs: FakeTransport(),
    )
    monkeypatch.setattr(
        "personal_ai_os_mcp.transports.httpx.AsyncClient",
        FakeAsyncClient,
    )

    result = await HTTPMCPTransport("https://mcp.example:443/mcp", 5).request(
        {"jsonrpc": "2.0", "id": "test", "method": "tools/list", "params": {}}
    )

    request = captured["sent_request"]
    assert result["result"]["tools"] == []
    assert request.url.host == "1.1.1.1"
    assert request.headers["host"] == "mcp.example:443"
    assert request.extensions["sni_hostname"] == b"mcp.example"
    assert captured["client_options"]["trust_env"] is False


@pytest.mark.asyncio
async def test_hostname_resolution_has_a_bounded_timeout(monkeypatch) -> None:
    def slow_lookup(host, port, **kwargs):
        time.sleep(0.15)
        return _dns_record("1.1.1.1", port)

    monkeypatch.setattr(socket, "getaddrinfo", slow_lookup)
    with pytest.raises(MCPInvocationError, match="DNS resolution timed out"):
        await _resolve_endpoint("https://mcp.example/mcp", timeout_seconds=0.01)



@pytest.mark.asyncio
@pytest.mark.parametrize("mapped", ["::ffff:127.0.0.1", "::ffff:169.254.169.254"])
@pytest.mark.parametrize("mixed", [False, True])
async def test_hostname_rejects_non_public_ipv4_mapped_results(monkeypatch, mapped, mixed) -> None:
    def answers(host, port, **kwargs):
        return (_dns_record("1.1.1.1", port) if mixed else []) + _dns_record(mapped, port)

    monkeypatch.setattr(socket, "getaddrinfo", answers)
    with pytest.raises(MCPInvocationError, match="non-public address"):
        await _resolve_endpoint("https://mcp.example.test/mcp")


@pytest.mark.asyncio
async def test_mcp_rejects_ipv4_mapped_link_local_literal() -> None:
    with pytest.raises(MCPInvocationError, match="prohibited IP address"):
        await _resolve_endpoint("https://[::ffff:169.254.169.254]/mcp")

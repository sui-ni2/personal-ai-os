from __future__ import annotations

import ipaddress
from urllib.parse import urlsplit

from .connectors import ConnectorDefinition, ConnectorTransport
from .gateway import MCPInvocationError
from .transports import ExternalMCPTransport, HTTPMCPTransport, StdioMCPTransport


def _normalize_host(value: str) -> str:
    host = value.strip()
    if not host or "%" in host:
        raise ValueError("MCP target host is invalid")
    try:
        return ipaddress.ip_address(host).compressed.lower()
    except ValueError:
        try:
            normalized = host.encode("idna").decode("ascii").rstrip(".").lower()
        except UnicodeError as exc:
            raise ValueError("MCP target host is invalid") from exc
        if not normalized or "/" in normalized or ":" in normalized:
            raise ValueError("MCP target host is invalid")
        return normalized


def _target_key(host: str, port: int) -> str:
    normalized = _normalize_host(host)
    authority = f"[{normalized}]" if ":" in normalized else normalized
    return f"{authority}:{port}"


def _normalize_allowed_target(value: str) -> str:
    try:
        parsed = urlsplit(f"//{value.strip()}")
        if (
            not parsed.hostname
            or parsed.port is None
            or parsed.username
            or parsed.password
            or parsed.path
            or parsed.query
            or parsed.fragment
        ):
            raise ValueError("MCP HTTP allowlist entries must use exact host:port targets")
        return _target_key(parsed.hostname, parsed.port)
    except ValueError as exc:
        raise ValueError("MCP HTTP allowlist entries must use exact host:port targets") from exc


class ConnectorRegistry:
    def __init__(
        self,
        stdio_commands: dict[str, tuple[str, ...]] | None = None,
        http_allowed_targets: tuple[str, ...] | None = None,
    ) -> None:
        self._stdio_commands = dict(stdio_commands or {})
        self._http_allowed_targets = frozenset(
            _normalize_allowed_target(item) for item in (http_allowed_targets or ())
        )

    @property
    def stdio_command_aliases(self) -> list[str]:
        return sorted(self._stdio_commands)

    def validate(self, connector: ConnectorDefinition) -> None:
        if connector.transport == ConnectorTransport.HTTP:
            if not connector.endpoint:
                raise MCPInvocationError("HTTP connector requires an endpoint")
            try:
                parsed = urlsplit(connector.endpoint)
                hostname = parsed.hostname
                port = parsed.port or (443 if parsed.scheme == "https" else 80)
            except ValueError as exc:
                raise MCPInvocationError("HTTP connector endpoint is invalid") from exc
            if parsed.scheme not in {"http", "https"} or not hostname:
                raise MCPInvocationError("HTTP connector endpoint must use http or https")
            if parsed.username or parsed.password or parsed.fragment:
                raise MCPInvocationError("HTTP connector endpoint must not contain credentials or fragments")
            try:
                target = _target_key(hostname, port)
            except ValueError as exc:
                raise MCPInvocationError("HTTP connector endpoint host is invalid") from exc
            if target not in self._http_allowed_targets:
                raise MCPInvocationError(
                    "HTTP connector target is not explicitly allowlisted as an exact host:port"
                )
            try:
                address = ipaddress.ip_address(_normalize_host(hostname))
            except ValueError:
                address = None
            if address is not None and (
                address.is_link_local
                or address.is_multicast
                or address.is_unspecified
                or address.is_reserved
            ):
                raise MCPInvocationError("HTTP connector target uses a prohibited IP address")
            if parsed.scheme == "http" and (address is None or not address.is_loopback):
                raise MCPInvocationError(
                    "Cleartext HTTP MCP connectors are restricted to explicitly allowlisted loopback IPs"
                )
        elif connector.transport == ConnectorTransport.STDIO:
            if not connector.command or connector.command not in self._stdio_commands:
                raise MCPInvocationError("stdio connector command is not allowlisted")
        else:
            raise MCPInvocationError("Unsupported MCP connector transport")

    def create_transport(self, connector: ConnectorDefinition) -> ExternalMCPTransport:
        self.validate(connector)
        if connector.transport == ConnectorTransport.HTTP:
            assert connector.endpoint is not None
            return HTTPMCPTransport(connector.endpoint, connector.timeout_seconds)
        assert connector.command is not None
        return StdioMCPTransport(
            self._stdio_commands[connector.command], connector.timeout_seconds
        )

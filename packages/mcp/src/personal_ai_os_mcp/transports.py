from __future__ import annotations

import asyncio
import ipaddress
import json
import os
import socket
import subprocess
from typing import Any, Protocol
from urllib.parse import urlsplit, urlunsplit
from uuid import uuid4

import httpx

from .connectors import DiscoveredTool
from .gateway import MCPInvocationError


PROTOCOL_VERSION = "2026-07-28"
DNS_RESOLUTION_TIMEOUT_SECONDS = 5.0
MAX_DISCOVERY_PAGES = 32
MAX_DISCOVERED_TOOLS = 4096


def mcp_request(method: str, params: dict[str, Any] | None = None) -> dict[str, Any]:
    payload_params = dict(params or {})
    payload_params["_meta"] = {
        "io.modelcontextprotocol/protocolVersion": PROTOCOL_VERSION,
        "io.modelcontextprotocol/clientInfo": {"name": "personal-ai-os", "version": "0.1.0"},
        "io.modelcontextprotocol/clientCapabilities": {},
    }
    return {
        "jsonrpc": "2.0",
        "id": str(uuid4()),
        "method": method,
        "params": payload_params,
    }


def parse_result(response: dict[str, Any]) -> dict[str, Any]:
    if response.get("jsonrpc") != "2.0":
        raise MCPInvocationError("MCP server returned an invalid JSON-RPC response")
    if "error" in response:
        error = response.get("error") or {}
        raise MCPInvocationError(str(error.get("message") or "MCP request failed"))
    result = response.get("result")
    if not isinstance(result, dict):
        raise MCPInvocationError("MCP server response is missing a result object")
    return result


class ExternalMCPTransport(Protocol):
    async def request(self, payload: dict[str, Any]) -> dict[str, Any]: ...


def _is_public_dns_address(address: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    mapped = getattr(address, "ipv4_mapped", None)
    candidates = (address, mapped) if mapped is not None else (address,)
    return all(
        candidate.is_global
        and not candidate.is_loopback
        and not candidate.is_private
        and not candidate.is_link_local
        and not candidate.is_multicast
        and not candidate.is_unspecified
        and not candidate.is_reserved
        for candidate in candidates
    )


async def _resolve_endpoint(
    endpoint: str, timeout_seconds: float = DNS_RESOLUTION_TIMEOUT_SECONDS
) -> tuple[Any, str, int, ipaddress.IPv4Address | ipaddress.IPv6Address]:
    try:
        parsed = urlsplit(endpoint)
        hostname = parsed.hostname
        port = parsed.port or (443 if parsed.scheme == "https" else 80)
    except ValueError as exc:
        raise MCPInvocationError("HTTP MCP connector endpoint is invalid") from exc
    if not hostname or "%" in hostname:
        raise MCPInvocationError("HTTP MCP connector hostname is invalid")

    try:
        literal = ipaddress.ip_address(hostname)
    except ValueError:
        try:
            records = await asyncio.wait_for(
                asyncio.to_thread(
                    socket.getaddrinfo,
                    hostname,
                    port,
                    type=socket.SOCK_STREAM,
                ),
                timeout=min(timeout_seconds, DNS_RESOLUTION_TIMEOUT_SECONDS),
            )
        except TimeoutError as exc:
            raise MCPInvocationError("HTTP MCP connector DNS resolution timed out") from exc
        except OSError as exc:
            raise MCPInvocationError("HTTP MCP connector hostname could not be resolved") from exc
        addresses: list[ipaddress.IPv4Address | ipaddress.IPv6Address] = []
        for record in records:
            try:
                address = ipaddress.ip_address(record[4][0])
            except ValueError:
                continue
            if address not in addresses:
                addresses.append(address)
        if not addresses:
            raise MCPInvocationError("HTTP MCP connector hostname returned no usable addresses")
        # A hostname must resolve only to public addresses. Reject mixed public/private
        # answers rather than selecting the public answer and leaving a rebinding path.
        if not all(_is_public_dns_address(address) for address in addresses):
            raise MCPInvocationError("HTTP MCP connector hostname resolved to a non-public address")
        pinned_address = addresses[0]
    else:
        effective = getattr(literal, "ipv4_mapped", None) or literal
        if (
            effective.is_link_local
            or effective.is_multicast
            or effective.is_unspecified
            or literal.is_link_local
            or literal.is_multicast
            or literal.is_unspecified
            or (not effective.is_loopback and (
                effective.is_reserved
                or literal.is_reserved
                or (not effective.is_global and not effective.is_private)
            ))
        ):
            raise MCPInvocationError("HTTP MCP connector uses a prohibited IP address")
        # Non-public IP literals are usable only because ConnectorRegistry requires an
        # exact host:port allowlist entry before a transport can be created.
        pinned_address = literal

    return parsed, hostname.encode("idna").decode("ascii"), port, pinned_address


class HTTPMCPTransport:
    def __init__(self, endpoint: str, timeout_seconds: float) -> None:
        self.endpoint = endpoint
        self.timeout_seconds = timeout_seconds

    async def request(self, payload: dict[str, Any]) -> dict[str, Any]:
        parsed, hostname, port, pinned_address = await _resolve_endpoint(
            self.endpoint, self.timeout_seconds
        )
        pinned_host = (
            f"[{pinned_address.compressed}]"
            if pinned_address.version == 6
            else pinned_address.compressed
        )
        pinned_url = urlunsplit(
            (
                parsed.scheme,
                f"{pinned_host}:{port}",
                parsed.path or "/",
                parsed.query,
                "",
            )
        )
        headers = {
            "MCP-Protocol-Version": PROTOCOL_VERSION,
            "Mcp-Method": str(payload.get("method") or ""),
            "Content-Type": "application/json",
            # Keep the original authority while connecting to the DNS-pinned address.
            "Host": parsed.netloc,
        }
        params = payload.get("params") or {}
        if payload.get("method") == "tools/call" and isinstance(params.get("name"), str):
            headers["Mcp-Name"] = params["name"]

        try:
            transport = httpx.AsyncHTTPTransport(trust_env=False, retries=0)
            async with httpx.AsyncClient(
                transport=transport,
                timeout=httpx.Timeout(self.timeout_seconds),
                follow_redirects=False,
                trust_env=False,
            ) as client:
                request = client.build_request("POST", pinned_url, json=payload, headers=headers)
                if parsed.scheme == "https":
                    request.extensions["sni_hostname"] = hostname.encode("ascii")
                response = await client.send(request)
                response.raise_for_status()
                body = response.json()
        except httpx.TimeoutException as exc:
            raise MCPInvocationError("HTTP MCP connector timed out") from exc
        except httpx.HTTPStatusError as exc:
            raise MCPInvocationError(
                f"HTTP MCP connector returned status {exc.response.status_code}"
            ) from exc
        except (httpx.HTTPError, ValueError) as exc:
            raise MCPInvocationError("HTTP MCP connector request failed") from exc
        if not isinstance(body, dict):
            raise MCPInvocationError("HTTP MCP connector returned invalid JSON")
        return body


class StdioMCPTransport:
    def __init__(self, argv: tuple[str, ...], timeout_seconds: float) -> None:
        if not argv:
            raise ValueError("stdio MCP command is empty")
        self.argv = argv
        self.timeout_seconds = timeout_seconds

    async def request(self, payload: dict[str, Any]) -> dict[str, Any]:
        creationflags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
        process = await asyncio.create_subprocess_exec(
            *self.argv,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
            creationflags=creationflags,
        )
        try:
            assert process.stdin is not None
            assert process.stdout is not None
            process.stdin.write((json.dumps(payload, ensure_ascii=False) + "\n").encode("utf-8"))
            await process.stdin.drain()
            line = await asyncio.wait_for(
                process.stdout.readline(), timeout=self.timeout_seconds
            )
            if not line:
                raise MCPInvocationError("stdio MCP connector closed without a response")
            try:
                response = json.loads(line.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                raise MCPInvocationError("stdio MCP connector returned invalid JSON") from exc
            if not isinstance(response, dict):
                raise MCPInvocationError("stdio MCP connector returned invalid JSON")
            return response
        except TimeoutError as exc:
            raise MCPInvocationError("stdio MCP connector timed out") from exc
        finally:
            if process.returncode is None:
                try:
                    process.terminate()
                except ProcessLookupError:
                    pass
                try:
                    await asyncio.wait_for(process.wait(), timeout=1)
                except (TimeoutError, asyncio.CancelledError) as exc:
                    # The overall discovery deadline may expire during cleanup.
                    # Reap the already-started process before propagating cancellation.
                    if process.returncode is None:
                        try:
                            process.kill()
                        except ProcessLookupError:
                            pass
                    await process.wait()
                    if isinstance(exc, asyncio.CancelledError):
                        raise


async def discover_tools(
    connector_id: str, transport: ExternalMCPTransport
) -> list[DiscoveredTool]:
    discovered: list[DiscoveredTool] = []
    seen: set[str] = set()
    cursor: str | None = None
    for _ in range(MAX_DISCOVERY_PAGES):
        params = {} if cursor is None else {"cursor": cursor}
        result = parse_result(await transport.request(mcp_request("tools/list", params)))
        tools = result.get("tools")
        if not isinstance(tools, list):
            raise MCPInvocationError("MCP tools/list result is invalid")
        if len(discovered) + len(tools) > MAX_DISCOVERED_TOOLS:
            raise MCPInvocationError("MCP discovery exceeded the tool limit")
        for item in tools:
            if not isinstance(item, dict) or not isinstance(item.get("name"), str):
                raise MCPInvocationError("MCP tools/list contains an invalid tool")
            discovered.append(
                DiscoveredTool(
                    name=item["name"],
                    description=str(item.get("description") or ""),
                    input_schema=item.get("inputSchema")
                    if isinstance(item.get("inputSchema"), dict)
                    else {},
                    connector_id=connector_id,
                )
            )
        cursor = result.get("nextCursor")
        if cursor is None:
            return discovered
        if not isinstance(cursor, str) or cursor in seen:
            raise MCPInvocationError("MCP tools/list returned an invalid or repeated cursor")
        seen.add(cursor)
    raise MCPInvocationError("MCP discovery exceeded the page limit")


async def call_tool(
    transport: ExternalMCPTransport, tool_name: str, arguments: dict[str, Any]
) -> dict[str, Any]:
    response = await transport.request(
        mcp_request("tools/call", {"name": tool_name, "arguments": arguments})
    )
    return parse_result(response)

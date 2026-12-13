from __future__ import annotations

from typing import TYPE_CHECKING

from .studio_v2_schemas import (
    EffectiveToolDecision, ExecutionPolicy, SharedConnectorSummary, SharedToolRef,
    SharedToolsCatalogResponse, StopRuleMatchKey,
)

if TYPE_CHECKING:
    from .runtime import Runtime


def build_shared_tools_catalog(
    runtime: Runtime | None, *, tenant_id: str
) -> SharedToolsCatalogResponse:
    """Project only trusted metadata; never discover, connect or invoke a tool."""
    if runtime is None:
        return SharedToolsCatalogResponse(connectors=[], tools=[])
    tools = [
        SharedToolRef(source="builtin", connector_name="内置参考工具", tool_name=tool.name,
                      description=tool.description, enabled=True, allowed=True, risk="low", effect="read")
        for tool in runtime.mcp.list_tools("general")
        if (tool.server, tool.name) == ("local-reference", "system.echo")
    ]
    connectors: list[SharedConnectorSummary] = []
    # The canonical connector registry is tenant-scoped, not Studio owner-scoped.
    if runtime.external_mcp.database.tenant_id == tenant_id:
        for item in runtime.external_mcp.list():
            names = sorted(set(item.allowed_tools))
            connectors.append(SharedConnectorSummary(
                id=item.id, name=item.name, transport=item.transport, enabled=item.enabled,
                connection_status=item.connection_status, allowed_tools=names,
            ))
            tools.extend(SharedToolRef(
                source="mcp", connector_id=item.id, connector_name=item.name, tool_name=name,
                enabled=item.enabled, allowed=True, risk="medium", effect="external_write",
            ) for name in names)
    return SharedToolsCatalogResponse(connectors=connectors, tools=tools)


def evaluate_effective_tool_policy(
    tool: SharedToolRef | None, *, granted: bool, bot_enabled: bool,
    execution_policy: ExecutionPolicy, policy_override: ExecutionPolicy | None = None,
    matched_rule: StopRuleMatchKey | None = None,
) -> tuple[EffectiveToolDecision, str]:
    """Configuration preview, not an execution authorization or a connector grant."""
    if not bot_enabled:
        return "deny", "bot_disabled"
    if tool is None or not tool.enabled or not tool.allowed:
        return "deny", "not_in_shared_allowlist"
    if not granted:
        return "deny", "not_granted_to_bot"
    if execution_policy == "never" or policy_override == "never":
        return "deny", "explicit_never"
    if matched_rule is not None:
        return "ask", "stop_rule"
    if tool.effect == "external_write" or tool.risk == "high":
        return "ask", "external_or_high_risk"
    if execution_policy == "ask" or policy_override == "ask":
        return "ask", "configured_ask"
    if tool.risk == "low" and tool.effect == "read":
        return "allow", "low_risk_read_only"
    return "ask", "not_low_risk_read_only"

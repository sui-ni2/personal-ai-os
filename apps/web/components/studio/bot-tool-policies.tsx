import Link from "next/link";
import { Cable } from "lucide-react";
import type { StudioExecutionPolicy, StudioSharedTool, StudioSharedTools, StudioToolKey, StudioToolPolicy } from "@/lib/studio-v2-api";

export function studioToolKey(tool: StudioToolKey) {
  return JSON.stringify([tool.source, tool.connector_id, tool.tool_name]);
}

function preview(tool: StudioSharedTool | undefined, policy: StudioToolPolicy | undefined, enabled: boolean, connectors: boolean, defaultPolicy: StudioExecutionPolicy) {
  if (!enabled || !tool?.enabled || !tool.allowed || !policy?.enabled || (tool.source === "mcp" && !connectors)) return "禁止";
  if (defaultPolicy === "never" || policy.policy_override === "never") return "禁止";
  if (tool.effect === "read" && tool.risk === "low" && defaultPolicy === "always" && policy.policy_override !== "ask") return "低风险只读放行";
  return "询问";
}

export function BotToolPolicies({ catalog, policies, enabled, connectors, defaultPolicy, onChange }: {
  catalog: StudioSharedTools; policies: StudioToolPolicy[]; enabled: boolean; connectors: boolean;
  defaultPolicy: StudioExecutionPolicy; onChange: (policies: StudioToolPolicy[]) => void;
}) {
  const byKey = new Map(policies.map((policy) => [studioToolKey(policy), policy]));
  const available = new Set(catalog.tools.map(studioToolKey));
  const stale = policies.filter((policy) => !available.has(studioToolKey(policy)) || !catalog.tools.find((tool) => studioToolKey(tool) === studioToolKey(policy))?.enabled);
  function change(tool: StudioSharedTool, value?: StudioToolPolicy) {
    const rest = policies.filter((item) => studioToolKey(item) !== studioToolKey(tool));
    onChange(value ? [...rest, value] : rest);
  }
  function group(title: string, tools: StudioSharedTool[]) {
    return tools.length > 0 && <div className="space-y-2"><h4 className="text-sm font-medium">{title}</h4>
      {tools.map((tool) => {
        const key = studioToolKey(tool);
        const policy = byKey.get(key);
        const displayName = `${tool.connector_name} · ${tool.tool_name}`;
        const identity = { source: tool.source, connector_id: tool.connector_id, tool_name: tool.tool_name };
        return <div key={key} className="grid gap-2 rounded-control border border-line p-3 sm:grid-cols-[minmax(0,1fr)_auto]">
          <label className="flex min-h-11 min-w-0 items-center gap-3"><input type="checkbox" className="size-4 shrink-0 accent-[var(--accent)]" aria-label={`授权 ${displayName}`} checked={Boolean(policy?.enabled && tool.enabled)} disabled={!tool.enabled || !tool.allowed} onChange={(event) => change(tool, event.target.checked ? { ...identity, enabled: true, policy_override: policy?.policy_override ?? null } : undefined)} />
            <span className="min-w-0 break-words"><span className="block text-sm font-medium">{tool.tool_name}</span><span className="text-xs text-text-secondary">{tool.effect === "read" ? "只读" : "可能写入"}{!tool.enabled ? " · 连接器停用" : ""}{tool.description ? ` · ${tool.description}` : ""}</span></span>
          </label>
          <div className="flex flex-wrap items-center gap-2"><span className="chip">{preview(tool, policy, enabled, connectors, defaultPolicy)}</span>
            <select className="field max-w-full" aria-label={`${displayName} 授权策略`} disabled={!policy?.enabled || !tool.enabled} value={policy?.policy_override ?? ""} onChange={(event) => change(tool, { ...identity, enabled: true, policy_override: (event.target.value || null) as StudioExecutionPolicy | null })}>
              <option value="">跟随默认</option><option value="ask">Ask</option><option value="never">Never</option><option value="always">Always</option>
            </select></div>
        </div>;
      })}
    </div>;
  }
  return <div className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="section-title">伙伴工具授权</h3><Link className="button-secondary" href="/settings#mcp-settings"><Cable size={16} aria-hidden />全局共享工具 / MCP</Link></div>
    <p className="text-sm text-text-secondary">共享目录仅提供候选工具，未勾选即禁止。外部工具还需开启本伙伴的连接器能力；遇到红线仍须人工确认。本期只保存配置，不调用工具。</p>
    {group("内置安全工具", catalog.tools.filter((tool) => tool.source === "builtin"))}
    {catalog.connectors.map((connector) => <div key={connector.id}>{group(connector.name, catalog.tools.filter((tool) => tool.connector_id === connector.id)) || <p className="text-sm text-text-secondary">{connector.name} · 尚无白名单工具</p>}</div>)}
    {!catalog.connectors.length && <p className="rounded-control bg-surface-subtle p-3 text-sm text-text-secondary">尚无外部连接器。前往共享工具设置配置一次，各伙伴再分别授权。</p>}
    {!!stale.length && <div className="rounded-control border border-line p-3"><p className="text-sm text-warning">{stale.length} 项授权已因共享白名单或连接器变化而失效。</p><button type="button" className="button-quiet" onClick={() => { const keys = new Set(stale.map(studioToolKey)); onChange(policies.filter((policy) => !keys.has(studioToolKey(policy)))); }}>移除失效授权</button></div>}
  </div>;
}

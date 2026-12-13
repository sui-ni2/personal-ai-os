"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowUpRight, Cable, Copy, Plus, Trash2 } from "lucide-react";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui-states";
import { apiJson } from "@/lib/api";
import { bootstrapStudio, deleteStudioBot, duplicateStudioBot, getStudioSettings, getStudioSharedTools, updateStudioBot, type StudioBot, type StudioProvider, type StudioSettings, type StudioSharedTools } from "@/lib/studio-v2-api";
import { StudioBotBadge } from "./agent-avatar";
import { BotConfigForm } from "./bot-config-form";
import { StudioSettingsPanel } from "./studio-settings-panel";

const preview = process.env.NEXT_PUBLIC_PERSONAL_AI_OS_MOBILE_PREVIEW === "true";
const previewBots: StudioBot[] = ([
  ["gpt", "GPT", "幕僚长 / 总控", "success", "拆解目标并汇总交付"],
  ["claude", "Claude", "分析专员", "accent", "审校方案并标出证据缺口"],
  ["deepseek", "DeepSeek", "执行专员", "info", "提出步骤、验收与回滚方案"],
] as const).map(([id, name, role_title, avatar_tone, signature]) => ({
  id, name, role_title, avatar_tone, signature, engine_id: id, model_label: name, style_key: "严谨推理", private_prompt: "",
  avatar_kind: "default", avatar_shape: id === "gpt" ? "circle" : "squircle", enabled: true,
  duties: [signature], output_standards: ["明确结论和验收依据"], stop_rules: [{ id: "scope", label: "授权范围不清时先询问", match_key: "uncertain_authority" }], execution_policy: "ask", binding: null,
  capabilities: { deep_think: false, web: false, canvas: false, connectors: false },
  trigger_modes: id === "gpt" ? ["mention", "coordinator_dispatch"] : ["mention", "coordinator_dispatch", "pipeline_node"],
  is_coordinator: id === "gpt", routine_spec: null, pinned_in_nav: false, is_default: true, created_at: "", updated_at: "",
}));
const previewSettings: StudioSettings = { default_collaboration_mode: "coordinator", max_auto_turns: 6, coordinator_bot_id: "gpt", pipeline_bot_ids: ["claude", "deepseek"], nav_items: ["chat", "bots", "groups", "artifacts"], updated_at: "" };
const emptyCatalog: StudioSharedTools = { connectors: [], tools: [] };

type ManagementData = { bots: StudioBot[]; settings: StudioSettings; catalog: StudioSharedTools; providers: StudioProvider[] };
export function BotManagementWorkspace() {
  const [data, setData] = useState<ManagementData | undefined>(() => preview ? { bots: previewBots, settings: previewSettings, catalog: emptyCatalog, providers: [] } : undefined);
  const [selected, setSelected] = useState<string | null>(preview ? previewBots[0].id : null);
  const [dirty, setDirty] = useState(false);
  const [pending, setPending] = useState<string>();
  const [confirm, setConfirm] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const details = useRef<HTMLElement>(null);
  useEffect(() => {
    if (preview) return;
    let active = true;
    setFailed(false);
    // Bootstrap first so the initial preferences reference the actual default partners.
    void bootstrapStudio().then(async ({ bots }) => {
      const [settings, catalog, providers] = await Promise.all([getStudioSettings(), getStudioSharedTools(), apiJson<{ items: StudioProvider[] }>("/api/providers")]);
      if (!active) return;
      setData({ bots, settings, catalog, providers: providers.items }); setSelected(bots[0]?.id ?? null);
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [retry]);
  function choose(id: string | null) {
    if (id === selected) { details.current?.focus(); return; }
    if (dirty && !window.confirm("切换伙伴会放弃未保存的更改，继续？")) return;
    setDirty(false); setSelected(id); setConfirm(undefined);
    requestAnimationFrame(() => details.current?.focus());
  }
  function mergeBot(bot: StudioBot, select = false) {
    setData((old) => old && ({ ...old, bots: old.bots.some((item) => item.id === bot.id) ? old.bots.map((item) => item.id === bot.id ? bot : item) : [...old.bots, bot] }));
    if (select) setSelected(bot.id);
  }
  async function refreshSettings(): Promise<StudioSettings | undefined> {
    if (preview) return undefined;
    try {
      const settings = await getStudioSettings();
      setData((old) => old && ({ ...old, settings }));
      return settings;
    } catch {
      setError("伙伴已更新，但协作规则尚未刷新。请刷新页面后重试。");
      return undefined;
    }
  }
  async function mutate(bot: StudioBot, action: "toggle" | "duplicate" | "archive") {
    if (pending || preview) return;
    const switchesView = action === "duplicate" || (action === "archive" && selected === bot.id);
    if (dirty && switchesView && !window.confirm("此操作会离开当前表单并放弃未保存的更改，继续？")) return;
    setPending(bot.id); setError(""); setStatus("");
    try {
      if (action === "toggle") {
        const updated = await updateStudioBot(bot.id, { enabled: !bot.enabled, expected_updated_at: bot.updated_at });
        mergeBot(updated); setStatus(`${updated.name} 已${updated.enabled ? "启用" : "停用"}。`); await refreshSettings();
      } else if (action === "duplicate") {
        const copy = await duplicateStudioBot(bot.id);
        setDirty(false); mergeBot(copy, true); setStatus("已复制伙伴配置；未继承工具授权，请按需勾选。");
      } else {
        await deleteStudioBot(bot.id);
        const remaining = data?.bots.filter((item) => item.id !== bot.id) ?? [];
        setData((old) => old && ({ ...old, bots: old.bots.filter((item) => item.id !== bot.id) }));
        if (selected === bot.id) { setDirty(false); setSelected(remaining[0]?.id ?? null); }
        setStatus("已从活跃列表移除；历史对话、记忆和成品均保留。"); await refreshSettings();
      }
      setConfirm(undefined);
    } catch (cause) {
      setError(cause instanceof Error && cause.message.includes("(409)") ? "伙伴已在别处更新，请刷新页面后重试。" : "操作未完成，请重试。历史对话不会被删除。");
    } finally { setPending(undefined); }
  }
  const bot = data?.bots.find((item) => item.id === selected);
  const connectors = data?.catalog.connectors.filter((item) => item.enabled).length ?? 0;
  const tools = data?.catalog.tools.filter((item) => item.enabled && item.allowed).length ?? 0;
  return <div className="space-y-5">
    <div className="flex flex-wrap items-center gap-2">
      <Link href="/settings" className="button-quiet"><ArrowLeft size={16} aria-hidden />返回设定</Link>
      <Link href="/settings#mcp-settings" className="button-secondary"><Cable size={16} aria-hidden />全局共享工具 / MCP{data && !preview && <span className="text-xs text-text-secondary">{connectors} 个连接器 · {tools} 项工具</span>}</Link>
      <Link href="/studio" className="button-quiet">前往 Studio<ArrowUpRight size={15} aria-hidden /></Link>
    </div>
    {preview && <p className="panel p-4 text-sm text-text-secondary"><strong className="text-text-primary">界面预览 · 只读</strong>　以下为示例配置；未连接服务，不保存任何更改。</p>}
    {failed ? <ErrorState title="无法读取伙伴配置" detail="请启动本地 API 或检查访问权限，随后重试。" action={<button className="button-secondary" type="button" onClick={() => setRetry((value) => value + 1)}>重试</button>} /> : !data ? <LoadingState label="正在读取伙伴与协作规则…" /> : <>
      <StudioSettingsPanel key={data.settings.updated_at} value={data.settings} bots={data.bots} readOnly={preview} onSaved={(settings) => { setData((old) => old && ({ ...old, settings })); setStatus("协作规则已保存。当前不会运行协作任务。"); }} onReload={refreshSettings} />
      <div className="grid min-w-0 items-start gap-4 xl:grid-cols-[340px_minmax(0,1fr)] min-[1120px]:grid-cols-[300px_minmax(0,1fr)]">
        <section className="panel min-w-0 space-y-3 p-3 sm:p-4" aria-label="伙伴列表">
          <div className="flex flex-wrap items-center justify-between gap-2"><div className="flex items-center gap-2"><h2 className="section-title">全部伙伴</h2><span className="chip">{data.bots.length}</span></div><button className="button-ink" type="button" disabled={preview || Boolean(pending)} onClick={() => choose(null)}><Plus size={16} aria-hidden />新建 Bot</button></div>
          {status && <p className="text-sm text-success" role="status">{status}</p>}
          {error && <p className="text-sm text-danger" role="alert">{error}</p>}
          <ul className="space-y-2">
            {data.bots.map((item) => <li key={item.id} className={`min-w-0 rounded-control border p-2 ${item.id === selected ? "border-line-strong bg-surface-subtle" : "border-line bg-surface"}`}>
              <button type="button" aria-current={item.id === selected ? "true" : undefined} className="flex min-h-11 w-full items-center gap-3 rounded-small px-1 text-left" onClick={() => choose(item.id)}>
                <StudioBotBadge bot={item} /><span className="min-w-0 break-words"><strong className="block font-medium">{item.name}</strong><span className="block text-xs text-text-secondary">{item.role_title || "未设职称"}</span></span>
              </button>
              <div className="mt-1 flex flex-wrap items-center justify-between gap-1"><button type="button" className="button-quiet gap-2" role="switch" aria-label={`启用 ${item.name}`} aria-checked={item.enabled} disabled={preview || Boolean(pending)} onClick={() => void mutate(item, "toggle")}><span aria-hidden className={`status-dot ${item.enabled ? "bg-success" : "bg-muted"}`} />{item.enabled ? "已启用" : "已停用"}</button>
                <div className="flex"><button type="button" className="icon-button" title="复制伙伴" aria-label={`复制 ${item.name}`} disabled={preview || Boolean(pending)} onClick={() => void mutate(item, "duplicate")}><Copy size={16} aria-hidden /></button>
                  <button type="button" className="icon-button" title="从活跃列表移除" aria-label={`移除 ${item.name}`} aria-expanded={confirm === item.id} disabled={preview || Boolean(pending) || data.bots.length <= 1} onClick={() => setConfirm(confirm === item.id ? undefined : item.id)}><Trash2 size={16} aria-hidden /></button></div>
              </div>
              {confirm === item.id && <div className="mt-2 border-t border-line p-2"><p className="text-sm text-text-secondary">移除「{item.name}」？它将退出活跃列表，历史对话、记忆和成品完整保留。</p><div className="mt-2 flex flex-wrap gap-2"><button type="button" className="button-secondary text-danger" disabled={Boolean(pending)} onClick={() => void mutate(item, "archive")}>确认移除</button><button type="button" className="button-quiet" onClick={() => setConfirm(undefined)}>取消</button></div></div>}
            </li>)}
          </ul>
          <div className="rounded-control border border-line p-3"><p className="text-sm text-text-secondary">连接器只配置一次，每位伙伴分别授权。</p><Link href="/settings#mcp-settings" className="button-quiet px-0"><Cable size={15} aria-hidden />管理共享工具 / MCP</Link></div>
        </section>
        <section ref={details} tabIndex={-1} aria-label="伙伴详情" className="min-w-0 scroll-mt-4">
          {preview && !bot ? <EmptyState title="请选择示例伙伴" description="选择一位伙伴查看独立配置。" /> : <BotConfigForm key={bot?.id ?? "new"} bot={bot} providers={data.providers} catalog={data.catalog} readOnly={preview} onDirty={setDirty} onSaved={(saved) => { mergeBot(saved, true); void refreshSettings(); }} />}
        </section>
      </div>
    </>}
  </div>;
}

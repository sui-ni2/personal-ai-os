"use client";

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Plus, Trash2 } from "lucide-react";
import { ErrorState, LoadingState } from "@/components/ui-states";
import {
  createStudioBot, getStudioBot, getStudioBotToolPolicies, putStudioBotToolPolicies, updateStudioBot, uploadStudioAvatar,
  type StudioBot, type StudioBotConfig, type StudioBotCreate, type StudioProvider, type StudioSharedTools,
  type StudioStopKind, type StudioToolPolicy, type StudioTriggerMode,
} from "@/lib/studio-v2-api";
import { StudioBotBadge } from "./agent-avatar";
import { BotToolPolicies, studioToolKey } from "./bot-tool-policies";
import { avatarPresets, styles } from "./studio-types";

const toneLabels = { inherit: "跟随头像", neutral: "墨色", accent: "品牌暖色", info: "信息蓝", success: "柔绿", muted: "低调灰" } as const;
const policyLabels = { ask: "Ask · 每次询问", never: "Never · 禁止", always: "Always · 低风险只读放行" } as const;
const ruleLabels: Record<StudioStopKind, string> = {
  external_write: "外部写入", private_scope_transfer: "跨私聊或隐私范围", destructive_change: "破坏性变更",
  uncertain_authority: "授权不明确", needs_user_input: "缺少人工输入",
};
const triggers: [StudioTriggerMode, string][] = [["mention", "@ 提及"], ["coordinator_dispatch", "主控派发"], ["pipeline_node", "接力节点"], ["routine", "定时 Routine 草案"]];
const capabilityLabels = { deep_think: "深度思考", web: "联网", canvas: "画布", connectors: "连接器" } as const;
const capabilities = Object.keys(capabilityLabels) as (keyof StudioBotConfig["capabilities"])[];
const templates = [
  { role_title: "幕僚长 / 总控", engine_id: "gpt", duties: ["拆解目标并派发任务", "汇总交付"], output_standards: ["注明分工和验收标准"], is_coordinator: true },
  { role_title: "分析专员", engine_id: "claude", duties: ["审校方案并识别信息缺口"], output_standards: ["区分证据与推断"], is_coordinator: false },
  { role_title: "执行专员", engine_id: "deepseek", duties: ["拆解步骤并拟定测试与回滚方案"], output_standards: ["汇报结果、检查和遗留问题"], is_coordinator: false },
] as const;

type Draft = StudioBotConfig & Required<Pick<StudioBotCreate, "name" | "engine_id" | "model_label" | "role_title" | "signature" | "style_key" | "private_prompt" | "avatar_kind">> & {
  avatar_preset: StudioBot["avatar_preset"]; avatar_asset_id: StudioBot["avatar_asset_id"];
};
function draftOf(bot?: StudioBot): Draft {
  return {
    name: bot?.name ?? "", engine_id: bot?.engine_id ?? "gpt", model_label: bot?.model_label ?? "", role_title: bot?.role_title ?? "",
    signature: bot?.signature ?? "", style_key: bot?.style_key ?? styles[0], private_prompt: bot?.private_prompt ?? "",
    avatar_kind: bot?.avatar_kind ?? "default", avatar_preset: bot?.avatar_preset ?? null, avatar_asset_id: bot?.avatar_asset_id ?? null,
    avatar_shape: bot?.avatar_shape ?? "squircle", avatar_tone: bot?.avatar_tone ?? "inherit", enabled: bot?.enabled ?? true,
    binding: bot?.binding ?? null, duties: bot?.duties ?? [], output_standards: bot?.output_standards ?? [], stop_rules: bot?.stop_rules ?? [],
    execution_policy: bot?.execution_policy ?? "ask", is_coordinator: bot?.is_coordinator ?? false,
    capabilities: bot?.capabilities ?? { deep_think: false, web: false, canvas: false, connectors: false },
    trigger_modes: bot?.trigger_modes ?? ["mention"], routine_spec: bot?.routine_spec ?? null, pinned_in_nav: bot?.pinned_in_nav ?? false,
  };
}
function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="grid min-w-0 gap-1.5 text-xs font-medium text-text-secondary">{label}{children}</label>;
}
function Toggle({ label, checked, change }: { label: string; checked: boolean; change: (checked: boolean) => void }) {
  return <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" className="size-4 accent-[var(--accent)]" checked={checked} onChange={(event) => change(event.target.checked)} />{label}</label>;
}
function LineList({ title, items, change }: { title: string; items: string[]; change: (items: string[]) => void }) {
  return <fieldset className="min-w-0 space-y-2"><legend className="text-sm font-medium">{title}</legend>
    {items.map((item, index) => <div key={index} className="flex gap-2">
      <input className="field min-w-0 flex-1" aria-label={`${title} ${index + 1}`} value={item} maxLength={240} onChange={(event) => change(items.map((line, i) => i === index ? event.target.value : line))} />
      <button type="button" className="icon-button" aria-label={`移除${title} ${index + 1}`} onClick={() => change(items.filter((_, i) => i !== index))}><Trash2 size={16} aria-hidden /></button>
    </div>)}
    <button type="button" className="button-secondary" disabled={items.length >= 12} onClick={() => change([...items, ""])}><Plus size={15} aria-hidden />添加{title}</button>
  </fieldset>;
}
function normalizedPolicies(value: StudioToolPolicy[]) {
  return JSON.stringify([...value].sort((a, b) => studioToolKey(a).localeCompare(studioToolKey(b))));
}

export function BotConfigForm({ bot, providers, catalog, readOnly = false, onSaved, onDirty }: {
  bot?: StudioBot; providers: StudioProvider[]; catalog: StudioSharedTools; readOnly?: boolean;
  onSaved: (bot: StudioBot) => void; onDirty: (dirty: boolean) => void;
}) {
  const [current, setCurrent] = useState(bot);
  const [draft, setDraft] = useState(() => draftOf(bot));
  const [policies, setPolicies] = useState<StudioToolPolicy[]>([]);
  const [baseline, setBaseline] = useState<StudioToolPolicy[]>([]);
  const [toolState, setToolState] = useState<"loading" | "ready" | "error">(bot && !readOnly ? "loading" : "ready");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);
  const [file, setFile] = useState<File>();
  const [previewUrl, setPreviewUrl] = useState<string>();
  const policiesChanged = normalizedPolicies(policies) !== normalizedPolicies(baseline);
  const identityChanged = JSON.stringify(draft) !== JSON.stringify(draftOf(current));
  const dirty = Boolean(file || identityChanged || policiesChanged);
  const originalBotId = bot?.id;
  const propRevision = useRef(bot?.updated_at);
  useEffect(() => { onDirty(dirty); }, [dirty, onDirty]);
  useEffect(() => {
    if (!bot || bot.id !== current?.id || bot.updated_at === propRevision.current || dirty || saving) return;
    propRevision.current = bot.updated_at;
    if (bot.updated_at !== current.updated_at) {
      setCurrent(bot);
      setDraft(draftOf(bot));
      setReload((value) => value + 1);
    }
  }, [bot, current, dirty, saving]);
  useEffect(() => {
    if (!file) { setPreviewUrl(undefined); return; }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  useEffect(() => {
    if (!originalBotId || readOnly) return;
    const abort = new AbortController();
    setToolState("loading");
    async function load() {
      try {
        const result = await getStudioBotToolPolicies(originalBotId!, abort.signal);
        if (abort.signal.aborted) return;
        const mapped = result.policies.map(({ source, connector_id, tool_name, enabled, policy_override }) => ({ source, connector_id, tool_name, enabled, policy_override }));
        setPolicies(mapped); setBaseline(mapped); setToolState("ready");
      } catch { if (!abort.signal.aborted) setToolState("error"); }
    }
    void load();
    return () => abort.abort();
  }, [originalBotId, readOnly, reload]);
  function set<K extends keyof Draft>(key: K, value: Draft[K]) { setDraft((old) => ({ ...old, [key]: value })); setNotice(""); }
  function toggleTrigger(mode: StudioTriggerMode, checked: boolean) {
    setDraft((old) => ({ ...old, trigger_modes: checked ? [...old.trigger_modes, mode] : old.trigger_modes.filter((value) => value !== mode),
      routine_spec: mode === "routine" && !checked ? null : old.routine_spec }));
  }
  async function resetFromServer() {
    if (!current || saving) return;
    setSaving(true); setError("");
    try { const fresh = await getStudioBot(current.id); setCurrent(fresh); setDraft(draftOf(fresh)); setFile(undefined); setConflict(false); setReload((v) => v + 1); }
    catch { setError("无法重新加载伙伴，请重试。"); }
    finally { setSaving(false); }
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || readOnly) return;
    setError(""); setConflict(false); setNotice("");
    if (!draft.name.trim()) { setError("请输入伙伴名称。"); return; }
    if (draft.stop_rules.some((rule) => !rule.label.trim())) { setError("请填写每条红线的说明，或移除空白条目。"); return; }
    setSaving(true);
    let stored = current;
    try {
      let next: Draft = { ...draft, name: draft.name.trim() };
      if (file) {
        const image = await uploadStudioAvatar(file);
        next = { ...next, avatar_kind: "image", avatar_asset_id: image.id, avatar_preset: null };
        setDraft(next); setFile(undefined);
      }
      if (stored) {
        const previous = draftOf(stored);
        const changes = Object.fromEntries(Object.entries(next).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(previous[key as keyof Draft])));
        if ("avatar_preset" in changes || "avatar_asset_id" in changes) changes.avatar_kind = next.avatar_kind;
        if (Object.keys(changes).length) stored = await updateStudioBot(stored.id, { ...changes, expected_updated_at: stored.updated_at });
      } else stored = await createStudioBot(next);
      setCurrent(stored); setDraft(draftOf(stored));
      if (policiesChanged) {
        const result = await putStudioBotToolPolicies(stored.id, policies, stored.updated_at);
        stored = { ...stored, updated_at: result.updated_at }; setCurrent(stored); setBaseline(policies);
      }
      onSaved(stored); setNotice("已保存伙伴配置。");
    } catch (cause) {
      const stale = cause instanceof Error && cause.message.includes("(409)");
      setConflict(stale && Boolean(stored));
      setError(stale ? (stored ? "配置已在其他位置修改，或名称已被使用。可更换名称或重新加载。" : "已存在同名伙伴，请更换名称。") : stored !== current ? "资料已保存，但工具授权尚未保存。请检查共享白名单后重试。" : "未能保存。请检查必填项、模型绑定、计划草案与工具白名单后重试。");
    } finally { setSaving(false); }
  }
  const provider = providers.find((item) => item.id === draft.binding?.provider_id);
  return <form onSubmit={(event) => void save(event)} className="min-w-0 space-y-3" aria-label="伙伴配置">
    {!current && !readOnly && <div className="panel flex flex-wrap items-center gap-2 p-3"><span className="text-sm text-text-secondary">套用角色：</span>{templates.map((template) => <button type="button" className="button-secondary" key={template.engine_id} onClick={() => setDraft((old) => ({ ...old, ...template, duties: [...template.duties], output_standards: [...template.output_standards], trigger_modes: template.is_coordinator ? ["mention", "coordinator_dispatch"] : ["mention", "coordinator_dispatch", "pipeline_node"], routine_spec: null }))}>{template.role_title}</button>)}</div>}
    <fieldset disabled={saving || readOnly} className="min-w-0 space-y-4">
      <section className="panel space-y-3 p-4 sm:p-5" aria-label="基础身份">
        <div className="flex items-center gap-3"><StudioBotBadge bot={{ ...draft, avatar_url: previewUrl || (draft.avatar_asset_id === current?.avatar_asset_id ? current?.avatar_url : undefined) }} /><h2 className="section-title">基础身份</h2></div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="名称"><input className="field" required maxLength={60} value={draft.name} onChange={(event) => set("name", event.target.value)} /></Field>
          <Field label="职称"><input className="field" maxLength={80} value={draft.role_title} onChange={(event) => set("role_title", event.target.value)} /></Field>
          <div className="sm:col-span-2"><Field label="一句话简介"><input className="field" maxLength={200} value={draft.signature} onChange={(event) => set("signature", event.target.value)} /></Field></div>
          <Field label="头像形状"><select className="field" value={draft.avatar_shape} onChange={(event) => set("avatar_shape", event.target.value as Draft["avatar_shape"])}><option value="squircle">圆角方形</option><option value="circle">圆形</option></select></Field>
          <Field label="专属色标"><select className="field" value={draft.avatar_tone} onChange={(event) => set("avatar_tone", event.target.value as Draft["avatar_tone"])}>{Object.entries(toneLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>
          <Field label="头像图标"><select className="field" value={draft.avatar_kind === "preset" ? draft.avatar_preset ?? "default" : draft.avatar_kind} onChange={(event) => { const value = event.target.value; if (value === "image") return; setFile(undefined); setDraft((old) => ({ ...old, avatar_kind: value === "default" ? "default" : "preset", avatar_preset: value === "default" ? null : value as Draft["avatar_preset"], avatar_asset_id: null })); }}><option value="default">默认品牌标</option>{draft.avatar_kind === "image" && <option value="image">上传的图片</option>}{avatarPresets.map((item) => <option key={item}>{item}</option>)}</select></Field>
          <Field label="上传位图（5 MB 内）"><input type="file" className="field min-w-0 w-full py-2" accept="image/png,image/jpeg,image/webp" onChange={(event) => { const image = event.target.files?.[0]; if (!image) return; if (image.size > 5 * 1024 * 1024 || !["image/png", "image/jpeg", "image/webp"].includes(image.type)) { setError("请选择 5 MB 内的 PNG、JPEG 或 WebP 图片。"); return; } setError(""); setFile(image); set("avatar_kind", "image"); }} /></Field>
        </div>
        <div className="flex flex-wrap gap-x-5"><Toggle label="启用伙伴" checked={draft.enabled} change={(value) => set("enabled", value)} /><Toggle label="钉选到 Studio 导航" checked={draft.pinned_in_nav} change={(value) => set("pinned_in_nav", value)} /></div>
      </section>
      <section className="panel space-y-4 p-4 sm:p-5" aria-label="职务章程与红线">
        <h2 className="section-title">职务章程与红线</h2><p className="text-sm text-text-secondary">职责和输出规范供幕僚长拆解、派发与核对交付，不授予工具权限。</p>
        <LineList title="职责" items={draft.duties} change={(items) => set("duties", items)} />
        <LineList title="输出规范" items={draft.output_standards} change={(items) => set("output_standards", items)} />
        <fieldset className="min-w-0 space-y-2"><legend className="text-sm font-medium">必须停下询问的红线</legend>{draft.stop_rules.map((rule, index) => <div key={rule.id} className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
          <select className="field min-w-0" aria-label={`红线 ${index + 1} 类别`} value={rule.match_key} onChange={(event) => set("stop_rules", draft.stop_rules.map((item) => item.id === rule.id ? { ...item, match_key: event.target.value as StudioStopKind } : item))}>{Object.entries(ruleLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
          <input className="field min-w-0" aria-label={`红线 ${index + 1} 说明`} value={rule.label} maxLength={240} required onChange={(event) => set("stop_rules", draft.stop_rules.map((item) => item.id === rule.id ? { ...item, label: event.target.value } : item))} />
          <button type="button" className="icon-button" aria-label={`移除红线 ${index + 1}`} onClick={() => set("stop_rules", draft.stop_rules.filter((item) => item.id !== rule.id))}><Trash2 size={16} aria-hidden /></button>
        </div>)}<button type="button" className="button-secondary" disabled={draft.stop_rules.length >= 12} onClick={() => set("stop_rules", [...draft.stop_rules, { id: crypto.randomUUID(), label: "", match_key: "uncertain_authority" }])}><Plus size={15} aria-hidden />添加红线</button></fieldset>
        <fieldset className="space-y-2"><legend className="text-sm font-medium">默认工具授权</legend><div className="flex flex-wrap gap-2">{Object.entries(policyLabels).map(([value, label]) => <button key={value} type="button" className={draft.execution_policy === value ? "button-ink" : "button-secondary"} aria-pressed={draft.execution_policy === value} onClick={() => set("execution_policy", value as Draft["execution_policy"])}>{label}</button>)}</div><p className="text-sm text-text-secondary">Always 不跳过红线或共享白名单，也不授权外部写入。</p></fieldset>
      </section>
      <section className="panel space-y-4 p-4 sm:p-5" aria-label="模型与触发">
        <h2 className="section-title">模型与触发</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="模型通道"><select className="field" value={draft.binding?.provider_id ?? ""} onChange={(event) => { const choice = providers.find((item) => item.id === event.target.value); set("binding", choice?.models[0] ? { provider_id: choice.id, model_id: choice.models[0], channel_id: choice.id, reasoning_default: "quick" } : null); }}><option value="">未绑定</option>{!provider && draft.binding && <option value={draft.binding.provider_id}>{draft.binding.provider_id} · 当前目录不可用</option>}{providers.map((item) => <option key={item.id} value={item.id} disabled={!item.models.length}>{item.id} · {item.configured ? "已配置" : "未配置"}</option>)}</select></Field>
          <Field label="模型版本"><select className="field" disabled={!draft.binding} value={draft.binding?.model_id ?? ""} onChange={(event) => { if (draft.binding) set("binding", { ...draft.binding, model_id: event.target.value }); }}><option value="">未绑定</option>{draft.binding && !provider?.models.includes(draft.binding.model_id) && <option value={draft.binding.model_id}>{draft.binding.model_id} · 当前目录不可用</option>}{provider?.models.map((model) => <option key={model}>{model}</option>)}</select></Field>
          <Field label="默认思考方式"><select className="field" disabled={!draft.binding} value={draft.binding?.reasoning_default ?? "quick"} onChange={(event) => { if (draft.binding) set("binding", { ...draft.binding, reasoning_default: event.target.value === "deep" ? "deep" : "quick" }); }}><option value="quick">快答</option><option value="deep">深思</option></select></Field>
          <Field label="回复风格"><select className="field" value={draft.style_key} onChange={(event) => set("style_key", event.target.value)}>{!styles.some((style) => style === draft.style_key) && <option>{draft.style_key}</option>}{styles.map((style) => <option key={style}>{style}</option>)}</select></Field>
        </div>
        <Field label="System Prompt（仅本伙伴，不进群名册或审计）"><textarea className="textarea-field min-w-0" rows={4} maxLength={8000} value={draft.private_prompt} onChange={(event) => set("private_prompt", event.target.value)} /></Field>
        <fieldset><legend className="text-sm font-medium">内置能力</legend><div className="flex flex-wrap gap-x-5">{capabilities.map((key) => <Toggle key={key} label={capabilityLabels[key]} checked={draft.capabilities[key]} change={(value) => set("capabilities", { ...draft.capabilities, [key]: value })} />)}</div></fieldset>
        <fieldset><legend className="text-sm font-medium">触发模式</legend><p className="text-sm text-text-secondary">只选「@ 提及」即仅在点名时回应。</p><div className="flex flex-wrap gap-x-5">{triggers.map(([value, label]) => <Toggle key={value} label={label} checked={draft.trigger_modes.includes(value)} change={(valueChecked) => toggleTrigger(value, valueChecked)} />)}</div>
          <Toggle label="可担任幕僚长 / 总控" checked={draft.is_coordinator} change={(value) => set("is_coordinator", value)} />
          {draft.trigger_modes.includes("routine") && <div className="space-y-2 rounded-control border border-line p-3"><p className="text-sm text-text-secondary">只保存草案，不启动定时调度。</p><Toggle label="保存 Routine 草案" checked={Boolean(draft.routine_spec)} change={(value) => set("routine_spec", value ? { enabled: false, schedule: "daily 09:00", timezone: "UTC", brief: "", conversation_id: null } : null)} />
            {draft.routine_spec && <><Field label="时间（daily HH:MM 或 weekly 1 HH:MM）"><input required className="field" value={draft.routine_spec.schedule} onChange={(event) => set("routine_spec", { ...draft.routine_spec!, schedule: event.target.value })} /></Field><Field label="时区（UTC 或 IANA 名称）"><input required className="field" value={draft.routine_spec.timezone} onChange={(event) => set("routine_spec", { ...draft.routine_spec!, timezone: event.target.value })} /></Field><Field label="Routine 简报"><textarea className="textarea-field" maxLength={2000} value={draft.routine_spec.brief} onChange={(event) => set("routine_spec", { ...draft.routine_spec!, brief: event.target.value })} /></Field></>}</div>}
        </fieldset>
        {toolState === "ready" ? <BotToolPolicies catalog={catalog} policies={policies} enabled={draft.enabled} connectors={draft.capabilities.connectors} defaultPolicy={draft.execution_policy} onChange={setPolicies} /> : toolState === "loading" ? <LoadingState label="正在读取工具权限…" /> : <ErrorState title="无法读取工具授权" detail="已有授权不会被覆盖。" action={<button type="button" className="button-secondary" onClick={() => setReload((value) => value + 1)}>重试</button>} />}
      </section>
    </fieldset>
    {error && <ErrorState title="保存需要处理" detail={error} action={conflict ? <button type="button" className="button-secondary" disabled={saving} onClick={() => { if (window.confirm("重新加载会丢弃未保存的更改，继续？")) void resetFromServer(); }}>重新加载</button> : undefined} />}
    <div className="flex flex-wrap items-center gap-3"><button type="submit" className="button-ink" disabled={readOnly || saving || (Boolean(current) && !dirty)}>{saving ? "保存中…" : current ? "保存配置" : "创建伙伴"}</button><p role="status" className="text-sm text-success">{notice}</p>{!notice && dirty && <span className="text-sm text-text-secondary">有未保存的更改</span>}</div>
  </form>;
}

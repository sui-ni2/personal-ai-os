"use client";

import { useState, type FormEvent } from "react";
import { ArrowDown, ArrowUp, GitBranch, Plus, Trash2 } from "lucide-react";
import { updateStudioSettings, type StudioBot, type StudioCollaborationMode, type StudioSettings } from "@/lib/studio-v2-api";

const modes: { id: StudioCollaborationMode; label: string }[] = [{ id: "coordinator", label: "幕僚长派发" }, { id: "pipeline", label: "流水线接力" }, { id: "mention", label: "自由 @ 点名" }];

export function StudioSettingsPanel({ value, bots, readOnly, onSaved, onReload }: {
  value: StudioSettings; bots: StudioBot[]; readOnly: boolean; onSaved: (settings: StudioSettings) => void; onReload: () => Promise<StudioSettings | undefined>;
}) {
  const [draft, setDraft] = useState(value);
  const [turns, setTurns] = useState(String(value.max_auto_turns));
  const [nextNode, setNextNode] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);
  const chiefChoices = bots.filter((bot) => bot.enabled && bot.is_coordinator && bot.trigger_modes.includes("coordinator_dispatch"));
  const pipelineChoices = bots.filter((bot) => bot.enabled && bot.trigger_modes.includes("pipeline_node") && !draft.pipeline_bot_ids.includes(bot.id));
  function move(index: number, delta: number) {
    const nodes = [...draft.pipeline_bot_ids];
    [nodes[index], nodes[index + delta]] = [nodes[index + delta], nodes[index]];
    setDraft({ ...draft, pipeline_bot_ids: nodes });
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (saving || readOnly) return;
    const count = Number(turns); if (!Number.isInteger(count) || count < 1 || count > 12) { setError("轮次必须是 1 到 12 的整数。"); return; }
    setSaving(true); setMessage(""); setError(""); setConflict(false);
    try {
      const updated = await updateStudioSettings({ default_collaboration_mode: draft.default_collaboration_mode, max_auto_turns: count, coordinator_bot_id: draft.coordinator_bot_id, pipeline_bot_ids: draft.pipeline_bot_ids, expected_updated_at: draft.updated_at });
      setDraft(updated); setMessage("协作规则已保存。当前不会运行协作任务。"); onSaved(updated);
    } catch (cause) {
      const stale = cause instanceof Error && cause.message.includes("(409)"); setConflict(stale);
      setError(stale ? "规则已被其他操作修改，请重新读取。" : "未能保存规则。请确认派发伙伴和接力节点仍然启用。");
    } finally { setSaving(false); }
  }
  return <form onSubmit={(event) => void save(event)} className="panel space-y-4 p-4 sm:p-5" aria-label="全局协作规则">
    <div className="flex items-center gap-2"><GitBranch aria-hidden size={18} className="text-text-tertiary" /><h2 className="section-title">全局协作规则</h2></div>
    <p className="text-sm text-text-secondary">设置新协作的默认行为和自动轮次上限；本阶段只保存，不影响现有对话。</p>
    <fieldset disabled={readOnly || saving} className="min-w-0 space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1.5 text-xs font-medium text-text-secondary">默认协作模式<select className="field" value={draft.default_collaboration_mode} onChange={(event) => setDraft({ ...draft, default_collaboration_mode: event.target.value as StudioCollaborationMode })}>{modes.map(({ id, label }) => <option key={id} value={id}>{label}</option>)}</select></label>
        <label className="grid gap-1.5 text-xs font-medium text-text-secondary">Bot 间最大自动协作轮次<input className="field" type="number" required min={1} max={12} step={1} value={turns} onChange={(event) => setTurns(event.target.value)} /></label>
      </div>
      {draft.default_collaboration_mode === "coordinator" && <label className="grid gap-1.5 text-xs font-medium text-text-secondary">默认幕僚长<select className="field" value={draft.coordinator_bot_id ?? ""} onChange={(event) => setDraft({ ...draft, coordinator_bot_id: event.target.value || null })}><option value="">未指定</option>{chiefChoices.map((bot) => <option key={bot.id} value={bot.id}>{bot.name} · {bot.role_title || "幕僚长"}</option>)}</select></label>}
      {draft.default_collaboration_mode === "pipeline" && <fieldset className="min-w-0 space-y-2"><legend className="text-sm font-medium">流水线接力顺序</legend>
        <ol className="space-y-2">{draft.pipeline_bot_ids.map((id, index) => <li key={id} className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-line px-3"><span className="min-w-0 break-words text-sm">{index + 1}. {bots.find((bot) => bot.id === id)?.name ?? "不可用伙伴"}</span><div className="flex"><button type="button" className="icon-button" aria-label={`上移第 ${index + 1} 个节点`} disabled={index === 0} onClick={() => move(index, -1)}><ArrowUp size={15} aria-hidden /></button><button type="button" className="icon-button" aria-label={`下移第 ${index + 1} 个节点`} disabled={index === draft.pipeline_bot_ids.length - 1} onClick={() => move(index, 1)}><ArrowDown size={15} aria-hidden /></button><button type="button" className="icon-button" aria-label={`移除第 ${index + 1} 个节点`} onClick={() => setDraft({ ...draft, pipeline_bot_ids: draft.pipeline_bot_ids.filter((item) => item !== id) })}><Trash2 size={15} aria-hidden /></button></div></li>)}</ol>
        <div className="flex flex-wrap gap-2"><select className="field min-w-0 flex-1" aria-label="选择接力节点" value={nextNode} onChange={(event) => setNextNode(event.target.value)}><option value="">选择已启用的接力节点</option>{pipelineChoices.map((bot) => <option key={bot.id} value={bot.id}>{bot.name}</option>)}</select><button type="button" className="button-secondary" disabled={!pipelineChoices.some((item) => item.id === nextNode) || draft.pipeline_bot_ids.length >= 12} onClick={() => { setDraft({ ...draft, pipeline_bot_ids: [...draft.pipeline_bot_ids, nextNode] }); setNextNode(""); }}><Plus size={15} aria-hidden />添加节点</button></div>
      </fieldset>}
    </fieldset>
    <div className="flex flex-wrap items-center gap-3"><button className="button-secondary" disabled={readOnly || saving}>{saving ? "保存中…" : "保存协作规则"}</button><p role="status" className="text-sm text-success">{message}</p></div>
    {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    {conflict && <button className="button-quiet" type="button" onClick={() => { if (window.confirm("重新读取会放弃未保存的规则，继续？")) void onReload().then((latest) => { if (latest) { setDraft(latest); setTurns(String(latest.max_auto_turns)); setConflict(false); setError(""); } }); }}>重新读取规则</button>}
  </form>;
}

"use client";

import Link from "next/link";
import { ArrowUpRight, Check, Copy, Download, Wifi, X } from "lucide-react";
import { useState, type FormEvent } from "react";
import {
  checkStudioProvider, type StudioArtifact, type StudioArtifactVersion, type StudioBot, type StudioConversation,
  type StudioExecutionPolicy, type StudioProvider, type StudioProviderCheckResponse,
  type StudioSharedTools,
} from "@/lib/studio-v2-api";
import {
  BotMascot, buildChannelCatalog, GroupMascotStack, MASCOT_SHAPES, MASCOT_SWATCHES,
  resolveBotMascot, resolveBotScreenEnabled, type ChannelMode, type MascotShapeId,
  type StudioMascotPref, type StudioUiPrefs,
} from "./studio-mascot";

function SheetHeader({ title, sub, onClose }: { title: string; sub?: string; onClose: () => void }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        {sub && <div className="text-xs" style={{ color: "var(--st-muted)" }}>{sub}</div>}
        <h3 className="st-serif text-lg font-semibold truncate">{title}</h3>
      </div>
      <button type="button" className="st-icon-btn shrink-0" aria-label="关闭" onClick={onClose}>
        <X size={18} />
      </button>
    </div>
  );
}

function ToggleSwitch({
  label,
  sub,
  checked,
  onToggle,
}: {
  label: string;
  sub: string;
  checked: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3 py-2">
      <div className="min-w-0">
        <div className="text-sm font-medium">{label}</div>
        <div className="text-xs leading-relaxed" style={{ color: "var(--st-muted)" }}>{sub}</div>
      </div>
      <button type="button" role="switch" aria-checked={checked} aria-label={label} className="st-switch" onClick={onToggle}>
        <span className="st-switch-thumb" />
      </button>
    </div>
  );
}

function ProviderProbeControl({ providerId, configured }: { providerId: string; configured: boolean }) {
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<StudioProviderCheckResponse | null>(null);

  async function runCheck() {
    if (testing) return;
    setTesting(true);
    try {
      setResult(await checkStudioProvider(providerId));
    } catch {
      setResult({ provider: providerId, status: "error", message: "连通性检测请求失败，请确认本地 API 服务已运行。" });
    } finally {
      setTesting(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2 pt-1">
      <button
        type="button"
        disabled={testing}
        className="h-7 px-3 rounded-full text-xs inline-flex items-center gap-1.5 st-pill-badge"
        style={{ backgroundColor: "var(--st-stone)", color: "var(--st-text)", border: "1px solid var(--st-border)" }}
        onClick={() => void runCheck()}
      >
        <Wifi size={12} />
        <span>{testing ? "检测中…" : configured ? "测试连通性" : "检查配置状态"}</span>
      </button>
      {result && (
        <span
          className="text-xs leading-snug"
          style={{
            color:
              result.status === "connected" || result.status === "ok"
                ? "var(--st-ok)"
                : result.status === "unconfigured" || result.status === "limited"
                  ? "var(--st-warn)"
                  : "var(--st-accent)",
          }}
        >
          {result.message}
        </span>
      )}
    </div>
  );
}

export function CreateBotModal({
  providers,
  busy,
  onCreate,
  onClose,
}: {
  providers: StudioProvider[];
  busy: boolean;
  onCreate: (args: {
    name: string;
    shape: MascotShapeId;
    color: string;
    channelId: string | "unbound";
  }) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [shape, setShape] = useState<MascotShapeId>("squircle");
  const [color, setColor] = useState<string>("#EA622B");
  const channels = buildChannelCatalog(providers);
  const firstReady = channels.find((c) => c.configured)?.id ?? "unbound";
  const [channelId, setChannelId] = useState<string>(firstReady);

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    onCreate({ name: name.trim() || "新助手", shape, color, channelId });
  }

  return (
    <div className="space-y-5">
      <SheetHeader title="创建新 Bot" onClose={onClose} />
      <form onSubmit={handleSubmit} className="space-y-5">
        <div className="flex justify-center pt-1">
          <BotMascot shape={shape} color={color} size={68} />
        </div>
        <input
          type="text"
          value={name}
          maxLength={60}
          placeholder="给你的 Bot 起个名字"
          aria-label="Bot 名字"
          className="w-full text-center px-4 py-2.5 rounded-xl outline-none"
          style={{ backgroundColor: "var(--st-stone)", border: "1px solid var(--st-border)", color: "var(--st-text)" }}
          onChange={(e) => setName(e.target.value)}
        />
        <div className="grid grid-cols-4 sm:grid-cols-6 gap-2 place-items-center">
          {MASCOT_SHAPES.map((sh) => {
            const on = sh === shape;
            return (
              <button
                key={sh}
                type="button"
                aria-label={`造型 ${sh}`}
                aria-pressed={on}
                className="w-12 h-12 rounded-2xl flex items-center justify-center"
                style={{
                  backgroundColor: on ? "var(--st-accent-soft)" : "transparent",
                  border: `1.5px solid ${on ? "var(--st-accent)" : "transparent"}`,
                }}
                onClick={() => setShape(sh)}
              >
                <BotMascot shape={sh} color={color} size={32} />
              </button>
            );
          })}
        </div>
        <div className="grid grid-cols-6 gap-2.5 place-items-center pt-1">
          {MASCOT_SWATCHES.map((sw) => {
            const on = sw === color;
            return (
              <button
                key={sw}
                type="button"
                aria-label={`颜色 ${sw}`}
                aria-pressed={on}
                className="w-7 h-7 rounded-full"
                style={{ backgroundColor: sw, outline: on ? "2px solid var(--st-accent)" : "none", outlineOffset: 2 }}
                onClick={() => setColor(sw)}
              />
            );
          })}
        </div>
        <div className="space-y-2">
          <div className="text-xs" style={{ color: "var(--st-muted)" }}>选择接入渠道</div>
          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              className="h-8 px-3 rounded-full text-xs font-medium st-pill-badge"
              style={{
                backgroundColor: channelId === "unbound" ? "var(--st-accent-soft)" : "var(--st-stone)",
                color: channelId === "unbound" ? "var(--st-accent)" : "var(--st-text)",
                border: `1px solid ${channelId === "unbound" ? "var(--st-accent-border)" : "transparent"}`,
              }}
              onClick={() => setChannelId("unbound")}
            >
              稍后绑定
            </button>
            {channels.map((ch) => {
              const on = channelId === ch.id;
              return (
                <button
                  key={ch.id}
                  type="button"
                  className="h-8 px-3 rounded-full text-xs font-medium st-pill-badge"
                  style={{
                    backgroundColor: on ? "var(--st-accent-soft)" : "var(--st-stone)",
                    color: on ? "var(--st-accent)" : "var(--st-text)",
                    border: `1px solid ${on ? "var(--st-accent-border)" : "transparent"}`,
                  }}
                  onClick={() => setChannelId(ch.id)}
                >
                  {ch.name}
                </button>
              );
            })}
          </div>
        </div>
        <div className="flex justify-end gap-2 pt-1">
          <button
            type="button"
            className="h-9 px-4 rounded-full text-xs font-medium"
            style={{ backgroundColor: "var(--st-stone)", color: "var(--st-text)" }}
            onClick={onClose}
          >
            取消
          </button>
          <button type="submit" disabled={busy} className="st-btn-accent h-9 px-5 text-xs">
            {busy ? "创建中…" : "创建"}
          </button>
        </div>
      </form>
    </div>
  );
}

export function AuthOptionsSheet({
  bot,
  providers,
  uiPrefs,
  busy,
  onBindChannel,
  onClose,
}: {
  bot: StudioBot;
  providers: StudioProvider[];
  uiPrefs: StudioUiPrefs;
  busy: boolean;
  onBindChannel: (bot: StudioBot, providerId: string, modelId: string) => void;
  onClose: () => void;
}) {
  const mascot = resolveBotMascot(bot, uiPrefs);
  const channels = buildChannelCatalog(providers);
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <BotMascot shape={mascot.shape} color={mascot.color} size={26} />
          <h3 className="text-base font-semibold truncate">为 {bot.name} 关联模型与接入网关</h3>
        </div>
        <button type="button" className="st-icon-btn shrink-0" aria-label="关闭" onClick={onClose}>
          <X size={18} />
        </button>
      </div>
      <p className="text-xs leading-relaxed" style={{ color: "var(--st-muted)" }}>
        绑定服务端已就绪的官方 API、OpenAI 兼容中转网关或本机 Ollama 后，即可向 {bot.name} 发消息或发送截屏识图；密钥仅保存在服务端环境变量中。
      </p>
      <div className="space-y-2">
        {channels.map((ch) => (
          <div key={ch.id} className="p-3.5 rounded-2xl space-y-2" style={{ backgroundColor: "var(--st-stone)" }}>
            <button
              type="button"
              disabled={busy}
              className="w-full flex items-center justify-between gap-3 text-left"
              onClick={() => onBindChannel(bot, ch.providerId, ch.models[0] ?? bot.model_label)}
            >
              <div className="min-w-0">
                <div className="text-sm font-medium flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: ch.configured ? "var(--st-ok)" : "var(--st-warn)" }} />
                  <span className="truncate">{ch.name}</span>
                </div>
                <div className="text-xs mt-0.5 truncate" style={{ color: "var(--st-muted)" }}>
                  {ch.configured ? ch.hint : "服务端暂未检测到该渠道凭据"}
                </div>
              </div>
              <span className="st-btn-accent h-8 px-3 inline-flex items-center text-xs st-pill-badge">
                {ch.configured ? "立即关联" : "设为目标"}
              </span>
            </button>
            <ProviderProbeControl providerId={ch.providerId} configured={ch.configured} />
          </div>
        ))}
      </div>
      <div className="pt-1 flex justify-end">
        <Link href="/settings" className="text-xs inline-flex items-center gap-1" style={{ color: "var(--st-accent)" }} onClick={onClose}>
          前往系统设置配置 API 密钥 <ArrowUpRight size={13} />
        </Link>
      </div>
    </div>
  );
}

const MODE_LABELS: { id: ChannelMode; label: string }[] = [
  { id: "official_api", label: "官方 API" },
  { id: "compatible_api", label: "兼容中转" },
  { id: "local", label: "本地引擎" },
];

const BOUNDARY_CARDS: { id: StudioExecutionPolicy; label: string; desc: string }[] = [
  { id: "never", label: "仅文字对话", desc: "只处理文字消息，不主动读取本地文稿或触发工具。" },
  { id: "ask", label: "敏感动作先问我（推荐）", desc: "常规检索可配合；读取私密文件或写入前在流内确认一次。" },
  { id: "always", label: "常用只读自动放行", desc: "允许常用笔记核对与你主动触发的即时截屏直接分析。" },
];

export function BotConfigSheet({
  bot,
  providers,
  uiPrefs,
  busy,
  onSave,
  onClone,
  onHide,
  onClose,
}: {
  bot: StudioBot;
  providers: StudioProvider[];
  uiPrefs: StudioUiPrefs;
  busy: boolean;
  onSave: (args: {
    bot: StudioBot;
    name: string;
    privatePrompt: string;
    providerId: string;
    modelId: string;
    policy: StudioExecutionPolicy;
    web: boolean;
    files: boolean;
    group: boolean;
    screen: boolean;
    mascot: StudioMascotPref;
  }) => void;
  onClone: (bot: StudioBot) => void;
  onHide: (bot: StudioBot) => void;
  onClose: () => void;
}) {
  const channels = buildChannelCatalog(providers);
  const initialChannel =
    channels.find((c) => c.providerId === bot.binding?.provider_id) ??
    channels.find((c) => c.engineId === bot.engine_id) ??
    channels[0];

  const [tab, setTab] = useState<"identity" | "channel" | "safety">("identity");
  const [name, setName] = useState(bot.name);
  const [memo, setMemo] = useState(bot.private_prompt);
  const [mascot, setMascot] = useState<StudioMascotPref>(() => resolveBotMascot(bot, uiPrefs));
  const [channelMode, setChannelMode] = useState<ChannelMode>(initialChannel?.mode ?? "official_api");
  const [providerId, setProviderId] = useState<string>(initialChannel?.providerId ?? "anthropic");
  const [modelId, setModelId] = useState<string>(bot.binding?.model_id ?? bot.model_label ?? initialChannel?.models[0] ?? "");
  const [screenCap, setScreenCap] = useState<boolean>(() => resolveBotScreenEnabled(bot, uiPrefs));
  const [webCap, setWebCap] = useState<boolean>(bot.capabilities.web);
  const [filesCap, setFilesCap] = useState<boolean>(bot.capabilities.connectors);
  const [groupCap, setGroupCap] = useState<boolean>(bot.trigger_modes.includes("mention"));
  const [policy, setPolicy] = useState<StudioExecutionPolicy>(bot.execution_policy);

  const visibleChannels = channels.filter((c) => c.mode === channelMode);
  const activeChannel = visibleChannels.find((c) => c.providerId === providerId) ?? visibleChannels[0] ?? channels[0];
  const models = activeChannel?.models ?? [];

  function switchMode(nextMode: ChannelMode) {
    setChannelMode(nextMode);
    const first = channels.find((c) => c.mode === nextMode) ?? channels[0];
    if (first) {
      setProviderId(first.providerId);
      if (!first.models.includes(modelId)) setModelId(first.models[0] ?? "");
    }
  }

  function switchProvider(nextProviderId: string) {
    setProviderId(nextProviderId);
    const ch = channels.find((c) => c.providerId === nextProviderId);
    if (ch && !ch.models.includes(modelId)) setModelId(ch.models[0] ?? "");
  }

  function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    onSave({
      bot,
      name: name.trim() || bot.name,
      privatePrompt: memo,
      providerId: activeChannel?.providerId ?? providerId,
      modelId: models.includes(modelId) ? modelId : (models[0] ?? bot.model_label),
      policy,
      web: webCap,
      files: filesCap,
      group: groupCap,
      screen: screenCap,
      mascot,
    });
  }

  return (
    <div className="space-y-4">
      <SheetHeader title={name.trim() || bot.name} onClose={onClose} />
      <div className="grid grid-cols-3 gap-1 p-1 rounded-2xl" style={{ backgroundColor: "var(--st-stone)" }}>
        {([["identity", "形象与备忘"], ["channel", "渠道与模型"], ["safety", "能力与安全"]] as const).map(([key, label]) => {
          const on = tab === key;
          return (
            <button
              key={key}
              type="button"
              className="py-1.5 px-2 rounded-xl text-xs font-medium"
              style={{
                backgroundColor: on ? "var(--st-surface)" : "transparent",
                color: on ? "var(--st-accent)" : "var(--st-muted)",
              }}
              onClick={() => setTab(key)}
            >
              {label}
            </button>
          );
        })}
      </div>

      <form onSubmit={handleSubmit} className="space-y-4">
        {tab === "identity" && (
          <div className="space-y-4">
            <div className="flex items-center gap-3.5">
              <span className="w-14 h-14 rounded-2xl flex items-center justify-center shrink-0" style={{ backgroundColor: "var(--st-stone)" }}>
                <BotMascot shape={mascot.shape} color={mascot.color} size={40} />
              </span>
              <input
                type="text"
                required
                maxLength={60}
                value={name}
                aria-label="助手名字"
                placeholder="助手名字"
                className="flex-1 px-3.5 py-2.5 rounded-xl outline-none"
                style={{ backgroundColor: "var(--st-stone)", color: "var(--st-text)" }}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div className="grid grid-cols-6 gap-1.5">
              {MASCOT_SHAPES.map((sh) => {
                const on = sh === mascot.shape;
                return (
                  <button
                    key={sh}
                    type="button"
                    aria-label={`选择造型 ${sh}`}
                    className="h-10 rounded-xl flex items-center justify-center"
                    style={{
                      backgroundColor: on ? "var(--st-accent-soft)" : "transparent",
                      border: `1px solid ${on ? "var(--st-accent-border)" : "transparent"}`,
                    }}
                    onClick={() => setMascot((prev) => ({ ...prev, shape: sh }))}
                  >
                    <BotMascot shape={sh} color={mascot.color} size={24} />
                  </button>
                );
              })}
            </div>
            <div className="grid grid-cols-6 gap-2 place-items-center">
              {MASCOT_SWATCHES.map((sw) => (
                <button
                  key={sw}
                  type="button"
                  aria-label={`选择颜色 ${sw}`}
                  className="w-6 h-6 rounded-full"
                  style={{ backgroundColor: sw, outline: sw === mascot.color ? "2px solid var(--st-accent)" : "none", outlineOffset: 2 }}
                  onClick={() => setMascot((prev) => ({ ...prev, color: sw }))}
                />
              ))}
            </div>
            <div>
              <label className="block text-xs mb-1" style={{ color: "var(--st-muted)" }}>
                给它的私密备忘（仅对它生效，不进群聊与转发）
              </label>
              <textarea
                rows={3}
                maxLength={8000}
                value={memo}
                placeholder="直接用大白话交代它怎么配合你；聊天时也能随时吩咐"
                className="w-full px-3.5 py-2.5 rounded-xl outline-none resize-none"
                style={{ backgroundColor: "var(--st-stone)", color: "var(--st-text)" }}
                onChange={(e) => setMemo(e.target.value)}
              />
            </div>
          </div>
        )}

        {tab === "channel" && (
          <div className="space-y-4">
            <div className="grid grid-cols-3 gap-1.5 p-1 rounded-2xl" style={{ backgroundColor: "var(--st-stone)" }}>
              {MODE_LABELS.map((m) => {
                const on = m.id === channelMode;
                return (
                  <button
                    key={m.id}
                    type="button"
                    className="py-2 px-2 rounded-xl text-xs font-medium"
                    style={{
                      backgroundColor: on ? "var(--st-surface)" : "transparent",
                      color: on ? "var(--st-accent)" : "var(--st-muted)",
                    }}
                    onClick={() => switchMode(m.id)}
                  >
                    {m.label}
                  </button>
                );
              })}
            </div>
            <div className="space-y-1.5">
              <div className="text-xs font-medium" style={{ color: "var(--st-muted)" }}>1. 选择接入账号 / 渠道标签</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {visibleChannels.map((ch) => {
                  const on = ch.providerId === activeChannel?.providerId;
                  return (
                    <button
                      key={ch.id}
                      type="button"
                      className="p-2.5 rounded-2xl text-left"
                      style={{
                        backgroundColor: on ? "var(--st-accent-soft)" : "var(--st-stone)",
                        border: `1px solid ${on ? "var(--st-accent-border)" : "transparent"}`,
                      }}
                      onClick={() => switchProvider(ch.providerId)}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium truncate">{ch.name}</span>
                        <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: ch.configured ? "var(--st-ok)" : "var(--st-warn)" }} />
                      </div>
                      <div className="text-xs truncate mt-0.5" style={{ color: "var(--st-muted)" }}>
                        {ch.configured ? "服务端已授权" : "需在设置中配置"}
                      </div>
                    </button>
                  );
                })}
              </div>
              {activeChannel && (
                <div className="space-y-1 pt-0.5">
                  <p className="text-xs leading-relaxed" style={{ color: "var(--st-faint)" }}>{activeChannel.hint}</p>
                  <ProviderProbeControl key={activeChannel.providerId} providerId={activeChannel.providerId} configured={activeChannel.configured} />
                </div>
              )}
            </div>
            <div className="space-y-1.5">
              <div className="text-xs font-medium" style={{ color: "var(--st-muted)" }}>2. 该渠道可用模型</div>
              {models.map((mc) => {
                const on = mc === modelId;
                return (
                  <button
                    key={mc}
                    type="button"
                    className="w-full px-3.5 py-2.5 rounded-2xl flex items-center justify-between gap-3 text-left"
                    style={{
                      backgroundColor: on ? "var(--st-accent-soft)" : "var(--st-stone)",
                      border: `1px solid ${on ? "var(--st-accent-border)" : "transparent"}`,
                    }}
                    onClick={() => setModelId(mc)}
                  >
                    <span className="text-sm font-medium">{mc}</span>
                    {on && <Check size={15} style={{ color: "var(--st-accent)" }} />}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {tab === "safety" && (
          <div className="space-y-4">
            <div className="px-3.5 py-2 rounded-2xl" style={{ backgroundColor: "var(--st-stone)" }}>
              <ToggleSwitch label="即时截屏与视觉读屏" sub="允许对话时一键截取当前画面分析；仅主动触发时上传当帧" checked={screenCap} onToggle={() => setScreenCap((v) => !v)} />
              <ToggleSwitch label="联网检索" sub="允许按需检索公开网页与最新资料" checked={webCap} onToggle={() => setWebCap((v) => !v)} />
              <ToggleSwitch label="读取本地文稿" sub="协助梳理工作记录与连接器数据，受安全边界约束" checked={filesCap} onToggle={() => setFilesCap((v) => !v)} />
              <ToggleSwitch label="参与群聊协同" sub="允许加入多 Agent 协作群或接收跨伙伴转审" checked={groupCap} onToggle={() => setGroupCap((v) => !v)} />
            </div>
            <div className="space-y-1.5">
              {BOUNDARY_CARDS.map((b) => {
                const on = b.id === policy;
                return (
                  <button
                    key={b.id}
                    type="button"
                    className="w-full px-3.5 py-2.5 rounded-2xl text-left flex items-start justify-between gap-3"
                    style={{
                      backgroundColor: on ? "var(--st-accent-soft)" : "var(--st-stone)",
                      border: `1px solid ${on ? "var(--st-accent-border)" : "transparent"}`,
                    }}
                    onClick={() => setPolicy(b.id)}
                  >
                    <div>
                      <div className="text-sm font-medium">{b.label}</div>
                      <div className="text-xs" style={{ color: "var(--st-muted)" }}>{b.desc}</div>
                    </div>
                    {on && <Check size={15} style={{ color: "var(--st-accent)", marginTop: 2, flexShrink: 0 }} />}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2" style={{ borderTop: "1px solid var(--st-border)" }}>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={busy}
              className="h-8 px-3 rounded-full text-xs st-pill-badge"
              style={{ backgroundColor: "var(--st-stone)" }}
              onClick={() => onClone(bot)}
            >
              多开分身
            </button>
            <button
              type="button"
              disabled={busy}
              className="h-8 px-3 rounded-full text-xs st-pill-badge"
              style={{ color: "var(--st-muted)" }}
              onClick={() => onHide(bot)}
            >
              隐藏
            </button>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" className="h-9 px-4 rounded-full text-xs" style={{ color: "var(--st-muted)" }} onClick={onClose}>
              取消
            </button>
            <button type="submit" disabled={busy} className="st-btn-accent h-9 px-5 text-xs">
              {busy ? "保存中…" : "保存"}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}

export function GroupSheet({
  group,
  bots,
  uiPrefs,
  busy,
  onSaveNew,
  onSaveMembers,
  onClose,
}: {
  group?: StudioConversation;
  bots: StudioBot[];
  uiPrefs: StudioUiPrefs;
  busy: boolean;
  onSaveNew: (name: string, memberIds: string[]) => void;
  onSaveMembers: (conversationId: string, memberIds: string[]) => void;
  onClose: () => void;
}) {
  const isNew = !group;
  const [name, setName] = useState(group?.name ?? "");
  const [selected, setSelected] = useState<string[]>(() => group?.member_bot_ids ?? bots.slice(0, 2).map((b) => b.id));

  function toggle(id: string) {
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (busy || selected.length < 2) return;
    if (isNew) onSaveNew(name.trim() || "协作群", selected);
    else if (group) onSaveMembers(group.id, selected);
  }

  return (
    <div className="space-y-4">
      <SheetHeader title={isNew ? "拉一个协作群" : "协作群成员"} onClose={onClose} />
      <form onSubmit={submit} className="space-y-4">
        {isNew && (
          <div>
            <label className="block text-xs mb-1.5" style={{ color: "var(--st-muted)" }}>群名称</label>
            <input
              type="text"
              required
              maxLength={60}
              value={name}
              placeholder="例如：周报二人审 / 方案三人组"
              className="w-full px-3.5 py-2.5 rounded-xl outline-none"
              style={{ backgroundColor: "var(--st-stone)", color: "var(--st-text)" }}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
        )}
        <div>
          <div className="text-xs mb-2" style={{ color: "var(--st-muted)" }}>选择进群协同的助手（至少 2 位）</div>
          <div className="flex flex-wrap gap-2">
            {bots.filter((b) => b.enabled).map((b) => {
              const on = selected.includes(b.id);
              const m = resolveBotMascot(b, uiPrefs);
              return (
                <button
                  key={b.id}
                  type="button"
                  aria-pressed={on}
                  className="h-10 px-3 rounded-full text-sm inline-flex items-center gap-2 st-pill-badge"
                  style={{
                    backgroundColor: on ? "var(--st-accent-soft)" : "var(--st-stone)",
                    color: on ? "var(--st-accent)" : "var(--st-text)",
                    border: `1px solid ${on ? "var(--st-accent-border)" : "transparent"}`,
                  }}
                  onClick={() => toggle(b.id)}
                >
                  <BotMascot shape={m.shape} color={m.color} size={18} />
                  <span>{b.name}</span>
                </button>
              );
            })}
          </div>
        </div>
        {selected.length < 2 && (
          <p className="text-xs" style={{ color: "var(--st-warn)" }}>至少选择 2 位助手才能组建协作群。</p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className="h-9 px-4 rounded-full text-xs" style={{ color: "var(--st-muted)" }} onClick={onClose}>
            取消
          </button>
          <button type="submit" disabled={busy || selected.length < 2} className="st-btn-accent h-9 px-5 text-xs">
            {busy ? "保存中…" : "确定"}
          </button>
        </div>
      </form>
    </div>
  );
}

export function ConnectorsSheet({
  providers,
  catalog,
  onClose,
}: {
  providers: StudioProvider[];
  catalog: StudioSharedTools;
  onClose: () => void;
}) {
  const channels = buildChannelCatalog(providers);
  return (
    <div className="space-y-4">
      <SheetHeader title="渠道网关与工具授权中心" onClose={onClose} />
      <p className="text-xs leading-relaxed" style={{ color: "var(--st-muted)" }}>
        支持 Anthropic / OpenAI / Grok 官方接口、OpenAI 兼容中转网关（DeepSeek / OpenRouter / Gemini / NewAPI）与本地 Ollama；API 密钥仅保留在服务端环境变量中，绝不回传浏览器。
      </p>
      <div className="space-y-2">
        {channels.map((ch) => (
          <div key={ch.id} className="p-3.5 rounded-2xl space-y-2" style={{ backgroundColor: "var(--st-stone)" }}>
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="text-sm font-medium flex items-center gap-2">
                  <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: ch.configured ? "var(--st-ok)" : "var(--st-faint)" }} />
                  <span className="truncate">{ch.name}</span>
                </div>
                <div className="text-xs mt-0.5 truncate" style={{ color: "var(--st-muted)" }}>{ch.hint}</div>
              </div>
              <span
                className="h-7 px-2.5 rounded-full text-xs inline-flex items-center st-pill-badge"
                style={{
                  backgroundColor: ch.configured ? "var(--st-accent-soft)" : "var(--st-surface)",
                  color: ch.configured ? "var(--st-accent)" : "var(--st-muted)",
                }}
              >
                {ch.configured ? "已就绪" : "未配置"}
              </span>
            </div>
            <ProviderProbeControl providerId={ch.providerId} configured={ch.configured} />
          </div>
        ))}
        {catalog.connectors.map((c) => (
          <div key={c.id} className="p-3.5 rounded-2xl flex items-center justify-between gap-3" style={{ backgroundColor: "var(--st-stone)" }}>
            <div className="min-w-0">
              <div className="text-sm font-medium flex items-center gap-2">
                <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: c.enabled ? "var(--st-ok)" : "var(--st-faint)" }} />
                <span className="truncate">{c.name}</span>
              </div>
              <div className="text-xs mt-0.5 truncate" style={{ color: "var(--st-muted)" }}>
                {c.transport} · {c.connection_status}
              </div>
            </div>
          </div>
        ))}
      </div>
      <div className="pt-1 flex items-center justify-between text-xs">
        <Link href="/settings" className="inline-flex items-center gap-1" style={{ color: "var(--st-accent)" }} onClick={onClose}>
          管理凭据与模型配置 <ArrowUpRight size={13} />
        </Link>
        <Link href="/settings/bots" className="inline-flex items-center gap-1" style={{ color: "var(--st-muted)" }} onClick={onClose}>
          工具细粒度策略 <ArrowUpRight size={13} />
        </Link>
      </div>
    </div>
  );
}

export function HandoffSheet({
  conversation,
  bots,
  groups,
  uiPrefs,
  onPickGroupMember,
  onHandoffToBot,
  onForwardGroup,
  onClose,
}: {
  conversation: StudioConversation;
  bots: StudioBot[];
  groups: StudioConversation[];
  uiPrefs: StudioUiPrefs;
  onPickGroupMember: (bot: StudioBot) => void;
  onHandoffToBot: (bot: StudioBot) => void;
  onForwardGroup: (groupId: string) => void;
  onClose: () => void;
}) {
  const isGroup = conversation.kind === "group";
  const currentBotId = conversation.direct_bot_id ?? conversation.member_bot_ids[0];
  const botCandidates = isGroup
    ? conversation.member_bot_ids.map((id) => bots.find((b) => b.id === id)).filter((b): b is StudioBot => Boolean(b && b.enabled))
    : bots.filter((b) => b.enabled && b.id !== currentBotId);

  return (
    <div className="space-y-3">
      <SheetHeader title={isGroup ? "叫哪位伙伴接着评？" : "叫谁接着看这一段？"} onClose={onClose} />
      <p className="text-xs" style={{ color: "var(--st-muted)" }}>
        {isGroup ? "点选后会在本群直接点名请它补充看法。" : "只带走这段公开正文摘录，绝不泄露当前助手的私密备忘与内部轨迹。"}
      </p>
      <div className="space-y-2">
        {botCandidates.map((b) => {
          const m = resolveBotMascot(b, uiPrefs);
          return (
            <button
              key={b.id}
              type="button"
              className="w-full p-3 rounded-2xl text-left flex items-center justify-between gap-3"
              style={{ backgroundColor: "var(--st-stone)" }}
              onClick={() => (isGroup ? onPickGroupMember(b) : onHandoffToBot(b))}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <BotMascot shape={m.shape} color={m.color} size={24} />
                <div className="min-w-0">
                  <div className="text-sm font-medium truncate">{b.name}</div>
                  <div className="text-xs truncate" style={{ color: "var(--st-muted)" }}>
                    {isGroup ? "在当前群内继续接评" : "带去干净摘录 · 请它接着把关"}
                  </div>
                </div>
              </div>
              <ArrowUpRight size={16} style={{ color: "var(--st-muted)", flexShrink: 0 }} />
            </button>
          );
        })}

        {!isGroup && groups.map((g) => (
          <button
            key={g.id}
            type="button"
            className="w-full p-3 rounded-2xl text-left flex items-center justify-between gap-3"
            style={{ backgroundColor: "var(--st-stone)" }}
            onClick={() => onForwardGroup(g.id)}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <GroupMascotStack memberIds={g.member_bot_ids} bots={Object.fromEntries(bots.map((x) => [x.id, x]))} prefs={uiPrefs} size={24} />
              <div className="min-w-0">
                <div className="text-sm font-medium truncate">{g.name}</div>
                <div className="text-xs truncate" style={{ color: "var(--st-muted)" }}>同步公开摘要 · 预览后转发进群</div>
              </div>
            </div>
            <ArrowUpRight size={16} style={{ color: "var(--st-muted)", flexShrink: 0 }} />
          </button>
        ))}

        {botCandidates.length === 0 && (isGroup || groups.length === 0) && (
          <div className="py-4 text-xs" style={{ color: "var(--st-muted)" }}>再创建一位助手或协作群即可互相转审。</div>
        )}
      </div>
    </div>
  );
}

export function ManuscriptSheet({
  artifacts,
  activeId,
  busy,
  onPick,
  onSelectVersion,
  onDuplicate,
  onClose,
}: {
  artifacts: StudioArtifact[];
  activeId?: string;
  busy: boolean;
  onPick: (id: string) => void;
  onSelectVersion: (artifact: StudioArtifact, ver: number) => void;
  onDuplicate: (artifact: StudioArtifact, source: StudioArtifactVersion) => void;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const doc = artifacts.find((a) => a.id === activeId) ?? artifacts[0];
  const ver = doc ? (doc.versions.find((v) => v.version_number === doc.active_version) ?? doc.versions[0]) : undefined;
  const content = ver?.content ?? "";

  async function copyBody() {
    if (!doc || !content) return;
    try {
      await navigator.clipboard.writeText(`${doc.title}\n\n${content}`);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* ignore clipboard denial */
    }
  }

  function downloadMd() {
    if (!doc) return;
    const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${doc.title.replace(/[\\/:*?"<>|]/g, "-")}-v${doc.active_version}.md`;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  if (!doc) {
    return (
      <div className="space-y-4">
        <SheetHeader title="文稿夹" onClose={onClose} />
        <p className="py-8 text-center text-sm" style={{ color: "var(--st-muted)" }}>
          还没有存下的文稿，在任意回复下方点击“存为文稿”即可收入这里。
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <SheetHeader title={doc.title} sub={`v${doc.active_version} · ${content.length} 字`} onClose={onClose} />
      {artifacts.length > 1 && (
        <div className="flex items-center gap-1.5 overflow-x-auto st-thin-scroll pb-1">
          {artifacts.map((a) => {
            const on = a.id === doc.id;
            return (
              <button
                key={a.id}
                type="button"
                className="h-8 px-3 rounded-full text-xs st-pill-badge"
                style={{
                  backgroundColor: on ? "var(--st-accent-soft)" : "var(--st-stone)",
                  color: on ? "var(--st-accent)" : "var(--st-text)",
                  border: `1px solid ${on ? "var(--st-accent-border)" : "transparent"}`,
                }}
                onClick={() => onPick(a.id)}
              >
                {a.title.slice(0, 14)}
              </button>
            );
          })}
        </div>
      )}

      {doc.versions.length > 1 && (
        <div className="flex items-center gap-1.5">
          {doc.versions.map((v) => {
            const on = v.version_number === doc.active_version;
            return (
              <button
                key={v.id}
                type="button"
                className="h-7 px-2.5 rounded-full text-xs"
                style={{
                  backgroundColor: on ? "var(--st-accent-soft)" : "var(--st-stone)",
                  color: on ? "var(--st-accent)" : "var(--st-muted)",
                }}
                onClick={() => onSelectVersion(doc, v.version_number)}
              >
                v{v.version_number}
              </button>
            );
          })}
        </div>
      )}

      <div className="text-base leading-relaxed whitespace-pre-wrap" style={{ color: "var(--st-text)" }}>
        {content}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-3" style={{ borderTop: "1px solid var(--st-border)" }}>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={busy || !ver}
            className="h-8 px-3 rounded-full text-xs inline-flex items-center gap-1"
            style={{ backgroundColor: "var(--st-stone)", color: "var(--st-text)" }}
            onClick={() => ver && onDuplicate(doc, ver)}
          >
            <Copy size={12} /> 复制为新版本
          </button>
          <button
            type="button"
            className="h-8 px-3 rounded-full text-xs inline-flex items-center gap-1"
            style={{ backgroundColor: "var(--st-stone)", color: "var(--st-text)" }}
            onClick={downloadMd}
          >
            <Download size={12} /> .md
          </button>
        </div>
        <button type="button" className="st-btn-accent h-8 px-4 text-xs inline-flex items-center gap-1.5" onClick={() => void copyBody()}>
          {copied ? <Check size={13} /> : <Copy size={13} />}
          <span>{copied ? "已复制" : "复制整篇"}</span>
        </button>
      </div>
    </div>
  );
}

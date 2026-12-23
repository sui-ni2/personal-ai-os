"use client";

import type { StudioBinding, StudioBot, StudioProvider } from "@/lib/studio-v2-api";

export const MASCOT_SHAPES = [
  "circle", "cloud", "squircle", "star4", "clover", "heart",
  "flower", "pill", "drop", "tri", "gem", "hex",
] as const;

export type MascotShapeId = (typeof MASCOT_SHAPES)[number];

export const MASCOT_SWATCHES = [
  "#ECE9E2", "#9D6239", "#DC3E42", "#EA622B", "#E59A24", "#F0C419",
  "#1EB972", "#17A295", "#1C8EF2", "#915BF0", "#DF4298", "#7A7974",
] as const;

export type StudioMascotPref = { shape: MascotShapeId; color: string };
export type StudioUiPrefs = {
  mascots: Record<string, StudioMascotPref>;
  hiddenIds: string[];
  unboundIds: string[];
  screenCap: Record<string, boolean>;
  fontSize: "standard" | "large";
};

const STORAGE_KEY = "personal-ai-os:studio-ui-v4";

export const emptyUiPrefs: StudioUiPrefs = {
  mascots: {},
  hiddenIds: [],
  unboundIds: [],
  screenCap: {},
  fontSize: "standard",
};

const LIGHT_SWATCHES = new Set(["#ECE9E2", "#F0C419", "#E59A24", "#1EB972"]);

const ENGINE_DEFAULTS: Record<string, StudioMascotPref> = {
  claude: { shape: "squircle", color: "#EA622B" },
  gpt: { shape: "flower", color: "#1EB972" },
  openai: { shape: "flower", color: "#1EB972" },
  deepseek: { shape: "pill", color: "#1C8EF2" },
  grok: { shape: "circle", color: "#ECE9E2" },
  gemini: { shape: "star4", color: "#915BF0" },
  ollama: { shape: "cloud", color: "#17A295" },
};

const SHAPE_PATHS: Record<MascotShapeId, string> = {
  circle: '<circle cx="16" cy="16" r="12.5"/>',
  cloud: '<path d="M9.5 26.5h13a6 6 0 0 0 1-11.9A7 7 0 0 0 10.2 12a5.8 5.8 0 0 0-.7 14.5z"/>',
  squircle: '<rect x="3.8" y="3.8" width="24.4" height="24.4" rx="7.5" transform="rotate(-7 16 16)"/>',
  star4: '<path d="M16 2.5c2 7.5 6 11.5 13.5 13.5-7.5 2-11.5 6-13.5 13.5-2-7.5-6-11.5-13.5-13.5C10 14 14 10 16 2.5z"/>',
  clover: '<path d="M16 4.5a5.5 5.5 0 0 1 5.2 4 5.5 5.5 0 0 1 6.3 7.5 5.5 5.5 0 0 1-6.3 7.5 5.5 5.5 0 0 1-10.4 0A5.5 5.5 0 0 1 4.5 16a5.5 5.5 0 0 1 6.3-7.5 5.5 5.5 0 0 1 5.2-4z"/>',
  heart: '<path d="M16 27.5S4.5 20.4 4.5 12.2a6.2 6.2 0 0 1 11.5-3.3 6.2 6.2 0 0 1 11.5 3.3C27.5 20.4 16 27.5 16 27.5z"/>',
  flower: '<path d="M16 3.5c2.2 0 3.7 2 4.3 3.7 1.8-.8 4.2-.2 5.3 1.4 1.1 1.6.7 4-.7 5.4 1.6 1 2.6 3.2 2 5-.6 1.9-2.6 3-4.6 3-.3 2-1.8 3.6-3.8 4-2 .4-4-.6-4.9-2.3-1.8 1-4.2.5-5.4-1.1-1.2-1.6-.8-4 .7-5.5-1.6-1-2.6-3.1-2-5 .6-1.9 2.7-3 4.7-3 .3-2 1.8-3.6 3.8-4 .3-.1.4-.6.6-.6z"/>',
  pill: '<rect x="3" y="6.5" width="26" height="19" rx="9.5" transform="rotate(-10 16 16)"/>',
  drop: '<path d="M16 3.5c4.5 5.8 10.5 11.3 10.5 16.2A10.5 10.5 0 0 1 5.5 19.7C5.5 14.8 11.5 9.3 16 3.5z"/>',
  tri: '<path d="M14.2 4.8a2.5 2.5 0 0 1 4.3-.1l9 15.8a2.5 2.5 0 0 1-2.1 3.7H7.2a2.5 2.5 0 0 1-2.2-3.7z"/>',
  gem: '<path d="M9.5 6h13l5 7.2L16 27 4.5 13.2z"/>',
  hex: '<path d="M16 3.4l10.6 6.1v12.2L16 27.8 5.4 21.7V9.5z"/>',
};

export function loadStudioUiPrefs(): StudioUiPrefs {
  if (typeof window === "undefined") return emptyUiPrefs;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return emptyUiPrefs;
    const parsed = JSON.parse(raw) as Partial<StudioUiPrefs>;
    return {
      mascots: parsed.mascots && typeof parsed.mascots === "object" ? parsed.mascots : {},
      hiddenIds: Array.isArray(parsed.hiddenIds) ? parsed.hiddenIds.filter((x): x is string => typeof x === "string") : [],
      unboundIds: Array.isArray(parsed.unboundIds) ? parsed.unboundIds.filter((x): x is string => typeof x === "string") : [],
      screenCap: parsed.screenCap && typeof parsed.screenCap === "object" ? parsed.screenCap : {},
      fontSize: parsed.fontSize === "large" ? "large" : "standard",
    };
  } catch {
    return emptyUiPrefs;
  }
}

export function saveStudioUiPrefs(next: StudioUiPrefs): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    /* ignore storage quota failures */
  }
}

export function resolveBotMascot(bot: Pick<StudioBot, "id" | "engine_id" | "avatar_shape"> | undefined, prefs: StudioUiPrefs): StudioMascotPref {
  if (bot?.id && prefs.mascots[bot.id]) return prefs.mascots[bot.id];
  const engineKey = (bot?.engine_id ?? "").toLowerCase();
  const preset = ENGINE_DEFAULTS[engineKey];
  if (preset) return preset;
  return { shape: bot?.avatar_shape === "circle" ? "circle" : "squircle", color: "#EA622B" };
}

export function resolveBotScreenEnabled(bot: Pick<StudioBot, "id" | "engine_id"> | undefined, prefs: StudioUiPrefs): boolean {
  if (bot?.id && typeof prefs.screenCap[bot.id] === "boolean") return prefs.screenCap[bot.id];
  const engine = (bot?.engine_id ?? "").toLowerCase();
  return engine === "claude" || engine === "gpt" || engine === "openai" || engine === "gemini" || engine === "grok";
}

export function BotMascot({
  shape = "squircle",
  color = "#EA622B",
  size = 24,
  showEyes = true,
}: {
  shape?: MascotShapeId;
  color?: string;
  size?: number;
  showEyes?: boolean;
}) {
  const eyeFill = LIGHT_SWATCHES.has(color) ? "#242320" : "#161614";
  const body = SHAPE_PATHS[shape] ?? SHAPE_PATHS.squircle;
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" style={{ flexShrink: 0 }}>
      <g fill={color} dangerouslySetInnerHTML={{ __html: body }} />
      {showEyes && (
        <>
          <rect x="11.3" y="13.1" width="2.7" height="5.4" rx="1.35" fill={eyeFill} />
          <rect x="17.8" y="13.1" width="2.7" height="5.4" rx="1.35" fill={eyeFill} />
        </>
      )}
    </svg>
  );
}

export function GroupMascotStack({
  memberIds,
  bots,
  prefs,
  size = 22,
}: {
  memberIds: string[];
  bots: Record<string, StudioBot>;
  prefs: StudioUiPrefs;
  size?: number;
}) {
  const list = memberIds.map((id) => bots[id]).filter((b): b is StudioBot => Boolean(b)).slice(0, 3);
  if (!list.length) return <BotMascot shape="circle" color="#7A7974" size={size} showEyes={false} />;
  return (
    <span className="st-group-stack" aria-hidden="true">
      {list.map((bot) => {
        const m = resolveBotMascot(bot, prefs);
        return (
          <span key={bot.id} className="st-group-stack-item">
            <BotMascot shape={m.shape} color={m.color} size={Math.round(size * 0.72)} showEyes={false} />
          </span>
        );
      })}
    </span>
  );
}

export type ChannelMode = "official_api" | "compatible_api" | "local";
export type StudioChannelOption = {
  id: string;
  providerId: string;
  engineId: string;
  mode: ChannelMode;
  name: string;
  hint: string;
  configured: boolean;
  models: string[];
};

const KNOWN_CHANNELS: Omit<StudioChannelOption, "configured">[] = [
  { id: "anthropic", providerId: "anthropic", engineId: "claude", mode: "official_api", name: "Anthropic 官方通道", hint: "服务端托管 Claude API Key · 支持视觉识图与长文", models: ["Claude Sonnet 4.5", "Claude Opus 4.1"] },
  { id: "openai", providerId: "openai", engineId: "gpt", mode: "official_api", name: "OpenAI 官方通道", hint: "服务端托管 OpenAI API Key · 支持即时看图与拆解", models: ["GPT-5.4", "GPT-5.4 mini", "o3-mini"] },
  { id: "grok", providerId: "grok", engineId: "grok", mode: "official_api", name: "Grok 官方通道", hint: "服务端托管 xAI API Key · 通过官方 Grok 接口调用", models: ["grok-4.7", "grok-4.6"] },
  { id: "compatible", providerId: "compatible", engineId: "deepseek", mode: "compatible_api", name: "通用兼容网关 / 中转", hint: "OpenAI 兼容接口（DeepSeek / OpenRouter / Gemini / NewAPI）", models: ["deepseek-chat", "deepseek-reasoner"] },
  { id: "ollama", providerId: "ollama", engineId: "ollama", mode: "local", name: "本地 Ollama 引擎", hint: "本机离线推理，对话与截屏不出设备", models: ["Qwen 2.5 14B", "DeepSeek-R1 8B"] },
];

export function buildChannelCatalog(providers: StudioProvider[]): StudioChannelOption[] {
  const serverMap = new Map(providers.map((p) => [p.id, p]));
  const items: StudioChannelOption[] = KNOWN_CHANNELS.map((base) => {
    const srv = serverMap.get(base.providerId);
    const models = srv?.models.length ? srv.models : base.models;
    return { ...base, configured: Boolean(srv?.configured), models };
  });
  for (const srv of providers) {
    if (!KNOWN_CHANNELS.some((k) => k.providerId === srv.id)) {
      items.push({
        id: srv.id,
        providerId: srv.id,
        engineId: srv.id,
        mode: srv.id === "ollama" ? "local" : srv.id === "compatible" ? "compatible_api" : "official_api",
        name: srv.id.toUpperCase(),
        hint: srv.configured ? "服务端已配置凭据 · 可随时调用" : "尚未配置服务端凭据",
        configured: srv.configured,
        models: srv.models,
      });
    }
  }
  return items;
}

export function findValidBinding(providerId: string, modelId: string, providers: StudioProvider[]): StudioBinding | null {
  const srv = providers.find((p) => p.id === providerId);
  if (!srv || !srv.models.includes(modelId)) return null;
  return { provider_id: srv.id, model_id: modelId, channel_id: null, reasoning_default: "deep" };
}

export function isBotProviderConfigured(bot: StudioBot, providers: StudioProvider[]): boolean {
  if (!providers.length) return false;
  const pid = bot.binding?.provider_id;
  if (pid) return Boolean(providers.find((p) => p.id === pid)?.configured);
  const guess = bot.engine_id === "claude" ? "anthropic" : bot.engine_id === "gpt" ? "openai" : bot.engine_id;
  const matched = providers.find((p) => p.id === guess);
  if (matched) return matched.configured;
  return providers.some((p) => p.configured);
}

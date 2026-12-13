import type { StudioAvatarShape, StudioAvatarTone, StudioBot } from "@/lib/studio-v2-api";
import { createContext, useContext, type CSSProperties, type ReactNode } from "react";
import { allSamples, flagships, initialEngines, type BotDirectory, type BotProfile, type EngineDirectory, type EngineIcon } from "./studio-types";

const marks: Record<EngineIcon, ReactNode> = {
  claude: <>{[0, 32, 65, 98, 131, 164, 197, 230, 263, 296, 329].map((angle, index) => <path key={angle} transform={`rotate(${angle} 12 12)`} d={`M12 10.3 11.8 ${index % 2 ? 4.6 : 2.6}`} />)}</>,
  gpt: <>{[0, 60, 120, 180, 240, 300].map((angle) => <path key={angle} transform={`rotate(${angle} 12 12)`} d="M11.9 4.8a4.2 4.2 0 0 1 5.8.4 4.6 4.6 0 0 1 1.1 4.2l-5.7 3.3-2.1-1.2V8l4.3-2.5" />)}</>,
  muse: <><path d="M12 2.8 14.2 9.8 21.2 12 14.2 14.2 12 21.2 9.8 14.2 2.8 12 9.8 9.8Z" /><path d="M12 10v4m-2-2h4" /></>,
  gemini: <path d="M12 2.8c1.1 5 4.2 8.1 9.2 9.2-5 1.1-8.1 4.2-9.2 9.2-1.1-5-4.2-8.1-9.2-9.2 5-1.1 8.1-4.2 9.2-9.2Z" fill="currentColor" stroke="none" />,
  deepseek: <><path d="m3 11 4-2 4.4 2.5 5.8-3.3L21 10m-18 5 4-2 4.4 2.5 5.8-3.3L21 14" /><path d="m7 17 4.4 2.5 5.8-3.3" /></>,
  grok: <><path d="M17.9 6.3a8 8 0 1 0 1.8 8.4M5 20 20 4m-5.2 1.1L20 4l-1 5" /></>,
  orbit: <><circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="4.1" /><circle cx="12" cy="12" r="1.1" fill="currentColor" stroke="none" /></>,
  terminal: <><rect x="3" y="5" width="18" height="14" rx="3" /><path d="m7 9 3 3-3 3m6 0h4" /></>,
  pulse: <path d="M3 12h4l2.6-6 4.8 12 2.3-6H21" />,
  spark: <><path d="M12 3c0 5-4 9-9 9 5 0 9 4 9 9 0-5 4-9 9-9-5 0-9-4-9-9Z" /><circle cx="12" cy="12" r="1.25" fill="currentColor" stroke="none" /></>,
};
const presets = { 日光: ["#834a22", "#f7e7c7", "spark"], 暮紫: ["#684f86", "#ede3f5", "orbit"], 松绿: ["#33634f", "#deeee4", "pulse"], 深蓝: ["#3c5779", "#e2ebf0", "terminal"] } as const;
const iconColors: Partial<Record<EngineIcon, readonly [string, string]>> = { orbit: ["#6c4975", "#efe7f0"], terminal: ["#725047", "#f2e6df"], pulse: ["#38716c", "#e1eeea"], spark: ["#4d6292", "#e6eaf5"] };

const EngineContext = createContext<EngineDirectory>(initialEngines);
export function EngineProvider({ engines, children }: { engines: EngineDirectory; children: ReactNode }) {
  return <EngineContext.Provider value={engines}>{children}</EngineContext.Provider>;
}
export function useEngines() { return useContext(EngineContext); }

export function BotAvatar({ flagship, avatar, icon, size = 36 }: { flagship: string; avatar?: BotProfile["avatar"]; icon?: EngineIcon; size?: number }) {
  const engines = useEngines();
  const engine = engines[flagship] ?? allSamples[flagship];
  const family = flagships[engine?.family ?? "gpt"];
  const preset = avatar?.kind === "preset" ? presets[avatar.value] : undefined;
  const mark = preset?.[2] ?? icon ?? engine?.icon ?? "orbit";
  const colors = iconColors[mark];
  const avatarFg = preset?.[0] ?? colors?.[0] ?? family.color;
  const avatarBg = preset?.[1] ?? colors?.[1] ?? family.tint;
  const style = {
    width: size,
    height: size,
    "--avatar-fg": avatarFg,
    "--avatar-bg": avatarBg,
  } as CSSProperties;
  return <span className="s-avatar" data-flagship={flagship} data-preset={avatar?.kind === "preset" ? avatar.value : undefined} style={style} aria-hidden="true">
    {avatar?.kind === "image" ? <img src={avatar.url} alt="" /> :
      <svg viewBox="0 0 24 24" width="68%" height="68%" fill="none" stroke="currentColor" strokeWidth={mark === "claude" ? 1.8 : 1.55} strokeLinecap="round" strokeLinejoin="round">{marks[mark]}</svg>}
  </span>;
}

export function GroupAvatar({ members, bots, size = 38 }: { members: string[]; bots: BotDirectory; size?: number }) {
  const cols = members.length > 4 ? 3 : 2;
  return <span className="s-group-avatar" style={{ width: size, height: size, gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }} aria-hidden="true">
    {members.slice(0, 9).map((id) => bots[id] && <BotAvatar key={id} {...bots[id]} size={(size - 6 - (cols - 1) * 2) / cols} />)}
  </span>;
}

const toneClasses: Record<StudioAvatarTone, string> = {
  inherit: "bg-surface-subtle text-text-secondary", neutral: "bg-surface-subtle text-text-primary",
  accent: "bg-accent-soft text-accent-hover", info: "bg-[var(--info-bg)] text-info",
  success: "bg-[var(--success-bg)] text-success", muted: "bg-[var(--muted-bg)] text-muted",
};
const toneDots: Record<StudioAvatarTone, string> = {
  inherit: "bg-text-tertiary", neutral: "bg-text-primary", accent: "bg-accent",
  info: "bg-info", success: "bg-success", muted: "bg-muted",
};
export function StudioBotBadge({ bot }: { bot: Pick<StudioBot, "engine_id" | "avatar_kind" | "avatar_preset" | "avatar_url"> & { avatar_shape?: StudioAvatarShape; avatar_tone?: StudioAvatarTone } }) {
  const tone = bot.avatar_tone ?? "inherit";
  const mark = (bot.avatar_preset && bot.avatar_kind === "preset" ? presets[bot.avatar_preset]?.[2] : undefined)
    ?? allSamples[bot.engine_id]?.icon ?? "orbit";
  return <span aria-hidden className="relative inline-grid size-10 shrink-0 place-items-center">
    <span className={`grid size-10 place-items-center overflow-hidden border border-line ${bot.avatar_shape === "circle" ? "rounded-full" : "rounded-control"} ${toneClasses[tone]}`}>
      {bot.avatar_kind === "image" && bot.avatar_url ? <img src={bot.avatar_url} alt="" className="size-full object-cover" /> :
        <svg viewBox="0 0 24 24" width="23" height="23" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">{marks[mark]}</svg>}
    </span>
    <span className={`absolute bottom-0 right-0 size-2.5 rounded-full border border-surface ${toneDots[tone]}`} />
  </span>;
}

const v6Palettes: Record<string, readonly [fg: string, bg: string]> = {
  claude: ["#a45036", "#f4e2d8"],
  gpt: ["#286758", "#dfede6"],
  grok: ["#393439", "#eae6e8"],
  deepseek: ["#31589c", "#e3ebf8"],
  gemini: ["#4d5599", "#e8ebf8"],
  muse: ["#7c4b77", "#efe5ef"],
  orbit: ["#6d527c", "#efe7f2"],
  terminal: ["#455967", "#e7edf0"],
  pulse: ["#38716c", "#e1eeea"],
  spark: ["#4d6292", "#e6eaf5"],
};

const v6ToneOverrides: Partial<Record<StudioAvatarTone, readonly [fg: string, bg: string]>> = {
  neutral: ["#282522", "#e9e5dc"],
  accent: ["#a64b2e", "#f1e4db"],
  info: ["#35598a", "#e0e9f4"],
  success: ["#2d6a56", "#dfede7"],
  muted: ["#5f5b55", "#ece9e2"],
};

function resolveMark(bot?: Partial<Pick<StudioBot, "engine_id" | "avatar_kind" | "avatar_preset" | "avatar_url" | "avatar_shape" | "avatar_tone">>): {
  mark: EngineIcon;
  fg: string;
  bg: string;
} {
  const preset = bot?.avatar_preset && bot.avatar_kind === "preset" ? presets[bot.avatar_preset] : undefined;
  const rawIcon = preset?.[2] ?? allSamples[bot?.engine_id ?? ""]?.icon ?? (bot?.engine_id as EngineIcon | undefined);
  const mark: EngineIcon = rawIcon && rawIcon in marks ? rawIcon : "orbit";
  const toneColor = bot?.avatar_tone && bot.avatar_tone !== "inherit" ? v6ToneOverrides[bot.avatar_tone] : undefined;
  const [fg, bg] = toneColor ?? (preset ? [preset[0], preset[1]] : v6Palettes[mark] ?? v6Palettes[bot?.engine_id ?? ""] ?? v6Palettes.orbit);
  return { mark, fg, bg };
}

export function PartnerMark({
  bot,
  size = 28,
  round = false,
}: {
  bot?: Partial<Pick<StudioBot, "engine_id" | "avatar_kind" | "avatar_preset" | "avatar_url" | "avatar_shape" | "avatar_tone">>;
  size?: number;
  round?: boolean;
}) {
  const { mark, fg, bg } = resolveMark(bot);
  const isCircle = round || bot?.avatar_shape === "circle";
  const style = {
    "--v6-av-size": `${size}px`,
    "--av-ink": fg,
    "--av-bg": bg,
  } as CSSProperties;
  return (
    <span
      className={`v6-avatar${isCircle ? " is-round" : ""}`}
      data-brand={bot?.engine_id ?? "orbit"}
      style={style}
      aria-hidden="true"
    >
      {bot?.avatar_kind === "image" && bot.avatar_url ? (
        <img src={bot.avatar_url} alt="" />
      ) : (
        <svg
          viewBox="0 0 24 24"
          width={Math.round(size * 0.62)}
          height={Math.round(size * 0.62)}
          fill="none"
          stroke="currentColor"
          strokeWidth={mark === "claude" ? 1.95 : 1.7}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          {marks[mark]}
        </svg>
      )}
    </span>
  );
}

export function PartnerStack({
  memberIds,
  bots,
  size = 30,
  max = 3,
}: {
  memberIds: string[];
  bots: Record<string, StudioBot>;
  size?: number;
  max?: number;
}) {
  const resolved = memberIds
    .map((id) => bots[id])
    .filter((item): item is StudioBot => Boolean(item));
  const list = resolved.length > 0 ? resolved : Object.values(bots).slice(0, max);
  if (list.length === 0) {
    return <PartnerMark size={size} round />;
  }
  return (
    <span className="v6-avatar-stack" aria-hidden="true">
      {list.slice(0, max).map((bot) => (
        <PartnerMark key={bot.id} bot={bot} size={size} round />
      ))}
    </span>
  );
}

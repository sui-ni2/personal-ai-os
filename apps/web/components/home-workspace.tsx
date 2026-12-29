"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useState } from "react";
import {
  ArrowRight,
  CalendarDays,
  Clock3,
  MessageCircle,
  Mic2,
  NotebookTabs,
  Sparkles,
} from "lucide-react";
import { apiJson } from "@/lib/api";

type Conversation = { id: string; title: string; project_id?: string; updated_at: string };
type Project = { id: string; name: string; description: string };
type ModelSettings = {
  default_provider: string;
  default_model: string;
  providers: { id: string; configured: boolean; models: string[] }[];
};

const workspaceSteps = [
  { title: "Scope a project", detail: "Give your work a home and a goal.", links: [{ href: "/projects", title: "Projects" }] },
  { title: "Chat and use controlled tools", detail: "Review what is shared and approve external actions explicitly.", links: [{ href: "/chat", title: "Chat" }] },
  { title: "Save memory and outcomes", detail: "Keep useful context and results with the project.", links: [{ href: "/memory", title: "Memory" }, { href: "/repository", title: "Outcomes" }] },
  { title: "Verify and save a checkpoint", detail: "Review evidence and resume from saved state after a restart or model switch.", links: [{ href: "/projects", title: "Project controls" }] },
];

type Memory = { id: string };
type RepositoryEvent = { id: string; summary: string; created_at: string };

const mobilePreview = process.env.NEXT_PUBLIC_PERSONAL_AI_OS_MOBILE_PREVIEW === "true";

function greetingFor(hour: number) {
  if (hour < 12) return "Good morning.";
  if (hour < 18) return "Good afternoon.";
  return "Good evening.";
}

function timeAgo(value: string) {
  const elapsed = Date.now() - new Date(value).getTime();
  const minutes = Math.max(1, Math.round(elapsed / 60_000));
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return new Date(value).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function HomeWorkspace() {
  const [mode, setMode] = useState<"text" | "live">("text");
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [memoryCount, setMemoryCount] = useState(0);
  const [recentEvent, setRecentEvent] = useState<RepositoryEvent>();
  const [projects, setProjects] = useState<Project[]>([]);
  const [settings, setSettings] = useState<ModelSettings>();
  const [connection, setConnection] = useState<"loading" | "ready" | "partial" | "unavailable">("loading");
  // The server-rendered preview cannot know the visitor's local date or time zone.
  const [now, setNow] = useState<Date | null>(null);

  useEffect(() => {
    setNow(new Date());
    if (mobilePreview) {
      setConnection("unavailable");
      return;
    }
    const controller = new AbortController();
    const options = { signal: controller.signal, cache: "no-store" } as const;
    void Promise.allSettled([
      apiJson<{ items: Conversation[] }>("/api/conversations", options),
      apiJson<{ items: Memory[] }>("/api/memory?status=active", options),
      apiJson<{ items: RepositoryEvent[] }>("/api/repository/timeline", options),
      apiJson<{ items: Project[] }>("/api/projects", options),
      apiJson<ModelSettings>("/api/settings", options),
    ]).then(([conversationData, memoryData, timelineData, projectData, modelData]) => {
      if (controller.signal.aborted) return;
      if (conversationData.status === "fulfilled") setConversations(conversationData.value.items);
      if (memoryData.status === "fulfilled") setMemoryCount(memoryData.value.items.length);
      if (timelineData.status === "fulfilled") setRecentEvent(timelineData.value.items[0]);
      if (projectData.status === "fulfilled") setProjects(projectData.value.items);
      if (modelData.status === "fulfilled") setSettings(modelData.value);
      const available = [conversationData, memoryData, timelineData, projectData, modelData]
        .filter((result) => result.status === "fulfilled").length;
      setConnection(available === 5 ? "ready" : available ? "partial" : "unavailable");
    });
    return () => controller.abort();
  }, []);

  const startHref = `/chat?new=1&mode=${mode}`;
  const defaultProvider = settings?.providers.find((provider) => provider.id === settings.default_provider);
  const defaultReady = defaultProvider?.configured && defaultProvider.models.includes(settings?.default_model ?? "");
  const activeProjects = [...projects].sort((left, right) => {
    const lastActive = (id: string) => Date.parse(conversations.find((item) => item.project_id === id)?.updated_at ?? "") || 0;
    return lastActive(right.id) - lastActive(left.id);
  }).slice(0, 3);

  return (
    <div className="mx-auto min-h-screen w-full max-w-[1040px] px-5 pb-8 pt-[max(22px,env(safe-area-inset-top))] sm:px-9 sm:pt-12 lg:px-12">
      <header className="flex items-center justify-between">
        <Link href="/" className="flex min-h-11 items-center gap-2.5 rounded-control text-sm font-medium tracking-[-0.01em]">
          <span className="grid size-9 place-items-center rounded-full bg-accent-soft text-accent-hover"><Sparkles aria-hidden size={17} /></span>
          Personal AI OS
        </Link>
        <Link href="/settings" aria-label="Open settings" className="grid size-11 place-items-center rounded-full border border-line bg-surface text-xs font-semibold text-accent-hover shadow-soft">You</Link>
      </header>

      <div className="pt-10 sm:pt-14">
        <p className="text-[13px] font-medium tracking-[0.01em] text-text-tertiary">
          {now ? new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric" }).format(now) : "Your workspace"}
        </p>
        <h1 className="mt-2 font-serif text-[2rem] font-normal leading-[1.12] tracking-[-0.028em] text-text-primary sm:text-[2.35rem]">{now ? greetingFor(now.getHours()) : "Welcome."}</h1>
        <p className="mt-3 text-[15px] leading-6 text-text-secondary">What would you like to move forward?</p>

        <div className="relative mt-4 aspect-[16/7] min-h-[150px] w-full overflow-hidden rounded-[24px] sm:mt-6 sm:aspect-[2.65/1]">
          <Image src="/assets/personal-ai-flow.png" alt="" fill priority sizes="(max-width: 768px) 100vw, 780px" className="editorial-art object-cover" />
        </div>

        <section className="mx-auto -mt-2 max-w-[720px] sm:-mt-3" aria-labelledby="start-heading">
          <h2 id="start-heading" className="sr-only">Start a conversation</h2>
          <Link href={startHref} className="button-ink min-h-14 w-full rounded-[18px] px-5 text-[15px]">
            {mode === "text" ? <MessageCircle aria-hidden size={18} /> : <Mic2 aria-hidden size={18} />}
            Start a conversation
          </Link>
          <div className="mt-3 grid grid-cols-2 rounded-full bg-surface-subtle p-1" role="group" aria-label="Conversation mode">
            <button type="button" onClick={() => setMode("text")} aria-pressed={mode === "text"} className={`flex min-h-11 items-center justify-center gap-2 rounded-full text-sm font-medium transition ${mode === "text" ? "bg-surface-elevated text-text-primary shadow-soft" : "text-text-secondary"}`}><MessageCircle aria-hidden size={16} /> Text</button>
            <button type="button" onClick={() => setMode("live")} aria-pressed={mode === "live"} className={`flex min-h-11 items-center justify-center gap-2 rounded-full text-sm font-medium transition ${mode === "live" ? "bg-surface-elevated text-text-primary shadow-soft" : "text-text-secondary"}`}><Mic2 aria-hidden size={16} /> GPT Live</button>
          </div>
          <p className="mt-2 hidden text-center text-xs leading-5 text-text-tertiary sm:block">{mode === "text" ? "Write first. The title becomes a short summary after your first message." : "Voice starts only after you confirm microphone access."}</p>
        </section>

        <section className="panel mt-8 p-4 sm:p-5" aria-labelledby="readiness-title">
          <h2 id="readiness-title" className="section-title">Environment &amp; model readiness</h2>
          <div className="mt-3 flex flex-wrap gap-2" role="status">
            <span className="chip">{connection === "ready" ? "Workspace connected" : connection === "loading" ? "Checking workspace" : connection === "partial" ? "Some workspace data unavailable" : "Workspace unavailable"}</span>
            {settings && <span className="chip break-all">{defaultReady ? `Default model: ${settings.default_model}` : settings.providers.some((provider) => provider.configured) ? "Default model needs setup" : "No model configured"}</span>}
            <span className="chip">{projects.length} projects</span>
            <span className="chip">{memoryCount} active memories</span>
          </div>
          <p className="mt-2 text-sm text-text-secondary">Local workspace features do not need a model key. Model configuration does not verify a live request.</p>
        </section>

        <section className="mt-8" aria-labelledby="active-projects-title">
          <h2 id="active-projects-title" className="section-title">Active projects</h2>
          {activeProjects.length ? (
            <div className="mt-3 grid items-start gap-3 lg:grid-cols-3">
              {activeProjects.map((project) => (
                <article key={project.id} className="panel min-w-0 p-4">
                  <h3 className="break-words font-medium">{project.name}</h3>
                  <p className="mt-1 break-words text-sm text-text-secondary">{project.description}</p>
                  <div className="mt-2 flex flex-wrap gap-1">
                    <Link href={`/chat?project=${encodeURIComponent(project.id)}`} className="button-quiet px-2">Continue chat</Link>
                    <Link href={`/projects#${encodeURIComponent(project.id)}`} className="button-quiet px-2">Project controls</Link>
                  </div>
                </article>
              ))}
            </div>
          ) : <p className="mt-2 text-sm text-text-secondary">{connection === "loading" ? "Loading projects…" : connection === "ready" ? "Create a project to start tracking work." : "Projects could not be loaded."}</p>}
        </section>

        <section className="panel mt-8 p-4 sm:p-5" aria-labelledby="workspace-guide-title">
          <h2 id="workspace-guide-title" className="section-title">From project to checkpoint</h2>
          <p className="mt-2 text-sm text-text-secondary">Models are replaceable. Your workspace stays yours.</p>
          <ol className="mt-4 grid gap-3 sm:grid-cols-2">
            {workspaceSteps.map((step, index) => (
              <li key={step.title} className="rounded-control bg-surface-subtle p-3">
                <h3 className="font-medium">{index + 1}. {step.title}</h3>
                <p className="mt-1 text-sm text-text-secondary">{step.detail}</p>
                <div className="mt-1 flex flex-wrap gap-1">
                  {step.links.map((link) => <Link key={link.href} href={link.href} className="button-quiet px-2">{link.title}</Link>)}
                </div>
              </li>
            ))}
          </ol>
        </section>

        <div className="mt-7 divide-y divide-line border-y border-line sm:mt-12">
          <Link href="/chat" className="group flex min-h-[72px] items-center gap-4 py-3 sm:min-h-[78px]">
            <span className="grid size-10 shrink-0 place-items-center rounded-full bg-accent-soft text-accent-hover"><CalendarDays aria-hidden size={18} /></span>
            <span className="min-w-0 flex-1"><span className="block text-sm font-medium">Today</span><span className="mt-1 block truncate text-sm text-text-secondary">{conversations[0] ? `Continue “${conversations[0].title}”` : "No conversation planned yet"}</span></span>
            <ArrowRight aria-hidden className="text-text-tertiary transition-transform group-hover:translate-x-1" size={18} />
          </Link>
          <Link href="/memory" className="group flex min-h-[72px] items-center gap-4 py-3 sm:min-h-[78px]">
            <span className="grid size-10 shrink-0 place-items-center rounded-full bg-surface-subtle text-text-secondary"><NotebookTabs aria-hidden size={18} /></span>
            <span className="min-w-0 flex-1"><span className="block text-sm font-medium">Memory</span><span className="mt-1 block truncate text-sm text-text-secondary">{memoryCount ? `${memoryCount} active memories ready for context` : "No saved memory yet"}</span></span>
            <ArrowRight aria-hidden className="text-text-tertiary transition-transform group-hover:translate-x-1" size={18} />
          </Link>
          <Link href="/repository" className="group flex min-h-[72px] items-center gap-4 py-3 sm:min-h-[78px]">
            <span className="grid size-10 shrink-0 place-items-center rounded-full bg-surface-subtle text-text-secondary"><Clock3 aria-hidden size={18} /></span>
            <span className="min-w-0 flex-1"><span className="block text-sm font-medium">Recent activity</span><span className="mt-1 block truncate text-sm text-text-secondary">{recentEvent ? `${recentEvent.summary} · ${timeAgo(recentEvent.created_at)}` : "Nothing recorded yet"}</span></span>
            <ArrowRight aria-hidden className="text-text-tertiary transition-transform group-hover:translate-x-1" size={18} />
          </Link>
        </div>
      </div>
    </div>
  );
}

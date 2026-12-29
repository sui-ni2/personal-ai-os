"use client";

import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Clock3, FileText, FolderOpen, Plus } from "lucide-react";
import { apiJson, PROJECTS_CHANGED_EVENT } from "@/lib/api";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui-states";

type ProjectOption = { id: string; name: string };
type Artifact = { id: string; kind: string; title: string; locator: string; project_id?: string; created_at: string };
type TimelineEvent = { id: string; event_type: string; summary: string; artifact_id?: string; project_id?: string; created_at: string; details: Record<string, unknown> };

function dayKey(value: string | Date) {
  const date = value instanceof Date ? value : new Date(value);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

function dayLabel(value: string) {
  const date = new Date(value);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  if (dayKey(date) === dayKey(today)) return "Today";
  if (dayKey(date) === dayKey(yesterday)) return "Yesterday";
  return date.toLocaleDateString([], { month: "long", day: "numeric", year: date.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}

function eventDetails(item: TimelineEvent, artifact?: Artifact) {
  const details: { label: string; value: string; mono?: boolean }[] = [];
  if (artifact) {
    details.push({ label: "Outcome", value: artifact.title });
    details.push({ label: "Location", value: artifact.locator, mono: true });
  }
  for (const [key, value] of Object.entries(item.details)) {
    if (details.length >= 5 || /(^id$|_id$|key|token|secret|cookie|trace|stack|reasoning|thought)/i.test(key)) continue;
    if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") continue;
    details.push({ label: key.replaceAll("_", " ").replace(/\b\w/g, (letter) => letter.toUpperCase()), value: String(value) });
  }
  return details;
}

export function RepositoryManager() {
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);
  const [events, setEvents] = useState<TimelineEvent[]>([]);
  const [title, setTitle] = useState("");
  const [locator, setLocator] = useState("");
  const [projects, setProjects] = useState<ProjectOption[]>([{ id: "general", name: "General" }]);
  const [projectFilter, setProjectFilter] = useState<string | null>(null);
  const [createProject, setCreateProject] = useState("general");
  const [kind, setKind] = useState<"note" | "file" | "url">("note");
  const [query, setQuery] = useState("");
  const [revision, setRevision] = useState(0);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [view, setView] = useState<"timeline" | "files">("timeline");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  const saveAttempt = useRef<{ payload: string; key: string } | null>(null);
  const draftRevision = useRef(0);
  const navigationRevision = useRef(0);
  const loadedFilter = useRef<string | null>(null);

  const artifactById = useMemo(() => new Map(artifacts.map((item) => [item.id, item])), [artifacts]);
  const projectNames = useMemo(() => new Map(projects.map((item) => [item.id, item.name])), [projects]);
  const normalized = query.trim().toLowerCase();
  const visibleArtifacts = artifacts.filter((item) => !normalized || `${item.title} ${item.locator} ${item.kind} ${projectNames.get(item.project_id ?? "") ?? item.project_id ?? "Unassigned"}`.toLowerCase().includes(normalized));
  const groupedEvents = useMemo(() => {
    const groups: { key: string; label: string; items: TimelineEvent[] }[] = [];
    for (const item of events) {
      const artifact = item.artifact_id ? artifactById.get(item.artifact_id) : undefined;
      const searchText = `${item.summary} ${item.event_type} ${artifact?.title ?? ""} ${artifact?.locator ?? ""} ${projectNames.get(item.project_id ?? "") ?? item.project_id ?? ""}`;
      if (normalized && !searchText.toLowerCase().includes(normalized)) continue;
      const key = dayKey(item.created_at);
      const existing = groups.find((group) => group.key === key);
      if (existing) existing.items.push(item);
      else groups.push({ key, label: dayLabel(item.created_at), items: [item] });
    }
    return groups;
  }, [artifactById, events, normalized, projectNames]);

  useEffect(() => {
    function readProject() {
      const id = new URLSearchParams(window.location.search).get("project") || "";
      navigationRevision.current++;
      setProjectFilter(id);
      if (id) setView("files");
    }
    readProject();
    window.addEventListener("popstate", readProject);
    return () => window.removeEventListener("popstate", readProject);
  }, []);

  useEffect(() => {
    let pending: AbortController | undefined;
    function refreshProjects() {
      pending?.abort();
      const controller = new AbortController();
      pending = controller;
      void apiJson<{ items: ProjectOption[] }>("/api/projects", { signal: controller.signal, cache: "no-store" })
        .then(({ items }) => { if (!controller.signal.aborted) setProjects(items); })
        .catch(() => { /* Keep the last available project list. */ });
    }
    refreshProjects();
    window.addEventListener(PROJECTS_CHANGED_EVENT, refreshProjects);
    return () => {
      pending?.abort();
      window.removeEventListener(PROJECTS_CHANGED_EVENT, refreshProjects);
    };
  }, []);

  useEffect(() => {
    if (projectFilter === null) return;
    const controller = new AbortController();
    const search = projectFilter ? `?project_id=${encodeURIComponent(projectFilter)}` : "";
    const options = { signal: controller.signal, cache: "no-store" } as const;
    // Refresh a loaded scope in place so an open draft keeps its inputs and focus.
    setLoading(loadedFilter.current !== projectFilter);
    setError(false);
    void Promise.all([
      apiJson<{ items: Artifact[] }>(`/api/repository/artifacts${search}`, options),
      apiJson<{ items: TimelineEvent[] }>(`/api/repository/timeline${search}`, options),
    ]).then(([artifactData, eventData]) => {
      if (controller.signal.aborted) return;
      loadedFilter.current = projectFilter;
      setArtifacts(artifactData.items);
      setEvents(eventData.items);
    }).catch(() => { if (!controller.signal.aborted) setError(true); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [projectFilter, revision]);

  useEffect(() => { setCreateProject(projectFilter || "general"); }, [projectFilter]);

  async function create(event: FormEvent) {
    event.preventDefault();
    if (saving || !title.trim() || !locator.trim()) return;
    const submittedDraft = draftRevision.current;
    const submittedNavigation = navigationRevision.current;
    setSaving(true);
    setSaveError("");
    try {
      const payload = { kind, title: title.trim(), locator: locator.trim(), project_id: createProject, metadata: {} };
      const serialized = JSON.stringify(payload);
      // getRandomValues also works on a local HTTP LAN where randomUUID is unavailable.
      const key = saveAttempt.current?.payload === serialized ? saveAttempt.current.key :
        Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
      saveAttempt.current = { payload: serialized, key };
      await apiJson("/api/repository/artifacts", {
        method: "POST",
        body: JSON.stringify({ ...payload, idempotency_key: key }),
      });
      saveAttempt.current = null;
      // This acknowledgement belongs to the submitted draft, not any later edits or navigation.
      if (draftRevision.current === submittedDraft) {
        setTitle("");
        setLocator("");
        if (projectFilter && navigationRevision.current === submittedNavigation) setProjectFilter(createProject);
      }
      setRevision((value) => value + 1);
    } catch {
      setSaveError("Save not confirmed. Check the local API and retry this outcome.");
    } finally { setSaving(false); }
  }

  return (
    <div className="space-y-6">
      <div className="inline-flex rounded-control bg-surface-subtle p-1" role="tablist" aria-label="Outcomes view">
        <button type="button" role="tab" aria-selected={view === "timeline"} className={`min-h-11 rounded-small px-4 text-sm font-medium ${view === "timeline" ? "bg-surface-elevated shadow-soft" : "text-text-secondary"}`} onClick={() => setView("timeline")}>Activity</button>
        <button type="button" role="tab" aria-selected={view === "files"} className={`min-h-11 rounded-small px-4 text-sm font-medium ${view === "files" ? "bg-surface-elevated shadow-soft" : "text-text-secondary"}`} onClick={() => setView("files")}>Outcomes</button>
      </div>

      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <select className="field w-full" aria-label="Filter outcomes by project" value={projectFilter ?? ""} onChange={(event) => { navigationRevision.current++; setLoading(true); setProjectFilter(event.target.value); }}>
          <option value="">All projects</option>
          {projectFilter && !projectNames.has(projectFilter) && <option value={projectFilter}>{projectFilter}</option>}
          {projects.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
        <input className="field w-full" type="search" aria-label="Search outcomes" placeholder="Search outcomes" value={query} onChange={(event) => setQuery(event.target.value)} />
      </div>

      {saveError && <p role="alert" className="text-sm text-danger">{saveError}</p>}
      {loading && <LoadingState label="Reading saved outcomes" />}
      {!loading && error && <ErrorState title="Outcomes are unavailable" detail="Saved outcomes and activity could not be loaded. Refresh after the service is running." />}

      {!loading && !error && view === "timeline" && (
        <section aria-label="Outcome activity" className="max-w-3xl">
          <div className="mb-4 flex items-center gap-2">
            <Clock3 aria-hidden size={17} className="text-text-tertiary" strokeWidth={1.7} />
            <h2 className="text-sm font-medium text-text-secondary">What your AI has done</h2>
          </div>
          {groupedEvents.length === 0 ? (
            <EmptyState title={normalized ? "No matching activity" : "No activity yet"} description={normalized ? "Try another search." : "Memory, tool, and outcome changes will appear here as they happen."} />
          ) : (
            <div className="space-y-8">
              {groupedEvents.map((group) => (
                <section key={group.key} aria-labelledby={`repository-day-${group.key}`}>
                  <h3 id={`repository-day-${group.key}`} className="mb-2 text-xs font-medium uppercase tracking-[0.12em] text-text-tertiary">{group.label}</h3>
                  <ol className="overflow-hidden rounded-card border border-line bg-surface">
                    {group.items.map((item) => {
                      const artifact = item.artifact_id ? artifactById.get(item.artifact_id) : undefined;
                      const details = eventDetails(item, artifact);
                      return (
                        <li key={item.id} className="border-b border-line last:border-b-0">
                          <details className="group/event">
                            <summary className="cursor-pointer list-none px-4 py-4 sm:px-5">
                              <span className="grid grid-cols-[52px_minmax(0,1fr)_20px] gap-3 sm:grid-cols-[64px_minmax(0,1fr)_20px]">
                                <time className="pt-0.5 text-xs font-medium tabular-nums text-text-tertiary">{new Date(item.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time>
                                <span className="min-w-0">
                                  <span className="flex items-start gap-3">
                                    <span className="mt-0.5 grid size-9 shrink-0 place-items-center rounded-control bg-surface-subtle text-text-secondary"><FileText aria-hidden size={16} strokeWidth={1.7} /></span>
                                    <span className="min-w-0 flex-1">
                                      <span className="block text-[15px] font-medium leading-6">{item.summary}</span>
                                      <span className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-text-tertiary">
                                        <span>{item.project_id ? projectNames.get(item.project_id) ?? item.project_id : "Unassigned"}</span>
                                        <span aria-hidden>·</span>
                                        <span className="capitalize">{item.event_type.replaceAll("_", " ").replaceAll(".", " ")}</span>
                                        <span aria-hidden>·</span>
                                        <span className="text-text-secondary">Recorded</span>
                                      </span>
                                      {artifact && <span className="mt-2 block truncate font-mono text-[11px] text-text-secondary">{artifact.locator}</span>}
                                    </span>
                                  </span>
                                </span>
                                <ChevronDown aria-hidden size={17} className="mt-1 text-text-tertiary transition-transform duration-150 group-open/event:rotate-180" />
                              </span>
                            </summary>
                            <div className="border-t border-line bg-surface-subtle/45 px-4 py-4 sm:pl-[100px] sm:pr-5">
                              {details.length ? <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-xs">{details.map((detail) => <div key={`${detail.label}-${detail.value}`} className="contents"><dt className="font-medium text-text-tertiary">{detail.label}</dt><dd className={`min-w-0 break-words text-text-secondary ${detail.mono ? "font-mono text-[11px]" : ""}`}>{detail.value}</dd></div>)}</dl> : <p className="text-xs leading-5 text-text-secondary">No additional details were recorded for this event.</p>}
                            </div>
                          </details>
                        </li>
                      );
                    })}
                  </ol>
                </section>
              ))}
            </div>
          )}
        </section>
      )}

      {!loading && !error && view === "files" && (
        <section aria-label="Repository files" className="space-y-4">
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
            <div>
              <h2 className="section-title">Saved outcomes</h2>
              <p className="mt-1 text-sm text-text-secondary">{visibleArtifacts.length} saved {visibleArtifacts.length === 1 ? "item" : "items"}</p>
            </div>
            <details className="group relative">
              <summary className="button-primary cursor-pointer list-none"><Plus aria-hidden size={17} />Add outcome</summary>
              <form onChange={() => { draftRevision.current++; }} onSubmit={create} className="panel-elevated mt-2 grid gap-3 p-4 sm:absolute sm:right-0 sm:z-20 sm:w-[420px]">
                <input className="field" aria-label="Outcome title" placeholder="Outcome title" value={title} onChange={(event) => setTitle(event.target.value)} />
                <input className="field font-mono text-xs" aria-label="Safe locator or note reference" placeholder="Safe locator or note reference" value={locator} onChange={(event) => setLocator(event.target.value)} />
                <select className="field" aria-label="Outcome type" value={kind} onChange={(event) => setKind(event.target.value as typeof kind)}>
                  <option value="note">Note</option><option value="file">File reference</option><option value="url">URL reference</option>
                </select>
                <select className="field" aria-label="Outcome project" value={createProject} onChange={(event) => setCreateProject(event.target.value)}>
                  {createProject && !projectNames.has(createProject) && <option value={createProject}>{createProject}</option>}
                  {projects.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
                <button className="button-primary" disabled={saving || !title.trim() || !locator.trim()}>{saving ? "Saving…" : "Save outcome"}</button>
              </form>
            </details>
          </div>
          {visibleArtifacts.length === 0 ? (
            <EmptyState title={normalized ? "No matching outcomes" : "No saved outcomes"} description={normalized ? "Try another search." : "Save a useful result or add a note reference when you want to keep it."} />
          ) : (
            <div className="overflow-hidden rounded-card border border-line bg-surface">
              {visibleArtifacts.map((item) => (
                <article key={item.id} className="flex min-h-16 items-center gap-3 border-b border-line px-4 py-3 last:border-b-0 sm:px-5">
                  <span className="grid size-9 shrink-0 place-items-center rounded-control bg-surface-subtle text-text-secondary"><FolderOpen aria-hidden size={17} strokeWidth={1.7} /></span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{item.title}</p>
                    <p className="mt-0.5 truncate font-mono text-[11px] text-text-tertiary">{item.locator}</p>
                    <span className="chip mt-1 max-w-full break-words">{item.project_id ? projectNames.get(item.project_id) ?? item.project_id : "Unassigned"}</span>
                  </div>
                  <span className="chip hidden capitalize sm:inline-flex">{item.kind}</span>
                </article>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}

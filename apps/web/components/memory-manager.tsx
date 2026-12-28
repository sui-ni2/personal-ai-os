"use client";

import { FormEvent, useEffect, useMemo, useState } from "react";
import { Archive, Check, ChevronDown, Pencil, Plus, Search, XCircle } from "lucide-react";
import { apiJson, PROJECTS_CHANGED_EVENT } from "@/lib/api";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui-states";

type ProjectOption = { id: string; name: string };
type CatalogState = "loading" | "ready" | "error";
type ConflictDecision = { action: "keep_existing" | "replace" | "merge" } | { action: "keep_both"; scope_project_id: string };
type ProjectScope = { filter: string | null; override: string | null };
type MemoryStatus = "proposed" | "active" | "inactive" | "rejected" | "stale" | "expired" | "superseded" | "conflict_review_required";

type Memory = {
  id: string;
  type: string;
  text: string;
  source: string;
  confidence: number;
  status: MemoryStatus;
  project_id?: string;
  provenance?: Record<string, unknown>;
  source_reference?: string;
  conflict_key?: string;
  created_at: string;
  last_used_at?: string;
  why_used?: string;
  updated_at: string;
};

const filters = ["all", "rule", "preference", "project", "fact"] as const;
const statusFilters = ["active", "review", "inactive", "all"] as const;

// Each conflict has its own explicit destination. The server is still authoritative
// about whether that project already has an active rule with the same key.
function KeepBothControl({ projects, catalogState, retry, onKeep }: {
  projects: ProjectOption[];
  catalogState: CatalogState;
  retry: () => void;
  onKeep: (project: string) => Promise<void>;
}) {
  const [projectId, setProjectId] = useState("");
  const [pending, setPending] = useState(false);
  const available = catalogState === "ready" && projects.some(project => project.id === projectId);
  async function keep() {
    if (!available || pending) return;
    setPending(true);
    try { await onKeep(projectId); } finally { setPending(false); }
  }
  return <div className="flex w-full flex-wrap items-end gap-2">
    <label className="text-xs font-medium text-text-secondary">Destination for this memory
      <select className="field mt-1 w-full" disabled={catalogState !== "ready" || pending}
        value={available ? projectId : ""} onChange={event => setProjectId(event.target.value)}>
        <option value="">Choose a project</option>
        {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
      </select>
    </label>
    <button type="button" className="button-secondary text-xs" disabled={!available || pending} onClick={() => void keep()}>Keep both</button>
    {catalogState === "error" && <button type="button" className="button-quiet text-xs" onClick={retry}>Retry project choices</button>}
  </div>;
}

export function MemoryManager() {
  const [items, setItems] = useState<Memory[]>([]);
  const [text, setText] = useState("");
  const [source, setSource] = useState("user");
  const [type, setType] = useState("fact");
  const [projects, setProjects] = useState<ProjectOption[]>([{ id: "general", name: "General" }]);
  const [scope, setScope] = useState<ProjectScope>({ filter: null, override: null });
  const [catalogState, setCatalogState] = useState<CatalogState>("loading");
  const [catalogRevision, setCatalogRevision] = useState(0);
  const projectFilter = scope.filter;
  // Derive the default directly from the view, even before its catalog loads.
  // A manually selected destination is retained until the view scope changes.
  const memoryProject = scope.override ?? (projectFilter || "general");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<(typeof filters)[number]>("all");
  const [statusFilter, setStatusFilter] = useState<(typeof statusFilters)[number]>("active");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [mutationError, setMutationError] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftText, setDraftText] = useState("");
  const [editSaving, setEditSaving] = useState(false);

  async function load() {
    try {
      const data = await apiJson<{ items: Memory[] }>("/api/memory");
      setItems(data.items);
      setError(false);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }

  function changeProjectFilter(id: string) {
    setScope((current) => current.filter === id ? current : { filter: id, override: null });
  }

  useEffect(() => {
    const readProject = () => changeProjectFilter(new URLSearchParams(window.location.search).get("project") || "");
    readProject();
    void load();
    window.addEventListener("popstate", readProject);
    return () => window.removeEventListener("popstate", readProject);
  }, []);

  useEffect(() => {
    let pending: AbortController | undefined;
    function refreshProjects() {
      pending?.abort();
      const controller = new AbortController();
      pending = controller;
      setCatalogState("loading");
      void apiJson<{ items: ProjectOption[] }>("/api/projects", { signal: controller.signal, cache: "no-store" })
        .then(({ items }) => {
          if (controller.signal.aborted) return;
          setProjects(items);
          setCatalogState("ready");
        })
        .catch(() => { if (!controller.signal.aborted) setCatalogState("error"); });
    }
    refreshProjects();
    window.addEventListener(PROJECTS_CHANGED_EVENT, refreshProjects);
    return () => {
      pending?.abort();
      window.removeEventListener(PROJECTS_CHANGED_EVENT, refreshProjects);
    };
  }, [catalogRevision]);

  const projectNames = useMemo(() => new Map(projects.map((item) => [item.id, item.name])), [projects]);
  const destinationVerified = projectFilter !== null && catalogState === "ready" && projectNames.has(memoryProject);

  const visibleItems = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return items.filter((item) => {
      const typeMatches = filter === "all" || item.type.toLowerCase() === filter || (filter === "project" && Boolean(item.project_id));
      const statusMatches = statusFilter === "all"
        || (statusFilter === "active" && item.status === "active")
        || (statusFilter === "review" && ["proposed", "conflict_review_required"].includes(item.status))
        || (statusFilter === "inactive" && ["inactive", "rejected", "stale", "expired", "superseded"].includes(item.status));
      const projectMatches = !projectFilter || item.project_id === projectFilter;
      const projectName = item.project_id ? projectNames.get(item.project_id) ?? item.project_id : "Global";
      const textMatches = !normalized || `${item.text} ${item.source} ${projectName}`.toLowerCase().includes(normalized);
      return typeMatches && statusMatches && projectMatches && textMatches;
    });
  }, [filter, items, projectFilter, projectNames, query, statusFilter]);

  async function create(event: FormEvent) {
    event.preventDefault();
    if (!text.trim() || saving || !destinationVerified) return;
    const submittedScope = scope;
    setSaving(true);
    setMutationError("");
    try {
      await apiJson("/api/memory", {
        method: "POST",
        body: JSON.stringify({ type, text: text.trim(), source, confidence: 1, project_id: memoryProject, status: "proposed", provenance: { kind: "user_entry" } }),
      });
      setText("");
      setSaved(true);
      setStatusFilter("review");
      // Keep the saved record visible unless the user navigated to a different
      // scope while the request was in flight.
      if (submittedScope.filter) setScope((current) =>
        current === submittedScope ? { filter: memoryProject, override: null } : current,
      );
      window.setTimeout(() => setSaved(false), 1600);
      await load();
    } catch {
      setMutationError("This memory could not be saved. Check the local API and try again.");
    } finally {
      setSaving(false);
    }
  }

  async function update(item: Memory, values: Record<string, unknown>) {
    setMutationError("");
    try {
      await apiJson(`/api/memory/${item.id}`, {
        method: "PATCH",
        body: JSON.stringify(values),
      });
      await load();
      return true;
    } catch {
      setMutationError("The memory update could not be confirmed. Check the local API before retrying.");
      return false;
    }
  }

  async function saveEdit(item: Memory) {
    if (editSaving || editingId !== item.id || !draftText.trim()) return;
    setEditSaving(true);
    try {
      if (await update(item, { text: draftText.trim() })) setEditingId(null);
    } finally {
      setEditSaving(false);
    }
  }

  async function resolve(item: Memory, decision: ConflictDecision) {
    setMutationError("");
    try {
      await apiJson(`/api/memory/${item.id}/resolve`, {
        method: "POST",
        body: JSON.stringify(decision),
      });
      await load();
    } catch {
      setMutationError("That conflict could not be resolved safely. Review its scope and try again.");
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <label className="relative block w-full lg:max-w-md">
          <Search aria-hidden className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-text-tertiary" size={17} strokeWidth={1.7} />
          <input className="field w-full pl-10" type="search" aria-label="Search memory" placeholder="Search memory" value={query} onChange={(event) => setQuery(event.target.value)} />
        </label>
        <select className="field w-full lg:max-w-56" aria-label="Filter memory by project" value={projectFilter ?? ""} onChange={(event) => changeProjectFilter(event.target.value)}>
          <option value="">All projects</option>
          {projectFilter && !projectNames.has(projectFilter) && <option value={projectFilter}>{projectFilter}</option>}
          {projects.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
        <details className="group relative shrink-0">
          <summary className="button-primary cursor-pointer list-none"><Plus aria-hidden size={17} />Add memory</summary>
          <form onSubmit={create} className="panel-elevated mt-2 p-4 lg:absolute lg:right-0 lg:z-20 lg:w-[420px]">
            <div className="flex items-center justify-between gap-3">
              <h2 className="text-base font-medium">Add to long-term memory</h2>
              <ChevronDown aria-hidden className="transition-transform group-open:rotate-180" size={17} />
            </div>
            <div className="mt-4 grid gap-3 sm:grid-cols-2">
              <label className="text-xs font-medium text-text-secondary">Type
                <select className="field mt-1.5 w-full" value={type} onChange={(event) => setType(event.target.value)}>
                  <option value="fact">Fact</option><option value="rule">Rule</option><option value="preference">Preference</option><option value="project">Project</option>
                </select>
              </label>
              <label className="text-xs font-medium text-text-secondary">Source
                <input className="field mt-1.5 w-full" value={source} onChange={(event) => setSource(event.target.value)} />
              </label>
            </div>
            <label className="mt-3 block text-xs font-medium text-text-secondary">Project
              <select className="field mt-1.5 w-full" value={memoryProject} aria-describedby="memory-project-status" onChange={(event) => {
                const id = event.target.value;
                setScope((current) => ({ ...current, override: id }));
              }}>
                {!projectNames.has(memoryProject) && <option value={memoryProject} disabled>{catalogState === "ready" ? "Unavailable project" : "Unverified project"}: {memoryProject}</option>}
                {projects.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
            </label>
            <p id="memory-project-status" className="mt-1 text-xs text-text-secondary" aria-live="polite">
              {destinationVerified
                ? `New memory will be saved to ${projectNames.get(memoryProject)}.`
                : catalogState === "error"
                  ? "Project choices could not be verified. Retry the project list before saving."
                  : catalogState === "loading" || projectFilter === null
                    ? "Checking available projects…"
                    : "The selected project is unavailable. Choose a valid project before saving."}
            </p>
            {catalogState === "error" && <button type="button" className="button-quiet px-0 text-xs" onClick={() => setCatalogRevision((revision) => revision + 1)}>Retry project list</button>}
            <label className="mt-3 block text-xs font-medium text-text-secondary">Memory
              <textarea className="textarea-field mt-1.5 min-h-32 w-full resize-y" value={text} onChange={(event) => setText(event.target.value)} placeholder="A preference, rule, or verified fact…" />
            </label>
            <button className="button-primary mt-3 w-full" disabled={!text.trim() || saving || !destinationVerified}>{saved ? <><Check aria-hidden size={17} />Saved</> : saving ? "Saving…" : "Save memory"}</button>
            <p className="sr-only" role="status" aria-live="polite">{saved ? "Memory saved." : saving ? "Saving memory." : ""}</p>
          </form>
        </details>
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="scrollbar-subtle flex gap-2 overflow-x-auto pb-1" aria-label="Memory categories">
          {filters.map((item) => (
            <button key={item} type="button" className={`chip min-h-11 shrink-0 capitalize ${filter === item ? "bg-accent-soft text-accent-hover" : "hover:bg-surface"}`} onClick={() => setFilter(item)} aria-pressed={filter === item}>
              {item === "all" ? "All types" : `${item.charAt(0).toUpperCase()}${item.slice(1)}s`}
            </button>
          ))}
        </div>
        <div className="inline-flex self-start rounded-control bg-surface-subtle p-1" role="group" aria-label="Memory status">
          {statusFilters.map((item) => <button key={item} type="button" className={`min-h-11 rounded-small px-3 text-xs font-medium capitalize ${statusFilter === item ? "bg-surface-elevated text-text-primary shadow-soft" : "text-text-secondary"}`} aria-pressed={statusFilter === item} onClick={() => setStatusFilter(item)}>{item}</button>)}
        </div>
      </div>

      {mutationError && <p className="rounded-control bg-surface px-4 py-3 text-sm leading-6 text-danger" role="alert">{mutationError}</p>}

      {loading && <LoadingState label="Gathering your memories" />}
      {!loading && error && <ErrorState title="Memory is unavailable" detail="The memory service could not be reached. Refresh after the API is running." />}
      {!loading && !error && visibleItems.length === 0 && (
        <EmptyState title={items.length ? "No matching memories" : "Nothing saved yet"} description={items.length ? "Try another search or filter." : "Save a preference, rule, project note, or fact when you want it available later."} />
      )}
      {!loading && !error && visibleItems.length > 0 && (
        <section className="grid gap-3 md:grid-cols-2" aria-label="Saved memories">
          {visibleItems.map((item) => (
            <article key={item.id} className="panel min-w-0 flex flex-col p-4 sm:p-5 md:min-h-48">
              <div className="flex items-center justify-between gap-3">
                <div className="flex flex-wrap gap-2">
                  <span className="chip capitalize">{item.type}</span>
                  <span className={`chip ${item.status === "active" ? "bg-[var(--success-bg)] text-success" : item.status === "conflict_review_required" ? "bg-[var(--warning-bg)] text-warning" : ""}`}>{item.status.replaceAll("_", " ")}</span>
                </div>
                {item.status !== "active" && <Archive aria-label={item.status} size={16} className="text-text-tertiary" />}
              </div>
              {editingId === item.id ? (
                <div className="mt-4 space-y-2">
                  <textarea aria-label="Edit memory" className="textarea-field min-h-28 w-full" value={draftText}
                    disabled={editSaving} onChange={(event) => setDraftText(event.target.value)} />
                  <div className="flex gap-2">
                    <button className="button-secondary text-xs" disabled={editSaving || !draftText.trim()} onClick={() => void saveEdit(item)}>Save edit</button>
                    <button className="button-quiet text-xs" disabled={editSaving} onClick={() => setEditingId(null)}>Cancel</button>
                  </div>
                </div>
              ) : <p className="mt-4 flex-1 text-[15px] leading-7 sm:mt-5">{item.text}</p>}
              <div className="mt-5 flex items-center justify-between gap-4 border-t border-line pt-4">
                <p className="truncate text-xs text-text-tertiary">{item.project_id ? projectNames.get(item.project_id) ?? item.project_id : "Global"} · {item.source}</p>
                <div className="flex shrink-0 gap-1"><button className="button-quiet px-2 text-xs" aria-label="Edit memory" disabled={editSaving || editingId === item.id} onClick={() => { setEditingId(item.id); setDraftText(item.text); }}><Pencil aria-hidden size={14} /></button>{item.status === "active" ? <button className="button-quiet px-2 text-xs" disabled={editingId === item.id} onClick={() => void update(item, { status: "inactive" })}>Pause</button> : <button className="button-quiet px-2 text-xs" disabled={editingId === item.id} onClick={() => void update(item, { status: "active" })}>{item.status === "inactive" ? "Activate" : "Accept"}</button>}</div>
              </div>
              {["proposed", "conflict_review_required"].includes(item.status) && (
                <fieldset disabled={editingId === item.id} aria-label="Review memory" className="mt-3 flex flex-wrap gap-2 rounded-small bg-surface-subtle p-3">
                  <p className="w-full text-xs text-text-secondary">{editingId === item.id ? "Save or cancel your edit before reviewing this memory." : "Review before this memory can affect future context."}</p>
                  <button className="button-secondary text-xs" onClick={() => void update(item, { status: "active" })}>Accept</button>
                  <button className="button-quiet text-xs" onClick={() => void update(item, { status: "rejected" })}><XCircle aria-hidden size={14} />Reject</button>
                  {item.status === "conflict_review_required" && <>
                    <button className="button-quiet text-xs" onClick={() => void resolve(item, { action: "replace" })}>Replace existing</button>
                    <button className="button-quiet text-xs" onClick={() => void resolve(item, { action: "merge" })}>Use edited merge</button>
                    <button className="button-quiet text-xs" onClick={() => void resolve(item, { action: "keep_existing" })}>Keep existing</button>
                    <KeepBothControl projects={projects} catalogState={catalogState}
                      retry={() => setCatalogRevision(revision => revision + 1)}
                      onKeep={id => resolve(item, { action: "keep_both", scope_project_id: id })} />
                  </>}
                </fieldset>
              )}
              <details className="mt-2">
                <summary className="flex min-h-11 cursor-pointer items-center text-xs text-text-tertiary">Details</summary>
                <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-small bg-surface-subtle p-3 font-mono text-[11px] text-text-secondary">
                  <dt>ID</dt><dd className="truncate">{item.id}</dd>
                  <dt>Confidence</dt><dd>{item.confidence}</dd>
                  <dt>Scope</dt><dd>{item.project_id || "global"}</dd>
                  <dt>Source</dt><dd>{item.source_reference || item.source}</dd>
                  <dt>Provenance</dt><dd className="truncate">{JSON.stringify(item.provenance || {})}</dd>
                  <dt>Created</dt><dd>{new Date(item.created_at).toLocaleString()}</dd>
                  <dt>Last used</dt><dd>{item.last_used_at ? new Date(item.last_used_at).toLocaleString() : "Never"}</dd>
                  <dt>Why used</dt><dd>{item.why_used || "Not used yet"}</dd>
                  <dt>Updated</dt><dd>{new Date(item.updated_at).toLocaleString()}</dd>
                </dl>
              </details>
            </article>
          ))}
        </section>
      )}
    </div>
  );
}

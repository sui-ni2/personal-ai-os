"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ComponentType } from "react";
import { ArrowRight, CircleDot, Code2, Dices, FolderKanban, Microscope, Sparkles } from "lucide-react";
import { apiJson, PROJECTS_CHANGED_EVENT } from "@/lib/api";
import { ProjectHandoffPanel } from "@/components/project-handoff-panel";
import { ProjectRecoveryPanel } from "@/components/project-recovery-panel";
import { ProjectControlCenter } from "@/components/project-control-center";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui-states";

type Project = { id: string; name: string; description: string; icon: string; status: string };
type RepositoryEvent = { id: string; summary: string; project_id?: string; created_at: string };

const iconMap: Record<string, ComponentType<{ size?: number; strokeWidth?: number; className?: string; "aria-hidden"?: boolean }>> = {
  sparkles: Sparkles,
  ball: CircleDot,
  code: Code2,
  research: Microscope,
  digits: Dices,
};

const planned = [
  { id: "codex", name: "Codex", description: "A focused space for software work.", icon: Code2 },
  { id: "research", name: "Research", description: "A focused space for source-based exploration.", icon: Microscope },
];

function timeAgo(value: string) {
  const elapsed = Date.now() - new Date(value).getTime();
  const minutes = Math.max(1, Math.round(elapsed / 60_000));
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return new Date(value).toLocaleDateString([], { month: "short", day: "numeric" });
}

export function ProjectsGrid() {
  const [items, setItems] = useState<Project[]>([]);
  const [lastActivity, setLastActivity] = useState<Record<string, RepositoryEvent>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const draftRevision = useRef(0);
  const [creating, setCreating] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const [newProjectDescription, setNewProjectDescription] = useState("");
  const [createError, setCreateError] = useState<string | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [recoveryRevision, setRecoveryRevision] = useState<Record<string, number>>({});

  useEffect(() => {
    if (!items.length) return;
    function selectFromHash() {
      const hash = window.location.hash.slice(1);
      const project = items.find((item) => encodeURIComponent(item.id) === hash);
      if (project) setSelectedProjectId(project.id);
    }
    selectFromHash();
    window.addEventListener("hashchange", selectFromHash);
    return () => window.removeEventListener("hashchange", selectFromHash);
  }, [items]);

  useEffect(() => {
    void apiJson<{ items: Project[] }>("/api/projects")
      .then((data) => setItems(data.items))
      .catch(() => setError(true))
      .finally(() => setLoading(false));
    void apiJson<{ items: RepositoryEvent[] }>("/api/repository/timeline")
      .then((data) => {
        const latest: Record<string, RepositoryEvent> = {};
        for (const event of data.items) {
          const projectId = event.project_id || "general";
          if (!latest[projectId]) latest[projectId] = event;
        }
        setLastActivity(latest);
      })
      .catch(() => { /* Projects remain usable when activity is unavailable. */ });
  }, []);

  if (loading) return <LoadingState label="Opening your projects" />;
  if (error) return <ErrorState title="Projects are unavailable" detail="The project registry could not be reached. Refresh after the API is running." />;
  if (!items.length) return <EmptyState title="No projects registered" description="Projects will appear here when they are registered through the project contract." />;

  async function createProject() {
    if (!newProjectName.trim() || !newProjectDescription.trim() || creating) return;
    const submittedRevision = draftRevision.current;
    setCreating(true);
    setCreateError(null);
    try {
      const created = await apiJson<Project>("/api/projects", {
        method: "POST",
        body: JSON.stringify({ name: newProjectName.trim(), description: newProjectDescription.trim() }),
      });
      setItems((current) => [...current, created]);
      window.dispatchEvent(new CustomEvent(PROJECTS_CHANGED_EVENT, { detail: created }));
      if (draftRevision.current === submittedRevision) {
        setNewProjectName("");
        setNewProjectDescription("");
      }
    } catch {
      setCreateError("The project could not be created. Confirm the local API is running and try again.");
    } finally {
      setCreating(false);
    }
  }

  return (
    <div className="space-y-9 sm:space-y-12">
      <section aria-labelledby="active-projects">
        <div className="mb-4 flex items-end justify-between gap-4">
          <div>
            <p className="eyebrow">Available</p>
            <h2 id="active-projects" className="section-title mt-1">Your projects</h2>
          </div>
          <span className="text-sm text-text-tertiary">{items.length} active</span>
        </div>
        <form className="mb-4 grid gap-2 rounded-card border border-line bg-surface/45 p-3 sm:grid-cols-[minmax(0,0.7fr)_minmax(0,1fr)_auto]" onChange={() => { draftRevision.current++; }} onSubmit={(event) => { event.preventDefault(); void createProject(); }}>
          <label><span className="sr-only">New project name</span><input className="field w-full" value={newProjectName} onChange={(event) => setNewProjectName(event.target.value)} placeholder="Project name" maxLength={120} required /></label>
          <label><span className="sr-only">New project description</span><input className="field w-full" value={newProjectDescription} onChange={(event) => setNewProjectDescription(event.target.value)} placeholder="What are you working on?" maxLength={500} required /></label>
          <button className="button-secondary" disabled={creating}>{creating ? "Creating…" : "Create project"}</button>
          {createError ? <p className="sm:col-span-3 text-xs leading-5 text-danger">{createError}</p> : null}
        </form>
        <div className="grid items-start gap-4 sm:grid-cols-2">
          {items.map((item) => {
            const Icon = iconMap[item.icon] || FolderKanban;
            const activity = lastActivity[item.id];
            return (
              <article id={item.id} key={item.id} className="panel flex min-h-[220px] scroll-mt-24 flex-col p-5 sm:min-h-[250px] sm:p-7">
                <div className="flex items-start justify-between gap-4">
                  <span className="grid size-11 place-items-center rounded-control bg-accent-soft text-accent"><Icon aria-hidden size={19} strokeWidth={1.7} /></span>
                  <span className="chip capitalize"><span className="status-dot bg-success" />{item.status}</span>
                </div>
                <h3 className="mt-6 text-xl font-medium tracking-[-0.02em] sm:mt-8">{item.name}</h3>
                <p className="mt-2 flex-1 text-sm leading-6 text-text-secondary">{item.description}</p>
                <div className="mt-6 flex items-center justify-between gap-4 border-t border-line pt-4 sm:mt-7">
                  <span className="min-w-0 text-xs text-text-tertiary"><span className="block">Last activity</span><span className="mt-0.5 block truncate text-text-secondary" title={activity?.summary}>{activity ? timeAgo(activity.created_at) : "No activity yet"}</span></span>
                  <div className="flex items-center gap-1"><button className="button-quiet px-2 text-accent-hover" onClick={() => setSelectedProjectId(item.id)}>Control</button><Link href={item.id === "p5" ? "/projects/p5" : `/chat?project=${encodeURIComponent(item.id)}`} className="button-quiet px-2 text-accent-hover">Open <ArrowRight aria-hidden size={15} /></Link></div>
                </div>
                <ProjectHandoffPanel projectId={item.id} projectName={item.name} />
                <div className="project-recovery">
                  <ProjectRecoveryPanel key={recoveryRevision[item.id] ?? 0} projectId={item.id} projectName={item.name} />
                </div>
              </article>
            );
          })}
        </div>
        {selectedProjectId && (
          <ProjectControlCenter
            key={selectedProjectId}
            projectId={selectedProjectId}
            onCheckpointSaved={(projectId) => setRecoveryRevision((current) => ({ ...current, [projectId]: (current[projectId] ?? 0) + 1 }))}
          />
        )}
      </section>

      <section aria-labelledby="planned-projects">
        <p className="eyebrow">Later</p>
        <h2 id="planned-projects" className="section-title mt-1">Planned spaces</h2>
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          {planned.map((item) => {
            const Icon = item.icon;
            return (
              <article key={item.id} className="rounded-card border border-dashed border-line-strong bg-surface/40 p-4 text-text-tertiary sm:p-5">
                <div className="flex items-center gap-3">
                  <Icon aria-hidden size={18} strokeWidth={1.7} />
                  <h3 className="font-medium text-text-secondary">{item.name}</h3>
                  <span className="chip ml-auto">Planned</span>
                </div>
                <p className="mt-3 text-sm leading-6">{item.description}</p>
              </article>
            );
          })}
        </div>
      </section>
    </div>
  );
}

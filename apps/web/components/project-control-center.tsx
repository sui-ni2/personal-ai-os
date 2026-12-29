"use client";

import Link from "next/link";
import { FormEvent, useEffect, useRef, useState } from "react";
import { AlertTriangle, ChevronDown, CircleDot, FileText, ListChecks, Plus, RefreshCw } from "lucide-react";
import { apiJson } from "@/lib/api";
import { ErrorState, LoadingState } from "@/components/ui-states";
import { ProjectReconciliationPreview } from "@/components/project-reconciliation-preview";

type Project = { id: string; name: string; description: string };
type StateRecord = { namespace: string; key: string; value: Record<string, unknown>; version: number; status: string; updated_at: string };
type ControlCenter = {
  project: { metadata: Project };
  state: Record<string, StateRecord[]>;
  files: { id: string; title: string; locator: string }[];
  outcomes_artifacts?: { id: string; kind: string; title: string; locator: string; created_at: string }[];
  activity: { id: string; summary: string; created_at: string }[];
  reviewed_memory: { id: string; type: string; source: string }[];
  recovery: { status: string; message: string };
  recent_execution?: { status: string; retry_status: string; side_effect_status: string; updated_at: string };
  continuity: { conversation_count: number; state_record_count: number; provider_session_copied: boolean };
};

const labels: Record<string, string> = {
  goals: "Goal", current_state: "Current state", tasks: "Tasks", decisions: "Decisions", outcomes: "Outcomes",
  blockers: "Blockers", next_actions: "Next action", changed_files: "Changed files",
};
const compactRecordCount = 4;
const editableNamespaces = new Set(["task", "decision", "outcome"]);

function summary(record: StateRecord) {
  return String(record.value.summary || record.value.title || record.value.text || record.key);
}

export function ProjectControlCenter({ projectId, onCheckpointSaved }: { projectId: string; onCheckpointSaved?: (id: string) => void }) {
  const [data, setData] = useState<ControlCenter>();
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [kind, setKind] = useState("task");
  const [text, setText] = useState("");
  const [pending, setPending] = useState<"save" | "lock" | "checkpoint">();
  const [editing, setEditing] = useState<StateRecord>();
  const [highlight, setHighlight] = useState<{ key: string }>();
  const [notice, setNotice] = useState("");
  const [actionError, setActionError] = useState("");
  const [expandedSections, setExpandedSections] = useState<Record<string, boolean>>({});
  const [reviewRevision, setReviewRevision] = useState(0);
  const draftRevision = useRef(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const requestRef = useRef<AbortController | null>(null);
  const projectPath = `/api/projects/${encodeURIComponent(projectId)}`;
  const busy = Boolean(pending) || refreshing;

  async function load(silent = true, reveal?: Pick<StateRecord, "namespace" | "key">) {
    requestRef.current?.abort();
    const request = new AbortController();
    requestRef.current = request;
    if (silent) setRefreshing(true);
    else setLoading(true);
    setError(false);
    try {
      const result = await apiJson<ControlCenter>(`${projectPath}/control-center`, { signal: request.signal, cache: "no-store" });
      if (!request.signal.aborted) {
        setData(result);
        if (reveal) {
          const section = Object.keys(labels).find((name) =>
            result.state[name]?.findIndex((row) => row.namespace === reveal.namespace && row.key === reveal.key) >= compactRecordCount,
          );
          if (section) setExpandedSections((current) => ({ ...current, [section]: true }));
        }
      }
    } catch {
      if (!request.signal.aborted) setError(true);
    } finally {
      if (!request.signal.aborted) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  }

  useEffect(() => {
    void load(false);
    return () => requestRef.current?.abort();
  }, [projectId]);

  useEffect(() => {
    if (!highlight) return;
    const timeout = window.setTimeout(() => setHighlight(undefined), 2200);
    return () => window.clearTimeout(timeout);
  }, [highlight]);

  async function runAction(action: NonNullable<typeof pending>, work: () => Promise<void | Pick<StateRecord, "namespace" | "key">>, failure: string) {
    if (busy) return;
    setPending(action);
    setNotice("");
    setActionError("");
    try {
      const reveal = await work();
      if (action !== "checkpoint") setReviewRevision((revision) => revision + 1);
      await load(true, reveal || undefined);
    } catch {
      setActionError(failure);
    } finally {
      setPending(undefined);
    }
  }

  async function saveRecord(event: FormEvent) {
    event.preventDefault();
    const value = text.trim();
    if (!value || busy) return;
    const replacesLocked = editing?.status === "locked";
    if (replacesLocked && !window.confirm("Replace this locked record with the edited version and lock it again? The original remains in history.")) return;
    const submittedRevision = draftRevision.current;
    await runAction("save", async () => {
      const namespace = editing?.namespace ?? kind;
      const key = editing?.key ?? `${namespace}-${Date.now()}`;
      const saved = await apiJson<StateRecord>(`${projectPath}/state/records`, {
        method: "PUT",
        body: JSON.stringify({
          namespace, key,
          value: { ...(editing?.value ?? {}), summary: value },
          source: "user-control-center",
          expected_version: editing?.version ?? 0,
          ...(replacesLocked ? { lock: true, supersede_locked: true } : {}),
        }),
      });
      const draftChanged = submittedRevision !== draftRevision.current;
      if (!draftChanged) {
        setText("");
        setEditing(undefined);
      } else if (editing) {
        // Keep editing the same record against the version this request actually saved.
        setEditing(saved);
      }
      setHighlight({ key: `${namespace}/${key}` });
      setNotice(draftChanged ? "Project update saved. Your newer draft has not been saved." : "Project update saved.");
      return { namespace, key };
    }, "Could not save the update. Refresh and check whether the record changed before retrying.");
  }

  async function verifyAndLock(record: StateRecord) {
    await runAction("lock", async () => {
      await apiJson(`${projectPath}/state/records`, {
        method: "PUT",
        body: JSON.stringify({
          namespace: record.namespace, key: record.key, value: record.value,
          source: "user-verified-control-center", expected_version: record.version, lock: true,
        }),
      });
      setHighlight({ key: `${record.namespace}/${record.key}` });
      setNotice("Project record locked. Review the evidence snapshot for its verification status.");
      inputRef.current?.focus({ preventScroll: true });
    }, "Could not lock the record. Refresh and check its latest version before retrying.");
  }

  async function saveCheckpoint() {
    await runAction("checkpoint", async () => {
      const session = await apiJson<{ session_id: string; recovery_version: number }>(`${projectPath}/recovery/sessions`, { method: "POST" });
      await apiJson(`${projectPath}/recovery/sessions/${encodeURIComponent(session.session_id)}/checkpoint`, {
        method: "POST", body: JSON.stringify({ expected_version: session.recovery_version }),
      });
      setNotice("Checkpoint saved. Open Restart recovery on the project card to preview it.");
      onCheckpointSaved?.(projectId);
    }, "Could not confirm that the checkpoint was saved. Check the project's recovery status before retrying.");
  }

  function beginEdit(record: StateRecord) {
    setEditing(record);
    setKind(record.namespace);
    setText(summary(record));
    inputRef.current?.focus({ preventScroll: true });
    inputRef.current?.scrollIntoView({ block: "center", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }

  function cancelEdit() {
    setEditing(undefined);
    setText("");
    inputRef.current?.focus({ preventScroll: true });
  }

  if (loading) return <LoadingState label="Loading project control center" />;
  if (!data) return <ErrorState title="Project control center is unavailable" detail="Refresh after the local API is running." />;
  const outcomes = data.outcomes_artifacts ?? [];

  const primaryGoal = data.state.goals?.[0];
  const primaryNext = data.state.next_actions?.[0];
  const blockers = data.state.blockers || [];

  return (
    <section className="panel scroll-mt-24 p-5 sm:p-7" aria-labelledby={`project-control-${projectId}`}>
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
        <div>
          <p className="eyebrow">Project control center</p>
          <h2 id={`project-control-${projectId}`} className="section-title mt-1">{data.project.metadata.name}</h2>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-text-secondary">{data.project.metadata.description}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" className="button-primary" disabled={busy} onClick={() => void saveCheckpoint()}>{pending === "checkpoint" ? "Saving checkpoint…" : "Save checkpoint"}</button>
          <button type="button" className="button-quiet" disabled={busy} onClick={() => void load()}><RefreshCw aria-hidden size={15} />{refreshing ? "Refreshing…" : "Refresh"}</button>
        </div>
      </div>
      {notice && <p role="status" className="mt-3 text-sm text-text-secondary">{notice}</p>}
      {actionError && <p role="alert" className="mt-3 text-sm text-danger">{actionError}</p>}
      {error && <p role="status" className="mt-3 text-sm text-warning">Refresh failed. The last loaded view is still shown.</p>}

      <div className="mt-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <article className="rounded-control border border-line bg-surface/45 p-4"><p className="text-xs text-text-tertiary">Goal</p><p className="mt-1 text-sm font-medium">{primaryGoal ? summary(primaryGoal) : "Set a goal"}</p></article>
        <article className="rounded-control border border-line bg-surface/45 p-4"><p className="text-xs text-text-tertiary">Next action</p><p className="mt-1 text-sm font-medium">{primaryNext ? summary(primaryNext) : "Choose the next action"}</p></article>
        <article className="rounded-control border border-line bg-surface/45 p-4"><p className="text-xs text-text-tertiary">Blockers</p><p className="mt-1 text-sm font-medium">{blockers.length ? `${blockers.length} needs attention` : "None recorded"}</p></article>
        <article className="rounded-control border border-line bg-surface/45 p-4"><p className="text-xs text-text-tertiary">Last execution</p><p className="mt-1 text-sm font-medium">{data.recent_execution ? data.recent_execution.status.replaceAll("_", " ") : "No execution yet"}</p></article>
      </div>

      <ProjectReconciliationPreview projectId={projectId} revision={reviewRevision} />

      <form className="mt-5 grid gap-2 rounded-control border border-line bg-surface/35 p-3 sm:grid-cols-[10rem_1fr_auto]" onSubmit={saveRecord}>
        <label><span className="sr-only">Record type</span><select className="field w-full" value={kind} onChange={(event) => { draftRevision.current += 1; setKind(event.target.value); }} disabled={Boolean(editing)}>{["goal", "current_state", "task", "decision", "outcome", "blocker", "next_action"].map((item) => <option key={item} value={item}>{item.replaceAll("_", " ")}</option>)}</select></label>
        <label><span className="sr-only">Project update</span><input ref={inputRef} className="field w-full" value={text} onChange={(event) => { draftRevision.current += 1; setText(event.target.value); }} placeholder={editing ? "Edit the selected project update" : "Add an authoritative project update"} maxLength={500} required /></label>
        <div className="flex gap-2">
          <button className="button-secondary" disabled={busy}><Plus aria-hidden size={15} />{pending === "save" ? "Saving…" : editing ? "Save" : "Add"}</button>
          {editing ? <button type="button" className="button-quiet" disabled={busy} onClick={cancelEdit}>Cancel</button> : null}
        </div>
      </form>

      <p className="mt-4 text-xs leading-5 text-text-tertiary">
        These are recorded project updates, not proof of completed tasks, external actions, or verified outcomes.
      </p>
      <div className="mt-5 grid gap-3 lg:grid-cols-2">
        {Object.keys(labels).map((section) => {
          const records = data.state[section] || [];
          const expanded = Boolean(expandedSections[section]);
          const listId = `records-${projectId}-${section}`;
          if (!records.length && !["tasks", "blockers", "next_actions"].includes(section)) return null;
          return (
            <article key={section} className="min-w-0 rounded-control border border-line bg-surface p-4">
              <div className="flex items-center gap-2">
                <ListChecks aria-hidden size={16} className="text-accent" />
                <h3 className="text-sm font-medium">{labels[section]}</h3>
                <span className="ml-auto text-xs text-text-tertiary">{records.length}</span>
              </div>
              {records.length ? (
                <ul id={listId} className="mt-3 space-y-2 text-sm text-text-secondary">
                  {(expanded ? records : records.slice(0, compactRecordCount)).map((record) => {
                    const key = `${record.namespace}/${record.key}`;
                    const locked = record.status === "locked";
                    return (
                      <li key={key} className={`rounded-control border p-2 ${highlight?.key === key ? "border-accent bg-accent-soft" : "border-transparent"}`}>
                        <div className="flex items-start gap-2">
                          <CircleDot aria-hidden size={15} className="mt-0.5 shrink-0 text-text-tertiary" />
                          <span className="min-w-0 flex-1 break-words">
                            <span className="block">{summary(record)}</span>
                            <span className="block text-xs text-text-tertiary">{locked ? "Locked" : "Recorded"}</span>
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap gap-1">
                          {editableNamespaces.has(record.namespace) && <button type="button" className="button-quiet px-2 text-xs" disabled={busy} aria-label={`Edit ${record.namespace} ${summary(record)}`} onClick={() => beginEdit(record)}>Edit</button>}
                          {!locked && record.status === "active" && <button type="button" className="button-quiet px-2 text-xs" disabled={busy || Boolean(editing)} aria-label={`Verify & lock: ${summary(record)}`} onClick={() => void verifyAndLock(record)}>Verify &amp; lock</button>}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ) : <p className="mt-3 text-sm text-text-tertiary">Nothing recorded.</p>}
              {records.length > compactRecordCount && (
                <button type="button" className="button-quiet mt-2" aria-controls={listId} aria-expanded={expanded}
                  onClick={() => setExpandedSections((current) => ({ ...current, [section]: !current[section] }))}>
                  {expanded ? "Show fewer" : `Show all ${records.length}`} {section.replaceAll("_", " ")}
                </button>
              )}
            </article>
          );
        })}
        <article className="rounded-control border border-line bg-surface/25 p-4"><div className="flex items-center gap-2"><FileText aria-hidden size={16} className="text-accent" /><h3 className="text-sm font-medium">Files and reviewed memory</h3></div><p className="mt-3 text-sm text-text-secondary">{data.files.length} file references · {data.reviewed_memory.length} reviewed memories</p><p className="mt-2 text-xs leading-5 text-text-tertiary">Provider session state is never copied into project continuity.</p></article>
        <article className="rounded-control border border-line bg-surface/25 p-4"><div className="flex items-center gap-2"><AlertTriangle aria-hidden size={16} className={data.recovery.status === "clean" ? "text-success" : "text-warning"} /><h3 className="text-sm font-medium">Recovery</h3></div><p className="mt-3 text-sm text-text-secondary">{data.recovery.message}</p></article>
      </div>

      <section className="mt-5 rounded-control border border-line bg-surface p-4" aria-label="Saved project outcomes">
        <h3 className="text-sm font-medium">Saved outcomes</h3>
        {outcomes.length ? (
          <ul className="mt-2 divide-y divide-line">
            {outcomes.map((item) => <li key={item.id} className="py-2"><p className="break-words text-sm font-medium">{item.title}</p><p className="text-xs text-text-secondary">{item.kind} · <time dateTime={item.created_at}>{new Date(item.created_at).toLocaleDateString()}</time></p></li>)}
          </ul>
        ) : <p className="mt-2 text-sm text-text-secondary">No saved outcomes for this project yet.</p>}
        <div className="mt-2 flex flex-wrap gap-1">
          <Link href={`/chat?project=${encodeURIComponent(projectId)}`} className="button-quiet px-2">Open project chat</Link>
          <Link href={`/repository?project=${encodeURIComponent(projectId)}`} className="button-quiet px-2">Open project outcomes</Link>
        </div>
      </section>

      <details className="mt-5 rounded-control border border-line bg-surface/20 p-4"><summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-sm font-medium"><ChevronDown aria-hidden size={16} />Advanced continuity details</summary><div className="mt-3 grid gap-2 text-xs text-text-secondary sm:grid-cols-3"><p>{data.continuity.conversation_count} conversations</p><p>{data.continuity.state_record_count} state records</p><p>{data.activity.length} recent activity receipts</p></div></details>
    </section>
  );
}

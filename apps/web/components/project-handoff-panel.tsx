"use client";

import { useState } from "react";
import { Check, ClipboardCopy, RefreshCw, ShieldCheck, X } from "lucide-react";
import { apiJson } from "@/lib/api";
import {
  EvidenceTag, VerificationBadge, VerificationCounts, verificationFor,
  type ReconciliationPreview,
} from "@/components/project-reconciliation-preview";

type HandoffMode = "compact" | "full";
type HandoffSnapshot = {
  project_id: string;
  mode: HandoffMode;
  counts: { states: number; experiences: number; workflows: number };
  truncated: boolean;
  resume?: {
    recorded_workflows: { active: number; completed: number; other: number };
    next_steps: { workflow_id: string; run_key: string; next_step: string; version: number }[];
    coverage: "complete" | "partial";
  };
  states: { namespace: string; key: string; value: Record<string, unknown>; version: number; status: string; updated_at: string }[];
  experiences: unknown[];
  workflows: unknown[];
};

type Props = {
  projectId: string;
  projectName: string;
};

export function ProjectHandoffPanel({ projectId, projectName }: Props) {
  const [snapshot, setSnapshot] = useState<HandoffSnapshot | null>(null);
  const [evidence, setEvidence] = useState<ReconciliationPreview | null>(null);
  const [loadingMode, setLoadingMode] = useState<HandoffMode | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  async function load(mode: HandoffMode) {
    setLoadingMode(mode);
    setError(null);
    setCopied(false);
    try {
      const base = `/api/projects/${encodeURIComponent(projectId)}`;
      const [handoff, review] = await Promise.allSettled([
        apiJson<HandoffSnapshot>(`${base}/handoff?mode=${mode}`, { cache: "no-store" }),
        apiJson<ReconciliationPreview>(`${base}/control-center/reconciliation-preview?limit=100`, { cache: "no-store" }),
      ]);
      if (handoff.status === "rejected") throw handoff.reason;
      setSnapshot(handoff.value);
      setEvidence(review.status === "fulfilled" ? review.value : null);
    } catch {
      setError("Continuity snapshot could not be loaded. Confirm the API is running, then try again.");
    } finally {
      setLoadingMode(null);
    }
  }

  async function copySnapshot() {
    if (!snapshot) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(snapshot, null, 2));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setError("The snapshot is visible below, but this browser did not allow clipboard access.");
    }
  }

  if (!snapshot) {
    return (
      <div className="mt-4 border-t border-line pt-4">
        <button
          type="button"
          className="button-quiet px-2 text-accent-hover"
          disabled={loadingMode !== null}
          onClick={() => void load("compact")}
        >
          <ShieldCheck aria-hidden size={15} />
          {loadingMode === "compact" ? "Loading continuity…" : "Continuity"}
        </button>
        {error ? <p className="mt-2 text-xs leading-5 text-danger">{error}</p> : null}
      </div>
    );
  }

  const recentStates = [...snapshot.states].sort((left, right) => right.updated_at.localeCompare(left.updated_at)).slice(0, 4);

  return (
    <section className="mt-4 min-w-0 rounded-card border border-line bg-surface/70 p-4" aria-label={`${projectName} continuity handoff`}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="eyebrow">Continuity snapshot</p>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <h4 className="font-medium text-text-primary">{projectName}</h4>
            <span className="chip capitalize">{snapshot.mode}</span>
            {snapshot.truncated ? <span className="chip">Bounded</span> : null}
          </div>
        </div>
        <button
          type="button"
          className="icon-button"
          aria-label="Close continuity preview"
          disabled={loadingMode !== null}
          onClick={() => {
            setSnapshot(null);
            setEvidence(null);
            setError(null);
            setCopied(false);
          }}
        >
          <X aria-hidden size={15} />
        </button>
      </div>

      <div className="mt-3 rounded-control border border-line bg-surface-subtle p-3">
        <h5 className="text-sm font-medium text-text-primary">Project handoff summary</h5>
        <p className="mt-1 break-all text-xs text-text-secondary">{snapshot.project_id} · {snapshot.truncated ? "Bounded" : "Complete"}</p>
        <p className="mt-2 text-xs text-text-secondary">{snapshot.counts.experiences} experience notes · {snapshot.counts.workflows} recorded workflows</p>
        {recentStates.length > 0 && (
          <ul className="mt-2 space-y-2" aria-label="Recently updated records in this snapshot">
            {recentStates.map((state) => {
              const match = evidence?.state_records.find((record) => record.namespace === state.namespace && record.key === state.key && record.version === state.version);
              const summary = [state.value.summary, state.value.title, state.value.text].find((value) => typeof value === "string" && value.trim());
              return (
                <li key={`${state.namespace}/${state.key}`} className="rounded-control bg-surface p-2">
                  <p className="break-all text-xs text-text-secondary">{state.namespace} · {state.key}</p>
                  {typeof summary === "string" && <p className="mt-1 break-words text-sm text-text-primary">{summary}</p>}
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    {match ? <><EvidenceTag label={match.evidence_label} /><VerificationBadge status={verificationFor(match)} /></> : <><span className="text-xs text-text-secondary">{state.status === "locked" ? "Locked" : "Recorded"}</span><VerificationBadge status={state.status === "superseded" ? "STALE" : state.status === "active" ? "REPORTED" : "UNKNOWN"} /></>}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        <div className="mt-3">
          {evidence ? <><p className="mb-2 text-xs text-text-secondary">Evidence review counts ({evidence.truncated ? "bounded" : "current"} metadata snapshot)</p><VerificationCounts preview={evidence} /></> : <p className="text-xs text-text-secondary">Evidence review counts are unavailable.</p>}
        </div>
      </div>

      <p className="mt-3 text-xs leading-5 text-text-secondary">
        {snapshot.counts.states} state · {snapshot.counts.experiences} experience · {snapshot.counts.workflows} workflow
        {snapshot.counts.workflows === 1 ? "" : "s"}. This preview is read-only and comes from persisted project continuity state.
      </p>
      {snapshot.resume ? (
        <div className="mt-2 space-y-1 text-xs leading-5 text-text-secondary">
          <p>Recorded workflow positions: {snapshot.resume.recorded_workflows.active} active, {snapshot.resume.recorded_workflows.completed} completed.</p>
          {snapshot.resume.next_steps.map((step) => (
            <p key={`${step.workflow_id}/${step.run_key}`}>
              Next recorded step in {step.workflow_id}: {step.next_step} (v{step.version}).
            </p>
          ))}
          <p className="text-text-tertiary">A recorded workflow position is not independent proof that external work was performed.</p>
        </div>
      ) : null}
      {snapshot.truncated ? (
        <p className="mt-2 text-xs leading-5 text-warning">
          This snapshot does not include every record. Total counts above still reflect the stored project state.
          {snapshot.counts.states > snapshot.states.length && (
            <> State records are selected by namespace and key, so newer state records can be outside this snapshot.</>
          )}
        </p>
      ) : null}
      {snapshot.mode === "compact" ? (
        <p className="mt-2 text-xs leading-5 text-text-tertiary">
          Compact omits source metadata and workflow definitions. Full details remain bounded and require an explicit choice.
        </p>
      ) : (
        <p className="mt-2 text-xs leading-5 text-text-tertiary">
          Full includes richer current-record metadata, but still excludes state history, transition receipts, provider sessions, and credentials.
        </p>
      )}

      <details className="mt-3">
        <summary className="flex min-h-11 cursor-pointer items-center rounded-control px-2 text-sm font-medium text-text-primary">Raw handoff JSON</summary>
        <pre tabIndex={0} aria-label="Handoff JSON" className="max-h-64 overflow-auto rounded-control border border-line bg-surface-subtle p-3 text-[11px] leading-5 text-text-secondary">
          {JSON.stringify(snapshot, null, 2)}
        </pre>
      </details>

      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          className="button-quiet px-3"
          disabled={loadingMode !== null}
          onClick={() => void load("compact")}
        >
          <RefreshCw aria-hidden size={14} />
          {loadingMode === "compact" ? "Refreshing…" : "Refresh compact"}
        </button>
        {snapshot.mode === "compact" ? (
          <button
            type="button"
            className="button-quiet px-3"
            disabled={loadingMode !== null}
            onClick={() => void load("full")}
          >
            <ShieldCheck aria-hidden size={14} />
            {loadingMode === "full" ? "Loading full…" : "Load full details"}
          </button>
        ) : null}
        <button type="button" className="button-quiet px-3" onClick={() => void copySnapshot()}>
          {copied ? <Check aria-hidden size={14} /> : <ClipboardCopy aria-hidden size={14} />}
          {copied ? "Copied" : "Copy snapshot"}
        </button>
      </div>
      {error ? <p className="mt-2 text-xs leading-5 text-danger">{error}</p> : null}
    </section>
  );
}

"use client";

import { FormEvent, useEffect, useState } from "react";
import { AlertTriangle, Check, DatabaseBackup, Download, HeartPulse, ShieldCheck, Trash2, WalletCards } from "lucide-react";
import { apiJson, PROJECTS_CHANGED_EVENT } from "@/lib/api";
import { useExperienceMode } from "@/lib/experience-mode";

type ProjectOption = { id: string; name: string };
type Provider = { id: string; configured: boolean; models: string[] };
type Usage = { items: { provider: string; model: string; requests: number; input_tokens: number; output_tokens: number; token_precision: string; cost_precision: string; latency_ms: number }[] };
type BudgetPolicy = {
  scope_type: "tenant" | "project";
  period: string;
  period_ends_at?: string;
  limit_tokens: number;
  used_tokens: number;
  reserved_tokens: number;
  warn: boolean;
  blocked: boolean;
};
type Budget = { policies: BudgetPolicy[] };
type Reading<T> = T | "loading" | "unavailable";
type Routing = { policy: "STRICT_PROVIDER" | "FALLBACK_ALLOWED" | "ASK_BEFORE_FALLBACK"; fallback_provider?: string; fallback_model?: string };
type DoctorReport = {
  report: string;
  safe_to_share: boolean;
  database: { status: string; migration_version: number | null };
  data_directory: { exists: boolean; writable: boolean };
  providers: { configured: Record<string, boolean>; values_exposed: boolean };
  projects?: { registered_count: number; names_exposed: boolean };
  recovery?: { metadata_file_count: number; details_exposed: boolean };
};
type DoctorGuidance = { title: string; steps: string[] };

function BudgetRow({ item }: { item: BudgetPolicy }) {
  const label = `${item.scope_type === "tenant" ? "Workspace" : "Project"} ${item.period}`;
  const remaining = Math.max(0, item.limit_tokens - item.used_tokens - item.reserved_tokens);
  const percent = Math.floor(remaining * 100 / item.limit_tokens);
  const end = item.period_ends_at && Number.isFinite(Date.parse(item.period_ends_at))
    ? new Date(item.period_ends_at).toISOString().slice(0, 16).replace("T", " ") : null;
  return (
    <div className="mt-3 space-y-1 text-xs">
      <p className={item.blocked ? "text-danger" : item.warn ? "text-warning" : "text-text-secondary"}>
        {label} · {remaining && percent === 0 ? "<1" : percent}% remaining
        {item.blocked ? " · requests stopped" : item.warn ? " · warning threshold reached" : ""}
      </p>
      <meter className="block w-full" aria-label={`${label} budget remaining`} min={0} max={item.limit_tokens} value={remaining} />
      <p className="text-text-secondary">{item.used_tokens} used · {item.reserved_tokens} reserved · {item.limit_tokens} estimated token limit</p>
      {end && <p className="text-text-secondary">Period ends <time dateTime={item.period_ends_at}>{end} UTC</time></p>}
    </div>
  );
}

function isRedactedDoctorReport(report: DoctorReport): boolean {
  return report?.report === "personal-ai-os-doctor-browser-v1"
    && report.safe_to_share === true
    && report.providers?.values_exposed === false
    && report.providers.configured !== null
    && typeof report.providers.configured === "object"
    && !Array.isArray(report.providers.configured)
    && Object.entries(report.providers.configured).every(([id, value]) => /^[a-z][a-z0-9_-]{0,31}$/.test(id) && typeof value === "boolean")
    && typeof report.data_directory?.writable === "boolean"
    && typeof report.data_directory?.exists === "boolean"
    && typeof report.database?.status === "string";
}

function safeDoctorDownload(report: DoctorReport): object {
  // Explicitly project safe fields. Never serialize future/unknown API fields into a downloaded report.
  const statuses = ["ok", "attention", "missing", "legacy_detected"];
  return {
    report: "personal-ai-os-doctor-browser-v1",
    safe_to_share: true,
    redaction: "Only allowlisted metadata. Credentials, paths, project content, and provider responses are excluded.",
    database: {
      status: statuses.includes(report.database.status) ? report.database.status : "attention",
      migration_version: Number.isInteger(report.database.migration_version) ? report.database.migration_version : null,
    },
    data_directory: { exists: report.data_directory.exists, writable: report.data_directory.writable },
    providers: { configured: report.providers.configured, values_exposed: false },
    projects: { registered_count: Number.isInteger(report.projects?.registered_count) && (report.projects?.registered_count || 0) >= 0 ? report.projects!.registered_count : 0, names_exposed: false },
    recovery: { metadata_file_count: Number.isInteger(report.recovery?.metadata_file_count) && (report.recovery?.metadata_file_count || 0) >= 0 ? report.recovery!.metadata_file_count : 0, details_exposed: false },
    limitations: ["This report does not verify live provider inference, Windows updates, or physical-device behavior."],
  };
}

function doctorGuidance(report: DoctorReport): DoctorGuidance {
  if (!isRedactedDoctorReport(report)) {
    return {
      title: "Doctor report needs review",
      steps: ["The response did not meet the expected redaction contract. Do not download or share it; check the local API version before retrying."],
    };
  }
  const steps: string[] = [];
  if (!report.data_directory.exists || !report.data_directory.writable) {
    steps.push("Local data storage is missing or not writable. Check the local API data directory and its permissions; do not erase existing files.");
  }
  if (report.database.status === "legacy_detected") {
    steps.push("A legacy database was detected. Back up existing data and follow the documented migration guidance; do not delete or rename the original.");
  } else if (report.database.status !== "ok") {
    steps.push("Database health is not confirmed. Preserve existing data, make a backup, and use the backup and restore guide before attempting repairs.");
  }
  if (!Object.values(report.providers.configured).some(Boolean)) {
    steps.push("No model provider is configured. No-key startup is safe; add a credential to the local API or enable supported local Ollama, restart the API, then test the connection above.");
  }
  return {
    title: steps.length ? "Local setup next steps" : "Local setup checks passed",
    steps: [...steps, "This read-only check does not verify a live AI request, installed Windows updates, or physical-device behavior."],
  };
}

export function SettingsGovernancePanel({ providers }: { providers: Provider[] }) {
  const experienceMode = useExperienceMode();
  const [projects, setProjects] = useState<ProjectOption[]>([{ id: "general", name: "General" }]);
  const [budgetProject, setBudgetProject] = useState("general");
  const [budgetRevision, setBudgetRevision] = useState(0);
  const [budgetError, setBudgetError] = useState("");
  const [usage, setUsage] = useState<Reading<Usage>>("loading");
  const [budget, setBudget] = useState<Reading<Budget>>("loading");
  const [routing, setRouting] = useState<Routing>();
  const [routingRevision, setRoutingRevision] = useState(0);
  const [routingReadError, setRoutingReadError] = useState(false);
  const [routingSave, setRoutingSave] = useState<"idle" | "saving" | "saved" | "unconfirmed">("idle");
  const [period, setPeriod] = useState("daily");
  const [limitTokens, setLimitTokens] = useState("100000");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState("");
  const [lifecycleNotice, setLifecycleNotice] = useState("");
  const [doctorReview, setDoctorReview] = useState<DoctorGuidance | null>(null);
  const [lifecycleBusy, setLifecycleBusy] = useState(false);
  const [eraseConfirmation, setEraseConfirmation] = useState("");
  const configured = providers.filter((item) => item.configured);

  useEffect(() => {
    let pending: AbortController | undefined;
    function refreshProjects() {
      pending?.abort();
      const controller = new AbortController();
      pending = controller;
      void apiJson<{ items: ProjectOption[] }>("/api/projects", { signal: controller.signal, cache: "no-store" })
        .then(({ items }) => {
          if (controller.signal.aborted) return;
          setProjects(items);
          setBudgetProject((current) => items.some((item) => item.id === current) ? current : "general");
        })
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
    const controller = new AbortController();
    const search = `?project_id=${encodeURIComponent(budgetProject)}`;
    const options = { signal: controller.signal, cache: "no-store" } as const;
    setUsage("loading");
    setBudget("loading");
    void apiJson<Usage>(`/api/usage${search}`, options)
      .then((value) => { if (!controller.signal.aborted) setUsage(value); })
      .catch(() => { if (!controller.signal.aborted) setUsage("unavailable"); });
    void apiJson<Budget>(`/api/budgets${search}`, options)
      .then((value) => { if (!controller.signal.aborted) setBudget(value); })
      .catch(() => { if (!controller.signal.aborted) setBudget("unavailable"); });
    return () => controller.abort();
  }, [budgetProject, budgetRevision]);

  useEffect(() => {
    const controller = new AbortController();
    setRoutingReadError(false);
    void apiJson<Routing>("/api/routing", { signal: controller.signal, cache: "no-store" })
      .then((next) => { if (!controller.signal.aborted) setRouting(next); })
      .catch(() => { if (!controller.signal.aborted) setRoutingReadError(true); });
    return () => controller.abort();
  }, [routingRevision]);

  async function saveBudget(event: FormEvent) {
    event.preventDefault();
    const limit = Number(limitTokens);
    if (!Number.isInteger(limit) || limit < 1 || saving) return;
    if (!window.confirm("A hard budget stops new requests when the estimated token limit is reached. Save this project budget?")) return;
    setSaving(true);
    setSaved("");
    setBudgetError("");
    try {
      await apiJson("/api/budgets", { method: "PUT", body: JSON.stringify({ scope_type: "project", scope_id: budgetProject, period, limit_tokens: limit, warn_percent: 80, hard_limit: true }) });
      setSaved("Budget saved");
      setBudgetRevision((value) => value + 1);
    } catch {
      setBudgetError("Budget could not be saved. Check the local API before retrying.");
    } finally { setSaving(false); }
  }

  function editRouting(next: Routing) {
    setRouting(next);
    setRoutingSave("idle");
  }

  async function saveRouting(event: FormEvent) {
    event.preventDefault();
    if (!routing || routingSave === "saving") return;
    setRoutingSave("saving");
    try {
      const fallback = routing.policy === "STRICT_PROVIDER" ? {} : { fallback_provider: routing.fallback_provider || null, fallback_model: routing.fallback_model || null };
      const next = await apiJson<Routing>("/api/routing", { method: "PUT", body: JSON.stringify({ policy: routing.policy, ...fallback }) });
      setRouting(next);
      setRoutingSave("saved");
    } catch {
      // A lost acknowledgement does not tell us whether the server committed.
      setRoutingSave("unconfirmed");
    }
  }

  function downloadJson(filename: string, value: object) {
    const url = window.URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.click();
    window.setTimeout(() => window.URL.revokeObjectURL(url), 0);
  }

  async function downloadCoreExport() {
    setLifecycleBusy(true);
    try {
      downloadJson("personal-ai-os-core-data-export.json", await apiJson<object>("/api/data/core-export"));
      setLifecycleNotice("Core data export downloaded. Review its excluded scopes before any erase.");
    } catch {
      setLifecycleNotice("Core data export could not be created. Your local data was not changed.");
    } finally { setLifecycleBusy(false); }
  }

  async function inspectDoctor() {
    if (lifecycleBusy) return;
    setLifecycleBusy(true);
    try {
      const report = await apiJson<DoctorReport>("/api/doctor");
      setDoctorReview(doctorGuidance(report));
    } catch {
      setDoctorReview({
        title: "Local setup check unavailable",
        steps: ["The local API did not return a Doctor report. Check that it is running and retry; no local data was modified."],
      });
    } finally { setLifecycleBusy(false); }
  }

  async function downloadDoctorReport() {
    setLifecycleBusy(true);
    try {
      const report = await apiJson<DoctorReport>("/api/doctor");
      if (!isRedactedDoctorReport(report)) {
        setLifecycleNotice("Doctor report did not meet the redaction contract. Nothing was downloaded.");
        return;
      }
      downloadJson("personal-ai-os-doctor-safe-report.json", safeDoctorDownload(report));
      setLifecycleNotice("Redacted Doctor report downloaded.");
    } catch {
      setLifecycleNotice("Doctor report could not be created. Your local data was not changed.");
    } finally { setLifecycleBusy(false); }
  }

  async function eraseCoreData() {
    if (eraseConfirmation !== "ERASE_CORE_DATA" || lifecycleBusy) return;
    if (!window.confirm("Erase core conversations, memory, project metadata, usage, governance receipts, and connector metadata? Private project databases, files, backups, and credentials will remain.")) return;
    setLifecycleBusy(true);
    try {
      await apiJson("/api/data/core-erase", { method: "POST", body: JSON.stringify({ confirmation: "ERASE_CORE_DATA", export_acknowledged: true }) });
      setEraseConfirmation("");
      setLifecycleNotice("Core database data was erased. The retained scopes are listed above.");
      setBudgetProject("general");
      setProjects([{ id: "general", name: "General" }]);
      setBudgetRevision((value) => value + 1);
      window.dispatchEvent(new CustomEvent(PROJECTS_CHANGED_EVENT));
      try { setRouting(await apiJson<Routing>("/api/routing")); } catch { /* Do not report a completed erase as a failure. */ }
    } catch {
      setLifecycleNotice("Core data erase was not completed. Review the export and local API status before retrying.");
    } finally { setLifecycleBusy(false); }
  }

  const eraseFields = (
    <div className="py-3">
      <label className="block text-xs font-medium text-text-secondary">Type <code>ERASE_CORE_DATA</code> to erase only the core database<input className="field mt-1.5 w-full" aria-label="Core data erase confirmation" value={eraseConfirmation} onChange={(event) => setEraseConfirmation(event.target.value)} autoComplete="off" /></label>
      <button type="button" className="button-secondary mt-2 text-danger" onClick={() => void eraseCoreData()} disabled={lifecycleBusy || eraseConfirmation !== "ERASE_CORE_DATA"}><Trash2 aria-hidden size={15} />Erase core data</button>
    </div>
  );

  useEffect(() => { setEraseConfirmation(""); }, [experienceMode]);

  return (
    <section id="privacy-usage-settings" className="scroll-mt-6 space-y-4" aria-labelledby="privacy-usage-title">
      <div className="flex items-center gap-2"><ShieldCheck aria-hidden size={18} className="text-text-tertiary" /><h2 id="privacy-usage-title" className="section-title">Memory, privacy, usage & budget</h2></div>
      <div className="grid gap-4 lg:grid-cols-2">
        <article className="panel p-4 sm:p-5"><h3 className="text-[15px] font-medium">Memory & privacy</h3><p className="mt-2 text-sm leading-6 text-text-secondary">Long-term Memory is explicit, project-scoped or global, and separate from Outcomes. A send-scope receipt lists the project, provider, reviewed-memory references, tools, and estimated context size for every text request. Secrets and hidden reasoning are excluded.</p><a className="button-quiet mt-4 px-0 text-accent-hover" href="/memory">Review retained memory</a></article>
        <article className="panel p-4 sm:p-5"><h3 className="text-[15px] font-medium">Core data export & erase</h3><p className="mt-2 text-sm leading-6 text-text-secondary">Download the portable core database before erasing it. Credentials, connector targets, private project state, project-native stores, files, and backup archives are excluded and are never claimed as erased by this control.</p><div className="mt-4 flex flex-wrap gap-3"><button type="button" className="button-quiet px-0 text-accent-hover" onClick={() => void downloadCoreExport()} disabled={lifecycleBusy}><Download aria-hidden size={15} />Download core export</button><a className="button-quiet px-0 text-accent-hover" href="/repository">Review files and activity</a></div>{experienceMode === "standard" ? (
          <details className="mt-4 rounded-control border border-line bg-surface-subtle px-3" onToggle={(event) => { if (!event.currentTarget.open) setEraseConfirmation(""); }}>
            <summary className="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium text-danger"><AlertTriangle aria-hidden size={15} />Danger zone: erase core database</summary>
            {eraseFields}
          </details>
        ) : eraseFields}</article>
        <article className="panel p-4 sm:p-5"><div className="flex items-center gap-2"><WalletCards aria-hidden size={17} className="text-text-tertiary" /><h3 className="text-[15px] font-medium">Usage & budget</h3></div>
          <p className="mt-2 text-xs leading-5 text-text-secondary">Token figures are estimated unless a provider supplies reliable usage. Provider cost is shown as unknown until it is reliable; it is never presented as a bill.</p>
          {usage === "loading" ? <p role="status">Loading usage…</p>
            : usage === "unavailable" ? <p role="status">Usage unavailable.</p>
            : usage.items.length ? <dl className="mt-4 space-y-2 text-sm">{usage.items.map((item, idx) => <div key={`${item.provider}-${item.model}-${item.token_precision}-${idx}`} className="flex justify-between gap-3 rounded-small bg-surface-subtle px-3 py-2"><dt>{item.provider} / {item.model}</dt><dd className="text-text-secondary">{item.requests} requests · {item.input_tokens + item.output_tokens} {item.token_precision.toLowerCase()} tokens</dd></div>)}</dl> : <p className="mt-4 text-sm text-text-tertiary">No usage recorded yet.</p>}
          <form className="mt-4 grid gap-2 sm:grid-cols-2" onSubmit={saveBudget}><label className="text-xs font-medium text-text-secondary sm:col-span-2">Budget project<select className="field mt-1 w-full" value={budgetProject} disabled={saving} onChange={(event) => { setBudgetProject(event.target.value); setSaved(""); setBudgetError(""); }}>
          {projects.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label><select className="field" aria-label="Budget period" value={period} onChange={(event) => setPeriod(event.target.value)}><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option></select><input className="field" aria-label="Estimated token limit" type="number" min="1" value={limitTokens} onChange={(event) => setLimitTokens(event.target.value)} /><button className="button-secondary" disabled={saving}>{saving ? "Saving…" : "Set hard limit"}</button></form>{budgetError && <p role="alert" className="mt-2 text-sm text-danger">{budgetError}</p>}
          {budget === "loading" ? <p role="status">Loading budget…</p>
            : budget === "unavailable" ? <p role="status">Budget status unavailable.</p>
            : budget.policies.length > 0 && (
              <>
                <p className="mt-4 text-xs text-text-secondary">Local estimates after reservations, not provider quotas. Active reservations may carry over.</p>
                {budget.policies.map((item) => <BudgetRow key={`${item.scope_type}-${item.period}`} item={item} />)}
              </>
            )}
          <button type="button" className="button-quiet mt-2" onClick={() => setBudgetRevision((value) => value + 1)}
            disabled={saving || usage === "loading" || budget === "loading"}>Refresh usage &amp; budget</button>
        </article>
        <article className="panel p-4 sm:p-5">
          <h3 className="text-[15px] font-medium">Provider routing</h3>
          <p className="mt-2 text-xs leading-5 text-text-secondary">Fallback preserves authorized workspace context only. Any tool action stays on the selected provider and requires a new confirmation.</p>
          {!routing ? routingReadError ? (
            <div className="mt-4 space-y-2">
              <p role="alert" className="text-sm text-danger">Routing settings could not be loaded. Your stored policy has not been changed by this form.</p>
              <button type="button" className="button-secondary" onClick={() => setRoutingRevision(value => value + 1)}>Retry loading routing</button>
            </div>
          ) : <p role="status" className="mt-4 text-sm text-text-secondary">Loading routing settings…</p> : (
            <form className="mt-4" onSubmit={saveRouting}>
              <fieldset className="grid gap-3" aria-label="Provider routing policy" disabled={routingSave === "saving"}>
                <label className="text-xs font-medium text-text-secondary">Policy
                  <select className="field mt-1.5 w-full" value={routing.policy} onChange={event => editRouting({ ...routing, policy: event.target.value as Routing["policy"] })}>
                    <option value="STRICT_PROVIDER">Strict provider</option><option value="FALLBACK_ALLOWED">Fallback allowed</option><option value="ASK_BEFORE_FALLBACK">Ask before fallback</option>
                  </select>
                </label>
                {routing.policy !== "STRICT_PROVIDER" && (
                  <div className="grid gap-2 sm:grid-cols-2">
                    <label className="text-xs font-medium text-text-secondary">Fallback service
                      <select className="field mt-1.5 w-full" value={routing.fallback_provider || ""} onChange={event => {
                        const id = event.target.value;
                        editRouting({ ...routing, fallback_provider: id || undefined, fallback_model: configured.find(item => item.id === id)?.models[0] });
                      }}>
                        <option value="">Choose service</option>{configured.map(item => <option key={item.id} value={item.id}>{item.id}</option>)}
                      </select>
                    </label>
                    <label className="text-xs font-medium text-text-secondary">Fallback model
                      <select className="field mt-1.5 w-full" value={routing.fallback_model || ""} onChange={event => editRouting({ ...routing, fallback_model: event.target.value || undefined })}>
                        <option value="">Choose model</option>{configured.find(item => item.id === routing.fallback_provider)?.models.map(model => <option key={model} value={model}>{model}</option>)}
                      </select>
                    </label>
                  </div>
                )}
                <button className="button-secondary">{routingSave === "saving" ? "Saving…" : "Save routing"}</button>
              </fieldset>
              {routingSave === "saved" && <p role="status" className="mt-2 text-sm text-success">Routing policy saved</p>}
              {routingSave === "unconfirmed" && <p role="alert" className="mt-2 text-sm text-danger">Routing save could not be confirmed. Your selection is still here. Reload to check the stored policy, or retry this selection.</p>}
            </form>
          )}
        </article>
        <article className="panel p-4 sm:p-5 lg:col-span-2"><div className="flex items-center gap-2"><DatabaseBackup aria-hidden size={17} className="text-text-tertiary" /><h3 className="text-[15px] font-medium">Backup, restore & diagnostics</h3></div><p className="mt-2 text-sm leading-6 text-text-secondary">Before a restore or update, create a verified data backup. Backup archives never include provider credentials. Doctor reports database integrity, migration status, safe configuration booleans, and recovery metadata counts without exposing their contents.</p><div className="mt-3 flex flex-wrap gap-3"><a className="button-quiet px-0 text-accent-hover" href="https://github.com/sui-ni2/personal-ai-os/blob/main/docs/transfer-and-backup.md">Backup & restore guide</a><a className="button-quiet px-0 text-accent-hover" href="https://github.com/sui-ni2/personal-ai-os/blob/main/docs/windows-distribution.md">Windows update & rollback</a><button type="button" className="button-quiet px-0 text-accent-hover" onClick={() => void inspectDoctor()} disabled={lifecycleBusy}><HeartPulse aria-hidden size={15} />Check local setup</button><button type="button" className="button-quiet px-0 text-accent-hover" onClick={() => void downloadDoctorReport()} disabled={lifecycleBusy}><Download aria-hidden size={15} />Download safe Doctor report</button><span className="text-xs text-text-tertiary">Windows signing, Docker, physical devices, and screen readers remain separate external checks.</span></div>{doctorReview && <div className="mt-4 rounded-control bg-surface-subtle p-4 text-sm" role="status" aria-label="Local setup guidance" aria-live="polite"><h4 className="font-medium">{doctorReview.title}</h4><ul className="mt-2 list-disc space-y-2 pl-5 text-text-secondary">{doctorReview.steps.map((step) => <li key={step}>{step}</li>)}</ul></div>}</article>
      </div>
      {saved && <p className="flex items-center gap-2 text-sm text-success" role="status"><Check aria-hidden size={15} />{saved}</p>}
      {lifecycleNotice && <p className="flex items-center gap-2 text-sm text-text-secondary" role="status"><Check aria-hidden size={15} />{lifecycleNotice}</p>}
      <p className="flex items-center gap-2 text-xs text-text-tertiary"><AlertTriangle aria-hidden size={14} />{experienceMode === "standard" ? "Switch to Advanced to manage external MCP connectors and choose tools per request." : "Connector controls, single-use external action approvals, and execution traces are available in Advanced mode."}</p>
    </section>
  );
}

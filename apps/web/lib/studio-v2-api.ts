import { apiJson, notifyAuthRequired, requestHeaders } from "./api";

export type StudioAvatarKind = "default" | "preset" | "image";
export type StudioAvatarPreset = "日光" | "暮紫" | "松绿" | "深蓝";
export type StudioBotStyle = "温和思辨" | "全局拆解" | "灵感创意" | "严谨推理" | "直言挑刺";
export type StudioConversationKind = "dm" | "group";
export type StudioAuthorKind = "user" | "bot" | "system";
export type StudioStepStatus = "done" | "running" | "failed";
export type StudioForwardStatus = "previewed" | "confirmed" | "cancelled" | "expired";
export type StudioApprovalStatus = "pending" | "approved" | "deferred";
export type StudioApprovalDecision = "approved" | "deferred";
export type StudioRiskLevel = "low" | "medium" | "high";
export type StudioMemoryScope = "dm" | "group";

export type StudioAvatarShape = "circle" | "squircle";
export type StudioAvatarTone = "inherit" | "neutral" | "accent" | "info" | "success" | "muted";
export type StudioExecutionPolicy = "ask" | "never" | "always";
export type StudioTriggerMode = "mention" | "coordinator_dispatch" | "pipeline_node" | "routine";
export type StudioStopKind = "external_write" | "private_scope_transfer" | "destructive_change" | "uncertain_authority" | "needs_user_input";
export type StudioStopRule = { id: string; label: string; match_key: StudioStopKind };
export type StudioBinding = { provider_id: string; model_id: string; channel_id: string | null; reasoning_default: "quick" | "deep" };
export type StudioCapabilities = { deep_think: boolean; web: boolean; canvas: boolean; connectors: boolean };
export type StudioRoutine = { enabled: false; timezone: string; schedule: string; conversation_id: string | null; brief: string };
export type StudioBotConfig = {
  enabled: boolean; avatar_shape: StudioAvatarShape; avatar_tone: StudioAvatarTone;
  duties: string[]; output_standards: string[]; stop_rules: StudioStopRule[];
  execution_policy: StudioExecutionPolicy; binding: StudioBinding | null; capabilities: StudioCapabilities;
  trigger_modes: StudioTriggerMode[]; is_coordinator: boolean; routine_spec: StudioRoutine | null; pinned_in_nav: boolean;
};
export type StudioProvider = { id: string; configured: boolean; models: string[] };
export type StudioSharedConnector = { id: string; name: string; transport: string; enabled: boolean; connection_status: string; allowed_tools: string[] };
export type StudioToolKey = { source: "builtin" | "mcp"; connector_id: string | null; tool_name: string };
export type StudioSharedTool = StudioToolKey & {
  connector_name: string; description: string; enabled: boolean; allowed: boolean;
  risk: StudioRiskLevel; effect: "read" | "local_write" | "external_write";
};
export type StudioSharedTools = { connectors: StudioSharedConnector[]; tools: StudioSharedTool[] };
export type StudioToolPolicy = StudioToolKey & { enabled: boolean; policy_override: StudioExecutionPolicy | null };
export type StudioToolDecision = "allow" | "ask" | "deny";
export type StudioToolPolicyResult = StudioToolPolicy & { updated_at: string; effective_decision: StudioToolDecision; effective_reason: string };
export type StudioToolPolicies = { bot_id: string; execution_policy: StudioExecutionPolicy; updated_at: string; policies: StudioToolPolicyResult[] };
export type StudioCollaborationMode = "coordinator" | "pipeline" | "mention";
export type StudioSettings = {
  default_collaboration_mode: StudioCollaborationMode; max_auto_turns: number;
  coordinator_bot_id: string | null; pipeline_bot_ids: string[]; nav_items: string[]; updated_at: string;
};
export type StudioSettingsUpdate = Partial<Omit<StudioSettings, "updated_at">> & { expected_updated_at?: string };

export type StudioBot = StudioBotConfig & {
  id: string;
  name: string;
  engine_id: string;
  model_label: string;
  role_title: string;
  signature: string;
  style_key: string;
  private_prompt: string;
  avatar_kind: StudioAvatarKind;
  avatar_preset?: StudioAvatarPreset | null;
  avatar_asset_id?: string | null;
  avatar_url?: string | null;
  is_default: boolean;
  dm_conversation_id?: string | null;
  created_at: string;
  updated_at: string;
};

export type StudioBotCreate = Partial<StudioBotConfig> & {
  name: string;
  engine_id: string;
  model_label?: string;
  role_title?: string;
  signature?: string;
  style_key?: string;
  private_prompt?: string;
  avatar_kind?: StudioAvatarKind;
  avatar_preset?: StudioAvatarPreset | null;
  avatar_asset_id?: string | null;
};

export type StudioBotUpdate = Partial<StudioBotCreate> & { expected_updated_at?: string };

export type StudioAvatarUpload = {
  id: string;
  content_type: string;
  byte_size: number;
  sha256: string;
  url: string;
  created_at: string;
};

export type StudioConversation = {
  id: string;
  kind: StudioConversationKind;
  name: string;
  direct_bot_id?: string | null;
  member_bot_ids: string[];
  created_at: string;
  updated_at: string;
};

export type StudioGroupCreate = {
  name: string;
  member_bot_ids: string[];
};

export type StudioPublicStep = {
  label: string;
  detail?: string;
  status?: StudioStepStatus;
  duration_ms?: number | null;
};

export type StudioAttachmentMeta = {
  name: string;
  kind?: string;
  size_bytes?: number | null;
  media_id?: string | null;
  content_type?: string | null;
  url?: string | null;
};

export type StudioMediaUploadResponse = {
  id: string;
  content_type: string;
  byte_size: number;
  sha256: string;
  url: string;
  created_at: string;
};

export type StudioProviderCheckResponse = {
  provider: string;
  status: "connected" | "ok" | "unconfigured" | "limited" | "error";
  model?: string;
  message: string;
};

export type StudioMessage = {
  run_id?: string | null; turn_index?: number | null; parent_message_id?: string | null; thread_root_id?: string | null;
  thread_kind?: "main" | "bot_thread" | "handoff"; visibility?: "primary" | "thread_collapsed";
  group_key?: string | null; status_cue?: string | null; triggered_by?: string | null;
  id: string;
  conversation_id: string;
  author_kind: StudioAuthorKind;
  author_bot_id?: string | null;
  text: string;
  badge?: string | null;
  attachments: StudioAttachmentMeta[];
  steps: StudioPublicStep[];
  artifact_id?: string | null;
  approval_id?: string | null;
  source_forward_id?: string | null;
  created_at: string;
};

export type StudioMessageCreate = {
  author_kind?: StudioAuthorKind;
  author_bot_id?: string | null;
  text: string;
  badge?: string | null;
  attachments?: StudioAttachmentMeta[];
  steps?: StudioPublicStep[];
  artifact_id?: string | null;
};

export type StudioMemory = {
  conversation_id: string;
  scope: StudioMemoryScope;
  content: string;
  updated_at: string;
};

export type StudioArtifactVersion = {
  id: string;
  version_number: number;
  version_label: string;
  content: string;
  instruction: string;
  created_at: string;
};

export type StudioArtifact = {
  id: string;
  conversation_id: string;
  title: string;
  active_version: number;
  versions: StudioArtifactVersion[];
  created_at: string;
  updated_at: string;
};

export type StudioArtifactCreate = {
  title: string;
  content: string;
  instruction?: string;
};

export type StudioArtifactRevise = {
  content: string;
  instruction?: string;
  title?: string | null;
};

export type StudioForwardPreview = {
  confirmation_id: string;
  source_conversation_id: string;
  source_message_id: string;
  target_conversation_id: string;
  preview_text: string;
  content_sha256: string;
  status: StudioForwardStatus;
  expires_at: string;
  excluded_fields: string[];
};

export type StudioForwardConfirm = {
  confirmation_id: string;
  status: StudioForwardStatus;
  idempotent_replay: boolean;
  message: StudioMessage;
};

export type StudioApproval = {
  run_id?: string | null; turn_index?: number | null; bot_id?: string | null; matched_rule_key?: StudioStopKind | null;
  tool_name?: string | null; args_preview?: string | null; expires_at?: string | null;
  id: string;
  conversation_id: string;
  message_id?: string | null;
  action_type: string;
  summary: string;
  risk_level: StudioRiskLevel;
  status: StudioApprovalStatus;
  decided_by_actor_id?: string | null;
  decided_at?: string | null;
  created_at: string;
};

export type StudioApprovalCreate = {
  action_type: string;
  summary: string;
  risk_level?: StudioRiskLevel;
  message_id?: string | null;
};

export type StudioBootstrap = {
  bots: StudioBot[];
  conversations: StudioConversation[];
};

const BASE = "/api/v2/studio";

export function bootstrapStudio(): Promise<StudioBootstrap> {
  return apiJson<StudioBootstrap>(`${BASE}/bootstrap`, { method: "POST" });
}

export function listStudioBots(): Promise<StudioBot[]> {
  return apiJson<StudioBot[]>(`${BASE}/bots`);
}

export function createStudioBot(payload: StudioBotCreate): Promise<StudioBot> {
  return apiJson<StudioBot>(`${BASE}/bots`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function updateStudioBot(botId: string, payload: StudioBotUpdate): Promise<StudioBot> {
  return apiJson<StudioBot>(`${BASE}/bots/${encodeURIComponent(botId)}`, {
    method: "PATCH",
    body: JSON.stringify(payload),
  });
}

export function getStudioBot(botId: string): Promise<StudioBot> {
  return apiJson(`${BASE}/bots/${encodeURIComponent(botId)}`);
}
export function duplicateStudioBot(botId: string): Promise<StudioBot> {
  return apiJson(`${BASE}/bots/${encodeURIComponent(botId)}/duplicate`, { method: "POST" });
}
export function deleteStudioBot(botId: string): Promise<{ status: string; bot_id: string }> {
  return apiJson(`${BASE}/bots/${encodeURIComponent(botId)}`, { method: "DELETE" });
}
export function getStudioSharedTools(): Promise<StudioSharedTools> {
  return apiJson(`${BASE}/shared-tools`);
}
export function getStudioBotToolPolicies(botId: string, signal?: AbortSignal): Promise<StudioToolPolicies> {
  return apiJson(`${BASE}/bots/${encodeURIComponent(botId)}/tool-policies`, { signal });
}
export function putStudioBotToolPolicies(botId: string, policies: StudioToolPolicy[], expected_updated_at: string): Promise<StudioToolPolicies> {
  return apiJson(`${BASE}/bots/${encodeURIComponent(botId)}/tool-policies`, { method: "PUT", body: JSON.stringify({ policies, expected_updated_at }) });
}
export function getStudioSettings(): Promise<StudioSettings> {
  return apiJson(`${BASE}/settings`);
}
export function updateStudioSettings(payload: StudioSettingsUpdate): Promise<StudioSettings> {
  return apiJson(`${BASE}/settings`, { method: "PATCH", body: JSON.stringify(payload) });
}

export async function uploadStudioAvatar(file: Blob | File): Promise<StudioAvatarUpload> {
  const path = `${BASE}/avatars`;
  const contentType = file.type || "application/octet-stream";
  const response = await fetch(path, {
    method: "POST",
    headers: requestHeaders("POST", { "Content-Type": contentType }),
    body: file,
  });
  if (!response.ok) {
    notifyAuthRequired(path, response.status);
    throw new Error(`Avatar upload failed (${response.status})`);
  }
  return response.json() as Promise<StudioAvatarUpload>;
}

export function deleteStudioAvatar(avatarId: string): Promise<{ status: string; avatar_id: string }> {
  return apiJson<{ status: string; avatar_id: string }>(
    `${BASE}/avatars/${encodeURIComponent(avatarId)}`,
    { method: "DELETE" },
  );
}

// Also distinguishes older marker-only messages whose stored names end in .png.
export function studioAttachmentLabel(item: StudioAttachmentMeta): string {
  return item.kind === "screenshot" && !item.media_id ? `${item.name}（无图像）` : item.name;
}

export function studioMediaUrl(url?: string | null): string | null {
  if (!url || !url.startsWith("/api/v2/studio/media/")) return null;
  return url;
}

export async function uploadStudioMedia(file: Blob | File): Promise<StudioMediaUploadResponse> {
  const path = `${BASE}/media`;
  const contentType = file.type || "application/octet-stream";
  const response = await fetch(path, {
    method: "POST",
    headers: requestHeaders("POST", { "Content-Type": contentType }),
    body: file,
  });
  if (!response.ok) {
    notifyAuthRequired(path, response.status);
    throw new Error(`Media upload failed (${response.status})`);
  }
  return response.json() as Promise<StudioMediaUploadResponse>;
}

export function createBotConversation(botId: string, title?: string): Promise<StudioConversation> {
  return apiJson<StudioConversation>(`${BASE}/bots/${encodeURIComponent(botId)}/conversations`, {
    method: "POST",
    body: JSON.stringify(title ? { title } : {}),
  });
}

export function renameStudioConversation(conversationId: string, name: string): Promise<StudioConversation> {
  return apiJson<StudioConversation>(`${BASE}/conversations/${encodeURIComponent(conversationId)}`, {
    method: "PATCH",
    body: JSON.stringify({ name }),
  });
}

export function deleteStudioConversation(conversationId: string): Promise<{ status: string; conversation_id: string }> {
  return apiJson<{ status: string; conversation_id: string }>(
    `${BASE}/conversations/${encodeURIComponent(conversationId)}`,
    { method: "DELETE" },
  );
}

export function checkStudioProvider(providerId: string): Promise<StudioProviderCheckResponse> {
  return apiJson<StudioProviderCheckResponse>(`/api/providers/${encodeURIComponent(providerId)}/check`, {
    method: "POST",
  });
}

export function listStudioConversations(): Promise<StudioConversation[]> {
  return apiJson<StudioConversation[]>(`${BASE}/conversations`);
}

export function createStudioGroup(payload: StudioGroupCreate): Promise<StudioConversation> {
  return apiJson<StudioConversation>(`${BASE}/groups`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function updateStudioGroupMembers(
  conversationId: string,
  memberBotIds: string[],
): Promise<StudioConversation> {
  return apiJson<StudioConversation>(
    `${BASE}/groups/${encodeURIComponent(conversationId)}/members`,
    {
      method: "PUT",
      body: JSON.stringify({ member_bot_ids: memberBotIds }),
    },
  );
}

export function listStudioMessages(conversationId: string): Promise<StudioMessage[]> {
  return apiJson<StudioMessage[]>(
    `${BASE}/conversations/${encodeURIComponent(conversationId)}/messages`,
  );
}

export function createStudioMessage(
  conversationId: string,
  payload: StudioMessageCreate,
): Promise<StudioMessage> {
  return apiJson<StudioMessage>(
    `${BASE}/conversations/${encodeURIComponent(conversationId)}/messages`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function getDirectMemory(conversationId: string): Promise<StudioMemory> {
  return apiJson<StudioMemory>(
    `${BASE}/conversations/${encodeURIComponent(conversationId)}/direct-memory`,
  );
}

export function putDirectMemory(conversationId: string, content: string): Promise<StudioMemory> {
  return apiJson<StudioMemory>(
    `${BASE}/conversations/${encodeURIComponent(conversationId)}/direct-memory`,
    {
      method: "PUT",
      body: JSON.stringify({ content }),
    },
  );
}

export function getGroupMemory(conversationId: string): Promise<StudioMemory> {
  return apiJson<StudioMemory>(
    `${BASE}/conversations/${encodeURIComponent(conversationId)}/group-memory`,
  );
}

export function putGroupMemory(conversationId: string, content: string): Promise<StudioMemory> {
  return apiJson<StudioMemory>(
    `${BASE}/conversations/${encodeURIComponent(conversationId)}/group-memory`,
    {
      method: "PUT",
      body: JSON.stringify({ content }),
    },
  );
}

export function listStudioArtifacts(conversationId: string): Promise<StudioArtifact[]> {
  return apiJson<StudioArtifact[]>(
    `${BASE}/conversations/${encodeURIComponent(conversationId)}/artifacts`,
  );
}

export function createStudioArtifact(
  conversationId: string,
  payload: StudioArtifactCreate,
): Promise<StudioArtifact> {
  return apiJson<StudioArtifact>(
    `${BASE}/conversations/${encodeURIComponent(conversationId)}/artifacts`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function reviseStudioArtifact(
  conversationId: string,
  artifactId: string,
  payload: StudioArtifactRevise,
): Promise<StudioArtifact> {
  return apiJson<StudioArtifact>(
    `${BASE}/conversations/${encodeURIComponent(conversationId)}/artifacts/${encodeURIComponent(artifactId)}/versions`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function selectStudioArtifactVersion(
  conversationId: string,
  artifactId: string,
  versionNumber: number,
): Promise<StudioArtifact> {
  return apiJson<StudioArtifact>(
    `${BASE}/conversations/${encodeURIComponent(conversationId)}/artifacts/${encodeURIComponent(artifactId)}/select-version`,
    {
      method: "POST",
      body: JSON.stringify({ version_number: versionNumber }),
    },
  );
}

export function previewStudioForward(payload: {
  source_conversation_id: string;
  source_message_id: string;
  target_conversation_id: string;
}): Promise<StudioForwardPreview> {
  return apiJson<StudioForwardPreview>(`${BASE}/forwards/preview`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export function confirmStudioForward(
  confirmationId: string,
  idempotencyKey: string,
): Promise<StudioForwardConfirm> {
  return apiJson<StudioForwardConfirm>(
    `${BASE}/forwards/${encodeURIComponent(confirmationId)}/confirm`,
    {
      method: "POST",
      body: JSON.stringify({ idempotency_key: idempotencyKey }),
    },
  );
}

export function cancelStudioForward(
  confirmationId: string,
): Promise<{ confirmation_id: string; status: string }> {
  return apiJson<{ confirmation_id: string; status: string }>(
    `${BASE}/forwards/${encodeURIComponent(confirmationId)}/cancel`,
    { method: "POST" },
  );
}

export function listStudioApprovals(conversationId: string): Promise<StudioApproval[]> {
  return apiJson<StudioApproval[]>(
    `${BASE}/conversations/${encodeURIComponent(conversationId)}/approvals`,
  );
}

export function createStudioApproval(
  conversationId: string,
  payload: StudioApprovalCreate,
): Promise<StudioApproval> {
  return apiJson<StudioApproval>(
    `${BASE}/conversations/${encodeURIComponent(conversationId)}/approvals`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export function decideStudioApproval(
  approvalId: string,
  decision: StudioApprovalDecision,
): Promise<StudioApproval> {
  return apiJson<StudioApproval>(`${BASE}/approvals/${encodeURIComponent(approvalId)}/decide`, {
    method: "POST",
    body: JSON.stringify({ decision }),
  });
}


export type StudioGroupOrchestration = { mode: StudioCollaborationMode; coordinator_bot_id: string | null; pipeline_bot_ids: string[]; max_turns: number };
export type StudioRunStatus = "queued" | "running" | "awaiting_approval" | "completed" | "max_turns_reached" | "aborted" | "failed";
export type StudioOrchestrationTurn = { turn_index: number; bot_id: string; role: string; status: string; result_message_id: string | null; approval_id: string | null };
export type StudioOrchestrationRun = {
  id: string; conversation_id: string; root_message_id: string; mode: StudioCollaborationMode; max_turns: number;
  current_turn: number; status: StudioRunStatus; abort_requested: boolean; active_bot_id: string | null;
  status_text: string; pending_approval_id: string | null; turns: StudioOrchestrationTurn[];
};
export type StudioStartRun = { run: StudioOrchestrationRun; user_message: StudioMessage; idempotent_replay: boolean };
export type StudioStartRunPayload = { text: string; mentioned_bot_ids: string[]; idempotency_key: string; attachments?: StudioAttachmentMeta[];
  proposal_gate?: StudioStopKind; tool_request?: { source: "builtin"; tool_name: "system.echo"; arguments: { message: string } } };
type StudioRunEventBase = { run_id: string; conversation_id: string; seq: number; at: string };
export type StudioRunEvent = StudioRunEventBase & (
  { type: "run.state" | "turn.state"; payload: StudioOrchestrationRun } |
  { type: "message.delta"; payload: { bot_id: string; turn_index: number; text: string } } |
  { type: "message.committed"; payload: { message: StudioMessage } } |
  { type: "approval.requested" | "approval.resolved"; payload: { approval_id: string; status?: StudioApprovalStatus } }
);
const roomBase = (id: string) => `${BASE}/conversations/${encodeURIComponent(id)}`;
const runBase = (id: string) => `${BASE}/runs/${encodeURIComponent(id)}`;
export function getGroupOrchestration(id: string): Promise<StudioGroupOrchestration> { return apiJson(`${roomBase(id)}/orchestration`); }
export function putGroupOrchestration(id: string, settings: Pick<StudioGroupOrchestration,"mode"> & Partial<StudioGroupOrchestration>): Promise<StudioGroupOrchestration> {
  return apiJson(`${roomBase(id)}/orchestration`, { method: "PUT", body: JSON.stringify(settings) });
}
export function startStudioRun(id: string, payload: StudioStartRunPayload): Promise<StudioStartRun> {
  return apiJson(`${roomBase(id)}/runs`, { method: "POST", body: JSON.stringify(payload) });
}
export function getActiveStudioRun(id: string): Promise<StudioOrchestrationRun | null> { return apiJson(`${roomBase(id)}/runs/active`); }
export function getStudioRun(id: string): Promise<StudioOrchestrationRun> { return apiJson(runBase(id)); }
export function stopStudioRun(id: string): Promise<StudioOrchestrationRun> { return apiJson(`${runBase(id)}/stop`, { method: "POST" }); }
export async function streamStudioRunEvents(id: string, after: number, onEvent: (event: StudioRunEvent) => void, signal: AbortSignal) {
  const path = `${runBase(id)}/events?after=${after}`;
  const response = await fetch(path, { signal, cache: "no-store", headers: { Accept: "text/event-stream" } });
  if (!response.ok || !response.body) {
    notifyAuthRequired(path, response.status);
    throw new Error(`Run stream failed (${response.status})`);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  try {
    while (true) {
      const part = await reader.read();
      pending += decoder.decode(part.value, { stream: !part.done });
      const frames = pending.split(/\r?\n\r?\n/);
      pending = frames.pop() ?? "";
      for (const frame of frames) {
        const line = frame.split(/\r?\n/).find((value) => value.startsWith("data: "));
        if (line) onEvent(JSON.parse(line.slice(6)) as StudioRunEvent);
      }
      if (part.done) break;
    }
  } finally { reader.releaseLock(); }
}

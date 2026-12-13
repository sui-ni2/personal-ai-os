from __future__ import annotations

from typing import Annotated, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


AvatarKind = Literal["default", "preset", "image"]
AvatarPreset = Literal["日光", "暮紫", "松绿", "深蓝"]
BotStyle = Literal["温和思辨", "全局拆解", "灵感创意", "严谨推理", "直言挑刺"]
ConversationKind = Literal["dm", "group"]
AuthorKind = Literal["user", "bot", "system"]
StepStatus = Literal["done", "running", "failed"]
ForwardStatus = Literal["previewed", "confirmed", "cancelled", "expired"]
ApprovalStatus = Literal["pending", "approved", "deferred"]
ApprovalDecision = Literal["approved", "deferred"]
RiskLevel = Literal["low", "medium", "high"]
MemoryScope = Literal["dm", "group"]


class _StrictRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")


AvatarShape = Literal["circle", "squircle"]
AvatarTone = Literal["inherit", "neutral", "accent", "info", "success", "muted"]
ExecutionPolicy = Literal["ask", "never", "always"]
TriggerMode = Literal["mention", "coordinator_dispatch", "pipeline_node", "routine"]
StopRuleMatchKey = Literal["external_write", "private_scope_transfer", "destructive_change", "uncertain_authority", "needs_user_input"]
CollaborationMode = Literal["coordinator", "pipeline", "mention"]
ToolSource = Literal["builtin", "mcp"]
ToolRisk = Literal["low", "medium", "high"]
ToolEffect = Literal["read", "local_write", "external_write"]
EffectiveToolDecision = Literal["allow", "ask", "deny"]
NavItem = Literal["chat", "bots", "groups", "artifacts"]
ShortId = Annotated[str, Field(min_length=1, max_length=64)]
CharterLine = Annotated[str, Field(max_length=240)]


class StopRuleItem(_StrictRequest):
    id: ShortId
    label: str = Field(min_length=1, max_length=240)
    match_key: StopRuleMatchKey

    @field_validator("id", "label")
    @classmethod
    def trim(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Stop rule cannot be blank")
        return value.strip()


class ModelBinding(_StrictRequest):
    provider_id: ShortId
    model_id: str = Field(min_length=1, max_length=128)
    channel_id: str | None = Field(default=None, pattern=r"^[a-zA-Z0-9._-]{1,64}$")
    reasoning_default: Literal["quick", "deep"] = "quick"


class BotCapabilities(_StrictRequest):
    deep_think: bool = False
    web: bool = False
    canvas: bool = False
    connectors: bool = False


class RoutineSpec(_StrictRequest):
    enabled: Literal[False] = False
    timezone: str = Field(default="UTC", min_length=1, max_length=64)
    schedule: str = Field(pattern=r"^(daily|weekly [1-7]) ([01][0-9]|2[0-3]):[0-5][0-9]$")
    conversation_id: ShortId | None = None
    brief: str = Field(default="", max_length=2000)

    @field_validator("timezone")
    @classmethod
    def validate_timezone(cls, value: str) -> str:
        if value == "UTC":
            return value
        try:
            ZoneInfo(value)
        except (ValueError, ZoneInfoNotFoundError) as exc:
            raise ValueError("Choose an available IANA timezone or UTC") from exc
        return value


class BotConfigFields(_StrictRequest):
    enabled: bool = True
    avatar_shape: AvatarShape = "squircle"
    avatar_tone: AvatarTone = "inherit"
    duties: list[CharterLine] = Field(default_factory=list, max_length=12)
    output_standards: list[CharterLine] = Field(default_factory=list, max_length=12)
    stop_rules: list[StopRuleItem] = Field(default_factory=list, max_length=12)
    execution_policy: ExecutionPolicy = "ask"
    binding: ModelBinding | None = None
    capabilities: BotCapabilities = Field(default_factory=BotCapabilities)
    trigger_modes: list[TriggerMode] = Field(default_factory=lambda: ["mention", "coordinator_dispatch"], max_length=4)
    is_coordinator: bool = False
    routine_spec: RoutineSpec | None = None
    pinned_in_nav: bool = False

    @field_validator("duties", "output_standards")
    @classmethod
    def normalize_lines(cls, value: list[str]) -> list[str]:
        return list(dict.fromkeys(line.strip() for line in value if line.strip()))

    @field_validator("trigger_modes")
    @classmethod
    def normalize_triggers(cls, value: list[TriggerMode]) -> list[TriggerMode]:
        return list(dict.fromkeys(value))

    @field_validator("stop_rules")
    @classmethod
    def unique_stop_rules(cls, value: list[StopRuleItem]) -> list[StopRuleItem]:
        if len({rule.id for rule in value}) != len(value):
            raise ValueError("Stop rule IDs must be unique")
        return value


class BotCreateRequest(BotConfigFields):
    name: str = Field(min_length=1, max_length=60)
    engine_id: str = Field(min_length=1, max_length=64)
    model_label: str = Field(default="", max_length=120)
    role_title: str = Field(default="", max_length=80)
    signature: str = Field(default="", max_length=200)
    style_key: str = Field(default="温和思辨", min_length=1, max_length=40)
    private_prompt: str = Field(default="", max_length=8_000)
    avatar_kind: AvatarKind = "default"
    avatar_preset: AvatarPreset | None = None
    avatar_asset_id: str | None = Field(default=None, max_length=64)

    @field_validator("name", "engine_id", "style_key")
    @classmethod
    def _strip_required(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("Field cannot be empty or whitespace")
        return stripped

    @model_validator(mode="after")
    def _validate_avatar_fields(self) -> BotCreateRequest:
        if self.avatar_kind == "default":
            if self.avatar_preset is not None or self.avatar_asset_id is not None:
                raise ValueError("Default avatar cannot specify preset or asset")
        elif self.avatar_kind == "preset":
            if not self.avatar_preset or self.avatar_asset_id is not None:
                raise ValueError("Preset avatar requires avatar_preset without avatar_asset_id")
        elif self.avatar_kind == "image":
            if not self.avatar_asset_id or self.avatar_preset is not None:
                raise ValueError("Image avatar requires avatar_asset_id without avatar_preset")
        return self


class BotUpdateRequest(BotConfigFields):
    expected_updated_at: str | None = Field(default=None, max_length=64)
    name: str | None = Field(default=None, min_length=1, max_length=60)
    engine_id: str | None = Field(default=None, min_length=1, max_length=64)
    model_label: str | None = Field(default=None, max_length=120)
    role_title: str | None = Field(default=None, max_length=80)
    signature: str | None = Field(default=None, max_length=200)
    style_key: str | None = Field(default=None, min_length=1, max_length=40)
    private_prompt: str | None = Field(default=None, max_length=8_000)
    avatar_kind: AvatarKind | None = None
    avatar_preset: AvatarPreset | None = None
    avatar_asset_id: str | None = Field(default=None, max_length=64)

    @field_validator("name", "engine_id", "style_key")
    @classmethod
    def _strip_optional(cls, value: str | None) -> str | None:
        if value is None:
            return None
        stripped = value.strip()
        if not stripped:
            raise ValueError("Field cannot be empty or whitespace")
        return stripped


class BotResponse(BotConfigFields):
    id: str
    name: str
    engine_id: str
    model_label: str
    role_title: str
    signature: str
    style_key: str
    private_prompt: str
    avatar_kind: AvatarKind
    avatar_preset: AvatarPreset | None = None
    avatar_asset_id: str | None = None
    avatar_url: str | None = None
    is_default: bool
    dm_conversation_id: str | None = None
    created_at: str
    updated_at: str


class SharedConnectorSummary(BaseModel):
    id: str
    name: str
    transport: str
    enabled: bool
    connection_status: str
    allowed_tools: list[str]


class SharedToolRef(BaseModel):
    source: ToolSource
    connector_id: str | None = None
    connector_name: str
    tool_name: str
    description: str = ""
    enabled: bool
    allowed: bool
    risk: ToolRisk
    effect: ToolEffect


class SharedToolsCatalogResponse(BaseModel):
    connectors: list[SharedConnectorSummary]
    tools: list[SharedToolRef]


class BotToolPolicyInput(_StrictRequest):
    source: ToolSource
    connector_id: ShortId | None = None
    tool_name: str = Field(min_length=1, max_length=256)
    enabled: bool = True
    policy_override: ExecutionPolicy | None = None

    @model_validator(mode="after")
    def validate_source(self) -> BotToolPolicyInput:
        if (self.connector_id is None) != (self.source == "builtin"):
            raise ValueError("A connector ID is required only for MCP tools")
        return self


class BotToolPoliciesUpdateRequest(_StrictRequest):
    policies: list[BotToolPolicyInput] = Field(max_length=256)
    expected_updated_at: str | None = Field(default=None, max_length=64)


class BotToolPolicyItem(BotToolPolicyInput):
    effective_decision: EffectiveToolDecision
    effective_reason: str
    updated_at: str


class BotToolPoliciesResponse(BaseModel):
    bot_id: str
    execution_policy: ExecutionPolicy
    updated_at: str
    policies: list[BotToolPolicyItem]


class StudioSettingsResponse(BaseModel):
    default_collaboration_mode: CollaborationMode
    max_auto_turns: int
    coordinator_bot_id: str | None
    pipeline_bot_ids: list[str]
    nav_items: list[str]
    updated_at: str


class StudioSettingsUpdateRequest(_StrictRequest):
    default_collaboration_mode: CollaborationMode = "coordinator"
    max_auto_turns: int = Field(default=6, ge=1, le=12, strict=True)
    coordinator_bot_id: ShortId | None = None
    pipeline_bot_ids: list[ShortId] = Field(default_factory=list, max_length=12)
    nav_items: list[str] = Field(default_factory=lambda: ["chat", "bots", "groups", "artifacts"], min_length=2, max_length=5)
    expected_updated_at: str | None = Field(default=None, max_length=64)

    @field_validator("nav_items", "pipeline_bot_ids")
    @classmethod
    def require_unique(cls, value: list[str]) -> list[str]:
        if len(set(value)) != len(value):
            raise ValueError("Entries must be unique")
        return value


class AvatarUploadResponse(BaseModel):
    id: str
    content_type: str
    byte_size: int
    sha256: str
    url: str
    created_at: str


class MediaUploadResponse(BaseModel):
    id: str
    content_type: str
    byte_size: int
    sha256: str
    url: str
    created_at: str


class DirectConversationCreateRequest(_StrictRequest):
    title: str | None = Field(default=None, max_length=80)


class ConversationUpdateRequest(_StrictRequest):
    name: str = Field(min_length=1, max_length=80)

    @field_validator("name")
    @classmethod
    def _strip_name(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("Conversation name cannot be empty")
        return stripped


class GroupCreateRequest(_StrictRequest):
    name: str = Field(min_length=1, max_length=80)
    member_bot_ids: list[str] = Field(min_length=2, max_length=24)

    @field_validator("name")
    @classmethod
    def _strip_name(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("Group name cannot be empty")
        return stripped


class GroupMembersUpdateRequest(_StrictRequest):
    member_bot_ids: list[str] = Field(min_length=2, max_length=24)


class ConversationResponse(BaseModel):
    id: str
    kind: ConversationKind
    name: str
    direct_bot_id: str | None = None
    member_bot_ids: list[str]
    created_at: str
    updated_at: str


class PublicStepItem(_StrictRequest):
    label: str = Field(min_length=1, max_length=120)
    detail: str = Field(default="", max_length=500)
    status: StepStatus = "done"
    duration_ms: int | None = Field(default=None, ge=0, le=3_600_000)


class AttachmentMeta(_StrictRequest):
    name: str = Field(min_length=1, max_length=255)
    kind: str = Field(default="file", min_length=1, max_length=40)
    size_bytes: int | None = Field(default=None, ge=0)
    media_id: ShortId | None = None
    content_type: str | None = Field(default=None, max_length=64)
    url: str | None = Field(default=None, max_length=256)


class MessageCreateRequest(_StrictRequest):
    author_kind: AuthorKind = "user"
    author_bot_id: str | None = Field(default=None, max_length=64)
    text: str = Field(min_length=1, max_length=32_000)
    badge: str | None = Field(default=None, max_length=40)
    attachments: list[AttachmentMeta] = Field(default_factory=list, max_length=16)
    steps: list[PublicStepItem] = Field(default_factory=list, max_length=24)
    artifact_id: str | None = Field(default=None, max_length=64)

    @model_validator(mode="after")
    def _validate_author(self) -> MessageCreateRequest:
        if self.author_kind == "bot" and not self.author_bot_id:
            raise ValueError("author_bot_id is required when author_kind is 'bot'")
        if self.author_kind != "bot" and self.author_bot_id is not None:
            raise ValueError("author_bot_id is only allowed when author_kind is 'bot'")
        return self


class MessageResponse(BaseModel):
    run_id: str | None = None
    turn_index: int | None = None
    parent_message_id: str | None = None
    thread_root_id: str | None = None
    thread_kind: Literal["main", "bot_thread", "handoff"] = "main"
    visibility: Literal["primary", "thread_collapsed"] = "primary"
    group_key: str | None = None
    status_cue: Literal["planning", "thinking", "handoff", "awaiting_approval", "stopped"] | None = None
    triggered_by: Literal["user", "mention", "coordinator", "pipeline", "routine"] | None = None
    id: str
    conversation_id: str
    author_kind: AuthorKind
    author_bot_id: str | None = None
    text: str
    badge: str | None = None
    attachments: list[AttachmentMeta] = Field(default_factory=list)
    steps: list[PublicStepItem] = Field(default_factory=list)
    artifact_id: str | None = None
    approval_id: str | None = None
    source_forward_id: str | None = None
    created_at: str


class MemoryUpdateRequest(_StrictRequest):
    content: str = Field(max_length=20_000)


class MemoryResponse(BaseModel):
    conversation_id: str
    scope: MemoryScope
    content: str
    updated_at: str


class ArtifactCreateRequest(_StrictRequest):
    title: str = Field(min_length=1, max_length=160)
    content: str = Field(min_length=1, max_length=120_000)
    instruction: str = Field(default="", max_length=1_000)

    @field_validator("title")
    @classmethod
    def _strip_title(cls, value: str) -> str:
        stripped = value.strip()
        if not stripped:
            raise ValueError("Artifact title cannot be empty")
        return stripped


class ArtifactReviseRequest(_StrictRequest):
    content: str = Field(min_length=1, max_length=120_000)
    instruction: str = Field(default="", max_length=1_000)
    title: str | None = Field(default=None, min_length=1, max_length=160)


class ArtifactSelectVersionRequest(_StrictRequest):
    version_number: int = Field(ge=1, le=10_000)


class ArtifactVersionResponse(BaseModel):
    id: str
    version_number: int
    version_label: str
    content: str
    instruction: str
    created_at: str


class ArtifactResponse(BaseModel):
    id: str
    conversation_id: str
    title: str
    active_version: int
    versions: list[ArtifactVersionResponse]
    created_at: str
    updated_at: str


class ForwardPreviewRequest(_StrictRequest):
    source_conversation_id: str = Field(min_length=1, max_length=64)
    source_message_id: str = Field(min_length=1, max_length=64)
    target_conversation_id: str = Field(min_length=1, max_length=64)


class ForwardPreviewResponse(BaseModel):
    confirmation_id: str
    source_conversation_id: str
    source_message_id: str
    target_conversation_id: str
    preview_text: str
    content_sha256: str
    status: ForwardStatus
    expires_at: str
    excluded_fields: list[str]


class ForwardConfirmRequest(_StrictRequest):
    idempotency_key: str = Field(min_length=8, max_length=128)


class ForwardConfirmResponse(BaseModel):
    confirmation_id: str
    status: ForwardStatus
    idempotent_replay: bool
    message: MessageResponse


class ApprovalCreateRequest(_StrictRequest):
    action_type: str = Field(min_length=1, max_length=80)
    summary: str = Field(min_length=1, max_length=500)
    risk_level: RiskLevel = "high"
    message_id: str | None = Field(default=None, max_length=64)


class ApprovalDecideRequest(_StrictRequest):
    decision: ApprovalDecision


class ApprovalResponse(BaseModel):
    run_id: str | None = None
    turn_index: int | None = None
    bot_id: str | None = None
    matched_rule_key: StopRuleMatchKey | None = None
    tool_name: str | None = None
    args_preview: str | None = None
    expires_at: str | None = None
    id: str
    conversation_id: str
    message_id: str | None = None
    action_type: str
    summary: str
    risk_level: RiskLevel
    status: ApprovalStatus
    decided_by_actor_id: str | None = None
    decided_at: str | None = None
    created_at: str


class StudioBootstrapResponse(BaseModel):
    bots: list[BotResponse]
    conversations: list[ConversationResponse]


RunStatus = Literal["queued", "running", "awaiting_approval", "completed", "max_turns_reached", "aborted", "failed"]
TurnRole = Literal["coordinator_plan", "specialist", "pipeline_step", "mention_reply", "coordinator_summary"]


class GroupOrchestrationUpdateRequest(_StrictRequest):
    mode: CollaborationMode
    coordinator_bot_id: ShortId | None = None
    pipeline_bot_ids: list[ShortId] | None = Field(default=None, max_length=12)
    max_turns: int | None = Field(default=None, ge=1, le=12, strict=True)


class GroupOrchestrationResponse(BaseModel):
    mode: CollaborationMode
    coordinator_bot_id: str | None
    pipeline_bot_ids: list[str]
    max_turns: int


class EchoArguments(_StrictRequest):
    message: str = Field(min_length=1, max_length=2000)


class StudioToolRequest(_StrictRequest):
    source: Literal["builtin"]
    tool_name: Literal["system.echo"]
    arguments: EchoArguments


class OrchestrationRunCreateRequest(_StrictRequest):
    text: str = Field(min_length=1, max_length=32000)
    mentioned_bot_ids: list[ShortId] = Field(default_factory=list, max_length=24)
    mode: CollaborationMode | None = None
    max_turns: int | None = Field(default=None, ge=1, le=12, strict=True)
    attachments: list[AttachmentMeta] = Field(default_factory=list, max_length=16)
    idempotency_key: str | None = Field(default=None, min_length=8, max_length=128)
    tool_request: StudioToolRequest | None = None
    proposal_gate: StopRuleMatchKey | None = None

    @field_validator("text")
    @classmethod
    def require_text(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Message cannot be blank")
        return value.strip()


class OrchestrationTurnResponse(BaseModel):
    turn_index: int
    bot_id: str
    role: TurnRole
    status: str
    input_message_id: str | None
    result_message_id: str | None
    approval_id: str | None


class OrchestrationRunResponse(BaseModel):
    id: str
    conversation_id: str
    root_message_id: str
    mode: CollaborationMode
    max_turns: int
    current_turn: int
    status: RunStatus
    abort_requested: bool
    active_bot_id: str | None
    status_text: str
    pending_approval_id: str | None
    turns: list[OrchestrationTurnResponse]
    created_at: str
    updated_at: str


class OrchestrationStartResponse(BaseModel):
    run: OrchestrationRunResponse
    user_message: MessageResponse
    idempotent_replay: bool = False

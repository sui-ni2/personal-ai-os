from __future__ import annotations

import threading
from typing import Callable, NoReturn, TypeVar

from fastapi import APIRouter, HTTPException, Query, Request, Response
from fastapi.responses import StreamingResponse
from starlette.concurrency import run_in_threadpool

from .auth import require_browser_confirmation
from .routes import runtime_from
from .studio_v2_db import StudioV2Database
from .studio_v2_orchestration import StudioOrchestrationEngine, StudioRunHub
from .studio_v2_schemas import (
    ApprovalCreateRequest,
    ApprovalDecideRequest,
    ApprovalResponse,
    ArtifactCreateRequest,
    ArtifactResponse,
    ArtifactReviseRequest,
    ArtifactSelectVersionRequest,
    AvatarUploadResponse,
    BotCreateRequest,
    BotResponse,
    BotUpdateRequest,
    ConversationResponse,
    ConversationUpdateRequest,
    DirectConversationCreateRequest,
    ForwardConfirmRequest,
    ForwardConfirmResponse,
    ForwardPreviewRequest,
    ForwardPreviewResponse,
    GroupCreateRequest,
    GroupMembersUpdateRequest,
    MediaUploadResponse,
    MemoryResponse,
    MemoryUpdateRequest,
    MessageCreateRequest,
    MessageResponse,
    StudioBootstrapResponse,
    BotToolPoliciesResponse,
    BotToolPoliciesUpdateRequest,
    SharedToolsCatalogResponse,
    StudioSettingsResponse,
    StudioSettingsUpdateRequest,
    GroupOrchestrationResponse,
    GroupOrchestrationUpdateRequest,
    OrchestrationRunCreateRequest,
    OrchestrationRunResponse,
    OrchestrationStartResponse,
)
from .studio_v2_service import (
    MAX_AVATAR_BYTES,
    MAX_MEDIA_BYTES,
    StudioConflictError,
    StudioError,
    StudioNotFoundError,
    StudioPayloadTooLargeError,
    StudioUnsupportedMediaTypeError,
    StudioV2Service,
    StudioValidationError,
)


router = APIRouter(prefix="/api/v2/studio", tags=["studio-v2"])
_T = TypeVar("_T")


def _studio_db(request: Request) -> StudioV2Database:
    runtime = runtime_from(request)
    lock: threading.Lock | None = getattr(request.app.state, "studio_v2_lock", None)
    if lock is None:
        lock = threading.Lock()
        request.app.state.studio_v2_lock = lock
    with lock:
        db: StudioV2Database | None = getattr(request.app.state, "studio_v2_db", None)
        expected_path = runtime.settings.data_dir / "studio_v2.db"
        if (
            db is None
            or db.path != expected_path
            or db.tenant_id != runtime.database.tenant_id
            or db.owner_actor_id != runtime.database.actor_id
        ):
            db = StudioV2Database(
                expected_path,
                tenant_id=runtime.database.tenant_id,
                owner_actor_id=runtime.database.actor_id,
            )
            db.migrate()
            request.app.state.studio_v2_db = db
    return db


def _service(request: Request) -> StudioV2Service:
    runtime = runtime_from(request)
    return StudioV2Service(_studio_db(request), data_dir=runtime.settings.data_dir, runtime=runtime)


def _raise_http_for_studio_error(exc: StudioError) -> NoReturn:
    if isinstance(exc, StudioNotFoundError):
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    if isinstance(exc, StudioConflictError):
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    if isinstance(exc, StudioPayloadTooLargeError):
        raise HTTPException(status_code=413, detail=str(exc)) from exc
    if isinstance(exc, StudioUnsupportedMediaTypeError):
        raise HTTPException(status_code=415, detail=str(exc)) from exc
    if isinstance(exc, StudioValidationError):
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    raise HTTPException(status_code=400, detail=str(exc)) from exc


def _call_service(fn: Callable[[], _T]) -> _T:
    try:
        return fn()
    except StudioError as exc:
        _raise_http_for_studio_error(exc)


@router.post("/bootstrap", response_model=StudioBootstrapResponse)
def bootstrap_studio(request: Request) -> StudioBootstrapResponse:
    return _call_service(lambda: _service(request).bootstrap_defaults())


@router.get("/bots", response_model=list[BotResponse])
def list_bots(request: Request) -> list[BotResponse]:
    return _call_service(lambda: _service(request).list_bots())


@router.post("/bots", response_model=BotResponse, status_code=201)
def create_bot(payload: BotCreateRequest, request: Request) -> BotResponse:
    return _call_service(lambda: _service(request).create_bot(payload))


@router.get("/bots/{bot_id}", response_model=BotResponse)
def get_bot(bot_id: str, request: Request) -> BotResponse:
    return _call_service(lambda: _service(request).get_bot(bot_id))


@router.patch("/bots/{bot_id}", response_model=BotResponse)
def update_bot(bot_id: str, payload: BotUpdateRequest, request: Request) -> BotResponse:
    return _call_service(lambda: _service(request).update_bot(bot_id, payload))


@router.post("/bots/{bot_id}/duplicate", response_model=BotResponse, status_code=201)
def duplicate_bot(bot_id: str, request: Request) -> BotResponse:
    return _call_service(lambda: _service(request).duplicate_bot(bot_id))


@router.delete("/bots/{bot_id}")
def delete_bot(bot_id: str, request: Request) -> dict[str, str]:
    require_browser_confirmation(request, runtime_from(request).settings)
    return _call_service(lambda: _service(request).delete_bot(bot_id))


@router.get("/shared-tools", response_model=SharedToolsCatalogResponse)
def list_shared_tools(request: Request) -> SharedToolsCatalogResponse:
    return _call_service(lambda: _service(request).list_shared_tools())


@router.get("/bots/{bot_id}/tool-policies", response_model=BotToolPoliciesResponse)
def get_bot_tool_policies(bot_id: str, request: Request) -> BotToolPoliciesResponse:
    return _call_service(lambda: _service(request).get_bot_tool_policies(bot_id))


@router.put("/bots/{bot_id}/tool-policies", response_model=BotToolPoliciesResponse)
def put_bot_tool_policies(bot_id: str, payload: BotToolPoliciesUpdateRequest, request: Request) -> BotToolPoliciesResponse:
    require_browser_confirmation(request, runtime_from(request).settings)
    return _call_service(lambda: _service(request).put_bot_tool_policies(bot_id, payload))


@router.get("/settings", response_model=StudioSettingsResponse)
def get_studio_settings(request: Request) -> StudioSettingsResponse:
    return _call_service(lambda: _service(request).get_studio_settings())


@router.patch("/settings", response_model=StudioSettingsResponse)
def update_studio_settings(payload: StudioSettingsUpdateRequest, request: Request) -> StudioSettingsResponse:
    return _call_service(lambda: _service(request).update_studio_settings(payload))


@router.post("/avatars", response_model=AvatarUploadResponse, status_code=201)
async def upload_avatar(request: Request) -> AvatarUploadResponse:
    raw_length = request.headers.get("content-length")
    if raw_length is not None:
        try:
            declared_length = int(raw_length)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail="Invalid Content-Length header") from exc
        if declared_length > MAX_AVATAR_BYTES:
            raise HTTPException(
                status_code=413,
                detail=f"Avatar exceeds maximum allowed size of {MAX_AVATAR_BYTES} bytes",
            )
    chunks: list[bytes] = []
    total = 0
    async for chunk in request.stream():
        total += len(chunk)
        if total > MAX_AVATAR_BYTES:
            raise HTTPException(
                status_code=413,
                detail=f"Avatar exceeds maximum allowed size of {MAX_AVATAR_BYTES} bytes",
            )
        chunks.append(chunk)
    raw_bytes = b"".join(chunks)
    content_type = request.headers.get("content-type")
    return _call_service(lambda: _service(request).upload_avatar(raw_bytes, content_type))


@router.get("/avatars/{avatar_id}")
def get_avatar(avatar_id: str, request: Request) -> Response:
    content_type, data = _call_service(lambda: _service(request).get_avatar_file(avatar_id))
    return Response(
        content=data,
        media_type=content_type,
        headers={
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "private, max-age=300",
            "Content-Disposition": "inline",
        },
    )


@router.delete("/avatars/{avatar_id}")
def delete_avatar(avatar_id: str, request: Request) -> dict[str, str]:
    return _call_service(lambda: _service(request).delete_avatar(avatar_id))


async def _read_bounded_body(request: Request, *, max_bytes: int, label: str) -> bytes:
    raw_length = request.headers.get("content-length")
    if raw_length is not None:
        try:
            declared_length = int(raw_length)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail="Invalid Content-Length header") from exc
        if declared_length > max_bytes:
            raise HTTPException(
                status_code=413,
                detail=f"{label} exceeds maximum allowed size of {max_bytes} bytes",
            )
    chunks: list[bytes] = []
    total = 0
    async for chunk in request.stream():
        total += len(chunk)
        if total > max_bytes:
            raise HTTPException(
                status_code=413,
                detail=f"{label} exceeds maximum allowed size of {max_bytes} bytes",
            )
        chunks.append(chunk)
    return b"".join(chunks)


@router.post("/media", response_model=MediaUploadResponse, status_code=201)
async def upload_media(request: Request) -> MediaUploadResponse:
    raw_bytes = await _read_bounded_body(
        request, max_bytes=MAX_MEDIA_BYTES, label="Media attachment"
    )
    content_type = request.headers.get("content-type")
    return _call_service(lambda: _service(request).upload_media(raw_bytes, content_type))


@router.get("/media/{media_id}")
def get_media(media_id: str, request: Request) -> Response:
    content_type, data = _call_service(lambda: _service(request).get_media_file(media_id))
    return Response(
        content=data,
        media_type=content_type,
        headers={
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "private, max-age=300",
            "Content-Disposition": "inline",
        },
    )


@router.delete("/media/{media_id}")
def delete_media(media_id: str, request: Request) -> dict[str, str]:
    require_browser_confirmation(request, runtime_from(request).settings)
    return _call_service(lambda: _service(request).delete_media(media_id))


@router.get("/conversations", response_model=list[ConversationResponse])
def list_conversations(request: Request) -> list[ConversationResponse]:
    return _call_service(lambda: _service(request).list_conversations())


@router.post("/bots/{bot_id}/conversations", response_model=ConversationResponse, status_code=201)
def create_direct_conversation(
    bot_id: str, payload: DirectConversationCreateRequest, request: Request
) -> ConversationResponse:
    return _call_service(lambda: _service(request).create_direct_conversation(bot_id, payload))


@router.get("/conversations/{conversation_id}", response_model=ConversationResponse)
def get_conversation(conversation_id: str, request: Request) -> ConversationResponse:
    return _call_service(lambda: _service(request).get_conversation(conversation_id))


@router.patch("/conversations/{conversation_id}", response_model=ConversationResponse)
def update_conversation(
    conversation_id: str, payload: ConversationUpdateRequest, request: Request
) -> ConversationResponse:
    return _call_service(lambda: _service(request).update_conversation(conversation_id, payload))


@router.delete("/conversations/{conversation_id}")
def delete_conversation(conversation_id: str, request: Request) -> dict[str, str]:
    require_browser_confirmation(request, runtime_from(request).settings)
    return _call_service(lambda: _service(request).delete_conversation(conversation_id))


@router.post("/groups", response_model=ConversationResponse, status_code=201)
def create_group(payload: GroupCreateRequest, request: Request) -> ConversationResponse:
    return _call_service(lambda: _service(request).create_group(payload))


@router.put("/groups/{conversation_id}/members", response_model=ConversationResponse)
def update_group_members(
    conversation_id: str, payload: GroupMembersUpdateRequest, request: Request
) -> ConversationResponse:
    return _call_service(lambda: _service(request).update_group_members(conversation_id, payload))


@router.get("/conversations/{conversation_id}/messages", response_model=list[MessageResponse])
def list_messages(conversation_id: str, request: Request, thread_root_id: str | None = None,
                  include_threads: bool = True) -> list[MessageResponse]:
    return _call_service(lambda: _service(request).list_messages(conversation_id, thread_root_id=thread_root_id, include_threads=include_threads))


@router.post(
    "/conversations/{conversation_id}/messages",
    response_model=MessageResponse,
    status_code=201,
)
def create_message(
    conversation_id: str, payload: MessageCreateRequest, request: Request
) -> MessageResponse:
    return _call_service(lambda: _service(request).create_message(conversation_id, payload))


@router.get("/conversations/{conversation_id}/direct-memory", response_model=MemoryResponse)
def get_direct_memory(conversation_id: str, request: Request) -> MemoryResponse:
    return _call_service(lambda: _service(request).get_direct_memory(conversation_id))


@router.put("/conversations/{conversation_id}/direct-memory", response_model=MemoryResponse)
def put_direct_memory(
    conversation_id: str, payload: MemoryUpdateRequest, request: Request
) -> MemoryResponse:
    return _call_service(lambda: _service(request).put_direct_memory(conversation_id, payload))


@router.get("/conversations/{conversation_id}/group-memory", response_model=MemoryResponse)
def get_group_memory(conversation_id: str, request: Request) -> MemoryResponse:
    return _call_service(lambda: _service(request).get_group_memory(conversation_id))


@router.put("/conversations/{conversation_id}/group-memory", response_model=MemoryResponse)
def put_group_memory(
    conversation_id: str, payload: MemoryUpdateRequest, request: Request
) -> MemoryResponse:
    return _call_service(lambda: _service(request).put_group_memory(conversation_id, payload))


@router.get("/conversations/{conversation_id}/artifacts", response_model=list[ArtifactResponse])
def list_artifacts(conversation_id: str, request: Request) -> list[ArtifactResponse]:
    return _call_service(lambda: _service(request).list_artifacts(conversation_id))


@router.post(
    "/conversations/{conversation_id}/artifacts",
    response_model=ArtifactResponse,
    status_code=201,
)
def create_artifact(
    conversation_id: str, payload: ArtifactCreateRequest, request: Request
) -> ArtifactResponse:
    return _call_service(lambda: _service(request).create_artifact(conversation_id, payload))


@router.get(
    "/conversations/{conversation_id}/artifacts/{artifact_id}",
    response_model=ArtifactResponse,
)
def get_artifact(
    conversation_id: str, artifact_id: str, request: Request
) -> ArtifactResponse:
    return _call_service(lambda: _service(request).get_artifact(conversation_id, artifact_id))


@router.post(
    "/conversations/{conversation_id}/artifacts/{artifact_id}/versions",
    response_model=ArtifactResponse,
    status_code=201,
)
def revise_artifact(
    conversation_id: str,
    artifact_id: str,
    payload: ArtifactReviseRequest,
    request: Request,
) -> ArtifactResponse:
    return _call_service(
        lambda: _service(request).revise_artifact(conversation_id, artifact_id, payload)
    )


@router.post(
    "/conversations/{conversation_id}/artifacts/{artifact_id}/select-version",
    response_model=ArtifactResponse,
)
def select_artifact_version(
    conversation_id: str,
    artifact_id: str,
    payload: ArtifactSelectVersionRequest,
    request: Request,
) -> ArtifactResponse:
    return _call_service(
        lambda: _service(request).select_artifact_version(conversation_id, artifact_id, payload)
    )


@router.post("/forwards/preview", response_model=ForwardPreviewResponse, status_code=201)
def preview_forward(payload: ForwardPreviewRequest, request: Request) -> ForwardPreviewResponse:
    return _call_service(lambda: _service(request).preview_forward(payload))


@router.post("/forwards/{confirmation_id}/confirm", response_model=ForwardConfirmResponse)
def confirm_forward(
    confirmation_id: str, payload: ForwardConfirmRequest, request: Request
) -> ForwardConfirmResponse:
    require_browser_confirmation(request, runtime_from(request).settings)
    return _call_service(
        lambda: _service(request).confirm_forward(confirmation_id, payload.idempotency_key)
    )


@router.post("/forwards/{confirmation_id}/cancel")
def cancel_forward(confirmation_id: str, request: Request) -> dict[str, str]:
    return _call_service(lambda: _service(request).cancel_forward(confirmation_id))


@router.get("/conversations/{conversation_id}/approvals", response_model=list[ApprovalResponse])
def list_approvals(conversation_id: str, request: Request) -> list[ApprovalResponse]:
    return _call_service(lambda: _service(request).list_approvals(conversation_id))


@router.post(
    "/conversations/{conversation_id}/approvals",
    response_model=ApprovalResponse,
    status_code=201,
)
def create_approval(
    conversation_id: str, payload: ApprovalCreateRequest, request: Request
) -> ApprovalResponse:
    return _call_service(lambda: _service(request).create_approval(conversation_id, payload))


@router.post("/approvals/{approval_id}/decide", response_model=ApprovalResponse)
async def decide_approval(
    approval_id: str, payload: ApprovalDecideRequest, request: Request
) -> ApprovalResponse:
    require_browser_confirmation(request, runtime_from(request).settings)
    engine = await _run_engine(request)
    result, run_id = await run_in_threadpool(_call_service, lambda: engine.decide(approval_id, payload))
    if result is None:
        return await run_in_threadpool(_call_service, lambda: engine.service.decide_approval(approval_id, payload))
    if run_id:
        hub = _run_hub(request)
        hub.publish(engine,run_id,"approval.resolved",{"approval_id":approval_id,"status":result.status})
        if result.status == "approved":
            hub.launch(engine,run_id)
        else:
            hub.publish(engine,run_id,"run.state",engine.get(run_id).model_dump(mode="json"))
    return result


def _run_hub(request: Request) -> StudioRunHub:
    hub = getattr(request.app.state, "studio_v2_hub", None)
    if hub is None:
        hub = request.app.state.studio_v2_hub = StudioRunHub()
    return hub


async def _run_engine(request: Request) -> StudioOrchestrationEngine:
    return StudioOrchestrationEngine(await run_in_threadpool(_service, request))


@router.get("/conversations/{conversation_id}/orchestration", response_model=GroupOrchestrationResponse)
def get_group_orchestration(conversation_id: str, request: Request):
    return _call_service(lambda: StudioOrchestrationEngine(_service(request)).get_group(conversation_id))


@router.put("/conversations/{conversation_id}/orchestration", response_model=GroupOrchestrationResponse)
def put_group_orchestration(conversation_id: str, payload: GroupOrchestrationUpdateRequest, request: Request):
    return _call_service(lambda: StudioOrchestrationEngine(_service(request)).put_group(conversation_id,payload))


@router.post("/conversations/{conversation_id}/runs", response_model=OrchestrationStartResponse, status_code=201)
async def start_run(conversation_id: str, payload: OrchestrationRunCreateRequest, request: Request):
    if payload.tool_request:
        require_browser_confirmation(request, runtime_from(request).settings)
    engine = await _run_engine(request)
    result = await run_in_threadpool(_call_service, lambda: engine.start(conversation_id,payload))
    if result.run.status == "queued":
        _run_hub(request).launch(engine,result.run.id)
    return result


@router.get("/conversations/{conversation_id}/runs/active", response_model=OrchestrationRunResponse | None)
async def active_run(conversation_id: str, request: Request):
    engine = await _run_engine(request)
    result = await run_in_threadpool(_call_service, lambda: engine.active(conversation_id))
    return _run_hub(request).recover(engine,result.id) if result else None


@router.get("/runs/{run_id}", response_model=OrchestrationRunResponse)
async def get_run(run_id: str, request: Request):
    engine = await _run_engine(request)
    return _call_service(lambda: _run_hub(request).recover(engine,run_id))


@router.post("/runs/{run_id}/stop", response_model=OrchestrationRunResponse)
async def stop_run(run_id: str, request: Request):
    engine = await _run_engine(request)
    return _call_service(lambda: _run_hub(request).stop(engine,run_id))


@router.get("/runs/{run_id}/events")
async def run_events(run_id: str, request: Request, after: int = Query(default=0,ge=0)):
    engine = await _run_engine(request)
    _call_service(lambda: engine.get(run_id))
    return StreamingResponse(_run_hub(request).stream(engine,run_id,after),media_type="text/event-stream",
        headers={"Cache-Control":"no-cache, no-transform","X-Accel-Buffering":"no"})

"use client";

import Link from "next/link";
import {
  ArrowLeft, BookOpen, Cable, Check, ChevronDown, Copy, EyeOff, Menu, MoreHorizontal,
  PanelLeft, Pin, Plus, Search, SlidersHorizontal, Square, SquarePen, Trash2, Users, X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { ErrorState, LoadingState } from "@/components/ui-states";
import { apiJson } from "@/lib/api";
import {
  bootstrapStudio, cancelStudioForward, confirmStudioForward, createBotConversation, createStudioArtifact,
  createStudioGroup, createStudioBot, decideStudioApproval, deleteStudioConversation, duplicateStudioBot,
  getActiveStudioRun, getStudioSharedTools, listStudioApprovals,
  listStudioArtifacts, listStudioConversations, listStudioMessages, previewStudioForward, reviseStudioArtifact,
  selectStudioArtifactVersion, startStudioRun, stopStudioRun, streamStudioRunEvents,
  updateStudioBot, updateStudioGroupMembers, type StudioApproval, type StudioApprovalDecision,
  type StudioArtifact, type StudioBot, type StudioConversation, type StudioExecutionPolicy,
  type StudioForwardPreview, type StudioMessage,
  type StudioOrchestrationRun, type StudioProvider, type StudioSharedTools, type StudioStartRunPayload,
} from "@/lib/studio-v2-api";
import { setThemePreference, useTheme, type ThemePreference } from "@/lib/theme";
import { MessageStream, type LiveReply } from "./message-stream";
import { emptyComposerDraft, PillComposer, type ComposerDraft, type HandoffBanner } from "./pill-composer";
import {
  BotMascot, buildChannelCatalog, findValidBinding, GroupMascotStack, isBotProviderConfigured, loadStudioUiPrefs,
  MASCOT_SWATCHES, resolveBotMascot, resolveBotScreenEnabled, saveStudioUiPrefs, emptyUiPrefs,
  type MascotShapeId, type StudioMascotPref, type StudioUiPrefs,
} from "./studio-mascot";
import {
  AuthOptionsSheet, BotConfigSheet, ConnectorsSheet, CreateBotModal, GroupSheet,
  HandoffSheet, ManuscriptSheet,
} from "./studio-sheets";

const previewMode = process.env.NEXT_PUBLIC_PERSONAL_AI_OS_MOBILE_PREVIEW === "true";

type StudioOverlay =
  | null | "drawer" | "switcher" | "plusMenu" | "createBot" | "botCard"
  | "authOptions" | "groupCard" | "newGroup" | "connectors" | "handoff" | "manuscript";

export function StudioShowcase() {
  const { preference } = useTheme();
  const [bots, setBots] = useState<Record<string, StudioBot>>({});
  const [conversations, setConversations] = useState<StudioConversation[]>([]);
  const [catalog, setCatalog] = useState<StudioSharedTools>({ connectors: [], tools: [] });
  const [providers, setProviders] = useState<StudioProvider[]>([]);

  const [view, setView] = useState<"hub" | "chat">("hub");
  const [activeId, setActiveId] = useState("");
  const [sidebarExpanded, setSidebarExpanded] = useState(true);
  const [overlay, setOverlay] = useState<StudioOverlay>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [sideQuery, setSideQuery] = useState("");
  const [openHubMenuKey, setOpenHubMenuKey] = useState<string | null>(null);
  const [hiddenOpen, setHiddenOpen] = useState(false);

  const [uiPrefs, setUiPrefs] = useState<StudioUiPrefs>(emptyUiPrefs);
  const [messages, setMessages] = useState<Record<string, StudioMessage[]>>({});
  const [artifacts, setArtifacts] = useState<Record<string, StudioArtifact>>({});
  const [approvals, setApprovals] = useState<Record<string, StudioApproval>>({});
  const [runs, setRuns] = useState<Record<string, StudioOrchestrationRun | null>>({});
  const [live, setLive] = useState<Record<string, LiveReply | null>>({});
  // Uploads outlive the composer when the user returns to the hub or switches rooms.
  const [captureRooms, setCaptureRooms] = useState<Set<string>>(() => new Set());
  const [drafts, setDrafts] = useState<Record<string, ComposerDraft>>({});
  const [handoffs, setHandoffs] = useState<Record<string, HandoffBanner | null>>({});
  const [forward, setForward] = useState<StudioForwardPreview | null>(null);
  const [activeArtifactId, setActiveArtifactId] = useState<string | undefined>(undefined);
  const [authTargetBotId, setAuthTargetBotId] = useState<string | null>(null);
  const [insertMentionSignal, setInsertMentionSignal] = useState<{ botId: string; nonce: number } | null>(null);
  const [handoffTarget, setHandoffTarget] = useState<StudioMessage | null>(null);

  const [toast, setToast] = useState("");
  const [loading, setLoading] = useState(!previewMode);
  const [loadError, setLoadError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);

  const streams = useRef<Record<string, AbortController>>({});
  const seqs = useRef<Record<string, number>>({});
  // Keep only in-flight/unacknowledged attempts, per room, for this mounted Studio.
  const sendAttempts = useRef(new Map<string, { payload: string; key: string }>());
  const toastTimer = useRef<number | null>(null);

  useEffect(() => {
    setUiPrefs(loadStudioUiPrefs());
    const controllers = streams.current;
    return () => {
      Object.values(controllers).forEach((c) => c.abort());
      if (toastTimer.current) window.clearTimeout(toastTimer.current);
    };
  }, []);

  useEffect(() => {
    if (!overlay) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOverlay(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [overlay]);

  function updateUiPrefs(updater: (prev: StudioUiPrefs) => StudioUiPrefs) {
    setUiPrefs((prev) => {
      const next = updater(prev);
      saveStudioUiPrefs(next);
      return next;
    });
  }

  function showToast(msg: string) {
    setToast(msg);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(""), 2400);
  }

  async function refreshAll(preferredId?: string) {
    setLoadError(false);
    const [boot, sharedCatalog, providerList] = await Promise.all([
      bootstrapStudio(),
      getStudioSharedTools().catch(() => ({ connectors: [], tools: [] })),
      apiJson<{ items: StudioProvider[] }>("/api/providers").catch(() => ({ items: [] })),
    ]);
    setBots(Object.fromEntries(boot.bots.map((item) => [item.id, item])));
    setConversations(boot.conversations);
    setCatalog(sharedCatalog);
    setProviders(providerList.items);
    setActiveId((current) => preferredId || (boot.conversations.some((item) => item.id === current) ? current : boot.conversations[0]?.id ?? ""));
    return boot;
  }

  useEffect(() => {
    if (previewMode) return;
    let alive = true;
    setLoading(true);
    void refreshAll()
      .catch(() => { if (alive) setLoadError(true); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [retry]);

  async function loadRoom(room: StudioConversation) {
    const [msgs, arts, apprs, activeRun] = await Promise.all([
      listStudioMessages(room.id),
      listStudioArtifacts(room.id),
      listStudioApprovals(room.id),
      getActiveStudioRun(room.id),
    ]);
    setMessages((old) => {
      const existing = old[room.id];
      if (
        existing &&
        existing.length === msgs.length &&
        existing.every(
          (m, i) =>
            m.id === msgs[i].id &&
            m.text === msgs[i].text &&
            m.artifact_id === msgs[i].artifact_id &&
            m.approval_id === msgs[i].approval_id &&
            m.visibility === msgs[i].visibility &&
            m.status_cue === msgs[i].status_cue,
        )
      ) {
        return old;
      }
      return { ...old, [room.id]: msgs };
    });
    setArtifacts((old) => ({ ...old, ...Object.fromEntries(arts.map((item) => [item.id, item])) }));
    setApprovals((old) => ({ ...old, ...Object.fromEntries(apprs.map((item) => [item.id, item])) }));
    setRuns((old) => ({ ...old, [room.id]: activeRun }));
    if (activeRun && ["queued", "running"].includes(activeRun.status)) subscribeRun(room, activeRun.id);
  }

  const active = conversations.find((item) => item.id === activeId) ?? conversations[0];

  useEffect(() => {
    if (!active || previewMode) return;
    void loadRoom(active).catch(() => showToast("读取会话详情失败，可稍后重试"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active?.id]);

  useEffect(() => {
    if (previewMode || !conversations.length || overlay !== "manuscript") return;
    void Promise.all(conversations.map((room) => listStudioArtifacts(room.id).catch(() => []))).then((groups) => {
      const merged = groups.flat();
      if (merged.length) {
        setArtifacts((old) => ({ ...old, ...Object.fromEntries(merged.map((item) => [item.id, item])) }));
      }
    });
  }, [overlay, conversations]);

  function subscribeRun(room: StudioConversation, runId: string) {
    if (streams.current[runId]) return;
    const controller = new AbortController();
    streams.current[runId] = controller;
    const after = seqs.current[runId] ?? 0;

    void streamStudioRunEvents(
      runId,
      after,
      (event) => {
        seqs.current[runId] = Math.max(seqs.current[runId] ?? 0, event.seq);
        if (event.type === "run.state" || event.type === "turn.state") {
          setRuns((old) => ({ ...old, [room.id]: event.payload }));
          if (!["queued", "running"].includes(event.payload.status)) {
            setLive((old) => (old[room.id] ? { ...old, [room.id]: null } : old));
          }
        } else if (event.type === "message.delta") {
          const { bot_id, text, turn_index } = event.payload;
          setLive((old) => {
            const prev = old[room.id];
            return { ...old, [room.id]: { botId: bot_id, turnIndex: turn_index, text: prev?.turnIndex === turn_index ? `${prev.text}${text}` : text } };
          });
        } else if (event.type === "message.committed") {
          const msg = event.payload.message;
          setLive((old) => ({ ...old, [room.id]: null }));
          setMessages((old) => {
            const list = old[room.id] ?? [];
            return { ...old, [room.id]: list.some((item) => item.id === msg.id) ? list : [...list, msg] };
          });
        } else if (event.type === "approval.requested" || event.type === "approval.resolved") {
          void listStudioApprovals(room.id).then((items) =>
            setApprovals((old) => ({ ...old, ...Object.fromEntries(items.map((item) => [item.id, item])) })),
          );
          void listStudioMessages(room.id).then((items) => setMessages((old) => ({ ...old, [room.id]: items })));
        }
      },
      controller.signal,
    )
      .catch(() => { /* connection closed; loadRoom reconciles safely */ })
      .finally(() => {
        delete streams.current[runId];
        void loadRoom(room);
      });
  }

  async function send() {
    if (!active || busy || captureRooms.has(active.id)) return;
    const draft = drafts[active.id] ?? emptyComposerDraft;
    const handoff = handoffs[active.id];
    const baseText = draft.text.trim() || (draft.attachments.length ? `请帮我查看：${draft.attachments.map((i) => i.name).join("、")}` : "");
    const text = handoff ? `[转自 ${handoff.fromName}：“${handoff.excerpt}”]\n${baseText || "请接着这段帮我把一关。"}` : baseText;
    if (!text) return;

    setBusy(true);
    try {
      const payload: Omit<StudioStartRunPayload, "idempotency_key"> = {
        text,
        mentioned_bot_ids: draft.mentionedBotIds,
        attachments: draft.attachments,
        proposal_gate: draft.proposalGate ?? undefined,
        tool_request: draft.includeEchoTool ? { source: "builtin", tool_name: "system.echo", arguments: { message: text.slice(0, 1800) } } : undefined,
      };
      const serialized = JSON.stringify(payload);
      const previous = sendAttempts.current.get(active.id);
      const key = previous?.payload === serialized ? previous.key : crypto.randomUUID();
      sendAttempts.current.set(active.id, { payload: serialized, key });
      // The server may already have committed the run even when fetch rejects.
      // Keep its key on failure; a changed payload or acknowledged send starts fresh.
      const started = await startStudioRun(active.id, { ...payload, idempotency_key: key });
      sendAttempts.current.delete(active.id);
      setMessages((old) => {
        const list = old[active.id] ?? [];
        return { ...old, [active.id]: list.some((item) => item.id === started.user_message.id) ? list : [...list, started.user_message] };
      });
      setRuns((old) => ({ ...old, [active.id]: started.run }));
      setDrafts((old) => ({ ...old, [active.id]: emptyComposerDraft }));
      setHandoffs((old) => ({ ...old, [active.id]: null }));
      subscribeRun(active, started.run.id);
      if (active.kind === "dm" && active.name === "新对话") {
        void listStudioConversations().then(setConversations).catch(() => {});
      }
    } catch (cause) {
      showToast(cause instanceof Error && cause.message.includes("(409)") ? "当前会话已有协作进行中，可先停止再发" : "发送失败，请检查渠道授权或稍后重试");
    } finally {
      setBusy(false);
    }
  }

  async function stopActiveRun() {
    const current = active ? runs[active.id] : null;
    if (!active || !current || busy) return;
    setBusy(true);
    try {
      const updated = await stopStudioRun(current.id);
      setRuns((old) => ({ ...old, [active.id]: updated }));
      setLive((old) => ({ ...old, [active.id]: null }));
      await loadRoom(active);
    } catch {
      showToast("停止协作失败，请重试");
    } finally {
      setBusy(false);
    }
  }

  async function decideApproval(approvalId: string, decision: StudioApprovalDecision) {
    if (!active || busy) return;
    setBusy(true);
    try {
      const updated = await decideStudioApproval(approvalId, decision);
      setApprovals((old) => ({ ...old, [updated.id]: updated }));
      if (decision === "approved" && updated.run_id) subscribeRun(active, updated.run_id);
      await loadRoom(active);
    } catch {
      showToast("确认操作失败，请刷新后重试");
    } finally {
      setBusy(false);
    }
  }

  async function materialize(message: StudioMessage) {
    if (!active || busy) return;
    if (message.artifact_id) {
      setActiveArtifactId(message.artifact_id);
      setOverlay("manuscript");
      return;
    }
    const author = message.author_bot_id ? bots[message.author_bot_id]?.name : "伙伴";
    setBusy(true);
    try {
      const created = await createStudioArtifact(active.id, { title: `${author} · 整理手记`, content: message.text });
      setArtifacts((old) => ({ ...old, [created.id]: created }));
      setActiveArtifactId(created.id);
      setOverlay("manuscript");
      showToast("已收入文稿夹");
    } catch {
      showToast("存入文稿失败，请重试");
    } finally {
      setBusy(false);
    }
  }

  function selectRoom(id: string) {
    setActiveId(id);
    setView("chat");
    setOverlay(null);
    setOpenHubMenuKey(null);
    setForward(null);
  }

  function openPartnerDm(bot: StudioBot) {
    const conv = dmByBot[bot.id];
    if (conv) selectRoom(conv.id);
  }

  async function handleNewDmThread(bot: StudioBot) {
    if (busy) return;
    setBusy(true);
    try {
      const created = await createBotConversation(bot.id);
      setConversations((old) => [created, ...old.filter((c) => c.id !== created.id)]);
      selectRoom(created.id);
      showToast(`已开启与 ${bot.name} 的新对话`);
    } catch {
      showToast("新建对话失败，请重试");
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteDmThread(conv: StudioConversation) {
    if (busy) return;
    setBusy(true);
    try {
      await deleteStudioConversation(conv.id);
      const nextList = conversations.filter((c) => c.id !== conv.id);
      setConversations(nextList);
      if (active?.id === conv.id) {
        const sibling = nextList.find((c) => c.kind === "dm" && (c.direct_bot_id === conv.direct_bot_id || c.member_bot_ids[0] === conv.direct_bot_id));
        if (sibling) {
          setActiveId(sibling.id);
        } else {
          setView("hub");
        }
      }
      showToast("已删除该段对话");
    } catch {
      showToast("该对话暂不可删除（每个伙伴至少保留一条会话）");
    } finally {
      setBusy(false);
    }
  }

  function toggleHideConversation(convId: string, hide: boolean) {
    updateUiPrefs((prev) => ({
      ...prev,
      hiddenIds: hide ? [...new Set([...prev.hiddenIds, convId])] : prev.hiddenIds.filter((id) => id !== convId),
    }));
    setOpenHubMenuKey(null);
    if (hide && view === "chat" && active?.id === convId) {
      setView("hub");
      setOverlay(null);
    }
    showToast(hide ? "已隐藏（底部可随时恢复）" : "已恢复显示");
  }

  async function quickPinBot(bot: StudioBot) {
    try {
      const updated = await updateStudioBot(bot.id, { pinned_in_nav: !bot.pinned_in_nav, expected_updated_at: bot.updated_at });
      setBots((old) => ({ ...old, [updated.id]: updated }));
      setOpenHubMenuKey(null);
      showToast(updated.pinned_in_nav ? `已置顶 ${updated.name}` : `已取消置顶 ${updated.name}`);
    } catch {
      showToast("置顶更新失败，请重试");
    }
  }

  async function handleCreateBot(args: { name: string; shape: MascotShapeId; color: string; channelId: string | "unbound" }) {
    setBusy(true);
    try {
      const channels = buildChannelCatalog(providers);
      const ch = args.channelId === "unbound" ? undefined : channels.find((c) => c.id === args.channelId);
      const engineId = ch?.engineId ?? "claude";
      const modelId = ch?.models[0] ?? "Claude";
      const binding = ch ? findValidBinding(ch.providerId, modelId, providers) : null;
      const created = await createStudioBot({
        name: args.name,
        engine_id: engineId,
        model_label: modelId,
        signature: ch ? `接入 ${ch.name}` : "待授权渠道",
        avatar_shape: args.shape === "circle" ? "circle" : "squircle",
        binding,
        capabilities: { deep_think: false, web: Boolean(binding), canvas: true, connectors: false },
      });
      updateUiPrefs((prev) => ({
        ...prev,
        mascots: { ...prev.mascots, [created.id]: { shape: args.shape, color: args.color } },
        unboundIds: args.channelId === "unbound" ? [...new Set([...prev.unboundIds, created.id])] : prev.unboundIds,
        screenCap: { ...prev.screenCap, [created.id]: args.channelId !== "unbound" },
      }));
      const boot = await refreshAll(created.dm_conversation_id ?? undefined);
      const targetConv = boot.conversations.find((c) => c.kind === "dm" && (c.direct_bot_id === created.id || c.member_bot_ids[0] === created.id));
      if (targetConv) {
        setActiveId(targetConv.id);
        setView("chat");
      }
      setOverlay(null);
      showToast(args.channelId === "unbound" ? `已创建 ${created.name}，点击下方“查看选项”完成绑定` : `已创建并接入 ${created.name}`);
    } catch {
      showToast("创建 Bot 失败，请检查名称是否重复");
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveBotConfig(args: {
    bot: StudioBot;
    name: string;
    privatePrompt: string;
    providerId: string;
    modelId: string;
    policy: StudioExecutionPolicy;
    web: boolean;
    files: boolean;
    group: boolean;
    screen: boolean;
    mascot: StudioMascotPref;
  }) {
    setBusy(true);
    try {
      const nextTriggers = args.group
        ? [...new Set([...args.bot.trigger_modes, "mention" as const])]
        : args.bot.trigger_modes.filter((t) => t !== "mention");
      const binding = findValidBinding(args.providerId, args.modelId, providers);
      const updated = await updateStudioBot(args.bot.id, {
        name: args.name,
        private_prompt: args.privatePrompt,
        model_label: args.modelId,
        binding,
        execution_policy: args.policy,
        avatar_shape: args.mascot.shape === "circle" ? "circle" : "squircle",
        capabilities: { ...args.bot.capabilities, web: args.web, connectors: args.files },
        trigger_modes: nextTriggers,
        expected_updated_at: args.bot.updated_at,
      });
      setBots((old) => ({ ...old, [updated.id]: updated }));
      updateUiPrefs((prev) => ({
        ...prev,
        mascots: { ...prev.mascots, [updated.id]: args.mascot },
        screenCap: { ...prev.screenCap, [updated.id]: args.screen },
        unboundIds: prev.unboundIds.filter((id) => id !== updated.id),
      }));
      setOverlay(null);
      showToast(`已保存 ${updated.name}`);
    } catch {
      showToast("保存配置失败，请重试");
    } finally {
      setBusy(false);
    }
  }

  async function handleBindChannel(bot: StudioBot, providerId: string, modelId: string) {
    setBusy(true);
    try {
      const binding = findValidBinding(providerId, modelId, providers);
      const updated = await updateStudioBot(bot.id, {
        model_label: modelId,
        binding,
        signature: binding ? `接入 ${providerId.toUpperCase()}` : bot.signature,
        expected_updated_at: bot.updated_at,
      });
      setBots((old) => ({ ...old, [updated.id]: updated }));
      updateUiPrefs((prev) => ({ ...prev, unboundIds: prev.unboundIds.filter((id) => id !== updated.id) }));
      setOverlay(null);
      showToast(binding ? `${updated.name} 已授权，可以开始对话` : `已记录目标渠道 ${providerId}；需先在设置配置密钥后可用`);
    } catch {
      showToast("渠道绑定未完成，请重试");
    } finally {
      setBusy(false);
    }
  }

  async function handleCloneBot(bot: StudioBot) {
    setBusy(true);
    try {
      const copy = await duplicateStudioBot(bot.id);
      const srcMascot = resolveBotMascot(bot, uiPrefs);
      const nextColor = MASCOT_SWATCHES[(MASCOT_SWATCHES.indexOf(srcMascot.color as (typeof MASCOT_SWATCHES)[number]) + 2) % MASCOT_SWATCHES.length];
      updateUiPrefs((prev) => ({
        ...prev,
        mascots: { ...prev.mascots, [copy.id]: { shape: srcMascot.shape, color: nextColor } },
        screenCap: { ...prev.screenCap, [copy.id]: false },
      }));
      const boot = await refreshAll(copy.dm_conversation_id ?? undefined);
      const dm = boot.conversations.find((c) => c.kind === "dm" && (c.direct_bot_id === copy.id || c.member_bot_ids[0] === copy.id));
      if (dm) {
        setActiveId(dm.id);
        setView("chat");
      }
      setOverlay(null);
      showToast("已多开分身（工具与看屏授权已清零）");
    } catch {
      showToast("多开分身失败，请重试");
    } finally {
      setBusy(false);
    }
  }

  const botList = useMemo(() => Object.values(bots), [bots]);
  const enabledBots = useMemo(() => botList.filter((item) => item.enabled), [botList]);
  const dmsByBot = useMemo(() => {
    const map: Record<string, StudioConversation[]> = {};
    for (const conv of conversations) {
      if (conv.kind === "dm") {
        const bid = conv.direct_bot_id ?? conv.member_bot_ids[0];
        if (bid) (map[bid] ??= []).push(conv);
      }
    }
    for (const bid of Object.keys(map)) {
      map[bid].sort((a, b) => (b.updated_at || b.created_at).localeCompare(a.updated_at || a.created_at));
    }
    return map;
  }, [conversations]);
  const dmByBot = useMemo(() => {
    const map: Record<string, StudioConversation> = {};
    for (const [bid, list] of Object.entries(dmsByBot)) {
      if (list[0]) map[bid] = list[0];
    }
    return map;
  }, [dmsByBot]);

  const groups = useMemo(() => conversations.filter((item) => item.kind === "group"), [conversations]);
  const hiddenSet = useMemo(() => new Set(uiPrefs.hiddenIds), [uiPrefs.hiddenIds]);
  const unboundSet = useMemo(() => new Set(uiPrefs.unboundIds), [uiPrefs.unboundIds]);
  const hasAnyProvider = useMemo(() => providers.some((p) => p.configured), [providers]);

  function isBotLocked(bot: StudioBot | undefined): boolean {
    if (!bot) return false;
    if (unboundSet.has(bot.id)) return true;
    if (bot.binding) return !isBotProviderConfigured(bot, providers);
    return hasAnyProvider && !isBotProviderConfigured(bot, providers);
  }

  if (previewMode) {
    return (
      <div className="v2-studio">
        <div className="st-scroll-stage">
          <div className="st-stage-inner">
            <ErrorState
              title="UI 预览模式（只读）"
              detail="实时对话与助手调度需连接本地 API 服务运行；可前往助手规则页查看预设示例。"
              action={<Link href="/settings/bots" className="button-secondary">查看助手管理页</Link>}
            />
          </div>
        </div>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="v2-studio">
        <div className="st-scroll-stage">
          <div className="st-stage-inner">
            <ErrorState
              title="Studio 暂不可用"
              detail="请确认本地 API 服务已启动，然后重试加载 Personal AI 工作区。"
              action={<button type="button" className="st-btn-accent h-9 px-4 text-xs" onClick={() => setRetry((v) => v + 1)}>重新加载</button>}
            />
          </div>
        </div>
      </div>
    );
  }

  if (loading || !active) {
    return (
      <div className="v2-studio">
        <div className="st-scroll-stage">
          <div className="st-stage-inner">
            <LoadingState label="正在加载 Personal AI 工作区…" />
          </div>
        </div>
      </div>
    );
  }

  const isGroup = active.kind === "group";
  const friend = isGroup ? undefined : bots[active.direct_bot_id ?? active.member_bot_ids[0]];
  const roomMessages = messages[active.id] ?? [];
  const roomRun = runs[active.id] ?? null;
  const allArtifacts = Object.values(artifacts);
  const query = sideQuery.trim().toLowerCase();

  const visibleBots = enabledBots
    .filter((b) => {
      const dm = dmByBot[b.id];
      if (dm && hiddenSet.has(dm.id)) return false;
      if (!query) return true;
      return `${b.name} ${b.model_label} ${b.signature}`.toLowerCase().includes(query);
    })
    .sort((a, b) => Number(b.pinned_in_nav) - Number(a.pinned_in_nav));

  const visibleGroups = groups.filter((g) => !hiddenSet.has(g.id) && (!query || g.name.toLowerCase().includes(query)));
  const hiddenRooms = conversations.filter((c) => hiddenSet.has(c.id));
  const locked = !isGroup && isBotLocked(friend);
  const canScreenCapture = !locked && (
    isGroup
      ? active.member_bot_ids.some((id) => bots[id]?.enabled && resolveBotScreenEnabled(bots[id], uiPrefs))
      : resolveBotScreenEnabled(friend, uiPrefs)
  );
  const authTargetBot = (authTargetBotId ? bots[authTargetBotId] : undefined) ?? friend;
  const connectedProviderCount = providers.filter((p) => p.configured).length;

  const currentMascot = friend ? resolveBotMascot(friend, uiPrefs) : undefined;
  const activeRunState = Boolean(roomRun && ["queued", "running", "awaiting_approval"].includes(roomRun.status));

  return (
    <div
      className="v2-studio"
      data-studio-font={uiPrefs.fontSize}
      data-sidebar-expanded={sidebarExpanded ? "true" : "false"}
      data-mobile-drawer={overlay === "drawer" ? "true" : "false"}
    >
      {/* Desktop Slim Bot Rail */}
      <nav className="st-rail" aria-label="助手快捷导轨">
        <button
          type="button"
          className="st-rail-btn"
          title={sidebarExpanded ? "收起侧栏" : "展开侧栏"}
          aria-label={sidebarExpanded ? "收起侧栏" : "展开侧栏"}
          style={{ color: sidebarExpanded ? "var(--st-text)" : "var(--st-muted)" }}
          onClick={() => setSidebarExpanded((v) => !v)}
        >
          <PanelLeft size={17} />
        </button>

        <div className="st-rail-scroll">
          {visibleBots.map((bot) => {
            const conv = dmByBot[bot.id];
            const isOn = view === "chat" && active.id === conv?.id;
            const m = resolveBotMascot(bot, uiPrefs);
            const dotColor = isBotLocked(bot) ? "var(--st-warn)" : "var(--st-ok)";
            return (
              <div key={bot.id} className="st-rail-row">
                {isOn && <span className="st-rail-bar" aria-hidden="true" />}
                <button
                  type="button"
                  title={bot.name}
                  aria-label={bot.name}
                  className={`st-rail-btn${isOn ? " is-active" : ""}`}
                  onClick={() => openPartnerDm(bot)}
                >
                  <BotMascot shape={m.shape} color={m.color} size={26} />
                  <span className="st-rail-dot" style={{ backgroundColor: dotColor }} aria-hidden="true" />
                </button>
              </div>
            );
          })}

          {visibleGroups.length > 0 && <span className="w-6 h-px my-1" style={{ backgroundColor: "var(--st-border)" }} />}

          {visibleGroups.map((grp) => {
            const isOn = view === "chat" && active.id === grp.id;
            return (
              <div key={grp.id} className="st-rail-row">
                {isOn && <span className="st-rail-bar" aria-hidden="true" />}
                <button
                  type="button"
                  title={grp.name}
                  aria-label={grp.name}
                  className={`st-rail-btn${isOn ? " is-active" : ""}`}
                  onClick={() => selectRoom(grp.id)}
                >
                  <GroupMascotStack memberIds={grp.member_bot_ids} bots={bots} prefs={uiPrefs} size={20} />
                </button>
              </div>
            );
          })}
        </div>

        <div className="pt-2 flex flex-col items-center gap-1.5" style={{ borderTop: "1px solid var(--st-border)" }}>
          <button
            type="button"
            title="全部伙伴"
            aria-label="全部伙伴"
            className={`st-rail-btn${view === "hub" ? " is-active" : ""}`}
            style={{ color: view === "hub" ? "var(--st-accent)" : "var(--st-muted)" }}
            onClick={() => { setView("hub"); setOverlay(null); }}
          >
            <Users size={16} />
          </button>
          <button
            type="button"
            title="模型渠道与网关"
            aria-label="模型渠道与网关"
            className="st-rail-btn"
            style={{ color: "var(--st-muted)" }}
            onClick={() => setOverlay("connectors")}
          >
            <Cable size={16} />
          </button>
        </div>
      </nav>

      {/* Expandable Desktop Sidebar / Mobile Drawer */}
      <aside className="st-drawer" aria-label="Personal AI 侧栏">
        <div className="px-4 pt-4 pb-2.5 flex items-center justify-between shrink-0">
          <strong className="st-serif text-base font-semibold tracking-tight">Personal AI</strong>
          <button
            type="button"
            className="st-icon-btn"
            aria-label="收起侧栏"
            onClick={() => { setSidebarExpanded(false); setOverlay(null); }}
          >
            <X size={17} />
          </button>
        </div>

        {searchOpen && (
          <div className="px-3 pb-2 shrink-0">
            <input
              type="search"
              autoFocus
              aria-label="搜索助手或群聊"
              placeholder="搜索助手或群聊…"
              value={sideQuery}
              className="w-full px-3 py-2 rounded-xl outline-none"
              style={{ backgroundColor: "var(--st-surface)", color: "var(--st-text)", border: "1px solid var(--st-border)" }}
              onChange={(e) => setSideQuery(e.target.value)}
            />
          </div>
        )}

        <div className="flex-1 overflow-y-auto st-thin-scroll px-2.5 pb-3 space-y-4 min-h-0">
          <button
            type="button"
            className="w-full px-3 py-2 rounded-xl text-sm flex items-center gap-2.5"
            style={{
              backgroundColor: view === "hub" ? "var(--st-pill-active)" : "transparent",
              fontWeight: view === "hub" ? 500 : 400,
            }}
            onClick={() => { setView("hub"); setOverlay(null); }}
          >
            <Users size={15} />
            <span className="flex-1 text-left">全部伙伴</span>
            <span className="text-xs tabular-nums st-pill-badge" style={{ color: "var(--st-faint)" }}>
              {visibleBots.length + visibleGroups.length}
            </span>
          </button>

          {view === "chat" && friend && (() => {
            const partnerThreads = dmsByBot[friend.id] ?? [];
            const todayKey = new Date().toDateString();
            const todayThreads = partnerThreads.filter((t) => new Date(t.updated_at || t.created_at).toDateString() === todayKey);
            const earlierThreads = partnerThreads.filter((t) => new Date(t.updated_at || t.created_at).toDateString() !== todayKey);
            const renderThreadRow = (thread: StudioConversation) => {
              const on = active.id === thread.id;
              return (
                <div key={thread.id} className="flex items-center gap-1 group">
                  <button
                    type="button"
                    aria-current={on ? "page" : undefined}
                    className="flex-1 min-w-0 px-3 py-2 rounded-xl text-xs text-left truncate"
                    style={{
                      backgroundColor: on ? "var(--st-pill-active)" : "transparent",
                      fontWeight: on ? 500 : 400,
                      color: on ? "var(--st-text)" : "var(--st-muted)",
                    }}
                    onClick={() => selectRoom(thread.id)}
                  >
                    {thread.name}
                  </button>
                  {partnerThreads.length > 1 && (
                    <button
                      type="button"
                      className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0 opacity-70 hover:opacity-100"
                      style={{ color: "var(--st-faint)" }}
                      aria-label={`删除对话 ${thread.name}`}
                      disabled={busy}
                      onClick={() => void handleDeleteDmThread(thread)}
                    >
                      <Trash2 size={12} />
                    </button>
                  )}
                </div>
              );
            };
            return (
              <div className="space-y-1.5 pt-1" aria-label={`与 ${friend.name} 的对话历史`}>
                <div className="px-3 flex items-center justify-between gap-2">
                  <span className="text-xs font-medium truncate" style={{ color: "var(--st-faint)" }}>
                    与 {friend.name} 的对话
                  </span>
                  <button
                    type="button"
                    className="text-xs font-medium px-2 py-0.5 rounded-full st-pill-badge"
                    style={{ backgroundColor: "var(--st-accent-soft)", color: "var(--st-accent)" }}
                    disabled={busy}
                    onClick={() => void handleNewDmThread(friend)}
                  >
                    + 新对话
                  </button>
                </div>
                {todayThreads.length > 0 && (
                  <div className="space-y-0.5">
                    <div className="px-3 text-[11px]" style={{ color: "var(--st-faint)" }}>今天</div>
                    {todayThreads.map(renderThreadRow)}
                  </div>
                )}
                {earlierThreads.length > 0 && (
                  <div className="space-y-0.5 pt-1">
                    <div className="px-3 text-[11px]" style={{ color: "var(--st-faint)" }}>更早</div>
                    {earlierThreads.map(renderThreadRow)}
                  </div>
                )}
              </div>
            );
          })()}

          {visibleBots.length > 0 && (
            <div className="space-y-1">
              <div className="px-3 py-1 text-xs" style={{ color: "var(--st-faint)" }}>助手</div>
              {visibleBots.map((bot) => {
                const dm = dmByBot[bot.id];
                const on = view === "chat" && (active.id === dm?.id || (!isGroup && friend?.id === bot.id));
                const m = resolveBotMascot(bot, uiPrefs);
                const dotColor = isBotLocked(bot) ? "var(--st-warn)" : "var(--st-ok)";
                return (
                  <button
                    key={bot.id}
                    type="button"
                    aria-current={on ? "page" : undefined}
                    className="w-full px-3 py-2 rounded-xl text-sm flex items-center gap-2.5"
                    style={{ backgroundColor: on ? "var(--st-pill-active)" : "transparent" }}
                    onClick={() => openPartnerDm(bot)}
                  >
                    <BotMascot shape={m.shape} color={m.color} size={20} />
                    <span className="flex-1 text-left truncate">{bot.name}</span>
                    <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: dotColor }} aria-hidden="true" />
                  </button>
                );
              })}
            </div>
          )}

          {visibleGroups.length > 0 && (
            <div className="space-y-1">
              <div className="px-3 py-1 text-xs" style={{ color: "var(--st-faint)" }}>群聊</div>
              {visibleGroups.map((grp) => {
                const on = view === "chat" && active.id === grp.id;
                return (
                  <button
                    key={grp.id}
                    type="button"
                    aria-current={on ? "page" : undefined}
                    className="w-full px-3 py-2 rounded-xl text-sm flex items-center gap-2.5"
                    style={{ backgroundColor: on ? "var(--st-pill-active)" : "transparent" }}
                    onClick={() => selectRoom(grp.id)}
                  >
                    <GroupMascotStack memberIds={grp.member_bot_ids} bots={bots} prefs={uiPrefs} size={20} />
                    <span className="flex-1 text-left truncate">{grp.name}</span>
                  </button>
                );
              })}
            </div>
          )}

          <div className="space-y-1 pt-2" style={{ borderTop: "1px solid var(--st-border)" }}>
            <button
              type="button"
              className="w-full px-3 py-2 rounded-xl text-sm flex items-center gap-2.5"
              onClick={() => setOverlay("connectors")}
            >
              <Cable size={15} />
              <span className="flex-1 text-left">渠道与授权</span>
              <span className="text-xs st-pill-badge" style={{ color: "var(--st-faint)" }}>
                {connectedProviderCount}/{providers.length || 3}
              </span>
            </button>
            <button
              type="button"
              className="w-full px-3 py-2 rounded-xl text-sm flex items-center gap-2.5"
              onClick={() => setOverlay("manuscript")}
            >
              <BookOpen size={15} />
              <span className="flex-1 text-left">文稿夹</span>
              <span className="text-xs st-pill-badge" style={{ color: "var(--st-faint)" }}>
                {allArtifacts.length}
              </span>
            </button>
            {hiddenRooms.length > 0 && (
              <button
                type="button"
                className="w-full px-3 py-2 rounded-xl text-xs flex items-center gap-2.5"
                style={{ color: "var(--st-muted)" }}
                onClick={() => { setView("hub"); setHiddenOpen(true); setOverlay(null); }}
              >
                <EyeOff size={14} />
                <span>已隐藏对话 ({hiddenRooms.length})</span>
              </button>
            )}
          </div>
        </div>

        {/* Always-accessible Color Theme & Typography Controls (E2E contract preserved) */}
        <div className="px-3 pt-2.5 pb-2 space-y-2 shrink-0" style={{ borderTop: "1px solid var(--st-border)" }}>
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs" style={{ color: "var(--st-muted)" }}>外观</span>
            <div className="inline-flex rounded-xl p-0.5 gap-0.5" style={{ backgroundColor: "var(--st-stone)" }} role="group" aria-label="Color theme">
              {([["light", "浅色"], ["system", "系统"], ["dark", "深色"]] as [ThemePreference, string][]).map(([val, label]) => {
                const pressed = preference === val;
                return (
                  <button
                    key={val}
                    type="button"
                    aria-pressed={pressed}
                    className="px-2 py-1 rounded-lg text-xs font-medium st-pill-badge"
                    style={{
                      backgroundColor: pressed ? "var(--st-surface)" : "transparent",
                      color: pressed ? "var(--st-text)" : "var(--st-muted)",
                    }}
                    onClick={() => setThemePreference(val)}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-xs" style={{ color: "var(--st-muted)" }}>字号</span>
            <div className="inline-flex rounded-xl p-0.5 gap-0.5" style={{ backgroundColor: "var(--st-stone)" }} role="group" aria-label="阅读字号">
              {([["standard", "标准"], ["large", "舒展"]] as const).map(([val, label]) => {
                const on = uiPrefs.fontSize === val;
                return (
                  <button
                    key={val}
                    type="button"
                    aria-pressed={on}
                    className="px-2.5 py-1 rounded-lg text-xs font-medium st-pill-badge"
                    style={{
                      backgroundColor: on ? "var(--st-surface)" : "transparent",
                      color: on ? "var(--st-text)" : "var(--st-muted)",
                    }}
                    onClick={() => updateUiPrefs((prev) => ({ ...prev, fontSize: val }))}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className="px-3 py-2.5 flex items-center justify-between gap-2 shrink-0" style={{ borderTop: "1px solid var(--st-border)" }}>
          {visibleBots.length > 0 ? (
            <button
              type="button"
              className="h-9 px-3 rounded-xl text-xs font-medium inline-flex items-center gap-1.5 st-pill-badge"
              style={{ backgroundColor: "var(--st-stone-2)", color: "var(--st-text)" }}
              disabled={busy}
              onClick={() => void handleNewDmThread(friend ?? visibleBots[0])}
            >
              <SquarePen size={14} /> <span>新对话</span>
            </button>
          ) : <span />}
          <div className="flex items-center gap-1 shrink-0 ml-auto">
            <button
              type="button"
              className="st-icon-btn"
              aria-label="搜索会话"
              aria-expanded={searchOpen}
              onClick={() => { setSearchOpen((v) => !v); setSideQuery(""); }}
            >
              <Search size={16} />
            </button>
            <Link href="/settings/bots" className="st-icon-btn" aria-label="管理伙伴规则" title="伙伴与协作规则">
              <SlidersHorizontal size={16} />
            </Link>
          </div>
        </div>
      </aside>

      {/* Main Stage */}
      <section className="st-stage">
        <header className="st-header-mask">
          <div className="flex items-center gap-1 min-w-0">
            <button
              type="button"
              className="st-icon-btn st-mobile-only"
              aria-label="打开会话列表"
              onClick={() => setOverlay(overlay === "drawer" ? null : "drawer")}
            >
              <Menu size={19} />
            </button>
            {view === "chat" && (
              <button
                type="button"
                className="st-icon-btn"
                aria-label="返回全部伙伴"
                onClick={() => { setView("hub"); setOverlay(null); }}
              >
                <ArrowLeft size={18} />
              </button>
            )}
          </div>

          {view === "hub" ? (
            <span className="st-serif text-base font-semibold tracking-tight truncate">Personal AI</span>
          ) : (
            <button
              type="button"
              className="st-header-pill"
              aria-expanded={overlay === "switcher"}
              onClick={() => setOverlay(overlay === "switcher" ? null : "switcher")}
            >
              {isGroup ? (
                <GroupMascotStack memberIds={active.member_bot_ids} bots={bots} prefs={uiPrefs} size={20} />
              ) : currentMascot ? (
                <BotMascot shape={currentMascot.shape} color={currentMascot.color} size={20} />
              ) : null}
              <span className="text-sm font-medium truncate">{friend?.name ?? active.name}</span>
              <ChevronDown size={14} style={{ color: "var(--st-muted)", flexShrink: 0 }} />
            </button>
          )}

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              className="st-icon-btn"
              aria-label="已存文稿"
              onClick={() => setOverlay("manuscript")}
            >
              <BookOpen size={18} />
              {allArtifacts.length > 0 && <span className="st-badge-count">{allArtifacts.length}</span>}
            </button>
            <button
              type="button"
              className="st-icon-btn"
              style={{ color: "var(--st-text)" }}
              aria-label="更多新建与调度"
              aria-expanded={overlay === "plusMenu"}
              onClick={() => setOverlay(overlay === "plusMenu" ? null : "plusMenu")}
            >
              <Plus size={19} />
            </button>
          </div>
        </header>

        {view === "hub" ? (
          <div className="st-scroll-stage st-thin-scroll">
            <div className="st-stage-inner st-stage-enter space-y-6">
              {visibleBots.length === 0 && visibleGroups.length === 0 && hiddenRooms.length === 0 ? (
                <div className="pt-24 pb-12 text-center max-w-xs mx-auto space-y-4">
                  <div className="flex justify-center">
                    <BotMascot shape="squircle" color="#EA622B" size={64} />
                  </div>
                  <h1 className="st-serif text-xl font-medium tracking-tight">还没有助手</h1>
                  <p className="text-xs" style={{ color: "var(--st-muted)" }}>点右上角 + 创建你的第一个 Bot</p>
                </div>
              ) : (
                <>
                  {visibleBots.length > 0 && (
                    <section className="space-y-1">
                      <div className="px-2.5 pb-1 text-xs font-medium" style={{ color: "var(--st-faint)" }}>助手</div>
                      <div>
                        {visibleBots.map((bot) => {
                          const key = `bot:${bot.id}`;
                          const dm = dmByBot[bot.id];
                          const m = resolveBotMascot(bot, uiPrefs);
                          const rowLocked = isBotLocked(bot);
                          const dotColor = rowLocked ? "var(--st-warn)" : "var(--st-ok)";
                          const menuOpen = openHubMenuKey === key;
                          return (
                            <div key={bot.id} className="st-hub-row">
                              <div className="flex items-center gap-3 px-2.5 py-3.5">
                                <button
                                  type="button"
                                  className="flex-1 flex items-center gap-3.5 min-w-0 text-left"
                                  onClick={() => openPartnerDm(bot)}
                                >
                                  <span className="w-11 h-11 rounded-2xl flex items-center justify-center shrink-0" style={{ backgroundColor: "var(--st-stone)" }}>
                                    <BotMascot shape={m.shape} color={m.color} size={28} />
                                  </span>
                                  <span className="flex-1 min-w-0">
                                    <span className="flex items-center justify-between gap-2">
                                      <span className="flex items-center gap-1.5 min-w-0">
                                        <span className="text-base font-medium truncate">{bot.name}</span>
                                        {bot.pinned_in_nav && (
                                          <span className="px-1.5 py-0.5 rounded-full st-pill-badge" style={{ backgroundColor: "var(--st-accent-soft)", color: "var(--st-accent)", fontSize: 10 }}>
                                            置顶
                                          </span>
                                        )}
                                      </span>
                                      <span className="inline-flex items-center gap-1.5 text-xs st-pill-badge" style={{ color: "var(--st-faint)" }}>
                                        <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: dotColor }} />
                                        <span>{rowLocked ? "需授权" : (bot.binding?.model_id ?? bot.model_label)}</span>
                                      </span>
                                    </span>
                                    <span className="block text-xs truncate mt-0.5" style={{ color: "var(--st-muted)" }}>
                                      {bot.signature || "按你的节奏随时配合对话与梳理"}
                                    </span>
                                  </span>
                                </button>
                                <button
                                  type="button"
                                  className="w-8 h-8 rounded-full flex items-center justify-center shrink-0"
                                  style={{ color: "var(--st-muted)" }}
                                  aria-label={`操作 ${bot.name}`}
                                  onClick={() => setOpenHubMenuKey(menuOpen ? null : key)}
                                >
                                  <MoreHorizontal size={16} />
                                </button>
                              </div>

                              {menuOpen && (
                                <div className="px-3 pb-3 flex flex-wrap items-center gap-1.5">
                                  <button type="button" className="h-8 px-2.5 rounded-full text-xs inline-flex items-center gap-1 st-pill-badge" style={{ backgroundColor: "var(--st-surface)", border: "1px solid var(--st-border)" }} onClick={() => void quickPinBot(bot)}>
                                    <Pin size={12} /> <span>{bot.pinned_in_nav ? "取消置顶" : "置顶"}</span>
                                  </button>
                                  {dm && (
                                    <button type="button" className="h-8 px-2.5 rounded-full text-xs inline-flex items-center gap-1 st-pill-badge" style={{ backgroundColor: "var(--st-surface)", border: "1px solid var(--st-border)" }} onClick={() => toggleHideConversation(dm.id, true)}>
                                      <EyeOff size={12} /> <span>隐藏</span>
                                    </button>
                                  )}
                                  <button type="button" className="h-8 px-2.5 rounded-full text-xs inline-flex items-center gap-1 st-pill-badge" style={{ backgroundColor: "var(--st-surface)", border: "1px solid var(--st-border)" }} onClick={() => void handleCloneBot(bot)}>
                                    <Copy size={12} /> <span>多开分身</span>
                                  </button>
                                  <button type="button" className="h-8 px-2.5 rounded-full text-xs inline-flex items-center gap-1 st-pill-badge" style={{ backgroundColor: "var(--st-surface)", border: "1px solid var(--st-border)" }} onClick={() => { openPartnerDm(bot); setOverlay("botCard"); }}>
                                    <SlidersHorizontal size={12} /> <span>配置</span>
                                  </button>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  )}

                  {visibleGroups.length > 0 && (
                    <section className="space-y-1">
                      <div className="px-2.5 pb-1 text-xs font-medium" style={{ color: "var(--st-faint)" }}>群聊</div>
                      <div>
                        {visibleGroups.map((grp) => {
                          const names = grp.member_bot_ids.map((id) => bots[id]?.name).filter(Boolean).join(" · ");
                          return (
                            <div key={grp.id} className="st-hub-row flex items-center gap-3 px-2.5 py-3.5">
                              <button type="button" className="flex-1 flex items-center gap-3.5 min-w-0 text-left" onClick={() => selectRoom(grp.id)}>
                                <span className="w-11 h-11 rounded-2xl flex items-center justify-center shrink-0" style={{ backgroundColor: "var(--st-stone)" }}>
                                  <GroupMascotStack memberIds={grp.member_bot_ids} bots={bots} prefs={uiPrefs} size={26} />
                                </span>
                                <span className="flex-1 min-w-0">
                                  <span className="flex items-center justify-between gap-2">
                                    <span className="text-base font-medium truncate">{grp.name}</span>
                                    <span className="text-xs st-pill-badge" style={{ color: "var(--st-faint)" }}>{grp.member_bot_ids.length} 人</span>
                                  </span>
                                  <span className="block text-xs truncate mt-0.5" style={{ color: "var(--st-muted)" }}>{names}</span>
                                </span>
                              </button>
                              <button type="button" className="w-8 h-8 rounded-full flex items-center justify-center shrink-0" style={{ color: "var(--st-muted)" }} aria-label={`隐藏 ${grp.name}`} onClick={() => toggleHideConversation(grp.id, true)}>
                                <EyeOff size={15} />
                              </button>
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  )}

                  {hiddenRooms.length > 0 && (
                    <div className="px-2.5 pt-1">
                      <button type="button" className="py-1.5 text-xs inline-flex items-center gap-1.5" style={{ color: "var(--st-muted)" }} onClick={() => setHiddenOpen((v) => !v)}>
                        <EyeOff size={13} />
                        <span>已隐藏对话 ({hiddenRooms.length}) · {hiddenOpen ? "收起" : "恢复显示"}</span>
                      </button>
                      {hiddenOpen && (
                        <div className="mt-2 space-y-1.5">
                          {hiddenRooms.map((room) => (
                            <div key={room.id} className="px-3 py-2.5 rounded-2xl flex items-center justify-between gap-3" style={{ backgroundColor: "var(--st-stone)" }}>
                              <span className="text-sm truncate">{room.name}</span>
                              <button type="button" className="h-8 px-3 rounded-full text-xs font-medium st-pill-badge" style={{ backgroundColor: "var(--st-surface)", border: "1px solid var(--st-border)" }} onClick={() => toggleHideConversation(room.id, false)}>
                                恢复
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        ) : (
          <>
            {roomMessages.length === 0 && !live[active.id] ? (
              <div className="st-scroll-stage st-thin-scroll">
                <div className="pt-16 pb-12 text-center max-w-md mx-auto space-y-4 st-stage-enter">
                  <div className="flex justify-center">
                    {isGroup ? (
                      <GroupMascotStack memberIds={active.member_bot_ids} bots={bots} prefs={uiPrefs} size={56} />
                    ) : currentMascot ? (
                      <BotMascot shape={currentMascot.shape} color={currentMascot.color} size={56} />
                    ) : null}
                  </div>
                  <h2 className="st-serif text-2xl font-semibold tracking-tight">{friend?.name ?? active.name}</h2>
                  <p className="text-sm leading-relaxed" style={{ color: "var(--st-muted)" }}>
                    {locked
                      ? "已创建独立身份与造型。关联下方订阅或 API 渠道后，即可发送消息或即时截屏给它分析。"
                      : isGroup
                        ? `成员：${active.member_bot_ids.map((id) => bots[id]?.name).filter(Boolean).join(" · ")} —— 直接说话会先对齐后给你整稿。`
                        : (friend?.signature || "随时可以直接开口，想怎么配合尽管吩咐。")}
                  </p>
                </div>
              </div>
            ) : (
              <MessageStream
                conversation={active}
                messages={roomMessages}
                bots={bots}
                artifacts={artifacts}
                approvals={approvals}
                forward={forward}
                live={live[active.id] ?? null}
                uiPrefs={uiPrefs}
                busyApproval={busy}
                actions={{
                  onOpenArtifact: (id) => { setActiveArtifactId(id); setOverlay("manuscript"); },
                  onMaterialize: (msg) => void materialize(msg),
                  onApprove: (id, dec) => void decideApproval(id, dec),
                  onHandoff: (msg) => { setHandoffTarget(msg); setOverlay("handoff"); },
                  onConfirmForward: () => {
                    if (!forward || busy) return;
                    setBusy(true);
                    void confirmStudioForward(forward.confirmation_id, crypto.randomUUID())
                      .then(async (res) => {
                        setForward(null);
                        const room = conversations.find((c) => c.id === res.message.conversation_id);
                        if (room) await loadRoom(room);
                        showToast(`已转发到 ${room?.name ?? "群聊"}`);
                      })
                      .catch(() => showToast("转发失败或预览已过期"))
                      .finally(() => setBusy(false));
                  },
                  onCancelForward: () => {
                    if (forward) void cancelStudioForward(forward.confirmation_id).catch(() => {});
                    setForward(null);
                  },
                }}
              />
            )}

            {activeRunState && roomRun && (
              <div className="st-composer-dock" style={{ bottom: 88, pointerEvents: "none" }}>
                <div className="st-composer-wrap flex justify-center">
                  <div className="px-3.5 py-1.5 rounded-full text-xs inline-flex items-center gap-2 pointer-events-auto" style={{ backgroundColor: "var(--st-surface)", border: "1px solid var(--st-border)", boxShadow: "var(--st-shadow)" }}>
                    <span>{roomRun.status_text || "正在处理"}</span>
                    <button type="button" className="inline-flex items-center gap-1 font-medium" style={{ color: "var(--st-accent)" }} disabled={busy} onClick={() => void stopActiveRun()}>
                      <Square size={10} fill="currentColor" stroke="none" /> 停止
                    </button>
                  </div>
                </div>
              </div>
            )}

            <PillComposer
              key={active.id}
              conversation={active}
              friend={friend}
              bots={bots}
              draft={drafts[active.id] ?? emptyComposerDraft}
              uiPrefs={uiPrefs}
              locked={locked}
              canScreenCapture={canScreenCapture}
              activeRun={activeRunState}
              busy={busy}
              handoff={handoffs[active.id] ?? null}
              insertMentionSignal={insertMentionSignal}
              onOpenAuthOptions={() => { setAuthTargetBotId(friend?.id ?? null); setOverlay("authOptions"); }}
              onClearHandoff={() => setHandoffs((old) => ({ ...old, [active.id]: null }))}
              onNotify={showToast}
              capturing={captureRooms.has(active.id)}
              onCaptureChange={(pending) => setCaptureRooms((old) => {
                const next = new Set(old);
                if (pending) next.add(active.id); else next.delete(active.id);
                return next;
              })}
              onAttach={(item) => setDrafts((old) => {
                const latest = old[active.id] ?? emptyComposerDraft;
                return { ...old, [active.id]: { ...latest, attachments: [...latest.attachments, item] } };
              })}
              onDraft={(next) => setDrafts((old) => ({ ...old, [active.id]: next }))}
              onSend={() => void send()}
              onStop={() => void stopActiveRun()}
            />
          </>
        )}
      </section>

      {overlay && <div className="st-scrim" aria-hidden="true" onClick={() => setOverlay(null)} />}

      {/* Lightweight Top Switcher Popover */}
      {overlay === "switcher" && view === "chat" && (
        <div className="st-popover w-64" style={{ top: 56, left: "50%", transform: "translateX(-50%)" }} role="menu" aria-label="快速切换助手">
          <div className="space-y-1 max-h-72 overflow-y-auto st-thin-scroll">
            {visibleBots.map((bot) => {
              const cur = !isGroup && friend?.id === bot.id;
              const m = resolveBotMascot(bot, uiPrefs);
              return (
                <button
                  key={bot.id}
                  type="button"
                  className="st-pop-item"
                  style={{ backgroundColor: cur ? "var(--st-accent-soft)" : "transparent" }}
                  onClick={() => openPartnerDm(bot)}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <BotMascot shape={m.shape} color={m.color} size={20} />
                    <span className="min-w-0">
                      <span className="block text-sm font-medium truncate">{bot.name}</span>
                      <span className="block text-xs truncate" style={{ color: "var(--st-muted)" }}>{bot.binding?.model_id ?? bot.model_label}</span>
                    </span>
                  </span>
                  {cur && <Check size={14} style={{ color: "var(--st-accent)", flexShrink: 0 }} />}
                </button>
              );
            })}
            {visibleGroups.length > 0 && <div className="h-px my-1" style={{ backgroundColor: "var(--st-border)" }} />}
            {visibleGroups.map((grp) => {
              const cur = isGroup && active.id === grp.id;
              return (
                <button
                  key={grp.id}
                  type="button"
                  className="st-pop-item"
                  style={{ backgroundColor: cur ? "var(--st-accent-soft)" : "transparent" }}
                  onClick={() => selectRoom(grp.id)}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <GroupMascotStack memberIds={grp.member_bot_ids} bots={bots} prefs={uiPrefs} size={20} />
                    <span className="text-sm font-medium truncate">{grp.name}</span>
                  </span>
                  {cur && <Check size={14} style={{ color: "var(--st-accent)", flexShrink: 0 }} />}
                </button>
              );
            })}
          </div>
          <div className="pt-1.5 mt-1.5" style={{ borderTop: "1px solid var(--st-border)" }}>
            <button
              type="button"
              className="st-pop-item text-xs font-medium"
              style={{ color: "var(--st-accent)" }}
              onClick={() => setOverlay(isGroup ? "groupCard" : "botCard")}
            >
              <span>配置「{friend?.name ?? active.name}」的渠道与安全</span>
              <SlidersHorizontal size={14} />
            </button>
          </div>
        </div>
      )}

      {/* Contextual Top-Right + Menu */}
      {overlay === "plusMenu" && (
        <div className="st-popover w-52" style={{ top: 56, right: 16 }} role="menu" aria-label="快捷新建操作">
          {view === "chat" && friend && (
            <button
              type="button"
              className="st-pop-item"
              onClick={() => { void handleCloneBot(friend); }}
            >
              <span className="flex items-start gap-2.5 min-w-0">
                <Copy size={15} style={{ color: "var(--st-muted)", marginTop: 2 }} />
                <span className="min-w-0">
                  <span className="block text-sm font-medium">多开分身</span>
                  <span className="block text-xs" style={{ color: "var(--st-muted)" }}>独立上下文，权限清零</span>
                </span>
              </span>
            </button>
          )}
          <button type="button" className="st-pop-item" onClick={() => setOverlay("createBot")}>
            <span className="flex items-start gap-2.5 min-w-0">
              <Plus size={15} style={{ color: "var(--st-muted)", marginTop: 2 }} />
              <span className="min-w-0">
                <span className="block text-sm font-medium">创建新 Bot</span>
                <span className="block text-xs" style={{ color: "var(--st-muted)" }}>自定义造型与定位</span>
              </span>
            </span>
          </button>
          <button type="button" className="st-pop-item" onClick={() => setOverlay("newGroup")}>
            <span className="flex items-start gap-2.5 min-w-0">
              <Users size={15} style={{ color: "var(--st-muted)", marginTop: 2 }} />
              <span className="min-w-0">
                <span className="block text-sm font-medium">拉一个协作群</span>
                <span className="block text-xs" style={{ color: "var(--st-muted)" }}>多位助手协同</span>
              </span>
            </span>
          </button>
          <button type="button" className="st-pop-item" onClick={() => setOverlay("connectors")}>
            <span className="flex items-start gap-2.5 min-w-0">
              <Cable size={15} style={{ color: "var(--st-muted)", marginTop: 2 }} />
              <span className="min-w-0">
                <span className="block text-sm font-medium">渠道网关与授权</span>
                <span className="block text-xs" style={{ color: "var(--st-muted)" }}>管理渠道与连接</span>
              </span>
            </span>
          </button>
        </div>
      )}

      {/* Modal / Bottom Sheet Container */}
      {(overlay === "createBot" || overlay === "botCard" || overlay === "authOptions" || overlay === "groupCard" || overlay === "newGroup" || overlay === "connectors" || overlay === "handoff" || overlay === "manuscript") && (
        <div className="st-sheet-wrap">
          <div className="st-sheet st-thin-scroll" role="dialog" aria-modal="true">
            {overlay === "createBot" && (
              <CreateBotModal
                providers={providers}
                busy={busy}
                onCreate={(args) => void handleCreateBot(args)}
                onClose={() => setOverlay(null)}
              />
            )}
            {overlay === "botCard" && friend && (
              <BotConfigSheet
                bot={friend}
                providers={providers}
                uiPrefs={uiPrefs}
                busy={busy}
                onSave={(args) => void handleSaveBotConfig(args)}
                onClone={(b) => void handleCloneBot(b)}
                onHide={(b) => {
                  const dm = dmByBot[b.id];
                  if (dm) toggleHideConversation(dm.id, true);
                }}
                onClose={() => setOverlay(null)}
              />
            )}
            {overlay === "authOptions" && authTargetBot && (
              <AuthOptionsSheet
                bot={authTargetBot}
                providers={providers}
                uiPrefs={uiPrefs}
                busy={busy}
                onBindChannel={(b, pid, mid) => void handleBindChannel(b, pid, mid)}
                onClose={() => setOverlay(null)}
              />
            )}
            {(overlay === "groupCard" || overlay === "newGroup") && (
              <GroupSheet
                group={overlay === "groupCard" && isGroup ? active : undefined}
                bots={botList}
                uiPrefs={uiPrefs}
                busy={busy}
                onSaveNew={(name, memberIds) => {
                  setBusy(true);
                  void createStudioGroup({ name, member_bot_ids: memberIds })
                    .then(async (created) => {
                      await refreshAll(created.id);
                      setActiveId(created.id);
                      setView("chat");
                      setOverlay(null);
                      showToast(`已创建协作群 ${created.name}`);
                    })
                    .catch(() => showToast("创建协作群失败，请重试"))
                    .finally(() => setBusy(false));
                }}
                onSaveMembers={(convId, memberIds) => {
                  setBusy(true);
                  void updateStudioGroupMembers(convId, memberIds)
                    .then((updated) => {
                      setConversations((old) => old.map((c) => (c.id === updated.id ? updated : c)));
                      setOverlay(null);
                      showToast("已更新群成员");
                    })
                    .catch(() => showToast("更新群成员失败"))
                    .finally(() => setBusy(false));
                }}
                onClose={() => setOverlay(null)}
              />
            )}
            {overlay === "connectors" && (
              <ConnectorsSheet providers={providers} catalog={catalog} onClose={() => setOverlay(null)} />
            )}
            {overlay === "handoff" && handoffTarget && (
              <HandoffSheet
                conversation={active}
                bots={botList}
                groups={groups}
                uiPrefs={uiPrefs}
                onPickGroupMember={(bot) => {
                  setOverlay(null);
                  setInsertMentionSignal((old) => ({ botId: bot.id, nonce: (old?.nonce ?? 0) + 1 }));
                }}
                onHandoffToBot={(targetBot) => {
                  const targetConv = dmByBot[targetBot.id];
                  if (!targetConv || !handoffTarget) return;
                  const excerpt = handoffTarget.text.replace(/\s+/g, " ").slice(0, 56);
                  const fromName = friend?.name ?? active.name;
                  setHandoffs((old) => ({ ...old, [targetConv.id]: { fromName, excerpt } }));
                  selectRoom(targetConv.id);
                  showToast(`已带去来自 ${fromName} 的干净摘录`);
                }}
                onForwardGroup={(groupId) => {
                  const msg = handoffTarget;
                  if (!msg) return;
                  setOverlay(null);
                  void previewStudioForward({ source_conversation_id: active.id, source_message_id: msg.id, target_conversation_id: groupId })
                    .then((res) => setForward(res))
                    .catch(() => showToast("生成转发预览失败"));
                }}
                onClose={() => setOverlay(null)}
              />
            )}
            {overlay === "manuscript" && (
              <ManuscriptSheet
                artifacts={allArtifacts}
                activeId={activeArtifactId}
                busy={busy}
                onPick={(id) => setActiveArtifactId(id)}
                onSelectVersion={(doc, ver) => {
                  void selectStudioArtifactVersion(doc.conversation_id, doc.id, ver)
                    .then((updated) => setArtifacts((old) => ({ ...old, [updated.id]: updated })))
                    .catch(() => showToast("切换版本失败"));
                }}
                onDuplicate={(doc, source) => {
                  setBusy(true);
                  void reviseStudioArtifact(doc.conversation_id, doc.id, {
                    content: source.content,
                    instruction: `复制自 v${source.version_number}，正文未改动`,
                  })
                    .then((updated) => {
                      setArtifacts((old) => ({ ...old, [updated.id]: updated }));
                      showToast("已复制为新版本，正文未改动");
                    })
                    .catch(() => showToast("复制为新版本失败"))
                    .finally(() => setBusy(false));
                }}
                onClose={() => setOverlay(null)}
              />
            )}
          </div>
        </div>
      )}

      {toast && (
        <div className="st-toast" role="status" aria-live="polite">
          {toast}
        </div>
      )}
    </div>
  );
}

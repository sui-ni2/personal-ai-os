"use client";

import { ArrowUpRight, BookOpen, Bookmark, Camera, Check, Copy, LockKeyhole, Paperclip, ShieldAlert, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { RichMessage } from "@/components/rich-message";
import {
  studioAttachmentLabel, studioMediaUrl, type StudioApproval, type StudioApprovalDecision, type StudioArtifact,
  type StudioBot, type StudioConversation, type StudioForwardPreview, type StudioMessage,
} from "@/lib/studio-v2-api";
import { BotMascot, resolveBotMascot, type StudioUiPrefs } from "./studio-mascot";

export type LiveReply = { botId: string; text: string; turnIndex: number };

export type StreamActions = {
  onOpenArtifact: (id: string) => void;
  onMaterialize: (message: StudioMessage) => void;
  onApprove: (approvalId: string, decision: StudioApprovalDecision) => void;
  onHandoff: (message: StudioMessage) => void;
  onConfirmForward: () => void;
  onCancelForward: () => void;
};

export function MessageStream({
  conversation,
  messages,
  bots,
  artifacts,
  approvals,
  forward,
  live,
  uiPrefs,
  busyApproval,
  actions,
}: {
  conversation: StudioConversation;
  messages: StudioMessage[];
  bots: Record<string, StudioBot>;
  artifacts: Record<string, StudioArtifact>;
  approvals: Record<string, StudioApproval>;
  forward: StudioForwardPreview | null;
  live: LiveReply | null;
  uiPrefs: StudioUiPrefs;
  busyApproval: boolean;
  actions: StreamActions;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const previousRoom = useRef("");

  const primary = messages.filter((item) => item.visibility !== "thread_collapsed");
  const collapsed = new Map<string, StudioMessage[]>();
  for (const item of messages) {
    if (item.visibility === "thread_collapsed" && item.thread_root_id) {
      collapsed.set(item.thread_root_id, [...(collapsed.get(item.thread_root_id) ?? []), item]);
    }
  }

  useLayoutEffect(() => {
    if (previousRoom.current !== conversation.id) {
      previousRoom.current = conversation.id;
      follow.current = true;
    }
    if (follow.current && scroller.current) {
      scroller.current.scrollTop = scroller.current.scrollHeight;
    }
  }, [conversation.id, primary.length, messages.length, live?.text]);

  return (
    <div
      className="st-scroll-stage st-thin-scroll"
      ref={scroller}
      onScroll={(event) => {
        const node = event.currentTarget;
        follow.current = node.scrollHeight - node.clientHeight - node.scrollTop < 72;
      }}
    >
      <div className="st-stage-inner st-stage-enter space-y-8" aria-live="polite" aria-relevant="additions">
        {primary.map((message, index) => {
          const prev = primary[index - 1];
          const sameAuthor = Boolean(
            prev &&
              message.author_kind === "bot" &&
              prev.author_kind === "bot" &&
              message.author_bot_id &&
              prev.author_bot_id === message.author_bot_id &&
              !prev.approval_id &&
              !message.approval_id &&
              message.run_id === prev.run_id &&
              Date.parse(message.created_at) - Date.parse(prev.created_at) < 120_000,
          );
          const switchedInGroup = Boolean(
            conversation.kind === "group" &&
              prev &&
              message.author_kind === "bot" &&
              prev.author_kind === "bot" &&
              message.author_bot_id &&
              prev.author_bot_id &&
              message.author_bot_id !== prev.author_bot_id &&
              message.run_id &&
              message.run_id === prev.run_id,
          );
          const replies = collapsed.get(message.id) ?? [];

          return (
            <div key={message.id}>
              {switchedInGroup && <div className="st-divider-rule" aria-hidden="true">──</div>}
              <MessageRow
                message={message}
                grouped={sameAuthor}
                conversation={conversation}
                bots={bots}
                artifact={message.artifact_id ? artifacts[message.artifact_id] : undefined}
                approval={message.approval_id ? approvals[message.approval_id] : undefined}
                forward={forward?.source_message_id === message.id ? forward : null}
                footnoteReplies={replies}
                uiPrefs={uiPrefs}
                busyApproval={busyApproval}
                actions={actions}
              />
            </div>
          );
        })}

        {live && (
          <div aria-label={`${bots[live.botId]?.name ?? "伙伴"} 正在回复`}>
            <MessageRow
              message={{
                id: `live-${live.turnIndex}`,
                conversation_id: conversation.id,
                author_kind: "bot",
                author_bot_id: live.botId,
                text: live.text,
                attachments: [],
                steps: [],
                created_at: new Date().toISOString(),
              }}
              grouped={false}
              streaming
              conversation={conversation}
              bots={bots}
              forward={null}
              footnoteReplies={[]}
              uiPrefs={uiPrefs}
              busyApproval={busyApproval}
              actions={actions}
            />
          </div>
        )}
      </div>
    </div>
  );
}

function MessageRow({
  message,
  grouped,
  streaming = false,
  conversation,
  bots,
  artifact,
  approval,
  forward,
  footnoteReplies,
  uiPrefs,
  busyApproval,
  actions,
}: {
  message: StudioMessage;
  grouped: boolean;
  streaming?: boolean;
  conversation: StudioConversation;
  bots: Record<string, StudioBot>;
  artifact?: StudioArtifact;
  approval?: StudioApproval;
  forward: StudioForwardPreview | null;
  footnoteReplies: StudioMessage[];
  uiPrefs: StudioUiPrefs;
  busyApproval: boolean;
  actions: StreamActions;
}) {
  const { author_kind: kind, author_bot_id: botId, text } = message;
  const synced = message.badge === "来自私聊同步";
  const self = kind === "user" || synced;
  const bot = botId ? bots[botId] : undefined;
  const [copied, setCopied] = useState(false);
  const [footnoteOpen, setFootnoteOpen] = useState(false);
  const [lightbox, setLightbox] = useState<{ url: string; name: string } | null>(null);
  const previewRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (forward) previewRef.current?.scrollIntoView({ block: "nearest" });
  }, [forward]);

  useEffect(() => {
    if (!lightbox) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setLightbox(null); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [lightbox]);

  if (approval) {
    const pending = approval.status === "pending";
    const targetBot = approval.bot_id ? bots[approval.bot_id] : undefined;
    return (
      <div className="st-approval-strip" role="region" aria-label="人工确认">
        <div className="flex items-start gap-2.5 min-w-0 flex-1">
          <ShieldAlert size={16} style={{ color: "var(--st-accent)", marginTop: 2, flexShrink: 0 }} aria-hidden="true" />
          <div className="min-w-0 space-y-1">
            <div className="text-sm font-medium" style={{ color: "var(--st-text)" }}>
              {targetBot ? `${targetBot.name}：${approval.summary}` : approval.summary}
            </div>
            {approval.args_preview && (
              <div className="text-xs truncate" style={{ color: "var(--st-muted)" }}>{approval.args_preview}</div>
            )}
          </div>
        </div>
        {pending ? (
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              className="st-btn-accent h-8 px-3.5 text-xs st-pill-badge"
              disabled={busyApproval}
              onClick={() => actions.onApprove(approval.id, "approved")}
            >
              允许这一次
            </button>
            <button
              type="button"
              className="h-8 px-3 rounded-full text-xs st-pill-badge"
              style={{ backgroundColor: "var(--st-surface)", color: "var(--st-muted)", border: "1px solid var(--st-border)" }}
              disabled={busyApproval}
              onClick={() => actions.onApprove(approval.id, "deferred")}
            >
              算了
            </button>
          </div>
        ) : (
          <span className="text-xs st-pill-badge" style={{ color: "var(--st-faint)" }}>
            {approval.status === "approved" ? "已允许这一次" : "已暂缓操作"}
          </span>
        )}
      </div>
    );
  }

  if (kind === "system" && !synced) {
    return (
      <p className="text-center text-xs py-1" style={{ color: "var(--st-faint)" }} role="status">
        {text}
      </p>
    );
  }

  if (self) {
    return (
      <div className="flex justify-end" aria-label={synced ? "转发的摘录" : "你的消息"}>
        <div className="st-user-slab">
          {synced && (
            <div className="mb-1.5 inline-flex items-center gap-1 text-xs" style={{ color: "var(--st-accent)" }}>
              <ArrowUpRight size={13} /> 转自其他伙伴的摘录
            </div>
          )}
          {message.attachments.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-2">
              {message.attachments.map((item, idx) => {
                const thumbUrl = studioMediaUrl(item.url);
                if (thumbUrl) {
                  return (
                    <button
                      key={`${item.media_id ?? item.name}-${idx}`}
                      type="button"
                      className="group relative rounded-2xl overflow-hidden block border text-left"
                      style={{ borderColor: "var(--st-border)", backgroundColor: "var(--st-surface)" }}
                      aria-label={`预览 ${item.name}`}
                      onClick={() => setLightbox({ url: thumbUrl, name: item.name })}
                    >
                      <img src={thumbUrl} alt={item.name} className="max-h-36 max-w-[220px] object-cover block" />
                      <span className="block px-2 py-1 text-[11px] truncate max-w-[220px]" style={{ color: "var(--st-muted)" }}>
                        {item.name}
                      </span>
                    </button>
                  );
                }
                return (
                  <span
                    key={`${item.name}-${idx}`}
                    className="px-2.5 py-1 rounded-xl text-xs inline-flex items-center gap-1.5"
                    style={{ backgroundColor: "var(--st-surface)", border: "1px solid var(--st-border)" }}
                  >
                    {item.kind === "screenshot" && !item.media_id ? (
                      <Bookmark size={12} aria-hidden="true" />
                    ) : item.kind === "screenshot" ? (
                      <Camera size={12} style={{ color: "var(--st-accent)" }} />
                    ) : (
                      <Paperclip size={12} style={{ color: "var(--st-muted)" }} />
                    )}
                    <span>{studioAttachmentLabel(item)}</span>
                  </span>
                );
              })}
            </div>
          )}
          <div className="whitespace-pre-wrap">{text}</div>
        </div>
        {lightbox && (
          <div
            className="fixed inset-0 z-[80] flex items-center justify-center p-4"
            style={{ backgroundColor: "rgba(21, 21, 21, 0.72)" }}
            role="dialog"
            aria-modal="true"
            aria-label={lightbox.name}
            onClick={() => setLightbox(null)}
          >
            <div
              className="relative max-w-[92vw] max-h-[88dvh] rounded-2xl overflow-hidden p-2"
              style={{ backgroundColor: "var(--st-surface)", border: "1px solid var(--st-border)" }}
              onClick={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                aria-label="关闭大图"
                className="st-icon-btn absolute top-3 right-3"
                style={{ backgroundColor: "var(--st-surface)" }}
                onClick={() => setLightbox(null)}
              >
                <X size={16} />
              </button>
              <img src={lightbox.url} alt={lightbox.name} className="max-w-full max-h-[80dvh] rounded-xl object-contain" />
            </div>
          </div>
        )}
      </div>
    );
  }

  const mascot = bot ? resolveBotMascot(bot, uiPrefs) : undefined;
  const footnoteNames = [...new Set(footnoteReplies.map((r) => (r.author_bot_id ? bots[r.author_bot_id]?.name : "")).filter(Boolean))];

  async function copyText() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      /* ignore clipboard denial */
    }
  }

  return (
    <article aria-label={bot?.name ?? "伙伴"}>
      {!grouped && bot && (conversation.kind === "group" || !text.trim()) && (
        <div className="flex items-center gap-2 mb-2 text-xs font-medium" style={{ color: "var(--st-muted)" }}>
          {mascot && <BotMascot shape={mascot.shape} color={mascot.color} size={18} />}
          <span>{bot.name}</span>
        </div>
      )}

      {streaming && !text ? (
        <div className="text-sm flex items-center gap-2" style={{ color: "var(--st-muted)" }} role="status">
          <span>正在思考整理…</span>
          <span className="st-cursor" aria-hidden="true" />
        </div>
      ) : (
        <div className="st-rich-body">
          <RichMessage content={text} />
          {streaming && <span className="st-cursor" aria-hidden="true" />}
        </div>
      )}

      {message.attachments.length > 0 && (
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {message.attachments.map((item) => (
            <span
              key={item.name}
              className="px-2.5 py-1 rounded-full text-xs inline-flex items-center gap-1"
              style={{ backgroundColor: "var(--st-stone)", color: "var(--st-muted)" }}
            >
              <Paperclip size={12} /> {item.name}
            </span>
          ))}
        </div>
      )}

      {footnoteReplies.length > 0 && (
        <div className="mt-3.5">
          <button
            type="button"
            className="text-xs transition-opacity hover:opacity-80"
            style={{ color: "var(--st-muted)" }}
            aria-expanded={footnoteOpen}
            onClick={() => setFootnoteOpen((v) => !v)}
          >
            {footnoteNames.length ? `${footnoteNames.join(" 与 ")}低声核对了 ${footnoteReplies.length} 处细节` : `内部协同核对了 ${footnoteReplies.length} 处细节`}
            {" · "}
            {footnoteOpen ? "收起" : "展开"}
          </button>
          {footnoteOpen && (
            <div className="mt-2.5 st-footnote-branch space-y-2.5 text-xs leading-relaxed" style={{ color: "var(--st-muted)" }}>
              {footnoteReplies.map((reply) => {
                const author = reply.author_bot_id ? bots[reply.author_bot_id] : undefined;
                return (
                  <div key={reply.id} className="space-y-0.5">
                    {author && <div className="font-medium" style={{ color: "var(--st-text)" }}>{author.name}</div>}
                    <RichMessage content={reply.text} />
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {!streaming && Boolean(text.trim()) && (
        <div className="mt-3.5 flex flex-wrap items-center gap-4 text-xs" style={{ color: "var(--st-muted)" }}>
          <button type="button" className="h-8 inline-flex items-center gap-1.5 hover:opacity-80" onClick={() => void copyText()}>
            {copied ? <Check size={14} style={{ color: "var(--st-ok)" }} /> : <Copy size={14} />}
            <span>{copied ? "已复制 ✓" : "复制"}</span>
          </button>

          <button
            type="button"
            className="h-8 inline-flex items-center gap-1.5 hover:opacity-80"
            onClick={() => (artifact ? actions.onOpenArtifact(artifact.id) : actions.onMaterialize(message))}
          >
            <BookOpen size={14} />
            <span>{artifact ? "已存文稿 · 查看" : "存为文稿"}</span>
          </button>

          <button type="button" className="h-8 inline-flex items-center gap-1.5 hover:opacity-80" onClick={() => actions.onHandoff(message)}>
            <ArrowUpRight size={14} />
            <span>叫谁接着看</span>
          </button>
        </div>
      )}

      {forward && (
        <section
          ref={previewRef}
          className="mt-4 p-4 rounded-2xl space-y-2.5"
          style={{ backgroundColor: "var(--st-stone)", border: "1px solid var(--st-border)" }}
          aria-label="确认转发到群聊"
        >
          <div className="flex items-center gap-2 text-xs font-medium">
            <LockKeyhole size={13} style={{ color: "var(--st-accent)" }} />
            <span>仅同步公开摘要，不携带私密备忘</span>
          </div>
          <blockquote className="text-xs leading-relaxed pl-3 st-footnote-branch" style={{ color: "var(--st-muted)" }}>
            {forward.preview_text}
          </blockquote>
          <div className="flex items-center gap-2 pt-1">
            <button type="button" className="st-btn-accent h-8 px-3.5 text-xs" onClick={actions.onConfirmForward}>
              确认转发
            </button>
            <button
              type="button"
              className="h-8 px-3 rounded-full text-xs"
              style={{ backgroundColor: "var(--st-surface)", color: "var(--st-muted)", border: "1px solid var(--st-border)" }}
              onClick={actions.onCancelForward}
            >
              取消
            </button>
          </div>
        </section>
      )}
    </article>
  );
}

"use client";

import { ArrowUp, Bookmark, Camera, ImagePlus, LockKeyhole, Paperclip, Square, X } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState, type ChangeEvent, type ClipboardEvent, type FormEvent, type KeyboardEvent } from "react";
import { studioAttachmentLabel, studioMediaUrl, uploadStudioMedia, type StudioAttachmentMeta, type StudioBot, type StudioConversation, type StudioStopKind } from "@/lib/studio-v2-api";
import { BotMascot, resolveBotMascot, type StudioUiPrefs } from "./studio-mascot";

export type ComposerDraft = {
  text: string;
  attachments: StudioAttachmentMeta[];
  mentionedBotIds: string[];
  proposalGate: StudioStopKind | null;
  includeEchoTool: boolean;
};

export const emptyComposerDraft: ComposerDraft = {
  text: "",
  attachments: [],
  mentionedBotIds: [],
  proposalGate: null,
  includeEchoTool: false,
};

export type HandoffBanner = {
  fromName: string;
  excerpt: string;
};

const mentionFragment = /(?:^|[\s，。！？、])(@[^\s@，！？、]*)$/u;

export function PillComposer({
  conversation,
  friend,
  bots,
  draft,
  uiPrefs,
  locked,
  canScreenCapture,
  activeRun,
  busy,
  handoff,
  insertMentionSignal,
  onOpenAuthOptions,
  onClearHandoff,
  onNotify,
  onDraft,
  onAttach,
  capturing,
  onCaptureChange,
  onSend,
  onStop,
}: {
  conversation: StudioConversation;
  friend?: StudioBot;
  bots: Record<string, StudioBot>;
  draft: ComposerDraft;
  uiPrefs: StudioUiPrefs;
  locked: boolean;
  canScreenCapture: boolean;
  activeRun: boolean;
  busy: boolean;
  handoff: HandoffBanner | null;
  insertMentionSignal?: { botId: string; nonce: number } | null;
  onOpenAuthOptions: () => void;
  onClearHandoff: () => void;
  onNotify: (msg: string) => void;
  onDraft: (draft: ComposerDraft) => void;
  onAttach: (item: StudioAttachmentMeta) => void;
  capturing: boolean;
  onCaptureChange: (pending: boolean) => void;
  onSend: () => void;
  onStop: () => void;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const filePicker = useRef<HTMLInputElement>(null);
  const nextCaret = useRef<number | null>(null);
  const popId = useId();
  const [mentionOpen, setMentionOpen] = useState(false);
  const [cursor, setCursor] = useState(0);

  const isGroup = conversation.kind === "group";
  const members = conversation.member_bot_ids
    .map((id) => bots[id])
    .filter((bot): bot is StudioBot => Boolean(bot && bot.enabled));

  const query = (() => {
    const pos = input.current?.selectionStart ?? draft.text.length;
    const hit = draft.text.slice(0, pos).match(mentionFragment)?.[1];
    return hit ? hit.slice(1).toLowerCase() : "";
  })();
  const matches = members.filter(
    (bot) => !query || bot.name.toLowerCase().includes(query) || bot.role_title.toLowerCase().includes(query),
  );

  const canSend = !locked && !capturing && Boolean(draft.text.trim() || draft.attachments.length) && !busy && !activeRun;
  const placeholder = locked
    ? `授权后即可给 ${friend?.name ?? conversation.name} 发消息`
    : isGroup
      ? "直接发言，或输入 @ 按顺序协作…"
      : `给 ${friend?.name ?? conversation.name} 发消息…`;

  useLayoutEffect(() => {
    if (nextCaret.current === null) return;
    input.current?.setSelectionRange(nextCaret.current, nextCaret.current);
    nextCaret.current = null;
  });

  useLayoutEffect(() => {
    const node = input.current;
    if (!node) return;
    node.style.height = "auto";
    node.style.height = `${Math.min(128, Math.max(40, node.scrollHeight))}px`;
  }, [draft.text]);

  useLayoutEffect(() => {
    if (!insertMentionSignal) return;
    const bot = bots[insertMentionSignal.botId];
    if (bot) insertMention(bot);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [insertMentionSignal?.nonce]);

  function insertMention(bot: StudioBot) {
    const start = input.current?.selectionStart ?? draft.text.length;
    const end = input.current?.selectionEnd ?? start;
    const before = draft.text.slice(0, start);
    const fragment = start === end ? before.match(mentionFragment)?.[1] : undefined;
    const prefix = fragment ? before.slice(0, -fragment.length) : before;
    const suffix = draft.text.slice(end);
    const mention = `${prefix && !/\s$/.test(prefix) ? " " : ""}@${bot.name}`;
    const separator = /^\s/.test(suffix) ? "" : " ";
    nextCaret.current = prefix.length + mention.length + 1;
    onDraft({
      ...draft,
      text: `${prefix}${mention}${separator}${suffix}`,
      mentionedBotIds: draft.mentionedBotIds.includes(bot.id) ? draft.mentionedBotIds : [...draft.mentionedBotIds, bot.id],
    });
    setMentionOpen(false);
    input.current?.focus();
  }

  async function extractStreamFrameBlob(stream: MediaStream): Promise<{ blob: Blob; dims: string } | null> {
    const video = document.createElement("video");
    video.srcObject = stream;
    video.muted = true;
    video.playsInline = true;
    try {
      await new Promise<void>((resolve) => {
        if (video.readyState >= 1) { resolve(); return; }
        const timer = window.setTimeout(resolve, 1500);
        video.onloadedmetadata = () => { window.clearTimeout(timer); resolve(); };
      });
      try { await video.play(); } catch { /* headless video play may be suppressed */ }
      const rawW = video.videoWidth || 1280;
      const rawH = video.videoHeight || 720;
      const scale = Math.min(1, 1600 / Math.max(rawW, rawH));
      const w = Math.max(1, Math.round(rawW * scale));
      const h = Math.max(1, Math.round(rawH * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.drawImage(video, 0, 0, w, h);
      const webpBlob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.86));
      const blob = webpBlob ?? await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
      if (!blob) return null;
      return { blob, dims: ` (${w}x${h})` };
    } finally {
      video.srcObject = null;
    }
  }

  async function uploadAndAttachImage(blob: Blob, name: string, kind: "screenshot" | "image") {
    const uploaded = await uploadStudioMedia(blob);
    const meta: StudioAttachmentMeta = {
      name,
      kind,
      size_bytes: uploaded.byte_size,
      media_id: uploaded.id,
      content_type: uploaded.content_type,
      url: uploaded.url,
    };
    onAttach(meta);
    input.current?.focus();
  }

  async function handlePickedFiles(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || locked || busy || capturing) return;
    onCaptureChange(true);
    try {
      await uploadAndAttachImage(file, file.name || "图片.png", "image");
      onNotify("已上传图片，发送即可让模型识图分析");
    } catch {
      onNotify("仅支持 4MB 以内的 PNG / JPEG / WebP 图片");
    } finally {
      onCaptureChange(false);
    }
  }

  async function handlePaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    if (locked || busy || capturing) return;
    const item = Array.from(event.clipboardData?.items ?? []).find((entry) => entry.type.startsWith("image/"));
    const file = item?.getAsFile();
    if (!file) return;
    event.preventDefault();
    onCaptureChange(true);
    try {
      const stamp = new Date().toTimeString().slice(0, 5).replace(":", "");
      await uploadAndAttachImage(file, file.name || `粘贴截图-${stamp}.png`, "screenshot");
      onNotify("已粘贴截图并上传，直接发送即可分析");
    } catch {
      onNotify("剪贴板图片上传失败（仅支持 4MB 内 PNG/JPEG/WebP）");
    } finally {
      onCaptureChange(false);
    }
  }

  async function captureInstantScreen() {
    if (capturing || busy || locked) return;
    onCaptureChange(true);
    const stamp = new Date().toTimeString().slice(0, 5).replace(":", "");
    function attachMarker(reason: string) {
      // Still useful as a timestamped note, but the draft has no confirmed image attachment.
      onAttach({ name: `画面标记-${stamp}`, kind: "screenshot" });
      onNotify(`${reason}；仅附带标记，消息不含图像。需要识图请手动上传图片。`);
      input.current?.focus();
    }

    try {
      if (typeof navigator !== "undefined" && navigator.mediaDevices?.getDisplayMedia) {
        const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
        try {
          const captured = await extractStreamFrameBlob(stream);
          if (captured) {
            const ext = captured.blob.type === "image/webp" ? "webp" : "png";
            try {
              await uploadAndAttachImage(captured.blob, `即时截屏-${stamp}${captured.dims}.${ext}`, "screenshot");
              onNotify("已截取真实画面并上传，直接发送即可识图分析");
            } catch {
              attachMarker("未能确认截图上传成功");
            }
          } else {
            attachMarker("未取得截图");
          }
        } finally {
          stream.getTracks().forEach((t) => t.stop());
        }
        return;
      }
      attachMarker("当前环境不支持屏幕共享");
    } catch (err) {
      const name = err instanceof Error ? err.name : "";
      if (name === "NotAllowedError" || name === "AbortError") {
        onNotify("未授予截屏权限，已取消");
      } else {
        attachMarker("未取得截图");
      }
    } finally {
      onCaptureChange(false);
    }
  }

  function submit(event?: FormEvent) {
    event?.preventDefault();
    if (!canSend) return;
    onSend();
    setMentionOpen(false);
  }

  function handleKeys(event: KeyboardEvent<HTMLFormElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (mentionOpen && matches.length > 0 && event.target === input.current) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setCursor((v) => (v + 1) % matches.length);
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setCursor((v) => (v - 1 + matches.length) % matches.length);
        return;
      }
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        insertMention(matches[Math.min(cursor, matches.length - 1)]);
        return;
      }
    }
    if (event.key === "Escape" && mentionOpen) {
      event.preventDefault();
      setMentionOpen(false);
    } else if (event.target === input.current && event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submit();
    }
  }

  return (
    <div className="st-composer-dock">
      <div className="st-composer-wrap">
        {locked && friend && (
          <div className="st-lock-banner" role="region" aria-label="渠道授权提示">
            <div className="flex items-start gap-2.5 min-w-0">
              <LockKeyhole size={16} style={{ color: "var(--st-muted)", marginTop: 2, flexShrink: 0 }} aria-hidden="true" />
              <div className="min-w-0 space-y-0.5">
                <div className="text-sm font-medium">{friend.name} 需要关联订阅或 API 渠道</div>
                <div className="text-xs leading-relaxed" style={{ color: "var(--st-muted)" }}>
                  绑定服务端可用渠道（支持流式与即时截屏）后，即可向 {friend.name} 发送消息。
                </div>
              </div>
            </div>
            <button type="button" className="st-btn-accent h-9 px-3.5 text-xs st-pill-badge" onClick={onOpenAuthOptions}>
              查看选项
            </button>
          </div>
        )}

        {isGroup && mentionOpen && !locked && (
          <div id={`${popId}-mention`} className="st-mention-bar st-thin-scroll" role="listbox" aria-label="点名在场伙伴">
            <span className="text-xs px-1.5 shrink-0" style={{ color: "var(--st-faint)" }}>按顺序合写</span>
            {matches.length === 0 ? (
              <span className="text-xs px-2" style={{ color: "var(--st-muted)" }}>没有匹配的在场伙伴</span>
            ) : (
              matches.map((bot, index) => {
                const m = resolveBotMascot(bot, uiPrefs);
                return (
                  <button
                    key={bot.id}
                    type="button"
                    role="option"
                    aria-selected={index === cursor}
                    className="h-9 px-3 rounded-full text-xs font-medium inline-flex items-center gap-1.5 st-pill-badge"
                    style={{
                      backgroundColor: index === cursor ? "var(--st-accent-soft)" : "var(--st-stone)",
                      color: index === cursor ? "var(--st-accent)" : "var(--st-text)",
                    }}
                    onClick={() => insertMention(bot)}
                  >
                    <BotMascot shape={m.shape} color={m.color} size={16} />
                    <span>@{bot.name}</span>
                  </button>
                );
              })
            )}
          </div>
        )}

        <form
          className="st-composer-island"
          style={{ opacity: locked ? 0.62 : 1 }}
          onSubmit={submit}
          onKeyDown={handleKeys}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setMentionOpen(false);
          }}
        >
          {handoff && !locked && (
            <div
              className="mb-2 px-3 py-2 rounded-2xl flex items-start justify-between gap-2 text-xs"
              style={{ backgroundColor: "var(--st-stone)", color: "var(--st-text)" }}
            >
              <div className="min-w-0 leading-relaxed">
                <span className="font-medium">转自 {handoff.fromName}：</span>
                <span style={{ color: "var(--st-muted)" }}>“{handoff.excerpt}”</span>
              </div>
              <button type="button" className="w-6 h-6 rounded-full inline-flex items-center justify-center shrink-0" aria-label="移除摘录" onClick={onClearHandoff}>
                <X size={13} />
              </button>
            </div>
          )}

          {(draft.attachments.length > 0 || draft.mentionedBotIds.length > 0) && !locked && (
            <div className="mb-2 flex flex-wrap gap-1.5 px-1" aria-label="本次附带项">
              {draft.mentionedBotIds.map((id) =>
                bots[id] ? (
                  <span
                    key={id}
                    className="px-2.5 py-1 rounded-full text-xs inline-flex items-center gap-1.5"
                    style={{ backgroundColor: "var(--st-accent-soft)", color: "var(--st-accent)" }}
                  >
                    @{bots[id].name}
                    <button
                      type="button"
                      aria-label={`取消点名 ${bots[id].name}`}
                      onClick={() => onDraft({ ...draft, mentionedBotIds: draft.mentionedBotIds.filter((item) => item !== id) })}
                    >
                      <X size={12} />
                    </button>
                  </span>
                ) : null,
              )}
              {draft.attachments.map((item, idx) => {
                const thumbUrl = studioMediaUrl(item.url);
                return (
                  <span
                    key={`${item.media_id ?? item.name}-${idx}`}
                    className="px-2 py-1 rounded-full text-xs inline-flex items-center gap-1.5"
                    style={{ backgroundColor: "var(--st-stone)", color: "var(--st-text)" }}
                  >
                    {thumbUrl ? (
                      <img src={thumbUrl} alt={item.name} className="w-5 h-5 rounded-full object-cover shrink-0" />
                    ) : item.kind === "screenshot" && !item.media_id ? (
                      <Bookmark size={12} aria-hidden="true" />
                    ) : item.kind === "screenshot" ? (
                      <Camera size={12} style={{ color: "var(--st-accent)" }} />
                    ) : (
                      <Paperclip size={12} />
                    )}
                    <span className="truncate max-w-[190px]">{studioAttachmentLabel(item)}</span>
                    <button
                      type="button"
                      aria-label={`移除 ${studioAttachmentLabel(item)}`}
                      onClick={() => onDraft({ ...draft, attachments: draft.attachments.filter((_, i) => i !== idx) })}
                    >
                      <X size={12} />
                    </button>
                  </span>
                );
              })}
            </div>
          )}

          <div className="flex items-end gap-1.5">
            {isGroup && !locked && (
              <button
                type="button"
                className="w-10 h-10 rounded-full inline-flex items-center justify-center shrink-0 text-sm font-semibold"
                style={{ color: mentionOpen ? "var(--st-accent)" : "var(--st-muted)" }}
                aria-label="提及群内伙伴"
                aria-expanded={mentionOpen}
                onClick={() => {
                  setCursor(0);
                  setMentionOpen((v) => !v);
                }}
              >
                @
              </button>
            )}

            {canScreenCapture && !locked && (
              <>
                <input
                  ref={filePicker}
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  className="hidden"
                  onChange={(e) => void handlePickedFiles(e)}
                />
                <button
                  type="button"
                  className="w-10 h-10 rounded-full inline-flex items-center justify-center shrink-0"
                  style={{ color: "var(--st-muted)" }}
                  title="上传图片"
                  aria-label="上传图片"
                  disabled={capturing || busy}
                  onClick={() => filePicker.current?.click()}
                >
                  <ImagePlus size={17} />
                </button>
                <button
                  type="button"
                  className="w-10 h-10 rounded-full inline-flex items-center justify-center shrink-0"
                  style={{
                    color: draft.attachments.some((a) => a.kind === "screenshot") ? "var(--st-accent)" : "var(--st-muted)",
                    backgroundColor: draft.attachments.some((a) => a.kind === "screenshot") ? "var(--st-accent-soft)" : "transparent",
                  }}
                  title="即时截屏分析"
                  aria-label="即时截屏"
                  disabled={capturing || busy}
                  onClick={() => void captureInstantScreen()}
                >
                  <Camera size={17} />
                </button>
              </>
            )}

            <textarea
              ref={input}
              rows={1}
              disabled={locked}
              aria-label={isGroup ? "输入群聊消息" : "输入私聊消息"}
              placeholder={placeholder}
              value={draft.text}
              className="flex-1 bg-transparent outline-none resize-none py-2 px-2 max-h-32 leading-relaxed"
              style={{ color: "var(--st-text)" }}
              onPaste={(e) => void handlePaste(e)}
              onChange={(event) => {
                const { value, selectionStart } = event.currentTarget;
                const kept = draft.mentionedBotIds.filter((id) => bots[id] && value.includes(`@${bots[id].name}`));
                onDraft({ ...draft, text: value, mentionedBotIds: kept });
                setCursor(0);
                setMentionOpen(isGroup && mentionFragment.test(value.slice(0, selectionStart)));
              }}
            />

            {activeRun ? (
              <button
                type="button"
                className="st-btn-accent w-10 h-10 inline-flex items-center justify-center shrink-0"
                aria-label="停止协作"
                disabled={busy}
                onClick={onStop}
              >
                <Square size={13} fill="currentColor" stroke="none" />
              </button>
            ) : (
              <button
                type="submit"
                className="st-btn-accent w-10 h-10 inline-flex items-center justify-center shrink-0"
                aria-label="发送消息"
                disabled={!canSend}
              >
                <ArrowUp size={18} />
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}

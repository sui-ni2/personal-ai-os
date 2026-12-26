export type SseEvent = {
  id: string;
  type: "context" | "routing" | "message" | "tool_start" | "tool_result" | "error" | "done";
  status: "started" | "running" | "succeeded" | "failed" | "cancelled" | "interrupted" | "outcome_unknown" | "retry_safe" | "retry_requires_confirmation";
  conversation_id?: string;
  tool?: string;
  duration_ms?: number;
  payload: Record<string, unknown>;
  created_at: string;
};

const csrfCookieName = "personal_ai_os_csrf";

export const AUTH_REQUIRED_EVENT = "personal-ai-os:auth-required";
export const PROJECTS_CHANGED_EVENT = "personal-ai-os:projects-changed";

export function requestHeaders(method = "GET", supplied?: HeadersInit): Headers {
  const headers = new Headers(supplied);
  if (!headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  if (!["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase()) && typeof document !== "undefined") {
    const prefix = csrfCookieName + "=";
    const cookie = document.cookie.split(";").map((item) => item.trim()).find((item) => item.startsWith(prefix));
    if (cookie) headers.set("X-Personal-AI-OS-CSRF", cookie.slice(prefix.length));
  }
  return headers;
}

export function notifyAuthRequired(path: string, status: number) {
  if (status !== 401 || typeof window === "undefined") return;
  const url = new URL(path, window.location.origin);
  if (url.origin === window.location.origin && url.pathname.startsWith("/api/") &&
      !["/api/auth/login", "/api/auth/status"].includes(url.pathname.replace(/\/$/, ""))) {
    window.dispatchEvent(new CustomEvent(AUTH_REQUIRED_EVENT));
  }
}

export class ApiResponseError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`Request failed (${status})`);
    this.status = status;
  }
}

export async function apiJson<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: requestHeaders(init?.method || "GET", init?.headers),
  });
  if (!response.ok) {
    notifyAuthRequired(path, response.status);
    throw new ApiResponseError(response.status);
  }
  return response.json() as Promise<T>;
}

export async function streamSse(
  path: string,
  body: unknown,
  onEvent: (event: SseEvent) => void,
): Promise<void> {
  const response = await fetch(path, {
    method: "POST",
    headers: requestHeaders("POST"),
    body: JSON.stringify(body),
  });
  if (!response.ok || !response.body) {
    notifyAuthRequired(path, response.status);
    throw new Error(`Stream failed (${response.status})`);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let terminalReceived = false;

  try {
    while (true) {
      let result: ReadableStreamReadResult<Uint8Array>;
      try {
        result = await reader.read();
      } catch (error) {
        // Once the server has reported a terminal result, a later transport
        // interruption cannot undo that result.
        if (terminalReceived) return;
        throw error;
      }
      const { value, done } = result;
      buffer += decoder.decode(value, { stream: !done });
      const frames = buffer.split("\n\n");
      buffer = frames.pop() || "";
      for (const frame of frames) {
        const data = frame.split("\n").find((line) => line.startsWith("data: "));
        if (!data) continue;
        const event = JSON.parse(data.slice(6)) as SseEvent;
        onEvent(event);
        // Preflight rejection can emit an error without a following done.
        if (event.type === "done" || event.type === "error") terminalReceived = true;
      }
      if (done) break;
    }
    if (!terminalReceived) throw new Error("Chat stream ended without a terminal event");
  } finally {
    reader.releaseLock();
  }
}

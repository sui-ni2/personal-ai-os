import { expect, test, type Page, type Route } from "@playwright/test";

const api = "http://127.0.0.1:8000/api";
const activeConversationKey = "personal-ai-os.active-conversation";
const streamPath = "**/api/chat/stream";
const conversationListPath = "**/api/conversations";
const completeReply = "Deterministic E2E response from openai";
const partialReply = "UNCONFIRMED partial response";
const interruptedNotice = "The connection ended before the response";
const alert = (page: Page) => page.locator('article[role="alert"]');
const activeId = (page: Page) => page.evaluate((key) => localStorage.getItem(key), activeConversationKey);

function sse(type: string, status: string, payload: Record<string, unknown>, conversationId?: string) {
  return `event: ${type}\ndata: ${JSON.stringify({
    id: `transport-fixture-${type}`,
    type,
    status,
    conversation_id: conversationId,
    payload,
    created_at: "2026-01-01T00:00:00Z",
  })}\n\n`;
}

async function send(page: Page, content: string) {
  await page.getByLabel("Message", { exact: true }).fill(content);
  const button = page.getByRole("button", { name: "Send message", exact: true });
  await expect(button).toBeEnabled();
  await Promise.all([page.waitForRequest(streamPath), button.click()]);
}

async function ready(page: Page) {
  await expect(page.locator('[aria-live="polite"][aria-busy]')).toHaveAttribute("aria-busy", "false");
}

test.beforeEach(async ({ page, request }) => {
  const response = await request.put(`${api}/budgets`, {
    data: { scope_type: "project", scope_id: "general", period: "daily", limit_tokens: 100_000, warn_percent: 80, hard_limit: true },
  });
  expect(response.ok()).toBeTruthy();
  await page.addInitScript(() => localStorage.setItem("personal-ai-os:experience-mode", "advanced"));
  await page.goto("/chat?new=1");
});

test("a clean EOF without any terminal event is an interrupted response, not a completed placeholder", async ({ page }) => {
  await page.route(streamPath, (route) => route.fulfill({ status: 200, contentType: "text/event-stream", body: "" }), { times: 1 });
  await send(page, "Empty stream fixture.");
  await expect(alert(page)).toContainText(interruptedNotice);
  await ready(page);
  await expect(page.getByText("Responding…", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Save Outcome" })).toHaveCount(0);
});

test("a real persisted response whose final event is lost is not presented as a completed partial answer", async ({ page }) => {
  let storedConversationId = "";
  let requests = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/chat/stream" && request.method() === "POST") requests++;
  });
  await page.route(streamPath, async (route: Route) => {
    // Call the app's deterministic local backend exactly once, then simulate transport
    // loss by delivering a partial delta and omitting its actual terminal event.
    const response = await route.fetch({ maxRetries: 0 });
    expect(response.ok()).toBeTruthy();
    const frames = (await response.text()).split("\n\n").filter(Boolean);
    const events = frames.map((frame) => JSON.parse(frame.split("\n").find((line) => line.startsWith("data: "))!.slice(6)));
    const context = events.find((event) => event.type === "context");
    const done = events.find((event) => event.type === "done");
    expect(done?.status).toBe("succeeded");
    storedConversationId = context.conversation_id;
    expect(storedConversationId).toBe(done.payload.conversation_id);
    const contextFrame = frames[events.indexOf(context)];
    await route.fulfill({
      status: 200, contentType: "text/event-stream",
      body: contextFrame + "\n\n" + sse("message", "running", { delta: partialReply }, storedConversationId),
    });
  }, { times: 1 });

  await send(page, "Response with an unseen completion receipt.");
  await expect(alert(page)).toContainText(interruptedNotice);
  await ready(page);
  await expect(alert(page)).toContainText("Unconfirmed partial text:");
  await expect(alert(page)).toContainText(partialReply);
  await expect(page.getByText("Response with an unseen completion receipt.", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Save Outcome" })).toHaveCount(0);
  expect(requests).toBe(1);
  expect(await activeId(page)).toBe(storedConversationId);

  // The actual outcome is unknown until the recorded conversation is checked.
  // This fixture intentionally persisted a complete answer before transport loss.
  await page.goto("/chat");
  await expect(page.getByText(completeReply, { exact: true })).toBeVisible();
  expect(await activeId(page)).toBe(storedConversationId);
  await expect(page.getByRole("button", { name: "Save Outcome" })).toBeVisible();
});

test("an explicit early budget error is a terminal response even without a done frame", async ({ page }) => {
  await page.route(streamPath, (route) => route.fulfill({
    status: 200, contentType: "text/event-stream",
    body: sse("error", "failed", { code: "budget_hard_limit", message: "Blocked" }),
  }), { times: 1 });
  await send(page, "Budget error fixture.");
  await expect(alert(page)).toContainText("Budget hard limit reached. No provider request was sent.");
  await ready(page);
  await expect(page.getByText(interruptedNotice, { exact: false })).toHaveCount(0);
});

test("an aborted request does not retry automatically and a subsequent manual send works", async ({ page }) => {
  let requests = 0;
  page.on("request", (request) => { if (new URL(request.url()).pathname === "/api/chat/stream") requests++; });
  await page.route(streamPath, (route) => route.abort("aborted"), { times: 1 });
  await send(page, "Aborted request fixture.");
  await expect(alert(page)).toContainText(interruptedNotice);
  await ready(page);
  expect(requests).toBe(1);
  await send(page, "Another deliberate request after interruption.");
  await expect(page.getByText(completeReply, { exact: true })).toBeVisible();
  await ready(page);
  expect(requests).toBe(2);
});

test("a confirmed response remains visible when refreshing the conversation list fails", async ({ page }) => {
  // Wait until initial load has populated the model and the send control is usable.
  await page.getByLabel("Message", { exact: true }).fill("Completed response, failed refresh.");
  await expect(page.getByRole("button", { name: "Send message", exact: true })).toBeEnabled();
  await page.route(conversationListPath, (route) => route.fulfill({ status: 503, json: { detail: "Synthetic history failure" } }), { times: 1 });
  const refreshFailed = page.waitForResponse((response) =>
    new URL(response.url()).pathname === "/api/conversations" && response.request().method() === "GET" && response.status() === 503
  );
  await send(page, "Completed response, failed refresh.");
  await refreshFailed;
  await ready(page);
  await expect(page.getByText(completeReply, { exact: true })).toBeVisible();
  await expect(alert(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Save Outcome" })).toBeVisible();
  const id = await activeId(page);
  expect(id).toBeTruthy();
  await page.getByRole("button", { name: "Open conversation history" }).click();
  await expect(page.getByRole("dialog", { name: "Conversation history" })).toContainText("Conversation history could not refresh.");
  await page.goto("/chat");
  await expect(page.getByText(completeReply, { exact: true })).toBeVisible();
  expect(await activeId(page)).toBe(id);
});

test("a failed done event does not turn an unconfirmed delta into a completed answer", async ({ page }) => {
  await page.route(streamPath, (route) => route.fulfill({
    status: 200, contentType: "text/event-stream",
    body: sse("message", "running", { delta: partialReply }) + sse("done", "failed", {}),
  }), { times: 1 });
  await send(page, "Failed terminal fixture.");
  await expect(alert(page)).toContainText("The request could not be completed.");
  await ready(page);
  await expect(page.getByRole("button", { name: "Save Outcome" })).toHaveCount(0);
  await expect(page.getByText(partialReply, { exact: true })).toHaveCount(0);
});

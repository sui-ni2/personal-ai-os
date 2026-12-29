import { randomUUID } from "node:crypto";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const savedKey = "personal-ai-os.active-conversation";

async function create(request: APIRequestContext, title: string): Promise<string> {
  const response = await request.post("http://127.0.0.1:8000/api/conversations", {
    data: { project_id: "general", provider: "openai", model: "openai-e2e", title },
  });
  expect(response.status()).toBe(201);
  return (await response.json()).id;
}

// Wait for the real detail response, then hold delivery until the test completes its UI action.
async function holdDetail(page: Page, id: string, fail = false) {
  let ready!: () => void, release!: () => void;
  const pending = new Promise<void>(resolve => { ready = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**/api/conversations/${id}`, async route => {
    const response = await route.fetch();
    ready();
    await gate;
    if (fail) await route.fulfill({ status: 503, body: "temporarily unavailable" });
    else await route.fulfill({ response });
  }, { times: 1 });
  return { pending, release };
}

test("startup restore preserves a history drawer opened after the request", async ({ request, page }, info) => {
  const title = `Saved drawer restore ${info.project.name} ${randomUUID()}`;
  const id = await create(request, title);
  await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [savedKey, id]);
  const held = await holdDetail(page, id);
  const trigger = page.getByRole("button", { name: "Open conversation history" });
  const drawer = page.getByRole("dialog", { name: "Conversation history" });
  await page.goto("/chat");
  await held.pending;
  try {
    await trigger.click();
    await expect(drawer.getByRole("button", { name: "Close conversation history" })).toBeFocused();
  } finally { held.release(); }
  await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
  await expect(drawer.getByRole("button", { name: "Close conversation history" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(drawer).toHaveCount(0);
  await expect(trigger).toBeFocused();
});

for (const reopen of [false, true]) {
  test(`history selection respects the current drawer when its detail arrives (reopened: ${reopen})`, async ({ request, page }, info) => {
    const title = `Selected drawer ${info.project.name} ${randomUUID()}`;
    const id = await create(request, title);
    const held = await holdDetail(page, id);
    const trigger = page.getByRole("button", { name: "Open conversation history" });
    const drawer = page.getByRole("dialog", { name: "Conversation history" });
    await page.goto("/chat?new=1");
    await trigger.click();
    await drawer.getByRole("button", { name: new RegExp(title) }).click();
    await held.pending;
    try {
      await expect(drawer).toBeVisible();
      if (reopen) {
        await drawer.getByRole("button", { name: "Close conversation history" }).click();
        await expect(trigger).toBeFocused();
        await trigger.click();
        await expect(drawer).toBeVisible();
      }
    } finally { held.release(); }
    await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
    if (reopen) {
      await expect(drawer.getByRole("button", { name: new RegExp(title) })).toHaveAttribute("aria-current", "true");
      await expect(drawer.getByRole("button", { name: "Close conversation history" })).toBeFocused();
    } else {
      await expect(drawer).toHaveCount(0);
      await expect(trigger).toBeFocused();
    }
  });
}

test("a failed restore and a successful retry respect history opened while each is pending", async ({ request, page }, info) => {
  const title = `Drawer restore retry ${info.project.name} ${randomUUID()}`;
  const id = await create(request, title);
  await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [savedKey, id]);
  const failed = await holdDetail(page, id, true);
  const trigger = page.getByRole("button", { name: "Open conversation history" });
  const drawer = page.getByRole("dialog", { name: "Conversation history" });
  await page.goto("/chat");
  await failed.pending;
  try { await trigger.click(); await expect(drawer).toBeVisible(); } finally { failed.release(); }
  const retry = page.getByRole("button", { name: "Retry opening conversation" });
  await expect(retry).toBeVisible();
  await expect(drawer.getByRole("button", { name: "Close conversation history" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  const retried = await holdDetail(page, id);
  await retry.click();
  await retried.pending;
  try { await trigger.click(); await expect(drawer).toBeVisible(); } finally { retried.release(); }
  await expect(page.getByRole("heading", { name: title, exact: true })).toBeVisible();
  await expect(retry).toHaveCount(0);
  await expect(drawer.getByRole("button", { name: "Close conversation history" })).toBeFocused();
});

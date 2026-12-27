import { expect, test } from "@playwright/test";

const preview = "**/api/send-scope/preview";
const stream = "**/api/chat/stream";

test.beforeEach(async ({ page }) => {
  await page.goto("/chat?new=1");
});

test("a repeated Send during preview sends one message and preserves the next draft", async ({ page }) => {
  let previews = 0;
  const requests: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route(preview, async (route) => {
    previews++;
    await gate;
    await route.continue();
  });
  page.on("request", (req) => {
    if (new URL(req.url()).pathname === "/api/chat/stream") requests.push(req.postDataJSON().content);
  });
  const editor = page.getByLabel("Message", { exact: true });
  await editor.fill("First local message");
  const send = page.getByRole("button", { name: "Send message", exact: true });
  await expect(send).toBeEnabled();
  try {
    await Promise.all([page.waitForRequest(preview), send.dblclick()]);
    // Enter on the same focused control while the first send is still pending.
    await page.keyboard.press("Enter");
    await expect(page.getByRole("combobox", { name: "Project context", exact: true })).toBeDisabled();
    await editor.fill("Draft for my next turn");
  } finally {
    release();
  }
  await expect.poll(() => requests.length).toBeGreaterThan(0);
  await expect(page.locator('[aria-live="polite"][aria-busy]')).toHaveAttribute("aria-busy", "false");
  expect.soft(previews).toBe(1);
  expect.soft(requests).toEqual(["First local message"]);
  await expect(editor).toHaveValue("Draft for my next turn");
  await expect(send).toBeEnabled();
});

test("a failed scope preview preserves the draft and permits a deliberate retry", async ({ page }) => {
  let sends = 0;
  page.on("request", req => { if (new URL(req.url()).pathname === "/api/chat/stream") sends++; });
  await page.route(preview, route => route.fulfill({ status: 503, json: { detail: "fixture" } }), { times: 1 });
  const editor = page.getByLabel("Message", { exact: true });
  await editor.fill("Retry after preview failure");
  const send = page.getByRole("button", { name: "Send message", exact: true });
  await send.click();
  await expect(page.getByText(/Nothing was sent\./)).toBeVisible();
  await expect(editor).toHaveValue("Retry after preview failure");
  await expect(send).toBeEnabled();
  expect(sends).toBe(0);
  await Promise.all([page.waitForRequest(stream), send.click()]);
  await expect(page.getByText("Deterministic E2E response from openai", { exact: true })).toBeVisible();
  expect(sends).toBe(1);
});

test("declining a pending local fixture action unlocks Send without dispatch", async ({ page }) => {
  await page.evaluate(() => localStorage.setItem("personal-ai-os:experience-mode", "advanced"));
  await page.reload();
  await page.getByRole("button", { name: "Use an advanced tool" }).click();
  const connector = page.getByRole("combobox", { name: "Connector", exact: true });
  const option = connector.getByRole("option", { name: /Deterministic external confirmation/ });
  await expect(option).toBeAttached();
  await connector.selectOption((await option.getAttribute("value"))!);
  const editor = page.getByLabel("Message", { exact: true });
  await editor.fill("Cancel this synthetic action");
  const send = page.getByRole("button", { name: "Send message", exact: true });
  let sends = 0;
  page.on("request", req => { if (new URL(req.url()).pathname === "/api/chat/stream") sends++; });
  const dismissed = page.waitForEvent("dialog").then(async dialog => {
    expect(dialog.message()).toContain("External tool action: external.echo");
    await dialog.dismiss();
  });
  await Promise.all([dismissed, send.press("Enter")]);
  await expect(send).toBeEnabled();
  await expect(editor).toHaveValue("Cancel this synthetic action");
  await expect(page.getByRole("combobox", { name: "Project context", exact: true })).toBeEnabled();
  expect(sends).toBe(0);
});

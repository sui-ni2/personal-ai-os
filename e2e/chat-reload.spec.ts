import { expect, test, type Page } from "@playwright/test";

const active = "personal-ai-os.active-conversation";
const reply = "Deterministic E2E response from openai";
const detail = "**/api/conversations/restore-test";
const marker = (page: Page) => page.evaluate((key) => localStorage.getItem(key), active);

test.beforeEach(async ({ page }) => {
  await page.addInitScript((key) => {
    localStorage.setItem("personal-ai-os:experience-mode", "advanced");
    if (!sessionStorage.getItem("restore-test-started")) {
      sessionStorage.setItem("restore-test-started", "yes");
      localStorage.setItem(key, "restore-test");
    }
  }, active);
});

test("reload during a pending restore keeps the conversation", async ({ page }) => {
  await page.goto("/chat?new=1");
  await page.getByLabel("Message", { exact: true }).fill("Test conversation reload");
  await page.getByRole("button", { name: /Send/ }).click();
  await expect(page.getByText(reply)).toBeVisible();
  const id = await marker(page);
  expect(id).toBeTruthy();
  const detailPath = "/api/conversations/" + id;
  let intercepted!: () => void;
  const pending = new Promise<void>((resolve) => { intercepted = resolve; });
  let first = true;
  // Keep routing stable across navigation. Interrupt only the old document's
  // restore as soon as reload starts, before the new app checks its session.
  await page.route("**" + detailPath, async (route) => {
    if (!first) return route.continue();
    first = false;
    const navigating = page.waitForRequest((request) =>
      request.isNavigationRequest() && request.frame() === page.mainFrame() &&
      new URL(request.url()).pathname === "/chat",
    );
    intercepted();
    await navigating;
    await route.abort("aborted");
  });
  await page.goto("/chat", { waitUntil: "domcontentloaded" });
  await pending;
  const restored: number[] = [];
  page.on("response", (response) => {
    if (new URL(response.url()).pathname === detailPath) restored.push(response.status());
  });
  await page.reload();
  await expect(page.getByText(reply)).toBeVisible();
  expect(restored).toContain(200);
  expect(await marker(page)).toBe(id);
  await page.reload();
  await expect(page.getByText(reply)).toBeVisible();
});

test("restore clears a missing ID only, preserving it for transient and cancelled requests", async ({ page }) => {
  for (const status of [503, 0, 404, 410]) {
    await page.route(detail, (route) => status === 0
      ? route.abort("aborted")
      : route.fulfill({ status, json: { detail: "test" } }), { times: 1 });
    const started = page.waitForRequest(detail);
    await page.goto("/chat");
    await started;
    await expect(page.locator('[aria-live="polite"][aria-busy]')).toHaveAttribute("aria-busy", "false");
    expect(await marker(page)).toBe(status === 404 || status === 410 ? null : "restore-test");
    await page.evaluate((key) => localStorage.setItem(key, "restore-test"), active);
  }
});

test("an older restore cannot replace or clear a newer selection", async ({ page }) => {
  for (const status of [200, 404]) {
    await page.route(detail, async (route) => {
      await page.evaluate((key) => localStorage.setItem(key, "newer-selection"), active);
      await route.fulfill({ status, json: {
        conversation: { id: "restore-test", provider: "openai", model: "openai-e2e" },
        messages: [{ role: "assistant", content: "Stale conversation" }], execution_events: [],
      } });
    }, { times: 1 });
    const response = page.waitForResponse(detail);
    await page.goto("/chat");
    await response;
    await expect(page.locator('[aria-live="polite"][aria-busy]')).toHaveAttribute("aria-busy", "false");
    expect(await marker(page)).toBe("newer-selection");
    await expect(page.getByText("Stale conversation")).toHaveCount(0);
    await page.evaluate((key) => localStorage.setItem(key, "restore-test"), active);
  }
});

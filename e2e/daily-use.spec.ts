import { expect, test, type APIRequestContext } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

const api = "http://127.0.0.1:8000/api";

async function setGeneralBudget(request: APIRequestContext, limitTokens: number) {
  const response = await request.put(`${api}/budgets`, {
    data: { scope_type: "project", scope_id: "general", period: "daily", limit_tokens: limitTokens, warn_percent: 80, hard_limit: true },
  });
  expect(response.ok()).toBeTruthy();
}

test.beforeEach(async ({ page, request }) => {
  await setGeneralBudget(request, 100_000);
  await page.addInitScript(() => window.localStorage.setItem("personal-ai-os:experience-mode", "advanced"));
});

test.afterEach(async ({ request }) => {
  await setGeneralBudget(request, 100_000);
});

test("daily Project, Memory, send scope, budget hard stop, execution, and reload path", async ({ page, request }, testInfo) => {
  const projectName = `Daily-use E2E ${testInfo.project.name}`;
  const memoryText = `daily-use-e2e=${testInfo.project.name}`;
  await page.goto("/projects");
  await page.getByLabel("New project name").fill(projectName);
  await page.getByLabel("New project description").fill("Deterministic daily-use validation project");
  await page.getByRole("button", { name: "Create project" }).click();
  const project = page.locator("article").filter({ hasText: projectName }).first();
  await expect(project).toContainText(projectName);
  await project.getByRole("button", { name: "Control" }).click();
  await expect(page.getByText("Project control center")).toBeVisible();
  const control = page.getByRole("region", { name: projectName, exact: true });
  await expect(control.getByRole("heading", { name: projectName, level: 2 })).toBeVisible();
  await expect(control).toContainText("Deterministic daily-use validation project");

  for (const [kind, value] of [["goal", "Ship a safe daily workflow"], ["task", "Validate execution"], ["decision", "Keep context scoped"], ["outcome", "Daily path completed"]] as const) {
    await page.getByLabel("Record type").selectOption(kind);
    await page.getByLabel("Project update").fill(value);
    await page.getByRole("button", { name: "Add" }).click();
    await expect(page.getByRole("listitem").filter({ hasText: value }).last()).toBeVisible();
  }

  const taskItem = page.getByRole("listitem").filter({ hasText: "Validate execution" }).last();
  await expect(taskItem.getByText("Recorded", { exact: true })).toBeVisible();
  await expect(taskItem.locator("svg.text-success")).toHaveCount(0);
  await taskItem.getByRole("button", { name: "Edit task Validate execution" }).click();
  await expect(page.getByLabel("Record type")).toBeDisabled();
  await page.getByLabel("Project update").fill("Validate execution after review");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "Validate execution after review" }).last()).toBeVisible();
  await expect(page.getByText("Validate execution", { exact: true })).toHaveCount(0);

  const projectResponse = await request.get(`${api}/projects`);
  expect(projectResponse.ok()).toBeTruthy();
  const projectItems = (await projectResponse.json()).items as { id: string; name: string }[];
  const projectId = projectItems.find((item) => item.name === projectName)?.id;
  expect(projectId).toBeTruthy();

  // Edit a structured record through the real API and UI; a summary edit must not replace its other fields.
  const stateUrl = `${api}/projects/${encodeURIComponent(projectId!)}/state/records`;
  const controlUrl = `${api}/projects/${encodeURIComponent(projectId!)}/control-center`;
  const structuredValue = { summary: "Structured task", details: { checklist: ["inspect", "verify"] }, evidence_ref: "synthetic-reference" };
  const structured = await request.put(stateUrl, { data: { namespace: "task", key: "structured-edit", value: structuredValue, source: "playwright", expected_version: 0 } });
  expect(structured.ok()).toBeTruthy();
  await control.getByRole("button", { name: "Refresh", exact: true }).click();
  await control.getByRole("button", { name: "Edit task Structured task", exact: true }).click();
  await control.getByLabel("Project update").fill("Structured task revised");
  await control.getByRole("button", { name: "Save", exact: true }).click();
  await expect(control.getByRole("button", { name: "Edit task Structured task revised", exact: true })).toBeVisible();
  const saved = await request.get(controlUrl);
  expect(saved.ok()).toBeTruthy();
  const savedTask = (await saved.json()).state.tasks.find((item: { key: string }) => item.key === "structured-edit");
  expect(savedTask.value).toEqual({ ...structuredValue, summary: "Structured task revised" });
  expect(savedTask.version).toBe(2);

  // A second writer advances the record; the stale UI must retain the draft without overwriting it.
  await control.getByRole("button", { name: "Edit task Structured task revised", exact: true }).click();
  await control.getByLabel("Project update").fill("Stale draft");
  const newerValue = { ...structuredValue, summary: "Newer task version" };
  const newer = await request.put(stateUrl, { data: { namespace: "task", key: "structured-edit", value: newerValue, source: "playwright", expected_version: 2 } });
  expect(newer.ok()).toBeTruthy();
  const [rejectedSave] = await Promise.all([
    page.waitForResponse((response) =>
      response.request().method() === "PUT" && new URL(response.url()).pathname === new URL(stateUrl).pathname,
    ),
    control.getByRole("button", { name: "Save", exact: true }).click(),
  ]);
  expect(rejectedSave.status()).toBe(409);
  await expect(control.getByRole("alert")).toContainText("Could not save the update");
  await expect(control.getByLabel("Project update")).toHaveValue("Stale draft");
  const afterConflict = await request.get(controlUrl);
  expect(afterConflict.ok()).toBeTruthy();
  const currentTask = (await afterConflict.json()).state.tasks.find((item: { key: string }) => item.key === "structured-edit");
  expect(currentTask.value).toEqual(newerValue);
  expect(currentTask.version).toBe(3);
  await control.getByRole("button", { name: "Cancel", exact: true }).click();
  await control.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(control.getByRole("button", { name: "Edit task Newer task version", exact: true })).toBeVisible();

  const workflow = await request.post(`${api}/projects/${encodeURIComponent(projectId!)}/workflows`, {
    data: { workflow_id: "reconciliation-e2e", run_key: "daily-use", steps: ["inspect", "verify"], source: "playwright" },
  });
  expect(workflow.status()).toBe(201);
  const advanced = await request.post(`${api}/projects/${encodeURIComponent(projectId!)}/workflows/reconciliation-e2e/daily-use/advance`, {
    data: { next_step: "inspect", expected_version: 1, evidence: { fixture: true }, source: "playwright" },
  });
  expect(advanced.ok()).toBeTruthy();

  await page.getByRole("button", { name: "Review recorded state" }).click();
  const reconciliation = page.getByRole("region", { name: "Evidence review" });
  await expect(reconciliation).toBeVisible();
  await expect(reconciliation).toContainText("Recorded");
  await expect(reconciliation).toContainText("Workflow position");
  await expect(reconciliation).toContainText("Next recorded step: verify");
  await expect(reconciliation).toContainText("External execution: unverified");
  const reconciliationAxe = await new AxeBuilder({ page }).include("main").analyze();
  expect(reconciliationAxe.violations).toEqual([]);
  await page.getByRole("button", { name: "Close state review" }).click();
  await expect(reconciliation).toHaveCount(0);

  if (testInfo.project.name === "chromium") {
    await page.setViewportSize({ width: 390, height: 844 });
  }
  await page.getByRole("button", { name: "Review recorded state" }).click();
  await expect(reconciliation).toBeVisible();
  const mobileReconciliationAxe = await new AxeBuilder({ page }).include("main").analyze();
  expect(mobileReconciliationAxe.violations).toEqual([]);
  await page.getByRole("button", { name: "Close state review" }).click();
  await expect(reconciliation).toHaveCount(0);
  if (testInfo.project.name === "chromium") {
    await page.setViewportSize({ width: 1280, height: 900 });
  }

  await page.goto("/memory");
  await page.getByText("Add memory", { exact: true }).click();
  await page.getByLabel("Memory", { exact: true }).fill(memoryText);
  await page.getByRole("button", { name: "Save memory" }).click();
  await page.getByText("Add memory", { exact: true }).click();
  await page.getByRole("button", { name: "review" }).click();
  await expect(page.getByText(memoryText)).toBeVisible();
  await page.getByRole("button", { name: "Accept" }).first().click();

  await page.goto("/chat?new=1");
  const composer = page.getByLabel("Message", { exact: true });
  await composer.fill("Run the deterministic daily-use request.");
  await page.getByRole("button", { name: /Send/ }).click();
  await expect(page.getByText("Deterministic E2E response from openai")).toBeVisible();
  await expect(page.getByText("What left this workspace for the last request")).toBeVisible();

  const saveMemory = page.getByRole("button", { name: "Save to Memory" }).last();
  await saveMemory.click();
  const memoryDialog = page.getByRole("dialog", { name: "Save what matters" });
  await expect(memoryDialog).toBeVisible();
  await expect(page.getByLabel("Memory note")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(memoryDialog).toBeHidden();
  await expect(saveMemory).toBeFocused();

  await page.goto("/chat");
  await page.reload();
  await expect(page.getByText("Deterministic E2E response from openai")).toBeVisible();

  await page.goto("/settings");
  page.once("dialog", (dialog) => dialog.accept());
  await page.getByLabel("Estimated token limit").fill("1");
  await page.getByRole("button", { name: "Set hard limit" }).click();
  await expect(page.getByText("Budget saved")).toBeVisible();
  await page.goto("/chat?new=1");
  await composer.fill("This deterministic request must stop at the budget.");
  await page.getByRole("button", { name: /Send/ }).click();
  await expect(page.locator('article[role="alert"]')).toContainText("Budget hard limit reached. No provider request was sent.");
});

test("fallback consent, external confirmation, and recovery resume stay explicit", async ({ page, request }, testInfo) => {
  const routing = await request.put(`${api}/routing`, {
    data: { policy: "ASK_BEFORE_FALLBACK", fallback_provider: "anthropic", fallback_model: "anthropic-e2e" },
  });
  expect(routing.ok()).toBeTruthy();

  await page.goto("/chat?new=1");
  await page.getByLabel("Allow one policy-approved fallback").check();
  const composer = page.getByLabel("Message", { exact: true });
  await composer.fill("force deterministic timeout with explicit fallback consent");
  await page.getByRole("button", { name: /Send/ }).click();
  await expect(page.getByText("Deterministic E2E response from anthropic")).toBeVisible();

  await page.getByRole("button", { name: "Use an advanced tool" }).click();
  const connector = page.getByLabel("Connector");
  const externalConnector = connector.getByRole("option", { name: /Deterministic external confirmation/ });
  await expect(externalConnector).toBeAttached();
  const connectorId = await externalConnector.getAttribute("value");
  expect(connectorId).toBeTruthy();
  await connector.selectOption(connectorId!);
  await composer.fill("Run the confirmed deterministic external fixture.");
  page.once("dialog", async (dialog) => {
    expect(dialog.message()).toContain("External tool action: external.echo");
    await dialog.accept();
  });
  await page.getByRole("button", { name: /Send/ }).click();
  await expect(page.getByText("Deterministic E2E response from openai")).toBeVisible();

  const key = `e2e-resume-${testInfo.project.name}`;
  const state = await request.put(`${api}/projects/general/state/records`, {
    data: { namespace: "task", key, value: { summary: "Resume from deterministic recovery" }, source: "playwright", expected_version: 0 },
  });
  expect(state.ok()).toBeTruthy();
  const started = await request.post(`${api}/projects/general/recovery/sessions`);
  expect(started.ok()).toBeTruthy();
  const session = await started.json();
  const checkpoint = await request.post(`${api}/projects/general/recovery/sessions/${session.session_id}/checkpoint`, {
    data: { expected_version: session.recovery_version },
  });
  expect(checkpoint.ok()).toBeTruthy();

  await page.goto("/projects");
  await expect(page.getByRole("button", { name: "Preview recovery" }).first()).toBeVisible();
  await page.getByRole("button", { name: "Preview recovery" }).first().click();
  await expect(page.getByRole("button", { name: "Confirm and resume" })).toBeVisible();
  await page.getByRole("button", { name: "Confirm and resume" }).click();
  await expect(page.getByText("Recovery was confirmed. New work resumes from the persisted project state shown above.")).toBeVisible();
});

test("keyboard, focus restoration, axe, and mobile viewport cover daily surfaces", async ({ page, isMobile }) => {
  for (const route of ["/projects", "/memory", "/settings"]) {
    await page.goto(route);
    const results = await new AxeBuilder({ page }).include("main").analyze();
    expect(results.violations).toEqual([]);
    const main = page.getByRole("main");
    const initialFocusable = main.locator("a, button, input, select, textarea").first();
    await initialFocusable.focus();
    await expect(initialFocusable).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(main.locator(":focus")).toBeVisible();
  }

  await page.goto("/chat?new=1");
  await page.getByRole("button", { name: "Open conversation history" }).click();
  const history = page.getByRole("dialog", { name: "Conversation history" });
  await expect(history).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(history).toBeHidden();
  await expect(page.getByRole("button", { name: "Open conversation history" })).toBeFocused();
  if (isMobile) await expect(page.getByRole("main")).toBeVisible();
});

test("Doctor first-run guidance remains redacted and never downloads an unverified report", async ({ page }) => {
  let mode: "first-run" | "storage-failure" | "unsafe" = "first-run";
  await page.route("**/api/doctor", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        report: "personal-ai-os-doctor-browser-v1",
        safe_to_share: mode !== "unsafe",
        database: { status: mode === "storage-failure" ? "attention" : "ok", migration_version: 8 },
        data_directory: { exists: true, writable: mode !== "storage-failure" },
        providers: { configured: { openai: false, anthropic: false }, values_exposed: mode === "unsafe" },
        unsafe_private_value: "must-not-render-sensitive-content",
      }),
    });
  });
  await page.goto("/settings");
  await page.getByRole("button", { name: "Check local setup" }).click();
  const guidance = page.getByRole("status", { name: "Local setup guidance" });
  await expect(guidance).toContainText("Local setup next steps");
  await expect(guidance).toContainText("No-key startup is safe");
  await expect(guidance).toContainText("does not verify a live AI request");
  await expect(page.getByText("must-not-render-sensitive-content")).toHaveCount(0);
  const safeDownloadPending = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download safe Doctor report" }).click();
  const safeDownload = await safeDownloadPending;
  const safeContent = await (await import("node:fs/promises")).readFile(await safeDownload.path(), "utf8");
  expect(safeContent).not.toContain("must-not-render-sensitive-content");
  expect(JSON.parse(safeContent).safe_to_share).toBe(true);

  mode = "storage-failure";
  await page.getByRole("button", { name: "Check local setup" }).click();
  await expect(guidance).toContainText("Local data storage is missing or not writable");
  await expect(guidance).toContainText("Database health is not confirmed");
  await expect(guidance).toContainText("Preserve existing data");

  mode = "unsafe";
  await page.getByRole("button", { name: "Check local setup" }).click();
  await expect(guidance).toContainText("Doctor report needs review");
  await expect(guidance).toContainText("Do not download or share it");
  let downloads = 0;
  page.on("download", () => { downloads += 1; });
  await page.getByRole("button", { name: "Download safe Doctor report" }).click();
  await expect(page.getByText("Doctor report did not meet the redaction contract. Nothing was downloaded.")).toBeVisible();
  expect(downloads).toBe(0);
});

test("theme defaults to light, persists dark without flash, syncs with Studio, and follows System", async ({ page, isMobile }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/settings");

  const themeGroup = page.getByRole("main").getByRole("group", { name: "Color theme" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(249, 249, 247)");
  await expect(page.locator('meta[name="theme-color"]').first()).toHaveAttribute("content", "#f9f9f7");
  await expect(themeGroup.getByRole("button", { name: "Light" })).toHaveAttribute("aria-pressed", "true");

  await themeGroup.getByRole("button", { name: "Dark" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect.poll(() => page.evaluate(() => window.localStorage.getItem("personal-ai-os:theme"))).toBe("dark");
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(21, 21, 21)");
  await expect(page.locator('meta[name="theme-color"]').first()).toHaveAttribute("content", "#151515");

  await page.reload({ waitUntil: "domcontentloaded" });
  const preHydrationState = await page.evaluate(() => ({
    theme: document.documentElement.dataset.theme,
    bg: getComputedStyle(document.body).backgroundColor,
  }));
  expect(preHydrationState).toEqual({ theme: "dark", bg: "rgb(21, 21, 21)" });
  await expect(themeGroup.getByRole("button", { name: "Dark" })).toHaveAttribute("aria-pressed", "true");

  await page.goto("/studio");
  const studioRoot = page.locator(".v2-studio");
  await expect(studioRoot).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(studioRoot).toHaveCSS("background-color", "rgb(21, 21, 21)");

  if (isMobile) {
    await page.getByRole("button", { name: "打开会话列表" }).click();
  }
  const studioThemeGroup = page.getByRole("group", { name: "Color theme" });
  await expect(studioThemeGroup.getByRole("button", { name: "深色" })).toHaveAttribute("aria-pressed", "true");
  await studioThemeGroup.getByRole("button", { name: "浅色" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(studioRoot).toHaveCSS("background-color", "rgb(249, 249, 247)");

  await page.goto("/settings");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(themeGroup.getByRole("button", { name: "Light" })).toHaveAttribute("aria-pressed", "true");

  await themeGroup.getByRole("button", { name: "System" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(21, 21, 21)");

  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(249, 249, 247)");

  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(21, 21, 21)");
});

test("light and dark themes pass axe checks on Settings, Projects, and Memory", async ({ page }) => {
  for (const theme of ["light", "dark"] as const) {
    await page.goto("/settings");
    const themeGroup = page.getByRole("main").getByRole("group", { name: "Color theme" });
    await themeGroup.getByRole("button", { name: theme === "light" ? "Light" : "Dark" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);

    for (const route of ["/settings", "/projects", "/memory"] as const) {
      await page.goto(route);
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      await expect(page.getByRole("main")).toBeVisible();
      await expect(page.getByText("Loading safe configuration")).toHaveCount(0);
      const results = await new AxeBuilder({ page }).include("main").analyze();
      expect(results.violations).toEqual([]);
    }
  }
});

test("Studio Hub, multi-thread DM creation, zero-select config sheet, and messaging work end-to-end", async ({ page, isMobile }) => {
  const topic = `重点梳理-${isMobile ? "mobile" : "desktop"}-${Date.now().toString().slice(-4)}`;
  await page.goto("/studio");
  await expect(page.locator(".v2-studio")).toBeVisible();
  await expect(page.locator(".st-hub-row").first()).toBeVisible();
  const hubAxe = await new AxeBuilder({ page }).include("main").analyze();
  expect(hubAxe.violations).toEqual([]);

  await page.locator(".st-hub-row button", { hasText: "Claude" }).first().click();
  await expect(page.locator(".st-header-pill")).toContainText("Claude");

  if (isMobile) {
    await page.getByRole("button", { name: "打开会话列表" }).click();
  }
  const drawer = page.locator("aside.st-drawer");
  const historySection = drawer.getByLabel("与 Claude 的对话历史");
  await expect(historySection).toBeVisible();
  await Promise.all([
    page.waitForResponse((res) => res.url().includes("/conversations") && res.request().method() === "POST" && res.status() === 201),
    historySection.getByRole("button", { name: "+ 新对话", exact: true }).click(),
  ]);
  if (isMobile) {
    await expect(page.locator('.v2-studio[data-mobile-drawer="false"]')).toBeVisible();
  } else {
    await expect(historySection.getByRole("button", { name: "新对话", exact: true }).first()).toBeVisible();
  }

  const promptInput = page.getByLabel("输入私聊消息");
  await promptInput.fill(topic);
  await page.getByRole("button", { name: "发送消息" }).click();

  await expect(page.getByLabel("你的消息", { exact: true }).getByText(topic, { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "复制" }).first()).toBeVisible({ timeout: 15_000 });
  const dmAxe = await new AxeBuilder({ page }).include("main").analyze();
  expect(dmAxe.violations).toEqual([]);

  await page.locator(".st-header-pill").click();
  await page.getByRole("button", { name: /配置「Claude」/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  expect(await dialog.locator("select").count()).toBe(0);
  await dialog.getByRole("button", { name: "渠道与模型" }).click();
  await expect(dialog.getByRole("button", { name: /测试连通性|检查配置状态/ })).toBeVisible();
  await dialog.getByRole("button", { name: "能力与安全" }).click();
  await expect(dialog.getByRole("switch", { name: "即时截屏与视觉读屏" })).toBeVisible();
  await dialog.getByRole("button", { name: "关闭" }).click();
  await expect(dialog).toBeHidden();

  await page.reload();
  await page.locator(".st-hub-row button", { hasText: "Claude" }).first().click();
  if (isMobile) {
    await page.getByRole("button", { name: "打开会话列表" }).click();
  }
  await expect(drawer.getByLabel("与 Claude 的对话历史").getByRole("button", { name: topic, exact: true })).toBeVisible();
});

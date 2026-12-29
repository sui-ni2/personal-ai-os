import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const url = "http://127.0.0.1:8000/api/settings";
const pair = (provider: "openai" | "anthropic") => ({ default_provider: provider, default_model: `${provider}-e2e` });
const form = (page: Page) => page.locator("form").filter({ has: page.getByRole("heading", { name: "Default AI" }) });
const provider = (page: Page) => form(page).getByLabel("AI service");
const model = (page: Page) => form(page).getByRole("combobox", { name: "Model", exact: true });
const check = (page: Page) => page.locator("article").filter({ has: page.getByRole("heading", { name: "Anthropic", exact: true }) }).getByRole("button", { name: "Test connection" });
function gate() {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  return { release, wait };
}
async function reset(request: APIRequestContext) {
  expect((await request.patch(url, { data: pair("openai") })).ok()).toBeTruthy();
}
async function verifyPersisted(page: Page, request: APIRequestContext) {
  expect(await (await request.get(url)).json()).toMatchObject(pair("anthropic"));
  await page.reload();
  await expect(provider(page)).toHaveValue("anthropic");
  await expect(model(page)).toHaveValue("anthropic-e2e");
}
test.beforeEach(async ({ request }) => { await reset(request); });
test.afterEach(async ({ request }) => { await reset(request); });

test("checking a service does not replace the default AI selection before save", async ({ page, request }) => {
  await page.goto("/settings");
  await expect(provider(page)).toHaveValue("openai");
  await provider(page).selectOption("anthropic");
  const refreshed = page.waitForResponse(r => r.request().method() === "GET" && new URL(r.url()).pathname === "/api/settings");
  await check(page).click();
  await refreshed;
  await expect(form(page).getByRole("button", { name: "Save default" })).toBeVisible();
  await form(page).getByRole("button", { name: "Save default" }).click();
  await expect(form(page).getByRole("status")).toHaveText("Default model saved.");
  await verifyPersisted(page, request);
});

test("a delayed settings read cannot revert a newer confirmed default", async ({ page, request }) => {
  await page.goto("/settings");
  await expect(provider(page)).toHaveValue("openai");
  const captured = gate(), resume = gate();
  await page.route("**/api/settings", async route => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    const old = await response.json();
    expect(old).toMatchObject(pair("openai"));
    // Mark an unrelated catalog field so the assertion proves the old response was rendered.
    old.providers.find((item: { id: string }) => item.id === "anthropic").configured = false;
    captured.release();
    await resume.wait;
    await route.fulfill({ response, json: old });
  }, { times: 1 });
  await check(page).click();
  await captured.wait;
  try {
    await provider(page).selectOption("anthropic");
    await form(page).getByRole("button", { name: "Save default" }).click();
    await expect(form(page).getByRole("status")).toHaveText("Default model saved.");
  } finally { resume.release(); }
  // Reloading later must agree with the choice visible after the old response was applied.
  await expect(page.locator("article").filter({ has: page.getByRole("heading", { name: "Anthropic", exact: true }) }).getByText("Not configured", { exact: true })).toBeVisible();
  await expect(provider(page)).toHaveValue("anthropic");
  await verifyPersisted(page, request);
});

test("unconfirmed default save keeps the selection, reports failure and permits explicit retry", async ({ page, request }) => {
  await page.goto("/settings");
  await provider(page).selectOption("anthropic");
  const save = form(page).getByRole("button");
  const pending = gate(), resume = gate();
  let patches = 0;
  await page.route("**/api/settings", async route => {
    if (route.request().method() !== "PATCH" || ++patches !== 1) return route.continue();
    pending.release();
    await resume.wait;
    await route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
  });
  await save.click();
  await pending.wait;
  try {
    await expect(save).toBeDisabled();
    await expect(provider(page)).toBeDisabled();
    await expect(model(page)).toBeDisabled();
  } finally { resume.release(); }
  await expect(form(page).getByRole("alert")).toContainText("could not be confirmed");
  expect(await (await request.get(url)).json()).toMatchObject(pair("openai"));
  await expect(provider(page)).toHaveValue("anthropic");
  await expect(model(page)).toHaveValue("anthropic-e2e");
  await save.click();
  await expect(form(page).getByRole("status")).toHaveText("Default model saved.");
  expect(patches).toBe(2);
  await verifyPersisted(page, request);
});

test("an untouched default selection still follows refreshed server settings", async ({ page, request }) => {
  await page.goto("/settings");
  await expect(provider(page)).toHaveValue("openai");
  expect((await request.patch(url, { data: pair("anthropic") })).ok()).toBeTruthy();
  await check(page).click();
  await expect(provider(page)).toHaveValue("anthropic");
  await expect(model(page)).toHaveValue("anthropic-e2e");
});

for (const stale of ["claude-sonnet-4-5", "custom-model-no-longer-listed"]) {
  test(`Settings does not disguise the unlisted saved model ${stale} as a replacement`, async ({ page, request }) => {
    let patches = 0;
    await page.route("**/api/settings", async route => {
      if (route.request().method() === "PATCH") {
        patches++;
        return route.continue();
      }
      if (route.request().method() === "GET" && !patches) {
        const response = await route.fetch();
        return route.fulfill({ response, json: { ...(await response.json()), default_provider: "anthropic", default_model: stale } });
      }
      return route.continue();
    });
    await page.goto("/settings");
    const picker = model(page);
    await expect(picker).toHaveValue(stale);
    await expect(picker.locator("option:checked")).toHaveText(`${stale} (No longer offered by this configuration)`);
    const save = form(page).getByRole("button", { name: "Save default" });
    await expect(save).toBeDisabled();
    await picker.selectOption("anthropic-e2e");
    await expect(save).toBeEnabled();
    expect(patches).toBe(0);
    await save.click();
    await expect(form(page).getByRole("status")).toHaveText("Default model saved.");
    expect(patches).toBe(1);
    await verifyPersisted(page, request);
  });
}

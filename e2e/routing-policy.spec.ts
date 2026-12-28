import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const url = "http://127.0.0.1:8000/api/routing";
const ask = { policy: "ASK_BEFORE_FALLBACK", fallback_provider: "anthropic", fallback_model: "anthropic-e2e" };
const strict = { policy: "STRICT_PROVIDER" };
const panel = (page: Page) => page.locator("article").filter({ has: page.getByRole("heading", { name: "Provider routing" }) });
const save = (page: Page) => panel(page).getByRole("button", { name: "Save routing" });
const policy = (page: Page) => panel(page).getByRole("combobox", { name: "Policy", exact: true });
async function stored(request: APIRequestContext) { return (await request.get(url)).json(); }
function gate() {
  let open!: () => void;
  const wait = new Promise<void>(r => { open = r; });
  return { open, wait };
}
// Exercise the real local settings API if the UI exposes an active Save action.
async function pressIfAvailable(page: Page) {
  const button = save(page);
  if (await button.isVisible() && await button.isEnabled()) {
    await Promise.all([page.waitForResponse(r => new URL(r.url()).pathname === "/api/routing" && r.request().method() === "PUT"), button.click()]);
  }
}
test.beforeEach(async ({ request }) => { expect((await request.put(url, { data: ask })).ok()).toBeTruthy(); });
test.afterEach(async ({ request }) => { expect((await request.put(url, { data: strict })).ok()).toBeTruthy(); });

test("an unavailable routing read cannot silently replace the stored fallback; retry reads it", async ({ page, request }) => {
  let writes = 0;
  page.on("request", r => { if (new URL(r.url()).pathname === "/api/routing" && r.method() === "PUT") writes++; });
  const failedRead = page.waitForResponse(r => new URL(r.url()).pathname === "/api/routing" && r.status() === 503);
  let unavailable = true;
  await page.route("**/api/routing", route => unavailable && route.request().method() === "GET"
    ? route.fulfill({ status: 503, json: {} }) : route.continue());
  await page.goto("/settings");
  await failedRead;
  await expect(panel(page).getByRole("heading")).toBeVisible();
  await pressIfAvailable(page);
  expect(await stored(request)).toMatchObject(ask);
  expect(writes).toBe(0);
  await expect(panel(page).getByRole("alert")).toContainText("could not be loaded");
  unavailable = false;
  await panel(page).getByRole("button", { name: "Retry loading routing" }).click();
  await expect(policy(page)).toHaveValue(ask.policy);
  await expect(panel(page).getByRole("combobox", { name: "Fallback model", exact: true })).toHaveValue(ask.fallback_model);
  expect(writes).toBe(0);
});

test("a slow first routing read cannot expose a writable placeholder", async ({ page, request }) => {
  const captured = gate(), release = gate();
  await page.route("**/api/routing", async route => {
    if (route.request().method() === "GET") {
      captured.open();
      await release.wait;
    }
    await route.continue();
  });
  await page.goto("/settings");
  await captured.wait;
  try {
    await expect(panel(page).getByRole("heading")).toBeVisible();
    await pressIfAvailable(page);
    expect(await stored(request)).toMatchObject(ask);
    await expect(panel(page).getByRole("status")).toContainText("Loading");
  } finally { release.open(); }
  await expect(policy(page)).toHaveValue(ask.policy);
});

test("a rejected routing save is not success; keeps the draft for explicit retry", async ({ page, request }) => {
  await page.goto("/settings");
  await expect(policy(page)).toHaveValue(ask.policy);
  await policy(page).selectOption("FALLBACK_ALLOWED");
  await save(page).click();
  await expect(page.getByText("Routing policy saved", { exact: true })).toBeVisible();
  expect(await stored(request)).toMatchObject({ ...ask, policy: "FALLBACK_ALLOWED" });
  await policy(page).selectOption("STRICT_PROVIDER");
  let puts = 0;
  await page.route("**/api/routing", async route => {
    if (route.request().method() === "PUT" && ++puts === 1) return route.fulfill({ status: 503, json: {} });
    await route.continue();
  });
  await save(page).click();
  await expect(panel(page).getByRole("alert")).toContainText("could not be confirmed");
  await expect(page.getByText("Routing policy saved", { exact: true })).toHaveCount(0);
  await expect(policy(page)).toHaveValue("STRICT_PROVIDER");
  expect(await stored(request)).toMatchObject({ ...ask, policy: "FALLBACK_ALLOWED" });
  await save(page).click();
  await expect(page.getByText("Routing policy saved", { exact: true })).toBeVisible();
  expect(puts).toBe(2);
  expect(await stored(request)).toMatchObject({ ...strict, fallback_provider: "", fallback_model: "" });
});

test("normally loaded fallback pair is preserved across an explicit policy change and reload", async ({ page, request }) => {
  await page.goto("/settings");
  await expect(policy(page)).toHaveValue(ask.policy);
  await expect(panel(page).getByRole("combobox", { name: "Fallback service", exact: true })).toHaveValue(ask.fallback_provider);
  await expect(panel(page).getByRole("combobox", { name: "Fallback model", exact: true })).toHaveValue(ask.fallback_model);
  await policy(page).selectOption("FALLBACK_ALLOWED");
  await save(page).click();
  await expect(page.getByText("Routing policy saved", { exact: true })).toBeVisible();
  expect(await stored(request)).toMatchObject({ ...ask, policy: "FALLBACK_ALLOWED" });
  await page.reload();
  await expect(policy(page)).toHaveValue("FALLBACK_ALLOWED");
  await expect(panel(page).getByRole("combobox", { name: "Fallback model", exact: true })).toHaveValue(ask.fallback_model);
});

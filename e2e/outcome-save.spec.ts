import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const api = "http://127.0.0.1:8000/api";
const filter = (page: Page) => page.getByLabel("Filter outcomes by project");
const title = (page: Page) => page.getByLabel("Outcome title");
const locator = (page: Page) => page.getByLabel("Safe locator or note reference");
const target = (page: Page) => page.getByLabel("Outcome project");
const save = (page: Page) => page.getByRole("button", { name: "Save outcome" });

async function project(request: APIRequestContext, name: string) {
  const result = await request.post(api + "/projects", { data: { name, description: "Synthetic outcomes save fixture" } });
  expect(result.status()).toBe(201);
  return (await result.json()).id as string;
}

async function open(page: Page, id: string) {
  await page.goto("/repository?project=" + encodeURIComponent(id));
  await expect(filter(page)).toHaveValue(id);
  await page.getByText("Add outcome", { exact: true }).click();
  await title(page).fill("First outcome");
  await locator(page).fill("note:first");
}

async function holdSave(page: Page) {
  let committed!: () => void;
  let release!: () => void;
  const ready = new Promise<void>((resolve) => { committed = resolve; });
  const hold = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/repository/artifacts", async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    const response = await route.fetch();
    try {
      expect(response.status()).toBe(201);
      committed();
      await hold;
      await route.fulfill({ response });
    } finally { await response.dispose(); }
  });
  await save(page).click();
  await ready;
  return release;
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("personal-ai-os:experience-mode", "advanced"));
});

test("finishing an outcome save does not erase the next draft or close its editor", async ({ page, request }, info) => {
  const id = await project(request, "Draft " + info.project.name);
  await open(page, id);
  const release = await holdSave(page);
  try {
    await title(page).fill("Next outcome");
    await locator(page).fill("note:next");
  } finally { release(); }
  await expect(page.getByText("First outcome", { exact: true })).toBeVisible();
  await expect(title(page)).toBeVisible();
  await expect(title(page)).toHaveValue("Next outcome");
  await expect(locator(page)).toHaveValue("note:next");
  await save(page).click();
  await expect(page.getByText("Next outcome", { exact: true })).toBeVisible();
  const items = (await (await request.get(api + "/repository/artifacts?project_id=" + id)).json()).items;
  expect(items.map((item: { title: string }) => item.title).sort()).toEqual(["First outcome", "Next outcome"]);
});

test("a late save cannot navigate away from a newer project selection", async ({ page, request }, info) => {
  const a = await project(request, "Scope A " + info.project.name);
  const b = await project(request, "Scope B " + info.project.name);
  await open(page, a);
  const release = await holdSave(page);
  try {
    await filter(page).selectOption(b);
    await page.getByText("Add outcome", { exact: true }).click();
    await title(page).fill("Project B draft");
    await locator(page).fill("note:b");
  } finally { release(); }
  await expect(save(page)).toBeEnabled();
  await expect(filter(page)).toHaveValue(b);
  await expect(target(page)).toHaveValue(b);
  await expect(title(page)).toHaveValue("Project B draft");
  await save(page).click();
  await expect(page.getByText("Project B draft", { exact: true })).toBeVisible();
  for (const [id, expected] of [[a, "First outcome"], [b, "Project B draft"]]) {
    const items = (await (await request.get(api + "/repository/artifacts?project_id=" + id)).json()).items;
    expect(items.map((item: { title: string }) => item.title)).toEqual([expected]);
  }
});

test("an unchanged form still follows the explicit destination and clears on success", async ({ page, request }, info) => {
  const a = await project(request, "Explicit A " + info.project.name);
  const b = await project(request, "Explicit B " + info.project.name);
  await open(page, a);
  await target(page).selectOption(b);
  await save(page).click();
  await expect(filter(page)).toHaveValue(b);
  await expect(page.getByText("First outcome", { exact: true })).toBeVisible();
  await expect(title(page)).toHaveValue("");
  await expect(locator(page)).toHaveValue("");
});

test("a deliberate project change without another edit is not undone", async ({ page, request }, info) => {
  const id = await project(request, "Navigate " + info.project.name);
  await open(page, id);
  const release = await holdSave(page);
  try {
    await filter(page).selectOption("");
    await expect(page.getByText("Add outcome", { exact: true })).toBeVisible();
  } finally { release(); }
  // Wait for the acknowledgement's refresh, not just the optimistic filter change.
  await expect(title(page)).toHaveValue("");
  await expect(filter(page)).toHaveValue("");
});

test("an unsuccessful save preserves the draft for an explicit retry", async ({ page, request }, info) => {
  const id = await project(request, "Retry " + info.project.name);
  await open(page, id);
  await page.route("**/api/repository/artifacts", route => route.fulfill({ status: 503, json: {} }), { times: 1 });
  await save(page).click();
  await expect(page.getByRole("alert").filter({ hasText: "Save not confirmed" })).toBeVisible();
  await expect(title(page)).toHaveValue("First outcome");
  await expect(locator(page)).toHaveValue("note:first");
  await save(page).click();
  await expect(page.getByText("First outcome", { exact: true })).toBeVisible();
  const items = (await (await request.get(api + "/repository/artifacts?project_id=" + id)).json()).items;
  expect(items).toHaveLength(1);
});

test("retry after a committed save loses its reply does not duplicate the outcome or activity", async ({ page, request }, info) => {
  const id = await project(request, "Lost outcome reply " + info.project.name);
  await open(page, id);
  const path = "/repository/artifacts?project_id=" + id;
  const timeline = "/repository/timeline?project_id=" + id;
  const rows = async (suffix: string) => (await (await request.get(api + suffix)).json()).items as { id: string; event_type?: string }[];
  await page.route("**/api/repository/artifacts", async route => {
    const response = await route.fetch();
    try {
      expect(response.status()).toBe(201);
      await route.abort("failed"); // The server committed; only its acknowledgement is lost.
    } finally { await response.dispose(); }
  }, { times: 1 });
  await save(page).click();
  await expect(page.getByRole("alert").filter({ hasText: "Save not confirmed" })).toBeVisible();
  const original = await rows(path);
  expect(original).toHaveLength(1);
  await save(page).click();
  await expect(title(page)).toHaveValue("");
  expect(await rows(path)).toEqual(original);
  expect((await rows(timeline)).filter(row => row.event_type === "artifact.created")).toHaveLength(1);
  // A deliberate new save with identical fields is a new outcome, not a retry.
  await title(page).fill("First outcome");
  await locator(page).fill("note:first");
  await save(page).click();
  await expect(title(page)).toHaveValue("");
  expect(await rows(path)).toHaveLength(2);
  expect((await rows(timeline)).filter(row => row.event_type === "artifact.created")).toHaveLength(2);
});

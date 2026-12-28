import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const api = "http://127.0.0.1:8000/api";
async function fixture(request: APIRequestContext, label: string) {
  const p = await request.post(api + "/projects", { data: { name: label, description: "Synthetic project history" } });
  expect(p.status()).toBe(201);
  const { id } = await p.json() as { id: string };
  const title = "History " + id;
  const c = await request.post(api + "/conversations", {
    data: { project_id: id, title, provider: "openai", model: "openai-e2e" },
  });
  expect(c.status()).toBe(201);
  const read = await request.get(api + "/conversations", { params: { project_id: id } });
  expect(read.ok()).toBe(true);
  expect((await read.json()).items.map((x: { title: string }) => x.title)).toEqual([title]);
  return { id, title };
}

async function history(page: Page) {
  await page.goto("/chat?new=1");
  await page.getByRole("button", { name: "Open conversation history" }).click();
  return page.getByRole("dialog", { name: "Conversation history" });
}

function latch() {
  let release!: () => void;
  const done = new Promise<void>(resolve => { release = resolve; });
  return { done, release };
}

test("a normal project filter and All projects list the corresponding stored conversations", async ({ page, request }, info) => {
  const a = await fixture(request, "Filter control " + info.project.name);
  const b = await fixture(request, "Filter other " + info.project.name);
  const panel = await history(page);
  const filter = panel.getByLabel("Filter conversations by project");
  await filter.selectOption(a.id);
  await expect(panel.getByText(a.title, { exact: true })).toBeVisible();
  await expect(panel.getByText(b.title, { exact: true })).toHaveCount(0);
  await filter.selectOption("all");
  await expect(panel.getByText(b.title, { exact: true })).toBeVisible();
});

test("a late response from a previous filter cannot replace the current project's history", async ({ page, request }, info) => {
  const a = await fixture(request, "Filter slow " + info.project.name);
  const b = await fixture(request, "Filter latest " + info.project.name);
  const panel = await history(page);
  const filter = panel.getByLabel("Filter conversations by project");
  const captured = latch(), release = latch();
  const slow = "**/api/conversations?project_id=" + a.id;
  await page.route(slow, async route => {
    const response = await route.fetch();
    captured.release();
    await release.done;
    await route.fulfill({ response });
  }, { times: 1 });
  await filter.selectOption(a.id);
  try {
    await captured.done;
    await filter.selectOption(b.id);
    await expect(panel.getByText(a.title, { exact: true })).toHaveCount(0);
    await expect(panel.getByText(b.title, { exact: true })).toBeVisible();
  } finally { release.release(); }
  await page.waitForLoadState("networkidle");
  await expect(filter).toHaveValue(b.id);
  await expect(panel.getByText(b.title, { exact: true })).toBeVisible({ timeout: 3000 });
  await expect(panel.getByText(a.title, { exact: true })).toHaveCount(0);
});

test("a failed filter change cannot expose the previous project's titles and can be retried", async ({ page, request }, info) => {
  const a = await fixture(request, "Filter previous " + info.project.name);
  const b = await fixture(request, "Filter unavailable " + info.project.name);
  const panel = await history(page);
  const filter = panel.getByLabel("Filter conversations by project");
  await filter.selectOption(a.id);
  await expect(panel.getByText(b.title, { exact: true })).toHaveCount(0);
  await expect(panel.getByText(a.title, { exact: true })).toBeVisible();
  await page.route("**/api/conversations?project_id=" + b.id, route =>
    route.fulfill({ status: 503, json: { detail: "Synthetic local outage" } }), { times: 1 });
  await filter.selectOption(b.id);
  await expect(panel.getByText(a.title, { exact: true })).toHaveCount(0, { timeout: 3000 });
  await expect(panel.getByRole("status")).toContainText("Conversation history could not refresh.");
  await panel.getByRole("button", { name: "Retry history" }).click();
  await expect(panel.getByText(b.title, { exact: true })).toBeVisible();
  await expect(panel.getByRole("status")).toHaveCount(0);
});

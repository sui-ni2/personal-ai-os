import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const api = "http://127.0.0.1:8000/api";
async function createProject(request: APIRequestContext, name: string) {
  const r = await request.post(api + "/projects", { data: { name, description: "Synthetic conflict destination" } });
  expect(r.status()).toBe(201);
  return (await r.json()).id as string;
}
async function createMemory(request: APIRequestContext, key: string, project: string, value: string) {
  const r = await request.post(api + "/memory", { data: {
    type: "rule", text: key + "=" + value, source: "e2e", project_id: project, conflict_key: key,
  } });
  expect(r.status()).toBe(201);
  return await r.json() as { id: string; text: string; status: string };
}
async function all(request: APIRequestContext) {
  const res = await request.get(api + "/memory");
  expect(res.ok()).toBeTruthy();
  return (await res.json()).items as { id: string; status: string; project_id: string }[];
}
async function openReview(page: Page, text: string) {
  await page.addInitScript(() => localStorage.setItem("personal-ai-os:experience-mode", "advanced"));
  await page.goto("/memory");
  await page.getByRole("group", { name: "Memory status" }).getByRole("button", { name: "review" }).click();
  const card = page.getByRole("article").filter({ has: page.getByText(text, { exact: true }) });
  await expect(card).toBeVisible();
  return card;
}
test("keep both preserves a General rule and stores the new version in the chosen project", async ({ page, request }) => {
  const key = "scope-" + crypto.randomUUID();
  const target = await createProject(request, key);
  const older = await createMemory(request, key, "general", "old");
  const pending = await createMemory(request, key, "general", "new");
  expect(pending.status).toBe("conflict_review_required");
  const card = await openReview(page, pending.text);
  const keep = card.getByRole("button", { name: /Keep both/ });
  await expect(keep).toBeDisabled();
  await card.getByRole("combobox", { name: "Destination for this memory" }).selectOption(target);
  await keep.click();
  await expect(card).toHaveCount(0);
  const rows = await all(request);
  expect(rows.find(x => x.id === older.id)).toMatchObject({ status: "active", project_id: "general" });
  expect(rows.find(x => x.id === pending.id)).toMatchObject({ status: "active", project_id: target });
});
test("occupied destination leaves both records unchanged and permits another choice", async ({ page, request }) => {
  const key = "retry-" + crypto.randomUUID();
  const source = await createProject(request, key + "-from");
  const free = await createProject(request, key + "-free");
  const old = await createMemory(request, key, source, "old");
  const occupied = await createMemory(request, key, "general", "other");
  const pending = await createMemory(request, key, source, "new");
  const card = await openReview(page, pending.text);
  const select = card.getByRole("combobox", { name: "Destination for this memory" });
  const keep = card.getByRole("button", { name: /Keep both/ });
  await select.selectOption("general");
  const response = page.waitForResponse(r => r.url().endsWith("/resolve") && r.request().method() === "POST");
  await keep.click();
  expect((await response).status()).toBe(409);
  await expect(page.getByRole("alert").filter({ hasText: "That conflict could not be resolved safely" })).toBeVisible();
  const rows = await all(request);
  expect(rows.find(x => x.id === pending.id)).toMatchObject({ status: "conflict_review_required", project_id: source });
  expect(rows.find(x => x.id === occupied.id)).toMatchObject({ status: "active", project_id: "general" });
  await select.selectOption(free);
  await keep.click();
  await expect(card).toHaveCount(0);
  const after = await all(request);
  expect(after.find(x => x.id === pending.id)).toMatchObject({ status: "active", project_id: free });
  expect(after.find(x => x.id === old.id)).toMatchObject({ status: "active", project_id: source });
});
test("if the catalog is unavailable, retry enables an explicit General destination", async ({ page, request }) => {
  const key = "catalog-" + crypto.randomUUID();
  const source = await createProject(request, key);
  const old = await createMemory(request, key, source, "old");
  const pending = await createMemory(request, key, source, "new");
  let unavailable = true;
  await page.route("**/api/projects", route => unavailable
    ? route.fulfill({ status: 503, json: { detail: "Synthetic unavailable catalog" } })
    : route.continue());
  const card = await openReview(page, pending.text);
  const keep = card.getByRole("button", { name: /Keep both/ });
  await expect(keep).toBeDisabled();
  await expect(card.getByRole("combobox")).toBeDisabled();
  unavailable = false;
  await card.getByRole("button", { name: "Retry project choices" }).click();
  const select = card.getByRole("combobox", { name: "Destination for this memory" });
  await expect(select).toBeEnabled();
  await expect(keep).toBeDisabled();
  await select.selectOption("general");
  await keep.click();
  await expect(card).toHaveCount(0);
  const rows = await all(request);
  expect(rows.find(x => x.id === old.id)).toMatchObject({ status: "active", project_id: source });
  expect(rows.find(x => x.id === pending.id)).toMatchObject({ status: "active", project_id: "general" });
});

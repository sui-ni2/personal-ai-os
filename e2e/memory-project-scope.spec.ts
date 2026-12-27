import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const api = "http://127.0.0.1:8000/api";
const projectPath = "**/api/projects";
const scopeEvent = "personal-ai-os:projects-changed";
const filter = (page: Page) => page.getByLabel("Filter memory by project");
const target = (page: Page) => page.locator("form").getByRole("combobox", { name: "Project", exact: true });
const save = (page: Page) => page.getByRole("button", { name: "Save memory", exact: true });
const form = (page: Page) => page.getByText("Add memory", { exact: true });

async function project(request: APIRequestContext, suffix: string) {
  const response = await request.post(`${api}/projects`, {
    data: {
      name: `Memory scope E2E ${suffix}`,
      description: "Isolated memory scope regression fixture",
    },
  });
  expect(response.status()).toBe(201);
  return (await response.json()) as { id: string; name: string };
}

async function openForm(page: Page, content: string) {
  await form(page).click();
  await page.locator("form").getByRole("textbox", { name: "Memory", exact: true }).fill(content);
}

async function persist(page: Page, request: APIRequestContext, content: string, expectedProject: string) {
  const responsePromise = page.waitForResponse((response) =>
    response.request().method() === "POST" && new URL(response.url()).pathname === "/api/memory",
  );
  await save(page).click();
  const response = await responsePromise;
  expect(response.status()).toBe(201);
  const submitted = response.request().postDataJSON();
  const result = await response.json();
  const listing = await request.get(`${api}/memory`);
  expect(listing.ok()).toBeTruthy();
  const persisted = (await listing.json()).items.find((item: { id: string }) => item.id === result.id);
  expect({ submitted: submitted.project_id, returned: result.project_id, stored: persisted.project_id }).toEqual({
    submitted: expectedProject, returned: expectedProject, stored: expectedProject,
  });
  expect(persisted.text).toBe(content);
  expect(persisted.status).toBe("proposed");
  await expect(page.getByText(content, { exact: true })).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("personal-ai-os:experience-mode", "advanced"));
});

test("a project deep link saves new memory to that project without requiring a separate selection", async ({ page, request }, testInfo) => {
  const selected = await project(request, `deep link ${testInfo.project.name}`);
  await page.goto(`/memory?project=${encodeURIComponent(selected.id)}`);
  await expect(filter(page)).toHaveValue(selected.id);
  await expect(filter(page).locator(`option[value="${selected.id}"]`)).toHaveText(selected.name);
  const text = `Scoped deep-link memory ${testInfo.project.name}`;
  await openForm(page, text);
  await persist(page, request, text, selected.id);
  await expect(filter(page)).toHaveValue(selected.id);
  await expect(target(page)).toHaveValue(selected.id);
});

test("manual filter changes and URL history navigation update the default destination", async ({ page, request }, testInfo) => {
  const a = await project(request, `history A ${testInfo.project.name}`);
  const b = await project(request, `history B ${testInfo.project.name}`);
  await page.goto(`/memory?project=${encodeURIComponent(a.id)}`);
  await expect(filter(page).locator(`option[value="${b.id}"]`)).toHaveText(b.name);
  const text = `Scoped navigation memory ${testInfo.project.name}`;
  await openForm(page, text);
  await filter(page).selectOption(b.id);
  await expect(target(page)).toHaveValue(b.id);
  await page.evaluate((id) => {
    // Traversing the same document uses the browser's popstate event.
    history.pushState(null, "", `/memory?project=${encodeURIComponent(id)}`);
    history.pushState(null, "", "/memory");
    history.back();
  }, a.id);
  await expect(filter(page)).toHaveValue(a.id);
  await expect(target(page)).toHaveValue(a.id);
  await persist(page, request, text, a.id);
});

test("unfiltered memory creation still defaults to General", async ({ page, request }, testInfo) => {
  await page.goto("/memory");
  await expect(filter(page)).toHaveValue("");
  const text = `Unfiltered general memory ${testInfo.project.name}`;
  await openForm(page, text);
  await expect(target(page)).toHaveValue("general");
  await persist(page, request, text, "general");
  await expect(filter(page)).toHaveValue("");
});

test("an explicitly chosen different destination survives catalog refresh and is saved as selected", async ({ page, request }, testInfo) => {
  const a = await project(request, `override A ${testInfo.project.name}`);
  const b = await project(request, `override B ${testInfo.project.name}`);
  await page.goto(`/memory?project=${encodeURIComponent(a.id)}`);
  await expect(filter(page)).toHaveValue(a.id);
  await expect(filter(page).locator(`option[value="${b.id}"]`)).toHaveText(b.name);
  const text = `Explicit destination memory ${testInfo.project.name}`;
  await openForm(page, text);
  await target(page).selectOption(b.id);
  const refreshed = page.waitForResponse((response) =>
    response.request().method() === "GET" && new URL(response.url()).pathname === "/api/projects",
  );
  await page.evaluate((event) => window.dispatchEvent(new Event(event)), scopeEvent);
  await refreshed;
  await expect(target(page)).toHaveValue(b.id);
  await expect(page.getByText(`New memory will be saved to ${b.name}.`, { exact: true })).toBeVisible();
  await persist(page, request, text, b.id);
  await expect(filter(page)).toHaveValue(b.id);
});

test("a slow project catalog never permits an unverified destination or silently chooses General", async ({ page, request }, testInfo) => {
  const a = await project(request, `slow catalog ${testInfo.project.name}`);
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  await page.route(projectPath, async (route) => {
    await wait;
    await route.continue();
  });
  const text = `Delayed catalog memory ${testInfo.project.name}`;
  try {
    await page.goto(`/memory?project=${encodeURIComponent(a.id)}`);
    await expect(filter(page)).toHaveValue(a.id);
    await openForm(page, text);
    await expect(target(page)).toHaveValue(a.id);
    await expect(save(page)).toBeDisabled();
  } finally {
    release();
  }
  await expect(target(page).locator(`option[value="${a.id}"]`)).toHaveText(a.name);
  await persist(page, request, text, a.id);
});

test("a missing scoped project requires an explicit valid destination, never a quiet General fallback", async ({ page, request }, testInfo) => {
  const missingId = `nonexistent-memory-scope-${testInfo.project.name}`;
  await page.goto(`/memory?project=${missingId}`);
  await expect(filter(page)).toHaveValue(missingId);
  const text = `Missing scope memory ${testInfo.project.name}`;
  await openForm(page, text);
  await expect(target(page)).toHaveValue(missingId);
  await expect(save(page)).toBeDisabled();
  await expect(page.getByText("The selected project is unavailable. Choose a valid project before saving.")).toBeVisible();
  const before = await request.get(`${api}/memory`);
  expect((await before.json()).items.some((item: { text: string }) => item.text === text)).toBe(false);
  await target(page).selectOption("general");
  await persist(page, request, text, "general");
  await expect(filter(page)).toHaveValue("general");
});

test("a previously selected destination removed from the catalog is blocked after refresh", async ({ page, request }, testInfo) => {
  const a = await project(request, `removed catalog entry ${testInfo.project.name}`);
  await page.goto(`/memory?project=${encodeURIComponent(a.id)}`);
  await expect(filter(page).locator(`option[value="${a.id}"]`)).toHaveText(a.name);
  const text = `Removed catalog memory ${testInfo.project.name}`;
  await openForm(page, text);
  await page.route(projectPath, async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    // Model a formerly visible project disappearing from the authorized catalog;
    // the actual test database is never altered or deleted.
    await route.fulfill({ response, json: { ...body, items: body.items.filter((item: { id: string }) => item.id !== a.id) } });
  });
  await page.evaluate((event) => window.dispatchEvent(new Event(event)), scopeEvent);
  await expect(page.getByText("The selected project is unavailable. Choose a valid project before saving.")).toBeVisible();
  await expect(target(page)).toHaveValue(a.id);
  await expect(save(page)).toBeDisabled();
  const before = await request.get(`${api}/memory`);
  expect((await before.json()).items.some((item: { text: string }) => item.text === text)).toBe(false);
});


test("a failed catalog can be retried without losing the memory draft or changing its scope", async ({ page, request }, testInfo) => {
  const a = await project(request, `retry catalog ${testInfo.project.name}`);
  let failCatalog = true;
  await page.route(projectPath, (route) => failCatalog
    ? route.fulfill({ status: 503, json: { detail: "Synthetic catalog failure" } })
    : route.continue());
  await page.goto(`/memory?project=${encodeURIComponent(a.id)}`);
  await expect(filter(page)).toHaveValue(a.id);
  const text = `Retry catalog memory ${testInfo.project.name}`;
  await openForm(page, text);
  await expect(page.getByText("Project choices could not be verified. Retry the project list before saving.")).toBeVisible();
  await expect(target(page)).toHaveValue(a.id);
  await expect(save(page)).toBeDisabled();
  failCatalog = false;
  await page.getByRole("button", { name: "Retry project list" }).click();
  await expect(page.getByText(`New memory will be saved to ${a.name}.`, { exact: true })).toBeVisible();
  await expect(page.locator("form").getByRole("textbox", { name: "Memory", exact: true })).toHaveValue(text);
  await persist(page, request, text, a.id);
});

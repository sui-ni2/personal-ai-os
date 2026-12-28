import { expect, test } from "@playwright/test";

const projects = "http://127.0.0.1:8000/api/projects";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("personal-ai-os:experience-mode", "advanced"));
  await page.goto("/projects");
});

test("a confirmed project does not erase the next project draft", async ({ page, request }, info) => {
  const name = page.getByLabel("New project name");
  const description = page.getByLabel("New project description");
  const submit = page.getByRole("button", { name: "Create project", exact: true });
  const first = "Project draft first " + info.project.name;
  const next = "Project draft next " + info.project.name;
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  let committed!: () => void;
  const ready = new Promise<void>(resolve => { committed = resolve; });
  await page.route("**/api/projects", async route => {
    if (route.request().method() !== "POST") return route.continue();
    const response = await route.fetch();
    try {
      expect(response.status()).toBe(201);
      committed();
      await hold;
      await route.fulfill({ response });
    } finally { await response.dispose(); }
  });
  await name.fill(first);
  await description.fill("First synthetic description");
  await submit.click();
  try {
    await ready;
    await expect(page.getByRole("button", { name: "Creating…" })).toBeDisabled();
    await name.fill(next);
    await description.fill("Second synthetic description");
  } finally { release(); }
  await expect(page.getByRole("heading", { name: first, exact: true })).toBeVisible();
  await expect(name).toHaveValue(next);
  await expect(description).toHaveValue("Second synthetic description");
  // Nothing implicitly creates or renames a project from the newer draft.
  const rows = async () => (await (await request.get(projects)).json()).items
    .filter((p: { name: string }) => p.name === first || p.name === next)
    .map((p: { name: string; description: string }) => [p.name, p.description]).sort();
  expect(await rows()).toEqual([[first, "First synthetic description"]]);
  await submit.click();
  await expect(page.getByRole("heading", { name: next, exact: true })).toBeVisible();
  await expect(name).toHaveValue("");
  await expect(description).toHaveValue("");
  expect(await rows()).toEqual([[first, "First synthetic description"], [next, "Second synthetic description"]]);
});

test("a rejected project request leaves the input available for correction", async ({ page }) => {
  await page.route("**/api/projects", async route => {
    if (route.request().method() !== "POST") return route.continue();
    return route.fulfill({ status: 422, json: { detail: "Synthetic invalid input" } });
  });
  const name = page.getByLabel("New project name");
  const description = page.getByLabel("New project description");
  await name.fill("Rejected draft");
  await description.fill("Preserve input");
  await page.getByRole("button", { name: "Create project" }).click();
  await expect(page.getByText("The project could not be created.", { exact: false })).toBeVisible();
  await expect(name).toHaveValue("Rejected draft");
  await expect(description).toHaveValue("Preserve input");
});

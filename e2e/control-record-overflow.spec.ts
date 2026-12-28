import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const api = "http://127.0.0.1:8000/api";

async function setup(page: Page, request: APIRequestContext, counts: Record<string, number>) {
  const name = "Control record list " + crypto.randomUUID();
  const response = await request.post(`${api}/projects`, { data: { name, description: "Synthetic control-center fixture" } });
  expect(response.status()).toBe(201);
  const { id } = await response.json();
  const path = `${api}/projects/${id}`;
  for (const [namespace, count] of Object.entries(counts)) {
    for (let i = 1; i <= count; ++i) {
      const key = `${namespace}-00${i}`;
      const write = await request.put(path + "/state/records", { data: {
        namespace, key, value: { summary: `Synthetic ${key}` }, source: "playwright", expected_version: 0,
      } });
      expect(write.ok()).toBe(true);
    }
  }
  await page.goto(`/projects#${id}`);
  const control = page.getByRole("region", { name, exact: true });
  await expect(control.getByRole("heading", { name, exact: true })).toBeVisible();
  return { control, read: async () => {
    const result = await request.get(path + "/control-center");
    expect(result.ok()).toBe(true);
    return (await result.json()).state.tasks as { value: { summary: string }; version: number }[];
  } };
}

test("a newly saved fifth task remains reachable and editable", async ({ page, request }) => {
  const { control, read } = await setup(page, request, { task: 4 });
  const field = control.getByLabel("Project update");
  await field.fill("Fifth task");
  await control.getByRole("button", { name: "Add", exact: true }).click();
  await expect(control.getByText("Project update saved.", { exact: true })).toBeVisible();
  expect((await read()).map((item) => item.value.summary)).toEqual([
    "Synthetic task-001", "Synthetic task-002", "Synthetic task-003", "Synthetic task-004", "Fifth task",
  ]);
  const edit = control.getByRole("button", { name: "Edit task Fifth task", exact: true });
  await expect(edit).toBeVisible();
  await edit.click();
  await field.fill("Revised fifth task");
  await control.getByRole("button", { name: "Save", exact: true }).click();
  await expect(control.getByText("Revised fifth task", { exact: true })).toBeVisible();
  expect((await read()).find((item) => item.value.summary === "Revised fifth task")?.version).toBe(2);
});

test("all stored tasks can be reviewed and locked without expanding other sections", async ({ page, request }) => {
  const { control, read } = await setup(page, request, { task: 6, decision: 5 });
  const taskSection = control.getByRole("article").filter({ has: page.getByRole("heading", { name: "Tasks", exact: true }) });
  const decisionSection = control.getByRole("article").filter({ has: page.getByRole("heading", { name: "Decisions", exact: true }) });
  await expect(taskSection.getByRole("listitem")).toHaveCount(4);
  await expect(decisionSection.getByRole("listitem")).toHaveCount(4);
  const expand = taskSection.getByRole("button", { name: "Show all 6 tasks", exact: true });
  await expect(expand).toBeVisible();
  await expand.click();
  await expect(taskSection.getByRole("listitem")).toHaveCount(6);
  await expect(decisionSection.getByRole("listitem")).toHaveCount(4);
  const last = taskSection.getByRole("listitem").filter({ hasText: "Synthetic task-006" });
  await last.getByRole("button", { name: "Verify & lock: Synthetic task-006" }).click();
  await expect(last.getByText("Locked", { exact: true })).toBeVisible();
  expect((await read()).find((item) => item.value.summary === "Synthetic task-006")?.version).toBe(2);
  await taskSection.getByRole("button", { name: "Show fewer tasks", exact: true }).click();
  await expect(taskSection.getByRole("listitem")).toHaveCount(4);
});

test("short lists keep their normal controls without unnecessary disclosure", async ({ page, request }) => {
  const { control } = await setup(page, request, { task: 4 });
  await expect(control.getByRole("button", { name: "Edit task Synthetic task-004", exact: true })).toBeVisible();
  await expect(control.getByRole("button", { name: /show all.*tasks/i })).toHaveCount(0);
});

import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const projects = "http://127.0.0.1:8000/api/projects";
async function openControl(page: Page, request: APIRequestContext) {
  const name = "Draft receipt " + crypto.randomUUID();
  const create = await request.post(projects, { data: { name, description: "Synthetic record draft" } });
  expect(create.status()).toBe(201);
  const { id } = await create.json();
  const path = projects + "/" + id;
  await page.goto("/projects#" + id);
  const control = page.getByRole("region", { name, exact: true });
  await expect(control.getByRole("heading", { name, exact: true })).toBeVisible();
  const field = control.getByLabel("Project update");
  const kind = control.getByLabel("Record type");
  const read = async () => {
    const r = await request.get(path + "/control-center");
    expect(r.ok()).toBeTruthy();
    return (await r.json()).state;
  };
  return { control, field, kind, read, url: "**" + new URL(path).pathname + "/state/records" };
}

// Hold only the first real PUT receipt; the API has already committed the submitted body.
async function holdReceipt(page: Page, url: string) {
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  let committed!: (status: number) => void;
  const ready = new Promise<number>(resolve => { committed = resolve; });
  await page.route(url, async route => {
    const response = await route.fetch();
    try {
      committed(response.status());
      await hold;
      await route.fulfill({ response });
    } finally { await response.dispose(); }
  }, { times: 1 });
  return { ready, release };
}

test("saving a task leaves the next decision in the editor, without writing it", async ({ page, request }) => {
  const { control, field, kind, read, url } = await openControl(page, request);
  const receipt = await holdReceipt(page, url);
  await field.fill("First task");
  await control.getByRole("button", { name: "Add", exact: true }).click();
  try {
    expect(await receipt.ready).toBe(200);
    await kind.selectOption("decision");
    await field.fill("Next decision");
  } finally { receipt.release(); }
  const add = control.getByRole("button", { name: "Add", exact: true });
  await expect(control.getByRole("status").filter({ hasText: "Project update saved." })).toBeVisible();
  await expect(field).toHaveValue("Next decision");
  await expect(kind).toHaveValue("decision");
  expect((await read()).decisions).toHaveLength(0);
  await add.click();
  await expect(field).toHaveValue("");
  const state = await read();
  expect(state.tasks).toMatchObject([{ value: { summary: "First task" }, version: 1 }]);
  expect(state.decisions).toMatchObject([{ value: { summary: "Next decision" }, version: 1 }]);
});

test("a continued edit stays on the same record and saves against its confirmed version", async ({ page, request }) => {
  const { control, field, read, url } = await openControl(page, request);
  await field.fill("Original");
  await control.getByRole("button", { name: "Add", exact: true }).click();
  await control.getByRole("button", { name: "Edit task Original", exact: true }).click();
  const receipt = await holdReceipt(page, url);
  await field.fill("First edit");
  const save = control.getByRole("button", { name: "Save", exact: true });
  await save.click();
  try {
    expect(await receipt.ready).toBe(200);
    await field.fill("Later revision");
  } finally { receipt.release(); }
  await expect(control.getByRole("button", { name: "Edit task First edit", exact: true })).toBeEnabled();
  await expect(field).toHaveValue("Later revision");
  const [first] = (await read()).tasks;
  expect(first).toMatchObject({ value: { summary: "First edit" }, version: 2 });
  await save.click();
  await expect(field).toHaveValue("");
  expect((await read()).tasks).toMatchObject([{ key: first.key, value: { summary: "Later revision" }, version: 3 }]);
});

test("a rejected update leaves its draft editable and does not create a record", async ({ page, request }) => {
  const { control, field, read, url } = await openControl(page, request);
  await page.route(url, route => route.fulfill({ status: 409, json: { detail: "Synthetic conflict" } }), { times: 1 });
  await field.fill("Not yet saved");
  await control.getByRole("button", { name: "Add", exact: true }).click();
  await expect(control.getByRole("alert")).toContainText("Could not save");
  await expect(field).toHaveValue("Not yet saved");
  expect((await read()).tasks).toHaveLength(0);
});

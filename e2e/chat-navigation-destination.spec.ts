import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const api = "http://127.0.0.1:8000/api";
const active = "personal-ai-os.active-conversation";
const editor = (page: Page) => page.getByRole("textbox", { name: "Message", exact: true });
const send = (page: Page) => page.getByRole("button", { name: "Send message", exact: true });

async function fixture(request: APIRequestContext, tag: string) {
  const project = await request.post(api + "/projects", { data: { name: tag, description: "Local synthetic project" } });
  expect(project.status()).toBe(201);
  const { id: project_id } = await project.json();
  const conv = await request.post(api + "/conversations", { data: { project_id, title: tag, provider: "openai", model: "openai-e2e" } });
  expect(conv.status()).toBe(201);
  return { id: (await conv.json()).id as string, project_id: project_id as string, title: tag };
}
async function persistOnce(page: Page, id: string) {
  await page.addInitScript(({ active, id }) => {
    if (!sessionStorage.getItem("destination-fixture")) {
      sessionStorage.setItem("destination-fixture", "1");
      localStorage.setItem(active, id);
    }
  }, { active, id });
}
function latch() {
  let release!: () => void;
  const done = new Promise<void>(resolve => { release = resolve; });
  return { done, release };
}
async function messages(request: APIRequestContext, id: string) {
  const detail = await request.get(api + "/conversations/" + id);
  expect(detail.status()).toBe(200);
  return (await detail.json()).messages.map((m: {content: string}) => m.content) as string[];
}
for (const action of ["restore", "history"] as const) {
  test("follow-up waits for its destination during " + action, async ({ page, request }, info) => {
    const a = await fixture(request, "From " + action + " " + info.project.name);
    const b = await fixture(request, "To " + action + " " + info.project.name);
    const note = "Follow up in " + b.title;
    await persistOnce(page, action === "restore" ? b.id : a.id);
    const seen = latch(), proceed = latch();
    await page.route("**/api/conversations/" + b.id, async route => {
      const response = await route.fetch();
      seen.release();
      await proceed.done;
      await route.fulfill({ response });
    }, { times: 1 });
    const dispatched: Array<{ conversation_id?: string, project_id?: string }> = [];
    page.on("request", req => {
      if (new URL(req.url()).pathname === "/api/chat/stream") dispatched.push(req.postDataJSON());
    });
    await page.goto("/chat", { waitUntil: "domcontentloaded" });
    if (action === "history") {
      await expect(page.getByRole("combobox", { name: "Project context", exact: true })).toHaveValue(a.project_id);
      await page.getByLabel("Open conversation history").click();
      const panel = page.getByRole("dialog", { name: "Conversation history" });
      await panel.getByRole("button", { name: new RegExp(b.title) }).click();
      await panel.getByLabel("Close conversation history").click();
    }
    await seen.done;
    let wrong: string[] = [];
    try {
      await editor(page).fill(note);
      if (await send(page).isEnabled()) {
        const finished = page.waitForResponse(r => new URL(r.url()).pathname === "/api/chat/stream");
        await send(page).click();
        await (await finished).finished();
        const id = await page.evaluate(k => localStorage.getItem(k), active);
        if (id && id !== b.id) wrong = await messages(request, id);
      }
    } finally { proceed.release(); }
    expect.soft(wrong, "message stored at an unintended destination").not.toContain(note);
    expect(dispatched, "no provider dispatch before the destination loads").toHaveLength(0);
    await expect(page.getByRole("combobox", { name: "Project context", exact: true })).toHaveValue(b.project_id);
    await expect(editor(page)).toHaveValue(note);
    await send(page).click();
    await expect(page.getByText("Deterministic E2E response from openai", { exact: true })).toBeVisible();
    expect(dispatched.map(x => x.conversation_id)).toEqual([b.id]);
    expect(await messages(request, a.id)).not.toContain(note);
    expect(await messages(request, b.id)).toContain(note);
  });
}

test("a transient restore failure keeps the draft until retry confirms its thread", async ({ page, request }, info) => {
  const b = await fixture(request, "Retry destination " + info.project.name);
  await persistOnce(page, b.id);
  const path = "**/api/conversations/" + b.id;
  await page.route(path, route => route.fulfill({ status: 503, json: { detail: "Synthetic outage" } }), { times: 1 });
  const failed = page.waitForResponse(path);
  await page.goto("/chat");
  expect((await failed).status()).toBe(503);
  const note = "Follow up in " + b.title;
  await editor(page).fill(note);
  await expect(send(page)).toBeDisabled();
  await page.getByRole("button", { name: "Retry opening conversation" }).click();
  await expect(page.getByRole("combobox", { name: "Project context", exact: true })).toHaveValue(b.project_id);
  await expect(editor(page)).toHaveValue(note);
  await send(page).click();
  await expect(page.getByText("Deterministic E2E response from openai", { exact: true })).toBeVisible();
  expect(await messages(request, b.id)).toContain(note);
});

test("an unacknowledged new conversation cannot send into the previous thread", async ({ page, request }, info) => {
  const a = await fixture(request, "Before new " + info.project.name);
  await persistOnce(page, a.id);
  await page.goto("/chat");
  await expect(page.getByRole("combobox", { name: "Project context", exact: true })).toHaveValue(a.project_id);
  const note = "Draft for new conversation " + info.project.name;
  await editor(page).fill(note);
  const open = page.getByLabel("Open conversation history");
  const panel = page.getByRole("dialog", { name: "Conversation history" });
  await open.click();
  const seen = latch(), proceed = latch();
  await page.route("**/api/conversations", async route => {
    if (route.request().method() !== "POST") return route.fallback();
    // The server really commits this row, but its acknowledgement is lost.
    const created = await route.fetch();
    expect(created.status()).toBe(201);
    seen.release();
    await proceed.done;
    await route.fulfill({ status: 503, json: { detail: "Lost synthetic acknowledgement" } });
  }, { times: 1 });
  await panel.getByLabel("New conversation").click();
  try {
    await seen.done;
    await panel.getByLabel("Close conversation history").click();
    await expect(send(page)).toBeDisabled({timeout: 2500});
  } finally { proceed.release(); }
  const notice = page.getByRole("alert").filter({ hasText: "new conversation could not be confirmed" });
  await expect(notice).toBeVisible();
  await expect(send(page)).toBeDisabled();
  await expect(editor(page)).toHaveValue(note);
  expect(await messages(request, a.id)).not.toContain(note);
  // A deliberate re-selection of the original thread is a valid recovery.
  await open.click();
  await panel.getByRole("button", { name: new RegExp(a.title) }).click();
  await expect(send(page)).toBeEnabled();
  await expect(notice).toHaveCount(0);
  await expect(editor(page)).toHaveValue(note);
});

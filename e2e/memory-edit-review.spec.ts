import { expect, test, type APIRequestContext, type Page } from "@playwright/test";

const api = "http://127.0.0.1:8000/api/memory";

async function review(page: Page, request: APIRequestContext) {
  const key = "edit-review-" + crypto.randomUUID();
  async function create(value: string) {
    const res = await request.post(api, { data: { project_id: "general", type: "rule", source: "e2e",
      conflict_key: key, text: key + "=" + value } });
    expect(res.status()).toBe(201);
    return await res.json() as { id: string; text: string; status: string };
  }
  const old = await create("old");
  const pending = await create("pending");
  expect(pending.status).toBe("conflict_review_required");
  await page.addInitScript(() => localStorage.setItem("personal-ai-os:experience-mode", "advanced"));
  await page.goto("/memory");
  await page.getByRole("group", { name: "Memory status" }).getByRole("button", { name: "review" }).click();
  const card = page.getByRole("article").filter({ has: page.getByText(pending.id, { exact: true }) });
  const edit = card.getByRole("button", { name: "Edit memory", exact: true });
  const editor = card.getByRole("textbox", { name: "Edit memory" });
  const save = card.getByRole("button", { name: "Save edit", exact: true });
  const merge = card.getByRole("button", { name: "Use edited merge" });
  const revised = key + "=combined";
  const rows = async () => {
    const data = (await (await request.get(api)).json()).items as { id: string; text: string; status: string }[];
    return [old, pending].map(m => {
      const row = data.find(r => r.id === m.id)!;
      return [row.text, row.status];
    });
  };
  return { card, edit, editor, save, merge, old, pending, revised, rows };
}

test("an open edit cannot resolve a conflict with the stale stored text", async ({ page, request }) => {
  const { edit, editor, save, merge, old, pending, revised, rows } = await review(page, request);
  await edit.click();
  await editor.fill(revised);
  // Exercise the exact unsafe action on older builds; it used the unedited text.
  if (await merge.isEnabled()) {
    const receipt = page.waitForResponse(r => r.url().endsWith("/resolve") && r.request().method() === "POST");
    await merge.click();
    expect((await receipt).status()).toBe(200);
  }
  expect(await rows()).toEqual([[old.text, "active"], [pending.text, "conflict_review_required"]]);
  await expect(merge).toBeDisabled();
  await save.click();
  await expect(editor).toHaveCount(0);
  await merge.click();
  await expect.poll(rows).toEqual([[old.text, "superseded"], [revised, "active"]]);
});

test("a failed edit keeps its text and prevents resolving until an explicit successful save", async ({ page, request }) => {
  const { edit, editor, save, merge, old, pending, revised, rows } = await review(page, request);
  let fail = true;
  await page.route("**/api/memory/" + pending.id, route => route.request().method() === "PATCH" && fail
    ? route.fulfill({ status: 503, json: { detail: "Synthetic outage" } }) : route.continue());
  await edit.click();
  await editor.fill(revised);
  await save.click();
  await expect(page.getByRole("alert").filter({ hasText: /could not be (updated|confirmed)/ })).toBeVisible();
  await expect(editor).toHaveValue(revised);
  await expect(merge).toBeDisabled();
  expect(await rows()).toEqual([[old.text, "active"], [pending.text, "conflict_review_required"]]);
  fail = false;
  await save.click();
  await expect(editor).toHaveCount(0);
  await merge.click();
  await expect.poll(rows).toEqual([[old.text, "superseded"], [revised, "active"]]);
});

test("explicitly cancelling leaves the persisted proposal available for review", async ({ page, request }) => {
  const { card, edit, editor, merge, old, pending, revised, rows } = await review(page, request);
  await edit.click();
  await editor.fill(revised);
  await card.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await merge.click();
  await expect.poll(rows).toEqual([[old.text, "superseded"], [pending.text, "active"]]);
});

test("review stays locked while the server receipt for the edit is in flight", async ({ page, request }) => {
  const { card, edit, editor, save, merge, old, pending, revised, rows } = await review(page, request);
  const { promise: received, resolve: receivedPatch } = Promise.withResolvers<void>();
  const { promise: held, resolve: release } = Promise.withResolvers<void>();
  await page.route("**/api/memory/" + pending.id, async route => {
    if (route.request().method() !== "PATCH") return route.continue();
    const result = await route.fetch();
    try {
      expect(result.status()).toBe(200);
      receivedPatch();
      await held;
      await route.fulfill({ response: result });
    } finally { await result.dispose(); }
  });
  await edit.click();
  await editor.fill(revised);
  await save.click();
  try {
    await received;
    expect(await rows()).toEqual([[old.text, "active"], [revised, "conflict_review_required"]]);
    await expect(merge).toBeDisabled();
    await expect(editor).toBeDisabled();
    await expect(card.getByRole("button", { name: "Cancel", exact: true })).toBeDisabled();
  } finally { release(); }
  await expect(editor).toHaveCount(0);
  await merge.click();
  await expect.poll(rows).toEqual([[old.text, "superseded"], [revised, "active"]]);
});

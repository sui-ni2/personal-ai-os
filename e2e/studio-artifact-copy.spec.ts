import { expect, test } from "@playwright/test";

test("Studio copies the selected manuscript version without rewriting its text", async ({ page, request, isMobile }) => {
  const api = "/api/v2/studio";
  const boot = await request.post(`${api}/bootstrap`);
  expect(boot.ok()).toBe(true);
  const { conversations } = await boot.json();
  const group = `${api}/conversations/${conversations[0].id}/artifacts`;
  const title = `Copy-${isMobile ? "M" : "D"}-${Date.now()}`;
  const original = "# Original\n\nKeep each detail: 3 samples, 2 pending.\n\n  Preserve whitespace.\n";
  const edited = "# Manual edit\n\nA different body, not the selected version.";
  const create = await request.post(group, { data: { title, content: original } });
  expect(create.ok()).toBe(true);
  const path = `${group}/${(await create.json()).id}`;
  const control = await request.post(`${path}/versions`, { data: { content: edited, instruction: "manual edit" } });
  expect(control.ok()).toBe(true);

  await page.goto("/studio");
  if (isMobile) await page.getByRole("button", { name: "打开会话列表" }).click();
  await page.getByRole("button", { name: /文稿夹/ }).click();
  const picker = page.getByRole("button", { name: title.slice(0, 14), exact: true });
  const heading = page.getByRole("heading", { name: title, exact: true });
  await expect(heading.or(picker).first()).toBeVisible();
  if (!(await heading.isVisible())) await picker.click();
  await expect(heading).toBeVisible();
  await expect(page.getByText(/^v2 ·/)).toBeVisible();
  await page.getByRole("button", { name: "v1", exact: true }).click();
  await expect(page.getByText(/^v1 ·/)).toBeVisible();

  const action = page.getByRole("button", { name: "复制为新版本", exact: true });
  await expect(action).toBeVisible();
  await expect(page.getByRole("button", { name: "精简摘要", exact: true })).toHaveCount(0);
  const posts: string[] = [];
  page.on("request", (req) => {
    const pathname = new URL(req.url()).pathname;
    if (req.method() === "POST" && pathname.startsWith(api + "/")) posts.push(pathname);
  });
  await action.click();
  await expect(page.getByText(/^v3 ·/)).toBeVisible();
  await expect(page.getByRole("status")).toContainText("已复制为新版本，正文未改动");
  expect(posts).toEqual([`${path}/versions`]);
  const result = await request.get(path);
  expect(result.ok()).toBe(true);
  const record = await result.json();
  expect(record.active_version).toBe(3);
  expect(record.versions).toHaveLength(3);
  expect(record.versions).toEqual(expect.arrayContaining([
    expect.objectContaining({ version_number: 1, content: original }),
    expect.objectContaining({ version_number: 2, content: edited, instruction: "manual edit" }),
    expect.objectContaining({ version_number: 3, content: original, instruction: "复制自 v1，正文未改动" }),
  ]));
});

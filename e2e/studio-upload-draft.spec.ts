import { expect, test } from "@playwright/test";

const samplePng = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/1XkAAAAASUVORK5CYII=", "base64");

test("Studio keeps the latest draft when an image upload finishes", async ({ page, request }) => {
  await page.goto("/studio");
  await page.locator(".st-hub-row button", { hasText: "Claude" }).first().click();
  const input = page.getByLabel("输入私聊消息");
  const send = page.getByRole("button", { name: "发送消息" });
  const file = page.locator('.st-composer-dock input[type="file"]');
  const attach = (name: string) => file.setInputFiles({ name, mimeType: "image/png", buffer: samplePng });
  await input.fill("before upload");
  await attach("first.png");
  const first = page.getByRole("button", { name: "移除 first.png" });
  await expect(first).toBeVisible();

  let received!: (status: number) => void;
  const uploaded = new Promise<number>((resolve) => { received = resolve; });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/v2/studio/media", async (route) => {
    const response = await route.fetch();
    try {
      received(response.status());
      await gate;
      await route.fulfill({ response });
    } finally {
      await response.dispose();
    }
  });
  await attach("second.png");
  try {
    expect(await uploaded).toBe(201);
    await input.fill("edited while uploading");
    await first.click();
    await expect(input).toHaveValue("edited while uploading");
    await expect(first).toHaveCount(0);
    expect.soft(await send.isDisabled()).toBe(true);
  } finally {
    release();
  }
  await expect(page.getByRole("button", { name: "移除 second.png" })).toBeVisible();
  await expect.soft(input).toHaveValue("edited while uploading");
  await expect.soft(first).toHaveCount(0);
  await expect(send).toBeEnabled();
  const receipt = page.waitForResponse((res) => res.request().method() === "POST"
    && /^\/api\/v2\/studio\/conversations\/[^/]+\/runs$/.test(new URL(res.url()).pathname));
  await send.click();
  const response = await receipt;
  expect(response.status()).toBe(201);
  const { user_message: saved } = await response.json();
  const history = await request.get(`/api/v2/studio/conversations/${saved.conversation_id}/messages`);
  expect(history.ok()).toBe(true);
  const stored = (await history.json() as { id: string; text: string; attachments: { name: string }[] }[])
    .find((message) => message.id === saved.id);
  expect(stored?.text).toBe("edited while uploading");
  expect(stored?.attachments.map((item) => item.name)).toEqual(["second.png"]);
});

test("Studio keeps pending uploads with their conversation across the hub; failed uploads leave drafts usable", async ({ page }) => {
  const back = page.getByRole("button", { name: "返回全部伙伴" });
  const open = (name: string) => page.locator(".st-hub-row button", { hasText: name }).first().click();
  const input = page.getByLabel("输入私聊消息");
  const send = page.getByRole("button", { name: "发送消息" });
  const picker = page.locator('.st-composer-dock input[type="file"]');
  const image = page.getByRole("button", { name: "移除 room-A.png" });
  await page.goto("/studio");
  await open("Claude");
  await input.fill("Room A");
  let received!: (status: number) => void;
  const uploaded = new Promise<number>((resolve) => { received = resolve; });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/api/v2/studio/media", async (route) => {
    const response = await route.fetch();
    try {
      received(response.status());
      await gate;
      await route.fulfill({ response });
    } finally { await response.dispose(); }
  }, { times: 1 });
  await picker.setInputFiles({ name: "room-A.png", mimeType: "image/png", buffer: samplePng });
  try {
    expect(await uploaded).toBe(201);
    await back.click();
    await open("GPT");
    await input.fill("Room B");
    await expect(send).toBeEnabled();
    await back.click();
    await open("Claude");
    await expect(input).toHaveValue("Room A");
    await expect(send).toBeDisabled(); // even after remount
    await input.fill("");              // intentionally cleared, not superseded at receipt time
    await back.click();
    await open("GPT");
  } finally { release(); }
  await expect(page.getByRole("status")).toContainText("已上传图片");
  await expect(input).toHaveValue("Room B");
  await expect(image).toHaveCount(0);
  await back.click();
  await open("Claude");
  await expect(input).toHaveValue("");
  await expect(image).toBeVisible();
  await image.click();
  await input.fill("After a rejected upload");
  const rejected = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith("/studio/media") && r.request().method() === "POST");
  await picker.setInputFiles({ name: "broken.png", mimeType: "image/png", buffer: Buffer.from("not an image") });
  const status = (await rejected).status();
  expect(status).toBeGreaterThanOrEqual(400);
  expect(status).toBeLessThan(500);
  await expect(page.getByRole("button", { name: "上传图片" })).toBeEnabled();
  await expect(input).toHaveValue("After a rejected upload");
  await expect(page.getByRole("button", { name: "移除 broken.png" })).toHaveCount(0);
  await expect(send).toBeEnabled();
});

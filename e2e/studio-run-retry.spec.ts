import { expect, test, type Request } from "@playwright/test";

// Proxy the real SQLite-backed E2E API. Only the first HTTP acknowledgement
// is dropped; the server has already accepted and run the original message.
for (const scenario of ["lost acknowledgement", "edited retry", "intentional repeat"] as const) {
  test(`Studio run identity: ${scenario}`, async ({ page, request, isMobile }) => {
    const marker = `retry-${scenario}-${isMobile ? "phone" : "desktop"}-${Date.now()}`;
    await page.goto("/studio");
    await page.locator(".st-hub-row button", { hasText: "Claude" }).first().click();
    if (isMobile) await page.getByRole("button", { name: "打开会话列表" }).click();
    const history = page.getByLabel("与 Claude 的对话历史");
    // Creating a DM is asynchronous. A fill while the old room is still active
    // edits its draft (even through the mobile drawer). Wait for the new room's
    // acknowledged identity AND the selection effect that loads its messages.
    const requestedRooms = new Set<string>();
    const observeRoomLoad = (req: Request) => {
      if (req.method() === "GET") requestedRooms.add(new URL(req.url()).pathname);
    };
    page.on("request", observeRoomLoad);
    const creation = page.waitForResponse((res) =>
      res.request().method() === "POST" && /^\/api\/v2\/studio\/bots\/[^/]+\/conversations$/.test(new URL(res.url()).pathname),
    );
    await history.getByRole("button", { name: "+ 新对话", exact: true }).click();
    const createdResponse = await creation;
    expect(createdResponse.status()).toBe(201);
    const created: { id: string; name: string } = await createdResponse.json();
    await expect.poll(() => requestedRooms.has(`/api/v2/studio/conversations/${created.id}/messages`)).toBe(true);
    page.off("request", observeRoomLoad);
    await expect(history.locator('button[aria-current="page"]')).toHaveText(created.name);
    if (isMobile) await expect(page.locator(".v2-studio")).toHaveAttribute("data-mobile-drawer", "false");

    type Receipt = { run: { id: string; conversation_id: string }; user_message: { id: string }; idempotent_replay: boolean };
    const receipts: Receipt[] = [];
    await page.route("**/api/v2/studio/conversations/*/runs", async (route) => {
      const response = await route.fetch();
      expect(response.status()).toBe(201);
      receipts.push(await response.json());
      if (receipts.length === 1 && scenario !== "intentional repeat") await route.abort("connectionreset");
      else await route.fulfill({ response });
    });

    const input = page.getByLabel("输入私聊消息");
    const send = page.getByRole("button", { name: "发送消息" });
    await expect(input).toHaveValue("");
    await input.fill(marker);
    await send.click();
    await expect.poll(() => receipts.length).toBe(1);
    const first = receipts[0];
    expect(first.run.conversation_id).toBe(created.id);
    const api = "/api/v2/studio";
    await expect.poll(async () => (await (await request.get(`${api}/runs/${first.run.id}`)).json()).status).toBe("completed");
    if (scenario !== "intentional repeat") {
      await expect(page.getByText("发送失败，请检查渠道授权或稍后重试")).toBeVisible();
      await expect(input).toHaveValue(marker);
    } else {
      await expect(input).toHaveValue("");
    }

    const nextText = scenario === "edited retry" ? `${marker} revised` : marker;
    await input.fill(nextText);
    await send.click();
    await expect.poll(() => receipts.length).toBe(2);
    await expect(input).toHaveValue("");
    const second = receipts[1];
    expect(second.run.conversation_id).toBe(created.id);
    const messages: { id: string; text: string }[] = await (await request.get(`${api}/conversations/${first.run.conversation_id}/messages`)).json();
    const userIds = messages.filter((m) => [first.user_message.id, second.user_message.id].includes(m.id)).map((m) => m.id);
    if (scenario === "lost acknowledgement") {
      expect.soft(second.idempotent_replay).toBe(true);
      expect.soft(second.run.id).toBe(first.run.id);
      expect.soft(second.user_message.id).toBe(first.user_message.id);
      expect(userIds).toHaveLength(1);
    } else {
      expect(second.idempotent_replay).toBe(false);
      expect(second.run.id).not.toBe(first.run.id);
      expect(userIds).toHaveLength(2);
    }
  });
}

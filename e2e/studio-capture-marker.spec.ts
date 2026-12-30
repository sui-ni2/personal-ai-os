import { expect, test } from "@playwright/test";

for (const scenario of ["unsupported", "empty frame", "upload rejected", "cancelled", "uploaded"] as const) {
  test(`Studio instant capture: ${scenario}`, async ({ page, request }) => {
    // Never invoke the platform's screen chooser. Real synthetic canvas frames
    // still exercise video extraction, encoding, transport and server storage.
    await page.addInitScript((mode) => {
      const getDisplayMedia = async () => {
        if (mode === "cancelled") throw new DOMException("Synthetic cancellation", "NotAllowedError");
        const source = document.createElement("canvas");
        source.width = 32; source.height = 16;
        const ctx = source.getContext("2d")!;
        const stream = source.captureStream(15);
        const paint = () => { ctx.fillStyle = "#f54"; ctx.fillRect(0, 0, 32, 16); };
        paint();
        const timer = window.setInterval(() => {
          if (stream.getTracks().every((track) => track.readyState === "ended")) window.clearInterval(timer);
          else paint();
        }, 32);
        return stream;
      };
      Object.defineProperty(navigator.mediaDevices, "getDisplayMedia", {
        value: mode === "unsupported" ? undefined : getDisplayMedia, configurable: true,
      });
      if (mode === "empty frame") {
        HTMLCanvasElement.prototype.toBlob = (callback) => { callback(null); };
      }
    }, scenario);

    const uploads: number[] = [];
    page.on("response", (r) => {
      if (r.request().method() === "POST" && new URL(r.url()).pathname === "/api/v2/studio/media") uploads.push(r.status());
    });
    if (scenario === "upload rejected") {
      // The local API rejects the intentionally damaged upload body.
      await page.route("**/api/v2/studio/media", (r) => r.continue({ postData: "not-a-valid-image" }));
    }
    await page.goto("/studio");
    await page.locator(".st-hub-row button", { hasText: "Claude" }).first().click();
    const input = page.getByLabel("输入私聊消息");
    const draft = `synthetic capture: ${scenario}`;
    await input.fill(draft);
    await page.getByRole("button", { name: "即时截屏", exact: true }).click();
    const status = page.locator(".st-toast[role=status]");
    await expect(status).toBeVisible();
    const notice = await status.innerText();
    const items = page.getByLabel("本次附带项");
    const success = scenario === "uploaded", cancelled = scenario === "cancelled";
    if (cancelled) {
      expect(notice).toContain("已取消");
      await expect(items).toHaveCount(0);
    } else if (success) {
      expect(notice).toContain("已截取真实画面并上传");
      await expect(items.getByRole("img")).toHaveCount(1);
    } else {
      expect.soft(notice).toContain("消息不含图像");
      expect.soft(notice).not.toContain("即可分析");
      await expect(items.getByRole("img")).toHaveCount(0);
      expect.soft(await items.innerText()).toContain("无图像");
    }
    await expect(input).toHaveValue(draft);
    if (success) expect(uploads).toEqual([201]);
    else if (scenario === "upload rejected") {
      expect(uploads).toHaveLength(1);
      expect(uploads[0]).toBeGreaterThanOrEqual(400);
      expect(uploads[0]).toBeLessThan(500);
    } else expect(uploads).toEqual([]);

    const receipt = page.waitForResponse((r) => r.request().method() === "POST" &&
      /^\/api\/v2\/studio\/conversations\/[^/]+\/runs$/.test(new URL(r.url()).pathname));
    await page.getByRole("button", { name: "发送消息" }).click();
    const res = await receipt;
    expect(res.status()).toBe(201);
    const { user_message: saved, run } = await res.json();
    const history = await request.get(`/api/v2/studio/conversations/${saved.conversation_id}/messages`);
    expect(history.ok()).toBe(true);
    const entry = (await history.json() as { id: string; text: string; attachments: {
      media_id?: string; url?: string; size_bytes?: number; name: string; kind: string }[] }[]).find((m) => m.id === saved.id)!;
    expect(entry.text).toBe(draft);
    expect(entry.attachments).toHaveLength(cancelled ? 0 : 1);
    const slab = page.locator(".st-user-slab").filter({ has: page.getByText(draft, { exact: true }) }).last();
    await expect(slab).toBeVisible();
    if (!cancelled) {
      const attachment = entry.attachments[0];
      expect(attachment.kind).toBe("screenshot");
      if (success) {
        expect(attachment.media_id).toBeTruthy();
        const bytes = await request.get(attachment.url!);
        expect(bytes.ok()).toBe(true);
        expect((await bytes.body()).length).toBe(attachment.size_bytes);
        await expect(slab.getByRole("button", { name: /预览/ })).toBeVisible();
      } else {
        expect(attachment.media_id).toBeFalsy();
        expect(attachment.url).toBeFalsy();
        expect.soft(attachment.size_bytes).toBeNull();
        expect.soft(attachment.name).not.toMatch(/\.(?:png|webp)$/i);
        expect.soft(await slab.innerText()).toContain("无图像");
        await expect(slab.getByRole("button", { name: /预览/ })).toHaveCount(0);
      }
    }
    console.log("capture fixture", JSON.stringify({ scenario, notice, uploads, attachments: entry.attachments }));
    await expect.poll(async () => (await (await request.get(`/api/v2/studio/runs/${run.id}`)).json()).status).toBe("completed");
  });
}

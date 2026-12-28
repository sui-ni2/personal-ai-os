import { expect, test } from "@playwright/test";

const content = [
  "Choose offline | online", "- Back up before applying.", "- Confirm the result.", "",
  "Status:", "| Column\\|name | State |", "| :--- | ---: |", "| local\\|copy | ready |", "",
  "Right | Wrong", "| -- |", "", "Try " + String.fromCharCode(96) + "left | right" + String.fromCharCode(96) + ".", "",
  String.fromCharCode(96).repeat(3) + "text", "A | B", "- Keep code literal.", String.fromCharCode(96).repeat(3),
].join("\n");

for (const surface of ["chat", "studio"] as const) {
  test(surface + ": keep checklist instructions and distinguish valid tables", async ({ page }) => {
    if (surface === "chat") {
      await page.addInitScript(() => {
        localStorage.setItem("personal-ai-os:experience-mode", "advanced");
        localStorage.setItem("personal-ai-os.active-conversation", "rich-markdown");
      });
      await page.route("**/api/conversations/rich-markdown", (route) => route.fulfill({ json: {
        conversation: { id: "rich-markdown", provider: "openai", model: "openai-e2e", project_id: "general" },
        messages: [{ id: "rich-message", role: "assistant", content }], execution_events: [],
      } }));
      await page.goto("/chat");
    } else {
      await page.route("**/api/v2/studio/conversations/*/messages", async (route) => {
        const room = new URL(route.request().url()).pathname.split("/").at(-2);
        return route.fulfill({ json: [{ id: "rich-message", conversation_id: room, author_kind: "bot",
          text: content, visibility: "normal", attachments: [], steps: [], created_at: "2026-06-01T12:00:00Z" }] });
      });
      await page.goto("/studio");
      await page.locator(".st-hub-row button", { hasText: "Claude" }).first().click();
    }
    // The second item is the control that the intended synthetic answer loaded, even on the broken baseline.
    const second = page.getByText("Confirm the result.", { exact: true });
    await expect(second).toBeVisible();
    const container = second.locator("xpath=../..");
    // Assert the actual text and HTML semantics in the same message for both products.
    const summary = await container.evaluate((node) => ({
      checklist: [...node.querySelectorAll("li")].map((el) => el.textContent),
      header: [...node.querySelectorAll("th")].map((el) => el.textContent),
      cells: [...node.querySelectorAll("td")].map((el) => el.textContent),
      tableCount: node.querySelectorAll("table").length,
      prose: [...node.querySelectorAll("p")].map((el) => el.textContent),
      code: [...node.querySelectorAll("code")].map((el) => el.textContent),
    }));
    expect.soft(summary.checklist).toEqual(["Back up before applying.", "Confirm the result."]);
    expect.soft(summary.tableCount).toBe(1);
    expect.soft(summary.header).toEqual(["Column|name", "State"]);
    expect.soft(summary.cells).toEqual(["local|copy", "ready"]);
    expect.soft(summary.prose).toContain("Status:");
    expect.soft(summary.prose).toContain("Choose offline | online");
    expect.soft(summary.prose.join(" ")).toContain("Right | Wrong");
    expect.soft(summary.code).toContain("left | right");
    expect.soft(summary.code).toContain("A | B\n- Keep code literal.");
  });
}

import { expect, test } from "@playwright/test";

for (const [provider, model, warned] of [
  ["openai", "gpt-4.1-mini", true],
  ["openai", "gpt-4.1-mini-2025-04-14", true],
  ["compatible", "gpt-4.1-mini", false],
  ["openai", "gpt-4.1-mini-custom", false],
  ["openai", "gpt-6-luna", false],
] as const) {
  test(`OpenAI retirement date: ${provider}/${model}`, async ({ page }) => {
    const writes: string[] = [];
    await page.route("**/api/settings", async route => {
      if (route.request().method() !== "GET") { writes.push(route.request().method()); return route.abort(); }
      const response = await route.fetch();
      return route.fulfill({ response, json: { ...(await response.json()), default_provider: provider, default_model: model } });
    });
    await page.goto("/chat?new=1");
    const picker = page.getByRole("button", { name: /^Model / });
    // Wait for the saved ID: a missing alert alone would pass before hydration.
    await expect(picker).toContainText(model.replaceAll("-", " "), { ignoreCase: true });
    const notice = page.getByText("OpenAI shutdown date for this model:", { exact: false });
    if (warned) {
      await expect(notice).toContainText("January 14, 2027");
      await picker.click();
      await page.getByRole("dialog", { name: "Choose a model" }).getByRole("button", { name: /Openai E2e/i }).click();
      await expect(notice).toHaveCount(0);
    } else await expect(notice).toHaveCount(0);
    expect(writes).toEqual([]);
  });
}

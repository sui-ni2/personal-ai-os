import { expect, test } from "@playwright/test";

for (const [provider, selected, retired] of [
  ["anthropic", "claude-sonnet-4-5", true],
  ["anthropic", "claude-sonnet-4-5-20250929", true],
  ["compatible", "claude-sonnet-4-5", false],
  ["anthropic", "claude-sonnet-4-6", false],
] as const) {
  test(`retirement notice: ${provider}/${selected}`, async ({ page }) => {
    const settingsWrites: string[] = [];
    await page.route("**/api/settings", async route => {
      if (route.request().method() !== "GET") {
        settingsWrites.push(route.request().method());
        return route.abort();
      }
      const response = await route.fetch();
      return route.fulfill({ response, json: { ...(await response.json()), default_provider: provider, default_model: selected } });
    });
    await page.goto("/chat?new=1");
    const picker = page.getByRole("button", { name: /Model Claude Sonnet/i });
    await expect(picker).toContainText(selected.split("-").slice(2).join(" "));
    const notice = page.getByText("Anthropic retired this model.", { exact: false });
    if (retired) {
      await expect(notice).toBeVisible();
      await picker.click();
      const dialog = page.getByRole("dialog", { name: "Choose a model" });
      await dialog.getByRole("button", { name: /Anthropic E2e/i }).click();
      await expect(notice).toHaveCount(0);
    } else {
      await expect(notice).toHaveCount(0);
    }
    expect(settingsWrites).toEqual([]);
  });
}

import { expect, test } from "@playwright/test";

test("local budgets separate scopes, include reservations and survive usage failure", async ({ page }) => {
  const daily = {
    period: "daily", limit_tokens: 100, used_tokens: 40, reserved_tokens: 45,
    period_ends_at: "2027-01-01T00:00:00+00:00", warn: true, blocked: false,
  };
  await page.route("**/api/usage?*", (route) => route.fulfill({ status: 503 }));
  await page.route("**/api/budgets?*", (route) => route.fulfill({ json: {
    policies: [
      { ...daily, scope_type: "project" },
      { ...daily, scope_type: "tenant", used_tokens: 105, blocked: true },
    ],
  } }));
  await page.goto("/settings");
  const panel = page.locator("#privacy-usage-settings");
  await expect(panel).toContainText("Usage unavailable");
  await expect(panel).not.toContainText("No usage recorded yet");
  await expect(panel).toContainText("not provider quotas");
  await expect(panel.getByRole("meter", { name: "Project daily budget remaining" })).toHaveAttribute("value", "15");
  await expect(panel.getByRole("meter", { name: "Workspace daily budget remaining" })).toHaveAttribute("value", "0");
  await expect(panel).toContainText("45 reserved");
  await expect(panel).toContainText("15% remaining");
  await expect(panel).toContainText("requests stopped");
  await expect(panel).toContainText("2027-01-01 00:00 UTC");
});

test("a failed budget read does not hide valid usage or imply an empty budget", async ({ page }) => {
  await page.route("**/api/usage?*", (route) => route.fulfill({ json: { items: [{
    provider: "fixture", model: "local", requests: 2, input_tokens: 10, output_tokens: 20, token_precision: "ESTIMATED",
  }] } }));
  await page.route("**/api/budgets?*", (route) => route.fulfill({ status: 503 }));
  await page.goto("/settings");
  const panel = page.locator("#privacy-usage-settings");
  await expect(panel).toContainText("Budget status unavailable");
  await expect(panel).toContainText("2 requests · 30 estimated tokens");
  await expect(panel.getByRole("meter")).toHaveCount(0);
});

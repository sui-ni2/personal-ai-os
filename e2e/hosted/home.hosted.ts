import { expect, test } from "@playwright/test";

test.describe("prerendered home", () => {
  test.use({ javaScriptEnabled: false });

  test("offers a useful welcome without claiming to know the visitor's local time", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Welcome.");
    await expect(page.getByText("Your workspace", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Start a conversation" })).toBeVisible();
  });
});

// At one instant the visitor can be on a different day, or in a different part of the day.
for (const [zone, greeting, date] of [
  ["America/Los_Angeles", "Good evening.", "Monday, December 28"],
  ["UTC", "Good morning.", "Tuesday, December 29"],
  ["Asia/Shanghai", "Good afternoon.", "Tuesday, December 29"],
]) {
  test.describe(zone, () => {
    test.use({ timezoneId: zone });
    test("hydrates into local time and still responds to input", async ({ page }) => {
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      page.on("console", message => {
        if (message.type() === "error" && /hydrat|react\.dev\/errors\/418/i.test(message.text())) errors.push(message.text());
      });
      await page.clock.setFixedTime(new Date("2026-12-29T06:18:00Z"));
      await page.goto("/");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(greeting);
      await expect(page.getByText(date, { exact: true })).toBeVisible();
      await page.getByRole("button", { name: "GPT Live" }).click();
      await expect(page.getByRole("link", { name: "Start a conversation" })).toHaveAttribute("href", "/chat?new=1&mode=live");
      expect(errors).toEqual([]);
    });
  });
}

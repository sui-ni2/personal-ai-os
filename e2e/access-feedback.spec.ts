import { expect, test } from "@playwright/test";

const cases = [
  { name: "incorrect password", status: 401, message: "That password did not work. Check it and try again." },
  { name: "temporarily rate limited", status: 429, message: "Too many sign-in attempts. Wait a while before trying again." },
  { name: "service unavailable", status: 503, message: "Could not unlock your workspace. Check your connection and try again." },
  { name: "connection interrupted", status: 0, message: "Could not unlock your workspace. Check your connection and try again." },
];

for (const scenario of cases) {
  test(`unlock: ${scenario.name} supplies actionable feedback without discarding input`, async ({ page }) => {
    await page.route("**/api/auth/status", route => route.fulfill({ json: { required: true, authenticated: false } }));
    let submissions = 0;
    await page.route("**/api/auth/login", route => {
      submissions += 1;
      return scenario.status
        ? route.fulfill({ status: scenario.status, json: { detail: "Synthetic test response" } })
        : route.abort("connectionfailed");
    });
    await page.goto("/");
    const password = page.getByLabel("Access password");
    await password.fill("synthetic input");
    await page.getByRole("button", { name: "Unlock", exact: true }).click();
    await expect(page.getByRole("main").getByRole("alert")).toHaveText(scenario.message);
    await expect(password).toHaveValue("synthetic input");
    await expect(page.getByRole("button", { name: "Unlock", exact: true })).toBeEnabled();
    expect(submissions).toBe(1);
  });
}

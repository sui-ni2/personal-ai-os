import { expect, test } from "@playwright/test";

const api = "http://127.0.0.1:8000/api";

for (const view of ["handoff", "review"] as const) {
  test(`${view} distinguishes a locked outcome record from actual acceptance`, async ({ page, request }, testInfo) => {
    const name = `Record scope ${view} ${testInfo.project.name}`;
    const project = await request.post(`${api}/projects`, { data: { name, description: "Synthetic record scope fixture" } });
    expect(project.status()).toBe(201);
    const { id } = await project.json() as { id: string };
    const url = `${api}/projects/${encodeURIComponent(id)}`;
    for (const [key, lock] of [["release-outcome", true], ["open-outcome", false]] as const) {
      const write = await request.put(`${url}/state/records`, { data: {
        namespace: "outcome", key, value: { summary: key }, source: "synthetic-import", expected_version: 0, lock,
      } });
      expect(write.status()).toBe(200);
    }
    const read = async () => {
      const result = await request.get(`${url}/control-center/reconciliation-preview`);
      expect(result.ok()).toBe(true);
      return result.json();
    };
    const before = await read();
    expect(before.summary.by_verification_status).toMatchObject({ VERIFIED: 1, REPORTED: 1 });
    await page.addInitScript(() => localStorage.setItem("personal-ai-os:experience-mode", "advanced"));
    await page.goto("/projects");
    const card = page.locator(`article[id="${id}"]`);
    await card.getByRole("button", { name: view === "review" ? "Control" : "Continuity", exact: true }).click();
    if (view === "review") await page.getByRole("button", { name: "Review recorded state" }).click();
    const region = page.getByRole("region", { name: view === "review" ? "Evidence review" : `${name} continuity handoff`, exact: true });
    const locked = region.getByRole("listitem").filter({ hasText: "release-outcome" });
    const active = region.getByRole("listitem").filter({ hasText: "open-outcome" });
    await expect(active.getByText("REPORTED", { exact: true })).toBeVisible();
    await expect(locked.getByText("Locked · history complete", { exact: true })).toBeVisible();
    const counts = region.getByRole("list", { name: "Verification status counts" });
    await expect(counts.getByRole("listitem").filter({ hasText: "Locked · history complete" })).toHaveText(/complete\s*1$/);
    await expect(region.getByText("A lock does not confirm that the work was completed or accepted.")).toBeVisible();
    expect((await read()).state_fingerprint).toBe(before.state_fingerprint);
  });
}

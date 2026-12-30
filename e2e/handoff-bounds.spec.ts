import { expect, test } from "@playwright/test";

test("bounded handoff explains when the newest state is outside the compact selection", async ({ page, request }, testInfo) => {
  const api = "http://127.0.0.1:8000/api";
  const name = `Bounded handoff ${testInfo.project.name}`;
  const project = await request.post(`${api}/projects`, { data: { name, description: "Synthetic bounded handoff" } });
  expect(project.status()).toBe(201);
  const { id } = await project.json() as { id: string };
  const writes = `${api}/projects/${encodeURIComponent(id)}/state/records`;
  const lastKey = "zz-latest-decision";
  for (const key of [...Array.from({ length: 20 }, (_, i) => `a-${String(i).padStart(2, "0")}`), lastKey]) {
    const response = await request.put(writes, { data: {
      namespace: "decision", key, value: { title: key }, source: "synthetic", expected_version: 0,
    } });
    expect(response.status()).toBe(200);
  }
  await page.addInitScript(() => localStorage.setItem("personal-ai-os:experience-mode", "advanced"));
  await page.goto("/projects");
  await page.locator(`article[id="${id}"]`).getByRole("button", { name: "Continuity", exact: true }).click();
  const region = page.getByRole("region", { name: `${name} continuity handoff`, exact: true });
  await region.getByText("Raw handoff JSON", { exact: true }).click();
  const raw = region.getByLabel("Handoff JSON");
  const read = async () => JSON.parse(await raw.innerText()) as {
    mode: string; truncated: boolean; states: { key: string; updated_at: string }[]; counts: { states: number };
  };
  const compact = await read();
  expect(compact.counts.states).toBe(21);
  expect(compact.states).toHaveLength(20);
  expect(compact.states.map(({ key }) => key)).not.toContain(lastKey);
  expect(compact.truncated).toBe(true);
  await region.getByRole("button", { name: "Load full details" }).click();
  await expect.poll(async () => (await read()).mode).toBe("full");
  const full = await read();
  expect(full.truncated).toBe(false);
  expect(full.states).toHaveLength(21);
  const newest = [...full.states].sort((a, b) => b.updated_at.localeCompare(a.updated_at))[0];
  expect(newest.key).toBe(lastKey);
  await expect(region.getByText(/newer state records can be outside this snapshot/i)).toHaveCount(0);
  await region.getByRole("button", { name: "Refresh compact" }).click();
  await expect.poll(async () => (await read()).mode).toBe("compact");
  await expect(region.getByText(/newer state records can be outside this snapshot/i)).toBeVisible();
});

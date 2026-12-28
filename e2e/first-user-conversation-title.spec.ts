import { expect, test } from "@playwright/test";

test("history displays first user title after an earlier assistant transcript", async ({ request, page }, info) => {
  const conv = await request.post("http://127.0.0.1:8000/api/conversations", {data: {
    provider: "openai", model: "openai-e2e", project_id: "general", title: "New conversation",
  }});
  expect(conv.status()).toBe(201);
  const id = (await conv.json()).id;
  const early = await request.post("http://127.0.0.1:8000/api/conversations/" + id + "/realtime-transcript", {
    data: {role: "assistant", content: "Fixture greeting."},
  });
  expect(early.status()).toBe(201);
  await page.addInitScript(id => localStorage.setItem("personal-ai-os.active-conversation", id), id);
  await page.goto("/chat");
  await expect(page.getByText("Fixture greeting.", { exact: true })).toBeVisible();
  const topic = "Review " + info.project.name + " milestones";
  await page.getByRole("textbox", {name: "Message", exact: true}).fill("Please " + topic + ".");
  await page.getByRole("button", {name:"Send message", exact:true}).click();
  await expect(page.getByText("Deterministic E2E response from openai", {exact:true})).toBeVisible();
  await page.reload();
  await page.getByLabel("Open conversation history").click();
  const history = page.getByRole("dialog", {name: "Conversation history"});
  await expect(history.getByRole("button", { name: new RegExp(topic) })).toBeVisible();
});

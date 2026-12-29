import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { defineConfig, devices } from "@playwright/test";

const windows = process.platform === "win32";
const venvPython = windows ? ".venv\\Scripts\\python.exe" : ".venv/bin/python";
const python = process.env.PERSONAL_AI_OS_E2E_PYTHON?.trim() || (existsSync(venvPython) ? venvPython : "python");
const pythonCommand = windows ? `"${python}"` : `'${python.replaceAll("'", "'\\''")}'`;
const pnpm = spawnSync("pnpm --version", { shell: true, stdio: "ignore" }).status === 0 ? "pnpm" : "corepack pnpm";
const channel = process.env.PLAYWRIGHT_BROWSER_CHANNEL?.trim() || undefined;

// Shared by this invocation's runner, workers and reporters, never by a later run.
const runId = process.env.PAOS_E2E_RUN_ID ??= randomUUID();
if (!/^[a-f0-9-]{36}$/.test(runId)) throw new Error("Invalid E2E run ID");
const batch = process.env.PAOS_E2E_BATCH ?? "selected";
if (!["daily", "other", "selected"].includes(batch)) throw new Error("Invalid E2E batch");
const output = `output/playwright/runs/${runId}/${batch}`;
const dailySpec = "**/daily-use.spec.ts";

export default defineConfig({
  ...(batch === "daily" ? { testMatch: dailySpec } : batch === "other" ? { testIgnore: dailySpec } : {}),
  testDir: "e2e",
  outputDir: `${output}/test-results`,
  timeout: 45_000,
  workers: 1,
  fullyParallel: false,
  reporter: process.env.CI ? [["github"], ["html", { outputFolder: `${output}/report`, open: "never" }]] : "list",
  use: {
    baseURL: "http://127.0.0.1:3000",
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"], channel } },
    { name: "mobile-chromium", use: { ...devices["Pixel 7"], channel } },
  ],
  webServer: [
    {
      command: `${pythonCommand} scripts/e2e-api.py --data-dir ${output}/api-data --port 8000`,
      url: "http://127.0.0.1:8000/health",
      reuseExistingServer: false,
      timeout: 45_000,
    },
    {
      command: `${pnpm} --filter @personal-ai-os/web dev --hostname 127.0.0.1 --port 3000`,
      url: "http://127.0.0.1:3000",
      reuseExistingServer: false,
      timeout: 60_000,
      env: { NEXT_PUBLIC_API_URL: "http://127.0.0.1:8000" },
    },
  ],
});

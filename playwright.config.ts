import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { defineConfig, devices } from "@playwright/test";

const windows = process.platform === "win32";
const venvPython = windows ? ".venv\\Scripts\\python.exe" : ".venv/bin/python";
const python = process.env.PERSONAL_AI_OS_E2E_PYTHON?.trim() || (existsSync(venvPython) ? venvPython : "python");
const pythonCommand = windows ? `"${python}"` : `'${python.replaceAll("'", "'\\''")}'`;
const pnpm = spawnSync("pnpm --version", { shell: true, stdio: "ignore" }).status === 0 ? "pnpm" : "corepack pnpm";
const channel = process.env.PLAYWRIGHT_BROWSER_CHANNEL?.trim() || undefined;

export default defineConfig({
  testDir: "e2e",
  outputDir: "output/playwright/test-results",
  timeout: 45_000,
  workers: 1,
  fullyParallel: false,
  reporter: process.env.CI ? [["github"], ["html", { outputFolder: "output/playwright/report", open: "never" }]] : "list",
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
      command: `${pythonCommand} scripts/e2e-api.py --data-dir output/playwright/e2e-data --port 8000`,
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

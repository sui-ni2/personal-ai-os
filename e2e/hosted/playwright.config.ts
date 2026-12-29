import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

const baseURL = "http://127.0.0.1:8787";

export default defineConfig({
  testMatch: "home.hosted.ts",
  workers: 1,
  outputDir: "../../output/playwright/hosted",
  use: { baseURL },
  projects: [
    { name: "desktop", use: devices["Desktop Chrome"] },
    { name: "mobile", use: devices["Pixel 7"] },
  ],
  webServer: {
    cwd: path.resolve(__dirname, "../.."),
    command: "node node_modules/wrangler/bin/wrangler.js dev --local --ip 127.0.0.1 --inspector-ip 127.0.0.1 --inspector-port 9233 --show-interactive-dev-session=false --port 8787 --persist-to output/playwright/worker-state --config dist/server/wrangler.json",
    url: baseURL,
    env: { WRANGLER_SEND_METRICS: "false", CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: "false" },
    reuseExistingServer: false,
  },
});

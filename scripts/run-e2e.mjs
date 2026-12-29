// The daily-use journey must not see mutations made by unrelated specs or prior runs.
// Each child runs Playwright's real webServer lifecycle; no test/database reset.
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";

const args = process.argv.slice(2);
const cli = createRequire(import.meta.url).resolve("@playwright/test/cli");
const runId = randomUUID();
// Preserve targeted/debug/list commands as one invocation, also on a fresh database.
const batches = args.length ? ["selected"] : ["daily", "other"];
let exitCode = 0;
for (const batch of batches) {
  console.log(`[e2e] ${runId}/${batch}`);
  const env = { ...process.env, PAOS_E2E_RUN_ID: runId, PAOS_E2E_BATCH: batch };
  if (batch !== "selected") {
    // The HTML reporter empties its output folder. Never let both batches clear
    // the same inherited directory instead of their own diagnostic folders.
    delete env.PLAYWRIGHT_HTML_OUTPUT_DIR;
    delete env.PLAYWRIGHT_HTML_REPORT;
  }
  const result = spawnSync(process.execPath, [cli, "test", ...args], {
    stdio: "inherit",
    env,
  });
  if (result.error) console.error(result.error);
  if (result.signal) console.error(`[e2e] ${batch} terminated by ${result.signal}`);
  if (result.status !== 0) exitCode ||= result.status ?? 1;
}
process.exitCode = exitCode;

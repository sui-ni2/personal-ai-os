# Personal AI OS

[![CI](https://github.com/sui-ni2/personal-ai-os/actions/workflows/ci.yml/badge.svg)](https://github.com/sui-ni2/personal-ai-os/actions/workflows/ci.yml)
[![Platform Readiness](https://github.com/sui-ni2/personal-ai-os/actions/workflows/platform-readiness.yml/badge.svg)](https://github.com/sui-ni2/personal-ai-os/actions/workflows/platform-readiness.yml)
[![CodeQL](https://github.com/sui-ni2/personal-ai-os/actions/workflows/codeql.yml/badge.svg)](https://github.com/sui-ni2/personal-ai-os/actions/workflows/codeql.yml)
[![Dependency Review](https://github.com/sui-ni2/personal-ai-os/actions/workflows/dependency-review.yml/badge.svg)](https://github.com/sui-ni2/personal-ai-os/actions/workflows/dependency-review.yml)

**Personal AI OS is a local-first, provider-neutral workspace for long-running AI work.**
Projects, context, reviewed memory, tools, and auditable execution belong to the workspace rather
than to any single model provider. Users can change AI services without making the project itself
belong to that service. The community edition runs locally today; managed-cloud account and billing
boundaries remain fail-closed until their identity infrastructure is ready.

It is not an account switcher and it is not a thin chat client. The goal is a durable personal AI
work layer in which model providers are replaceable execution engines while project state remains
under the user's control.

![Personal AI OS flow](apps/web/public/assets/personal-ai-flow.png)

## Evaluate in five minutes

Follow [5-minute evaluation](docs/5-minute-evaluation.md) after installation/startup to create a Project, use **Projects → Control** for Task/Decision/Outcome progress, inspect continuity, and check persistence after restarting. No key is needed for the project loop; a real chat requires your configured provider. Share a first-hand success, partial result, or failure with the [short external test packet](docs/external-test-packet.md).

## Early testers wanted

Personal AI OS `v0.4.0` is the current stable tagged release. **You do not need a paid API key to help test it.**

- **No API key:** the lowest-friction current-`main` path is `docker compose up --build -d` if Docker is installed. On Windows without Docker, run `powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\setup-windows.ps1`. See [Try without an API key](docs/try-without-api.md) for both verified paths and the manual smoke command. These paths make no billable model call on a fresh no-key checkout.
- **Windows fresh install:** use [Issue #15](https://github.com/sui-ni2/personal-ai-os/issues/15) to report a fresh Windows source-checkout result, including failures or setup friction.
- **macOS/Linux Docker:** use [Issue #56](https://github.com/sui-ni2/personal-ai-os/issues/56) to verify the zero-cost Docker Compose path from a genuinely fresh checkout.
- **Have your own provider credential:** use [Issue #7](https://github.com/sui-ni2/personal-ai-os/issues/7) for the full provider → first chat → restart-persistence path. OpenAI, Anthropic, and Grok (xAI) are supported remote adapters; Ollama is supported as an explicitly enabled local adapter.
- **Tried it for real work:** use [Issue #55](https://github.com/sui-ni2/personal-ai-os/issues/55) to report a genuine workflow attempt, including partial adoption, blockers, or reasons you stopped.
- **Want to contribute code/docs:** start with [CONTRIBUTING.md](CONTRIBUTING.md). Focused documentation fixes, bug fixes, tests, and small pull requests are welcome.
- An expression of interest is not counted as independent verification until a concrete test result or focused contribution is posted.
- Never post API keys, `.env` files, authorization headers, cookies, private conversations,
  runtime databases, logs containing secrets, uploads/backups, or private project data.

The zero-cost path verifies safe startup, runtime version, unconfigured-provider behavior, and secret redaction. For future `release/*` candidates, CI can execute the real-inference gate with a pinned local Ollama runtime and a small real model when no maintainer-owned OpenAI or Anthropic secret is configured; model response text is not printed by the smoke runner.

## Maintenance and security

Security-sensitive deployment defaults and configuration are documented in [Security hardening](docs/security-hardening.md): exact Host allowlists, browser-bound confirmation, trusted proxy handling, HTTP MCP egress allowlists, and checksum-verified release tooling.

Repository maintenance is executable rather than release-note-only:

- normal pull requests run backend tests, Python compilation, frontend type checks/builds, and the no-key startup gate;
- Platform Readiness exercises the Windows first-run bootstrap end to end and validates, builds, starts, health-checks, and mobile/PWA-checks the localhost-only Docker Compose path;
- CodeQL analyzes Python and JavaScript/TypeScript on pull requests, `main`, and a weekly schedule;
- Dependency Review fails closed on newly introduced high-severity dependency risk;
- Dependabot checks JavaScript, Python, GitHub Actions, and Docker dependencies weekly; production Docker runtime major jumps remain deliberate compatibility work rather than automatic version updates;
- `release/*` pull requests run an isolated real-provider smoke before a future stable release is published.

Repository-admin settings that source-controlled CI cannot replace are tracked honestly in [`docs/repository-admin-checklist.md`](docs/repository-admin-checklist.md).

## Verify the project quickly

A reviewer can verify the no-key startup and privacy boundary without configuring a paid provider by following [Try Personal AI OS without an API key](docs/try-without-api.md). That proof is deliberately narrow: it covers clean startup, the expected runtime version, unconfigured-provider behavior, and secret redaction; it does not claim a real model response without a provider.

For an auditable view of what has and has not been verified, see the [OSS maintainer review packet](docs/oss-maintainer-review-packet.md), [verification support matrix](docs/support-matrix.md), [maintainer evidence summary](docs/maintainer-evidence-summary.md), [project evidence ledger](docs/evidence-ledger.md), and [application readiness audit](docs/application-readiness-audit.md). CI, maintainer dogfooding, stars, forks, and external code contributions are each reported for what they prove rather than being converted into independent user-adoption claims.

## What is runnable now

- Next.js App Shell with Chat, Memory, Repository, Projects, and Settings views.
- Installable mobile PWA shell with standalone display, app icons, safe-area-aware
  navigation, and a production service worker for the cached app shell.
- Focused Text and GPT Live conversation modes. Completed Live transcripts stay in the
  same conversation, update its short title, and do not become long-term Memory automatically.
- FastAPI API with SQLite persistence and automatic schema migration.
- OpenAI, Anthropic, Grok (xAI), and optional local Ollama adapters behind one streaming interface, with timeout,
  cancellation, bounded retry, rate-limit normalization, and interrupted-stream handling.
- SSE execution protocol: `message`, `tool_start`, `tool_result`, `error`, `done`.
- Restart-safe conversation history with project filtering and restored execution traces.
- Allowlisted MCP gateway with a stateless JSON-RPC `system.echo` reference server plus
  configurable HTTP and fixed-command-alias stdio connectors.
- General, Soccer, and isolated P5 / 排列5 project plugins using the same project contract.
- P5 daily review-first workflow with a Beijing 22:22 result gate, immutable 10,000-candidate
  zero-stake observation locks, diagnostic Top10/Top5 prefixes, candidate lookup, cumulative
  rule evidence, conflict rejection, and audit views.
- API and boundary tests.
- Explicit community/cloud product contracts, tenant-scoped core persistence, and
  capability-based access to advanced features. The runnable distribution remains the
  community edition; cloud accounts, billing, managed routing, and device sync are not yet live.

OpenAI, Anthropic, and Grok (xAI) calls require server-side credentials. Ollama uses a local service and is disabled by default until `PERSONAL_AI_OS_OLLAMA_ENABLED=true` is set. The application still starts safely with no provider configured and does not expose secret values. The default provider remains OpenAI unless you change it.

Public deployments can enable the built-in single-user access gate with
`PERSONAL_AI_OS_REQUIRE_AUTH=true`. The access password and 32+ character session secret remain
server-side, while the phone receives only an HTTP-only signed session cookie.

GPT Live uses a server-mediated WebRTC session so provider keys never reach the browser.
By default it uses `PERSONAL_AI_OS_OPENAI_API_KEY` with OpenAI's calls endpoint. A
separate `PERSONAL_AI_OS_REALTIME_API_KEY` can be used instead. An alternative provider
requires both that independent key and an explicit `PERSONAL_AI_OS_REALTIME_ENDPOINT`;
the standard OpenAI key is never forwarded to a custom endpoint. The endpoint must be an
HTTPS URL ending in `/realtime/calls` and implement the same multipart SDP/session contract.
Model overrides are `PERSONAL_AI_OS_REALTIME_MODEL`, `PERSONAL_AI_OS_REALTIME_VOICE`,
and `PERSONAL_AI_OS_REALTIME_TRANSCRIPTION_MODEL`.

stdio connectors are configured server-side through
`PERSONAL_AI_OS_MCP_STDIO_COMMANDS`. Each entry maps a display alias to one fixed argv
array whose executable is an absolute path. The browser and model can select an alias;
they cannot submit a command or shell string.

## Start locally

### Fastest path with Docker

If Docker Desktop (or Docker Engine with Compose) is already installed, no local Python, Node.js,
or pnpm setup is required:

```bash
docker compose up --build -d
```

Open `http://127.0.0.1:8080`. The default Compose profile is bound to localhost only and keeps
runtime data in a named Docker volume. Stop it without deleting the data volume with:

```bash
docker compose down
```

Use `docker compose down -v` only when you intentionally want to delete the local Compose data
volume. Do not change the port binding to a public interface while authentication is disabled.

### Windows source checkout

Prerequisites: Node.js 22.19.0 or newer (Node.js 24 recommended), pnpm 11, and Python 3.11+.

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\setup-windows.ps1
```

The bootstrap preserves an existing `.env` and `.venv`, installs repository dependencies, and runs
the no-key readiness gate. It does not add provider credentials. Use `-CheckOnly` to validate only
prerequisites and repository files without changing the checkout or installing dependencies.

For a Docker Desktop-based Windows package that does not require a source checkout,
see [Windows distribution, update, and rollback](docs/windows-distribution.md). It is
hash-verified and rollback-capable; Windows signing remains explicitly external.

In terminal 1:

```powershell
.\scripts\dev-api.ps1
```

In terminal 2:

```powershell
.\scripts\dev-web.ps1
```

Open `http://localhost:3000`. The API health endpoint is `http://localhost:8000/health`.

### Manual source setup

For contributors who want granular control:

```powershell
Copy-Item .env.example .env
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
pnpm install --frozen-lockfile
```

Then start the API and web app with the two scripts above.

### OpenAI model selection on current main

The default remains `gpt-5.1`; new installs also offer `gpt-6-luna`.
OpenAI [lists January 14, 2027 as the shutdown date](https://developers.openai.com/api/docs/deprecations)
for `gpt-4.1-mini` and `gpt-4.1-mini-2025-04-14`. If you configured either ID,
edit `PERSONAL_AI_OS_OPENAI_MODELS`, restart the API, then explicitly choose
a supported model in **Settings → Default AI**. Saved settings and conversation
history are not automatically migrated. **Chat → Model** can change the selection
for a chat without writing a new workspace default.

The native adapter uses [Luna's Chat Completions tool mode](https://developers.openai.com/api/docs/models/gpt-6-luna):
it disables reasoning for the tool request and the follow-up containing the tool result.
Plain text/image chat keeps the model's default effort. No compatible gateway is reconfigured.

### Anthropic model selection on current main

New installs list `claude-sonnet-4-6` first for Anthropic; the Haiku option and the
workspace's default provider (OpenAI) are unchanged. Anthropic [retired Sonnet 4.5 on
November 30, 2026](https://platform.claude.com/docs/en/about-claude/model-deprecations).
If you explicitly configured the retired model, update your server-side
`PERSONAL_AI_OS_ANTHROPIC_MODELS` list and restart the API. Choose a supported model
in **Chat → Model** or **Settings → Default AI**. Saved settings and history are not
rewritten. **Test connection** probes the first model in your allowlist.

Sonnet 4.6 supports this adapter's
[named tool choice](https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools).
Anthropic recommends Sonnet 5.6 generally, but it rejects forced named tool calls.
Check the vendor's [model lifecycle](https://platform.claude.com/docs/en/about-claude/model-deprecations)
before switching models.

### Grok (xAI)

Grok is a supported remote chat provider. Create an API key in the xAI console, put it only in the server environment, restart the API, then choose a Grok model in Chat or Settings.

```env
PERSONAL_AI_OS_GROK_API_KEY=
PERSONAL_AI_OS_GROK_MODELS=grok-4.7,grok-4.6
```

Set `PERSONAL_AI_OS_GROK_API_KEY` to your xAI API key. The adapter sends chat requests to `https://api.grok.com/v1/responses` (xAI Responses API) and uses the allowlisted models above unless you override `PERSONAL_AI_OS_GROK_MODELS`. Grok uses `PERSONAL_AI_OS_GROK_TIMEOUT_SECONDS` (default `900`) because reasoning models can exceed the shared `PERSONAL_AI_OS_PROVIDER_TIMEOUT_SECONDS=90` used by the other providers. Settings **Test connection** waits up to 90 seconds for Grok and 15 seconds for the other providers. After restart, Settings should show Grok as configured; use **Test connection**, then select a Grok model from **Model**. The default provider stays OpenAI unless you change `PERSONAL_AI_OS_DEFAULT_PROVIDER` or the Settings default. Keys are never returned by Settings or the browser.

### Optional local Ollama

Install and start Ollama separately, pull a model that appears in `PERSONAL_AI_OS_OLLAMA_MODELS`, then set:

```env
PERSONAL_AI_OS_OLLAMA_ENABLED=true
PERSONAL_AI_OS_OLLAMA_ENDPOINT=http://127.0.0.1:11434/v1/chat/completions
```

When using the Docker Compose path, the default container-to-host Ollama endpoint is
`http://host.docker.internal:11434/v1/chat/completions`.

Ollama's local API does not require a provider credential. Keep it bound to a trusted local environment unless you deliberately secure and expose it.

## Install on a phone

For local desktop testing, use the URL above. Installing on a separate phone requires an
HTTPS deployment that can reach the API. Open the deployed app in the phone browser and
choose **More → Install app** when the browser offers installation. On iOS, use Safari's
**Add to Home Screen** action if the install prompt is not shown.

The cached shell can open without a network connection, but provider calls, GPT Live,
memory, and repository data still require the API.

Do not use a plain LAN HTTP address as the final phone path: GPT Live needs a trusted HTTPS
secure context. See `docs/mobile-deployment.md` for the single-origin deployment contract,
physical-device checklist, and the post-deployment verifier.

## Checks

```powershell
.\.venv\Scripts\python.exe -m pytest
.\.venv\Scripts\python.exe -m compileall -q apps/api/src packages
pnpm check:web
pnpm build:web
powershell -NoProfile -ExecutionPolicy Bypass -File .\scripts\check-mobile-readiness.ps1 -BaseUrl "http://127.0.0.1:3001" -AllowInsecureLocalhost
```

## Boundaries

- The core schemas contain no Soccer-specific fields.
- P5 owns `data/projects/p5/p5.db`; it adds no P5 fields to Chat, Memory, or Repository and
  exposes no P3 or Codex path.
- Execution traces contain observable status and tool summaries, never raw private chain-of-thought.
- Audit payloads are recursively bounded and redact nested credentials, authorization headers,
  cookies, tracebacks, and reasoning fields before new events are persisted or streamed.
- Secrets stay in server-side environment variables and are never returned by Settings.
- MCP tools are registered and allowlisted; the model cannot supply shell commands.
- HTTP connector endpoints and stdio aliases are operator configuration; discovered tools
  must still be explicitly added to each connector's `allowed_tools` list.
- V0.2 remains a modular monolith, not a microservice system.
- Community and cloud are delivery modes of one product core, not separate applications.
- Core storage is tenant-scoped. Cloud mode refuses to start until real account identity is ready.
- Ordinary UI language uses AI service, Tools, Outcomes, and Activity; Provider, MCP, Repository,
  and execution internals belong to Advanced Settings.

## Open source and privacy

Personal AI OS is licensed under Apache-2.0. The repository contains application code,
tests, documentation, and non-secret configuration examples. It does not include or
license a user's runtime databases, conversations, credentials, logs, uploads, backups,
or private project artifacts.

The root package remains marked `private` to prevent accidental publication to the npm
registry; this does not restrict use of the source code under Apache-2.0. See
`CONTRIBUTING.md` before submitting a change and `SECURITY.md` before reporting a
security issue. The initial problem statement and honest first-party usage case are
documented in `docs/dogfooding.md`.

The focused path from the current stable release to a usable public product is in
`ROADMAP.md`.
The positioning, delivery-mode, terminology, capability, and tenant contracts are in
`docs/product-contract.md`.

## License

Copyright 2026 Personal AI OS contributors. Licensed under the Apache License, Version
2.0. See `LICENSE`.

See `docs/implementation-decisions.md` for the quick specification consistency check and `docs/architecture.md` for the package boundaries.
See `docs/p5-project-plugin.md` for the P5 daily contract, API, tools, storage, and views.
See `docs/transfer-and-backup.md` for verified backups, safe restore, and moving the app to another computer.
See `docs/product-maturity-audit.md` for the dated product-closure baseline and named external verification gaps.

For a redacted diagnostic report suitable for support, run `python scripts/doctor.py --json`. It reports only health states and never emits credentials, conversation text, memory text, headers, or hidden reasoning.

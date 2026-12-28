# Changelog

All notable changes to Personal AI OS are documented here.

This project follows Semantic Versioning for public releases.

## [Unreleased]

### Added
- Grok (xAI) remote provider adapter with server-side `PERSONAL_AI_OS_GROK_API_KEY` configuration, allowlisted Grok models, Settings/Chat selection, and the same streaming, tool, timeout, retry, and secret-redaction contract as the other remote adapters. OpenAI remains the default provider.

### Changed
- Grok chat now uses the xAI Responses API (`https://api.grok.com/v1/responses`) instead of the deprecated Chat Completions endpoint. Grok requests default to a 900-second timeout, and Settings Test connection waits up to 90 seconds for Grok, without changing the 90-second / 15-second limits used by the other providers.

### Fixed

Selected fixes on `main` since v0.4.0:

- Chat marks interrupted replies as unconfirmed rather than letting you save partial text. Studio waits for confirmation even at its 8,000-character limit and does not pass clipped output to the next agent. ([#207](https://github.com/sui-ni2/personal-ai-os/pull/207), [#233](https://github.com/sui-ni2/personal-ai-os/pull/233))
- New memories default to the selected project. While Chat restores or switches conversations, it keeps the draft and waits for the intended destination before sending. ([#208](https://github.com/sui-ni2/personal-ai-os/pull/208), [#237](https://github.com/sui-ni2/personal-ai-os/pull/237))
- Backups stop if required data cannot be read or the source database disappears, rather than reporting success with missing data. Earlier backups are preserved. ([#236](https://github.com/sui-ni2/personal-ai-os/pull/236), [#244](https://github.com/sui-ni2/personal-ai-os/pull/244))
- Compact and full project handoffs now read project state, experience and workflows from one database snapshot, so concurrent updates no longer mix old and new records. ([#242](https://github.com/sui-ni2/personal-ai-os/pull/242))
- Settings waits for the saved routing policy to load before enabling edits. A failed read can be retried without overwriting the fallback configuration. ([#243](https://github.com/sui-ni2/personal-ai-os/pull/243))
- Editing a conflicting memory proposal disables its review actions until you save or cancel. A failed save keeps your draft instead of applying the old text. ([#245](https://github.com/sui-ni2/personal-ai-os/pull/245))

## [0.4.0] - 2026-12-13

### Added
- **Personal AI Studio V2** (`/studio`): Mobile-first Claude-inspired warm-paper editorial workspace, Contacts and Group Hub, bot-isolated conversation drawer, unified top-right `+` creation entry, and clone/pin/hide workflows.
- **Multimodal vision and instant screenshot pipeline**: Persistent media upload/serving via `/api/v2/studio/media`, instant screen capture and paste support in the composer, and multimodal vision routing across providers.
- **OpenAI-compatible gateway (`compatible`)**: SSRF-hardened custom API endpoint relay and local gateway support with per-bot channel, model, and safety policy configuration.
- **Multi-thread per-bot DM conversations**: SQLite schema v4 migration adding `v2_media` and allowing multiple independent DM conversations per bot while preserving existing conversation data.

### Changed & Fixed
- Stabilized streaming archival in Studio V2 without end-of-message flicker, enforced accessible theme switcher contracts and WCAG AA contrast tokens, and aligned provider readiness metadata and usage telemetry keys.

### Community Feedback
- Bug reports, UX critiques, and feature suggestions are welcome via GitHub Issues (欢迎大家测试体验，如有任何问题或优化建议请随时在 Issues 反馈).

## [0.3.0] - 2026-08-31

### Added

- A guarded one-command Windows first-run bootstrap that validates Python/Node/pnpm prerequisites, preserves existing local configuration, installs repository dependencies, and runs the no-key readiness gate without a billable provider model call.
- A localhost-only Docker Compose first-run path with a named persistent data volume and optional host Ollama connectivity.
- Bounded compact/full project handoff snapshots backed by the existing project-scoped continuity stores, with explicit record limits, truncation reporting, project isolation, and deliberate exclusion of state history, workflow transition evidence, provider sessions, and credentials.
- An explicit Projects-screen continuity preview that loads compact handoff data only after a user action, requires a second explicit action for full details, previews snapshots before clipboard copy, and does not persist a second client-side handoff copy.
- Deterministic maintainer helpers for CI-failure classification, dependency-risk summaries, release-evidence verification, and external tester-feedback triage, with focused fail-closed tests.
- Public evidence/support documentation and issue forms that separate repository reach, maintainer activity, genuine external validation, and real-world-use reports instead of treating them as interchangeable adoption signals.
- A GitHub Release publishing workflow that validates stable tags reachable from `main` before publishing a missing release.
- A private security-reporting entry in the GitHub issue chooser so vulnerability details are routed away from public issues.
- Tenant-scoped generic Project creation for provider-neutral long-running research or build work, without adding domain-specific core fields.
- Explicit crash/restart recovery metadata and user-confirmed project recovery from bounded persisted state; it never copies provider sessions, chat history, transition receipts, or private reasoning.
- Deterministic CI evidence collection, release-evidence assembly, and tester-feedback traceability around the existing fail-closed classifier/verifier gates.

### Security and maintenance

- The default branch is protected by an active repository ruleset requiring pull requests, independent CI/CodeQL/Dependency Review checks, resolved review conversations, and blocking force pushes and deletion.
- GitHub private vulnerability reporting is enabled and `SECURITY.md` directs sensitive reports to the private flow.
- Platform Readiness now exercises both the Windows bootstrap and Docker Compose startup paths end to end, including health and mobile/PWA verification.
- Contributor, support, and tester documentation now exposes distinct Windows, macOS/Linux Docker, provider-backed first-chat/restart, and genuine real-world-use validation paths while retaining a manual source setup for advanced contributors.
- Public maintainer/evidence claims are kept aligned with verifiable repository state; expressions of interest, stars, forks, CI, and maintainer-authored activity are not promoted to verified third-party adoption.
- Project handoff remains protected by the existing application access boundary and physically isolated per-project state stores; the UI does not fetch handoff data during ordinary Projects page load.

## [0.2.0] - 2026-08-15

This stable release continues the version line established by the historical `v0.2.0-alpha.1` tag. That alpha tag remains part of repository history; no GitHub Release was published for it.

### Added

- A local-first, provider-neutral Personal AI workspace with Next.js web UI and FastAPI/SQLite backend.
- Text chat and GPT Live conversation modes with restart-safe conversation history.
- OpenAI, Anthropic, and optional local Ollama provider adapters behind one streaming interface.
- Server-side provider configuration, live connection checks, and persistent default provider/model selection.
- Standard and Advanced interface modes so ordinary workflows can hide technical controls while keeping self-hosted capabilities available.
- Project-scoped persistent state, version history, optimistic concurrency, locked/formal-state protection, workflow gates, and project-bound MCP continuity tools.
- Allowlisted MCP gateway with HTTP and fixed-command-alias stdio connectors.
- General, Soccer, and isolated P5 project plugins under a common project contract.
- P5 review-first workflow with immutable 10,000-candidate observation locks, diagnostic Top10/Top5 prefixes, lookup, evidence, conflict rejection, and audit views.
- Tenant-scoped core persistence and explicit community/cloud delivery contracts.
- Mobile PWA shell and documented HTTPS deployment path.
- An isolated release workflow that performs real model inference with a pinned local Ollama runtime when no maintainer-owned remote provider secret is available.

### Security and privacy

- Provider credentials remain server-side and are not returned by Settings.
- Ollama is disabled by default and must be explicitly enabled before the application treats it as configured.
- Private project runtime databases and project-specific data remain physically isolated.
- Execution/audit surfaces redact credentials, authorization data, cookies, tracebacks, and reasoning fields.
- MCP tools are allowlisted and models cannot submit arbitrary shell commands.
- Cloud mode fails closed until real account identity is available.
- CI, CodeQL, Dependency Review, Platform Readiness, and a real-inference release gate form the repository release-safety baseline.

### Release verification

The `v0.2.0` tag was gated by `docs/release-checklist.md`. A live GitHub Releases query on 2026-08-30 found no published GitHub Release, so this changelog does not claim GitHub Release publication, release notes, or assets for the tag.

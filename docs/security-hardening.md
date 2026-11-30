# Security hardening and deployment configuration

The API treats host validation, browser confirmation, and external connector egress as security boundaries. Keep these settings narrow; do not use wildcard hosts or broad network ranges.

## Allowed request hosts

```bash
PERSONAL_AI_OS_ALLOWED_HOSTS=localhost,127.0.0.1,app.example.com
```

TrustedHostMiddleware rejects requests whose Host header is not in this exact list. The local defaults are localhost and 127.0.0.1. Add the public hostname actually used by the browser when deploying behind a reverse proxy. Do not set * or a wildcard subdomain.

## Public deployment access gate

The Compose default is intended for loopback-only local use. Before exposing the application through a public reverse proxy, set all of the following in the host-side environment file:

```bash
PERSONAL_AI_OS_REQUIRE_AUTH=true
PERSONAL_AI_OS_ACCESS_PASSWORD=<at-least-10-characters>
PERSONAL_AI_OS_SESSION_SECRET=<at-least-32-random-characters>
PERSONAL_AI_OS_ACCESS_SESSION_HOURS=168
```

Compose passes these values into the container. The API refuses to start when authentication is enabled but the password or session secret is missing or too short. Keep the API port bound to loopback and expose it through the reverse proxy; set `PERSONAL_AI_OS_ALLOWED_HOSTS` and `FORWARDED_ALLOW_IPS` to the exact public host and trusted proxy peer(s).

## Browser confirmation and cookie security

GET /api/auth/status issues a random, host-only, SameSite=Strict CSRF cookie. The web client copies it into X-Personal-AI-OS-CSRF for mutation requests. External MCP action confirmation and core-data erase additionally require a valid matching token, a trusted Origin, and no Sec-Fetch-Site: cross-site marker.

This prevents an unrelated website from silently approving an external action or erasing core data through the browser. It is a browser-origin/CSRF boundary, not a substitute for protecting the machine or browser against same-origin code execution.

The session cookie's Secure flag follows the ASGI request scheme only. Do not trust a caller-supplied X-Forwarded-Proto. The Docker image enables Uvicorn proxy-header support without a wildcard trust list; Uvicorn defaults to trusting only 127.0.0.1 unless `FORWARDED_ALLOW_IPS` is set. In Compose, set `FORWARDED_ALLOW_IPS` to the exact reverse-proxy source IP(s), or a narrow static CIDR, as observed from inside the container. The Compose default is 127.0.0.1 and may need changing when a host-side or separate-container proxy connects through Docker networking. Never use `*` on an exposed listener. `PERSONAL_AI_OS_ALLOWED_HOSTS` and `PERSONAL_AI_OS_MCP_HTTP_ALLOWED_TARGETS` are passed through by Compose; configure the public hostname and only the exact connector destinations required.

## HTTP MCP connector egress

```bash
PERSONAL_AI_OS_MCP_HTTP_ALLOWED_TARGETS=127.0.0.1:8765,mcp.example.com:443
```

HTTP MCP connectors are disabled by default until each exact destination is allowlisted. Entries must be exact host:port values; wildcard hosts and implicit whole-network access are not supported. A connector endpoint must match one entry exactly.

- Cleartext HTTP is accepted only for an explicitly allowlisted loopback IP literal such as 127.0.0.1:8765.
- DNS hostnames require HTTPS. Every resolved address must be globally routable; mixed public/private answers, loopback, link-local, reserved, and other non-public answers are rejected.
- The transport pins the request to the resolved IP while preserving the original HTTP Host and TLS SNI values. It does not follow redirects and ignores proxy environment variables.
- A private-network service can be used only by explicitly allowlisting its exact IP-literal host:port and serving it over HTTPS with a valid certificate. Do not allowlist cloud metadata or link-local addresses.
- For local executables, prefer the fixed-argv stdio connector mechanism over opening broad HTTP access.

## Release smoke runtime

The release-provider smoke workflow downloads the pinned Ollama v0.32.5 Linux amd64 release archive and checks its SHA-256 digest before extraction. It no longer pipes a remote installer script directly into a shell. The expected archive digest is pinned in .github/workflows/release-provider-smoke.yml; changing the version requires reviewing and updating the digest from the corresponding official GitHub release metadata.

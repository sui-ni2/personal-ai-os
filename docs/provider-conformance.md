# Provider conformance and fallback

Every provider adapter is assessed against the same application contract:

- allowlisted models; configured/not-configured state; streaming; cancellation;
  timeout; bounded retry; rate-limit and authentication classification;
- tool-call and structured-output boundary; file/image capability is explicitly
  unavailable until an adapter implements it; and
- usage is recorded as `EXACT`, `ESTIMATED`, or `UNKNOWN`, never silently
  presented as a bill.

OpenAI-compatible SSE streams accept usage-only completion chunks with `choices: []`
and a `usage` object. Malformed events are reported as stream interruptions;
once text has been emitted, the adapter will not retry the stream.

The community runtime exposes three fallback policies:

| Policy | Behavior |
| --- | --- |
| `STRICT_PROVIDER` | Never switch automatically. |
| `FALLBACK_ALLOWED` | A retryable pre-output failure may use the explicitly configured fallback provider/model. |
| `ASK_BEFORE_FALLBACK` | A caller must set an explicit fallback confirmation for a retryable pre-output failure. |

Fallback retains only the workspace's project, tasks, decisions, outcomes,
reviewed memory, file references, and authorized context. It never copies a
provider session, credentials, private thread state, or hidden reasoning. A
request with a tool action never falls back automatically: any ambiguous
external effect stays `OUTCOME_UNKNOWN` or requires a new confirmation.

Active reviewed memories can have an optional `valid_from` timestamp. Chat uses a
memory beginning at that instant, not before. Use an explicit offset or `Z`;
zone-less values are treated as UTC. Without a timestamp, the memory is eligible
immediately. A scheduled memory stays visible in the memory list.

`MOCK_CONTRACT_TEST != REAL_PROVIDER_VALIDATION`. Real provider smoke remains
an external release gate when credentials are deliberately configured.

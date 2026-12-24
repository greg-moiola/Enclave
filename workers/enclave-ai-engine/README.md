# EnclaveAI Python Agent Engine

Private Python Worker for the EnclaveAI rebuild. This directory is isolated from the existing Enclave frontend and legacy production Workers.

## Current slice

- Versioned internal request/response contract.
- Strict payload and context validation.
- Gemma 4 provider adapter through the Cloudflare Workers AI binding.
- Agent response envelope with explicit failure states.
- Server-owned tool registry with strict argument schemas; unknown tools and extra or missing arguments are blocked.
- Structured intent planner that distinguishes normal conversation, clarification requests and multi-step action proposals. Proposed plans are validated but never executed.
- Bounded context assembler that accepts only server-supplied user/assistant turns and rejects system-role or malformed history.
- Deterministic authorization gate for every proposed tool: server-granted permissions, unique recipient resolution and explicit confirmation are checked separately.
- Bounded sequential ActionExecutor primitive: only injected trusted adapters can run; each step receives a server-generated idempotency key, execution stops on first failure, and unverified results are never reported as success. Missing grants fail closed.
- Shared-secret check intended for the private Gateway-to-Core Service Binding.
- Consent-first memory admission policy with category, purpose, scope, origin and sensitivity-review checks (no persistence yet).
- Mode-independent voice state, event and error contracts for Normal Mode and Future Mode.
- Health endpoint.

## Not enabled yet

The ActionExecutor primitive is covered by unit tests, but no production Enclave tool adapters are registered yet; the Agent therefore still returns validated plans rather than executing app actions. This slice does not persist memory or expose a public Core endpoint. The Gateway must authenticate Firebase users and pass only verified identity claims. The Core must be deployed without a public workers.dev route and called only through a Service Binding. Configure the same GATEWAY_SHARED_SECRET as a secret on Gateway and Core before deployment.

## Development

Requires Cloudflare's Python Workers toolchain (workers-py / pywrangler) and a Wrangler-compatible environment. Run the policy tests with the package source on PYTHONPATH:

    PYTHONPATH=src python -m unittest discover -s tests -v

Workers AI calls may incur usage charges, including during local development. Do not run model tests automatically in CI.

## Migration status and next slices

Implemented foundations:
- Python request contracts, planner, Gemma provider adapter, deterministic authorization, tool registry and bounded executor.
- JavaScript Gateway authentication, origin and payload validation, rate limiting, Service Binding, trusted directory candidate lookup, and per-user Durable Object conversation storage.
- Per-user permission grants with explicit consent, 30-day expiry, revocation, and server-side loading into Core requests.
- Unit tests for Python policies and the permission Durable Object.

Still missing before the new engine can be used by Enclave:
1. Gateway now issues short-lived confirmation IDs for Core-approved plans, binds each record to the original request, exposes an authenticated explicit-approval endpoint, consumes approval once, and forwards the frozen plan to Core without asking the model to regenerate it. Recipient UIDs are re-resolved against the current trusted directory. The frontend confirmation UI is not connected yet.
2. End-to-end Gateway-to-Core integration tests in a Cloudflare-compatible runtime.
3. Production-grade Enclave tool adapters wired into the Python executor, including verified outcomes.
4. Active frontend transport to the Gateway; the current UI still calls the legacy browser-side `runEnclaveAgent`.
5. Persistent consent-aware memory storage and user-facing review/delete controls.
6. One real shared Normal/Future voice pipeline using the new Agent API.
7. Preview deployment and complete PC/PWA acceptance tests.

The new engine is not yet a replacement for the active EnclaveAI runtime. Do not remove the legacy fallback or deploy the new Gateway as production until these gates pass.

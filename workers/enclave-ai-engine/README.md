# EnclaveAI Python Agent Engine

Private Python Worker for the EnclaveAI rebuild. It is isolated from the existing Enclave frontend and legacy production Workers.

## Runtime contract

- The Gateway authenticates Firebase users and passes verified identity claims to this Core.
- The Core accepts requests only through the private Gateway Service Binding and validates the shared secret.
- The Core has `workers_dev: false`: it must not have a public workers.dev endpoint.
- Workers AI is provided through the `AI` binding (Gemma provider adapter).
- The public Gateway is the only browser-facing reasoning endpoint.

## Implemented foundations

- Versioned internal request/response contract and strict payload/context validation.
- Gemma 4 provider adapter through Cloudflare Workers AI.
- Structured intent planner for conversation, clarification and multi-step action proposals.
- Server-owned tool registry with strict argument schemas.
- Deterministic authorization gates, unique recipient resolution and explicit confirmation checks.
- Bounded sequential ActionExecutor primitive with idempotency keys and fail-closed behavior.
- Consent-first memory admission policy (persistence and user controls are still pending).
- Mode-independent voice state, event and error contracts.
- Health endpoint and unit tests.

## Not yet complete

- Trusted server-side Enclave tool adapters are not registered in the Python executor. The currently supported PWA actions (open chat, prepare draft, confirmed send-message, scheduled reminder, and calendar event creation) run through authenticated one-time client tickets and PWA-side verification.
- Persistent consent-aware memory storage and review/delete controls are not implemented.
- Gateway permissions and explicit confirmations are connected to the PWA chat UI and Enclave Voice; voice can approve or cancel a pending confirmation with a spoken response.
- Full end-to-end Gateway-to-Core and PC/PWA voice acceptance tests remain outstanding.
- Calendar, reminder and broader Enclave tool integrations remain to be implemented.

Until those gates pass, this Worker is a preview component, not a production replacement.

## Build and deploy

This is a Cloudflare Python Worker. Do not upload `entry.py` as a plain JavaScript Worker. Use Pywrangler so the Python runtime and vendored packages are prepared correctly:

```sh
uv sync --group dev
uv run pywrangler deploy
```

Deploy this Core before the Gateway. Configure the same randomly generated `GATEWAY_SHARED_SECRET` as a secret on both Workers. Keep `workers_dev` disabled on the Core; the Gateway reaches it through the `ENCLAVE_AI_ENGINE` Service Binding.

For local policy tests:

```sh
PYTHONPATH=src python -m unittest discover -s tests -v
```

Workers AI calls may incur usage charges. Do not run model calls automatically in CI.

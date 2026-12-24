# EnclaveAI Python Agent Engine

Private Python Worker for the EnclaveAI rebuild. This directory is isolated from the existing Enclave frontend and legacy production Workers.

## Current slice

- Versioned internal request/response contract.
- Strict payload and context validation.
- Gemma 4 provider adapter through the Cloudflare Workers AI binding.
- Agent response envelope with explicit failure states.
- Server-owned tool policy catalogue; unknown tools and missing permissions are blocked.
- Shared-secret check intended for the private Gateway-to-Core Service Binding.
- Health endpoint.

## Not enabled yet

This first slice does not execute Enclave actions, persist memory, or expose a public endpoint. The Gateway must authenticate Firebase users and pass only verified identity claims. The Core must be deployed without a public workers.dev route and called only through a Service Binding. Configure the same GATEWAY_SHARED_SECRET as a secret on Gateway and Core before deployment.

## Development

Requires Cloudflare's Python Workers toolchain (workers-py / pywrangler) and a Wrangler-compatible environment. Run the policy tests with the package source on PYTHONPATH:

    PYTHONPATH=src python -m unittest discover -s tests -v

Workers AI calls may incur usage charges, including during local development. Do not run model tests automatically in CI.

## Next slices

1. Gateway: Firebase ID token verification, origin/account checks, rate limits and Service Binding.
2. Structured intent and plan schema, followed by deterministic tool dispatch.
3. Consent-aware memory adapters backed by a durable Cloudflare storage service.
4. Shared Normal/Future voice bridge and typed diagnostics.
5. Integration and device acceptance tests before any production promotion.

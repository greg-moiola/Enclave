# EnclaveAI Gateway v2

Isolated public edge Gateway for the new Python Agent Engine. This is a separate preview service; it does not replace or modify the existing production Gateway.

## Request path

- Enclave text and voice reasoning both use the same frontend Gateway client.
- The Gateway validates the browser origin, Firebase ID token, verified account status, payload size and rate limits.
- It derives the user UID from Firebase verification; browser-supplied identity and history are not trusted.
- A per-user Durable Object stores bounded conversation history and one-time confirmation/action records.
- The Gateway calls the Python Core only through the `ENCLAVE_AI_ENGINE` Service Binding.
- The Python Core has no public workers.dev endpoint.

## Required bindings and configuration

- Service Binding: `ENCLAVE_AI_ENGINE` -> `enclave-ai-engine`.
- Durable Object binding: `ENCLAVE_AI_CONVERSATIONS` -> `EnclaveConversationStore` (SQLite migration `v1`).
- Rate Limiting binding: `ENCLAVE_AI_LIMITER`.
- `FIREBASE_API_KEY`: Firebase Web API key, configured as a public Worker variable (it is already embedded in the Enclave web client).
- `FIREBASE_PROJECT_ID`: `enclave-v2` (public project identifier).
- `GATEWAY_SHARED_SECRET`: a fresh random secret configured on both Gateway and Core.
- `ALLOWED_ORIGINS`: exact browser origins permitted to call the Gateway.

The Core must be deployed before this Gateway. Do not expose the Core through workers.dev or a public route.

## Security and action flow

- Firebase ID tokens are verified through Identity Toolkit; disabled and unverified accounts are rejected.
- Permission grants are stored per UID, expire after 30 days and can be revoked.
- High-impact action plans require explicit approval; confirmation records are bound to the conversation and consumed once.
- Client-side action tickets are short-lived, bound to the authenticated user and conversation, and claimable once.
- Only the currently supported client adapters (`open_chat` and `prepare_message`) receive tickets. Message sending is not performed by the draft adapter.
- Unsupported plans fail closed. There is no automatic fallback to the legacy chat model.

## Preview deployment

The guarded GitHub Actions workflow deploys the isolated Core first, provisions a fresh shared secret, then deploys the Gateway. The Firebase Web API key is configured as a public Worker variable in `wrangler.jsonc`.

Repository Actions secrets required:
- `CLOUDFLARE_API_TOKEN`: token with Editor access scoped to the two preview Workers.

The workflow deploys only after an explicit commit message containing `[deploy-preview]` (or manual dispatch where enabled); ordinary pushes do not deploy Workers. Its Gateway health check confirms that the public edge is responding, not that every agent capability is complete.

## Remaining acceptance gates

- End-to-end Gateway-to-Core model request with real Firebase authentication.
- Frontend confirmation UI and full multi-step action acceptance tests.
- Production Enclave tool adapters and verified outcomes.
- Consent-aware persistent memory with user review/delete controls.
- Full Normal Mode and Future Mode voice acceptance tests, including STT/TTS transport.
- Calendar, reminder and other Enclave-specific integrations.

Do not retire or modify the existing production Workers until the new preview passes these gates.

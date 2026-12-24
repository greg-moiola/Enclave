# EnclaveAI Gateway v2

Isolated public edge gateway for the new Python Agent Engine. It is not deployed and does not replace the existing production Gateway.

## Required bindings and configuration

- Service Binding: ENCLAVE_AI_ENGINE -> enclave-ai-engine.
- Durable Object binding: ENCLAVE_AI_CONVERSATIONS -> EnclaveConversationStore (SQLite-backed migration `v1`).
- FIREBASE_API_KEY: Firebase project's existing Web API key, configured as a Worker variable.
- FIREBASE_PROJECT_ID: `enclave-v2` (public project identifier, not a secret).
- GATEWAY_SHARED_SECRET: random secret configured independently as a secret on Gateway and Core; never commit it.
- ALLOWED_ORIGINS: comma-separated exact browser origins. The initial config includes the Enclave GitHub Pages origin only.

The Gateway verifies Firebase ID tokens through Firebase Identity Toolkit, rejects disabled or unverified accounts, derives the UID from Firebase's response (never from browser input), and calls the Core through a Service Binding. Client-supplied conversation history is never trusted. A per-user Durable Object stores the last eight messages for each conversation for up to 30 days and supplies them to the Core. The Gateway uses an idempotency window to avoid duplicate history writes.

## User permission consent

The authenticated Gateway exposes:

- `GET /v1/permissions`: list active grants for the signed-in Firebase UID.
- `POST /v1/permissions`: grant one allowlisted permission with the exact body `{"permission":"users.read","consent":true}`.
- `DELETE /v1/permissions?permission=users.read`: revoke one grant.

Grants are isolated in a separate per-user Durable Object instance, expire after 30 days, and are loaded by the Gateway into the Python Core request. The browser cannot submit `granted_permissions` or elevate its own Core request. The endpoint requires an authenticated, verified Firebase account and an allowed Enclave origin. The consent endpoint is an API foundation only: do not expose it to the UI until a clear permission explanation and deliberate user action are implemented. High-impact actions still require a separate confirmation; that confirmation flow is not implemented yet, so those actions remain blocked.

## Rate limiting and deployment gate

The Gateway uses Cloudflare's Rate Limiting binding for separate per-IP and per-user keys (30 requests per 60 seconds). Cloudflare documents these counters as approximate and local to each Cloudflare location, not a strict global quota. If Enclave later requires a strict worldwide cap, replace or supplement this with a Durable Object limiter. Test the binding, Firebase verification request and private Service Binding before connecting the Enclave frontend.

The Core must keep workers.dev disabled. Do not expose its internal endpoint publicly.

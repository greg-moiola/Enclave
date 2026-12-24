# EnclaveAI Gateway — isolated v2 Worker

The Gateway is deployed and connected to the EnclaveAI Python Core. It is the only public AI endpoint used by the rebuild branch.

## Routes

- `GET /health`: verifies the Gateway and its Python Core Service Binding.
- `POST /v1/chat`: Firebase ID-token verification, bounded conversation validation, server-owned tool catalogue, then Python Core inference.
- `POST /v1/transcribe`: Firebase authentication and Cloudflare Workers AI Whisper.
- `POST /v1/summarize`: authenticated conversation summarization.
- `POST /v1/image/analyze`: authenticated visual analysis with Gemma 4, including optional NEXUS context.
- `POST /v1/image/generate`: authenticated FLUX image generation.

## Security and routing

- Allowed web origins are explicitly listed in the Worker.
- Every POST route verifies the Firebase ID token and requires a verified, enabled account.
- Tool definitions are server-owned; the browser cannot add capabilities.
- Chat reasoning is routed only through the `ENCLAVE_AI_CORE` Service Binding. There is no JavaScript LLM fallback.
- The Python Core Worker has no public workers.dev endpoint.
- Tool execution remains in the browser app adapter and is constrained by a second allowlist and the app's existing confirmation/data rules.

## Bindings

- `ENCLAVE_AI_CORE`: Cloudflare Service Binding to `enclave-ai-core`.
- `AI`: Workers AI binding used for Whisper, summarization and image tasks.

No secrets are added or rotated by this rebuild. The Gateway uses the existing Firebase public client API key as its Firebase token-verification project identifier; it does not contain a service-account credential.

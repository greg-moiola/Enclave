# EnclaveAI Gateway (new isolated Worker)

This is the new edge gateway. It is not deployed or connected to the app yet.

## Current routes

- `GET /health`: gateway health.
- `POST /v1/chat`: verifies the Firebase ID token, validates conversation shape, and calls the Python Core through `ENCLAVE_AI_CORE`.
- `POST /v1/transcribe`: verifies the Firebase ID token and calls Cloudflare Workers AI Whisper.

The gateway never calls a JavaScript LLM fallback. If the Python Core is unavailable, the request fails explicitly so observability cannot misreport which engine answered.

## Not yet implemented

Server-owned tool catalogue is now included in the Gateway and passed to Python Core; the browser cannot inject new tool definitions. The new `js/enclave-ai-agent.js` validates proposed tool names and delegates side effects to the app action adapter (with its existing confirmations and Firebase rules). Calendar/reminder/memory execution is still being audited and reconnected; NEXUS/image routes, durable memory retrieval, the UI adapters and full Voice integration are not yet wired. Do not point the live frontend at this Worker yet.

## Configuration

- `FIREBASE_API_KEY` is the existing Firebase public client API key (not a service-account credential).
- `ENCLAVE_AI_CORE` is a Cloudflare Service Binding to `enclave-ai-core`.
- `AI` is used only for Whisper transcription.
- No secrets are added or rotated by this source change.

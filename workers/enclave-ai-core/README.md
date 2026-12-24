# EnclaveAI Core (new isolated Python Worker)

This is the replacement reasoning core being built alongside the existing system. It is intentionally not wired to the live app yet.

## Contract

- `GET /health`: service/version health check.
- `POST /v1/respond`: accepts a normalized conversation, optional allowlisted tool definitions, an optional explicitly supplied user context, and `mode: text|voice`.
- Both text and voice use the same reasoning contract. Voice transcription/playback is not performed here.
- This Worker is stateless. Conversation history and durable memory belong to authenticated application services, not process globals.
- It does not execute tools or perform side effects. The future gateway validates and executes allowlisted actions and enforces confirmations.

## Security and isolation

- `workers_dev = false`; it is intended to be called through a Cloudflare Service Binding.
- Firebase authentication, origin checks, user scoping, quotas, and action confirmation belong in the future gateway.
- No secrets or Firebase credentials are stored in this source tree.
- The existing production and test Workers are not modified by this scaffold.

## Local contract tests

Run `uv run --group dev pytest` from this directory.

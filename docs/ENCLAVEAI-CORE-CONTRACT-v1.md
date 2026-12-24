# EnclaveAI Core Contract v1

The frontend and voice transport are clients of the same conversation contract. Neither client owns reasoning or action execution.

## Gateway

Base path: `/v1`

- `POST /chat` — authenticated JSON request, routed to Python Core.
- `POST /transcribe` — authenticated multipart audio request, returns a transcript only.
- `GET /health` — gateway liveness.

All requests require a Firebase ID token in `Authorization: Bearer <token>`. The gateway verifies that the account exists, is enabled, and has a verified email. Only approved Enclave origins are accepted.

## Chat request

```json
{
  "mode": "text",
  "messages": [
    {"role": "user", "content": "Ciao Enclave"}
  ],
  "tools": [],
  "clientContext": {
    "now": "2026-12-24T13:00:00+01:00",
    "timeZone": "Europe/Rome"
  }
}
```

Only `mode`, `messages`, `tools`, and the two bounded clock/time-zone fields are accepted from the client. The gateway does not trust arbitrary client-provided user memory or identity context.

## Core response

A successful response contains:

- `ok: true`
- `service: enclave-ai-core`
- `engine: python`
- `model`
- `choices[0].message` with `content` and optional `tool_calls`

The gateway must not silently fall back to a second LLM. A Python Core outage is returned as a typed error so monitoring can identify it.

## Tool execution contract

The Python Core may propose a tool call but never executes side effects. The Gateway owns the tool catalogue; the browser cannot inject capabilities. The new Agent Engine validates every proposed name against a matching client allowlist and delegates execution to a narrowly scoped app action adapter. That adapter must resolve the signed-in user from Firebase Auth (never from model arguments), enforce confirmation for consequential actions, execute one bounded operation at a time, and verify its result. The result is returned to the Core as a tool message for the next reasoning step. Tool execution remains in the authenticated app client for now because several actions rely on Firebase client SDK and existing app UI confirmations.

## Memory contract

- Short-lived conversation context is distinct from durable user memory.
- A Worker instance is stateless; no module-level user memory is permitted.
- Durable memory is not loaded from client-supplied arbitrary fields.
- Any future durable memory feature must be explicit, user-controlled, scoped to the authenticated UID, and separate from message history.

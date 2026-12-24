# EnclaveAI Client Action Protocol

Status: Durable Object ticket storage, authenticated Gateway ticket routes, ticket claim/report runner and PWA DOM adapters for opening chats and preparing drafts implemented and tested; connecting the Gateway chat response to this adapter path remains pending  
Branch: `enclaveai-architecture`

## Purpose

Some Enclave actions exist only in the authenticated browser/PWA: opening a chat, focusing a composer, filling a draft, and interacting with UI state. The Python Core must not pretend it can control the browser, and the browser must not become a second planner.

The Core remains the authority for understanding intent, building the plan, resolving targets, and applying policy. The Gateway remains the authority for identity, permissions, confirmation state, and dispatch. The client is a narrow executor of server-issued actions only.

## Execution boundary

### Server-native actions
These execute through trusted server adapters and never require browser callbacks. Examples include directory lookup when backed by trusted server data.

### Client-local actions
These require the Enclave UI and may be dispatched to the authenticated client only after the Core returns a validated `plan_ready` result. Initial candidates:
- `open_chat`: open the exact resolved conversation.
- `prepare_message`: open the exact resolved conversation and populate a draft; never send.
- `create_reminder`: only after its Firebase write path has an idempotency ledger and verified read-back.
- `send_message`: disabled until the message-write adapter has durable deduplication and verified delivery semantics.
- `delete_conversation`: disabled until destructive-action confirmation, idempotency, and recovery semantics are implemented and tested.

The model cannot select an execution location or provide a callback name. Tool-to-location mapping is a server-owned registry.

## Ticket lifecycle

1. The Core validates the frozen plan, resolves recipients against the current trusted directory, and returns `plan_ready` with normalized steps.
2. The Gateway accepts only the Core's validated response. It selects client-local steps from a fixed allowlist; it never trusts a client-supplied plan.
3. For each dispatchable step, the Gateway creates a cryptographically random action ticket in the authenticated user's conversation Durable Object. The record binds:
   - Firebase UID and conversation ID;
   - Core request ID and step index;
   - exact tool name and normalized arguments;
   - resolved recipient UID, where applicable;
   - a server-generated idempotency key;
   - creation and short expiry timestamps;
   - state and execution outcome.
4. The Gateway returns opaque ticket IDs and display-safe action descriptions. It does not return secrets, policy internals, or arbitrary executable code.
5. The Enclave client submits a ticket ID to the authenticated claim endpoint. The Gateway derives the user from the Firebase token, selects that user's Durable Object, and atomically claims the matching unexpired ticket. The browser cannot submit or override tool arguments.
6. The client maps the returned tool name through a hard-coded local adapter registry. Unknown tools, malformed arguments, mismatched conversation state, and expired tickets are rejected.
7. The client reports a structured result using the ticket ID. The Gateway accepts one terminal report, stores it, and returns the canonical outcome. A client assertion alone is not sufficient for success: the adapter must include a verifiable application result or read-back reference.
8. The Gateway/Core report `completed` only when every required step has a verified result. A failed or uncertain step stops dependent work and is represented as `failed` or `partially_completed`.

## Security invariants

- Every public ticket endpoint requires a valid Firebase ID token and an allowed Origin.
- The UID is derived from Firebase verification, never from request JSON.
- Tickets are scoped to one UID and one conversation; possession of a ticket ID alone is insufficient.
- Ticket IDs are random, short-lived, single-use, and stored server-side.
- Claim and terminal report transitions are atomic in the Durable Object.
- The browser never supplies tool names, arguments, recipient UIDs, permissions, confirmation IDs, or idempotency keys when claiming.
- The client cannot create tickets, alter plans, or upgrade a draft action into a send action.
- A ticket is issued only from a Core-validated `plan_ready` result. A plan awaiting confirmation never receives executable tickets.
- The exact action and target must be shown to the user before any confirmation-required action is dispatched.
- Side-effecting adapters must persist a deduplication record before performing the side effect. If a crash leaves the outcome uncertain, the client must report uncertainty and must not silently retry the side effect.
- Replays, cross-user access, cross-conversation access, expired tickets, duplicate reports, and unknown tools must fail closed.

## Initial rollout order

1. [x] Implement and test ticket storage, expiry, atomic claim, and one-time result reporting in the conversation Durable Object.
2. [x] Add authenticated Gateway claim/report routes with strict body limits, per-user rate limits, and origin checks. Tickets are issued only for a complete `plan_ready` plan containing `open_chat` and/or `prepare_message` steps.
3. [x] Implement and test the isolated ticket runner and PWA adapter factories for `open_chat` and `prepare_message` only. The runner claims frozen tickets, validates tool/conversation binding, dispatches only server-returned arguments, and reports verified/failed/uncertain outcomes. The PWA adapter resolves the exact recipient UID, opens that conversation, and prepares a draft without sending. The live PWA exposes this narrow adapter bridge. Text and voice requests now use the Gateway client exclusively; there is no legacy Groq chat fallback. The preview Gateway/Core deployment is still pending.
4. [ ] Connect Gateway response dispatch to the frontend while retaining the legacy AI path as rollback.
5. [ ] Add Firebase idempotency and read-back verification before enabling reminders or message sending.
6. [ ] Enable destructive actions only after a separate recovery and confirmation review.

## Explicit non-goals

- No arbitrary JavaScript execution, eval, generated callbacks, browser scripting, or model-supplied URLs.
- No direct Python access to the user's DOM, local storage, or browser session.
- No execution of unapproved or ambiguous plans.
- No automatic fallback to the legacy model after a new-engine action has started.
- No production cutover as part of this protocol design.

## Acceptance tests

- The isolated frontend ticket runner sends Firebase-authenticated claim/report requests, dispatches only the frozen server-returned arguments, rejects tool/conversation mismatches, and reports success only with a verification reference.
- The isolated PWA adapters open only the server-resolved recipient conversation and prepare a draft without sending; recipient-name/UID mismatch and unsupported tools fail closed.

- A ticket cannot be claimed by a different Firebase UID or conversation.
- A ticket cannot be claimed after expiry or claimed twice.
- Client-supplied arguments are ignored/rejected; stored arguments are returned unchanged.
- A ticket cannot be reported twice or changed after a terminal state.
- A ticket cannot be issued from `awaiting_confirmation`, `permission_required`, or `clarification_required`.
- Unknown client tools are rejected by both Gateway and client registry.
- A partially completed multi-step plan stops before dependent actions.
- A retry after an uncertain side effect does not duplicate that side effect.


## No-fallback migration boundary

The development branch no longer imports the legacy browser Agent Engine or calls the old Groq chat endpoint. The old Groq chat/tool-calling route has been removed from the repository's legacy Worker source; that Worker retains only image-analysis and image-generation endpoints during the NEXUS migration. Existing deployed Cloudflare Workers remain untouched until the new preview stack is deployed and verified.

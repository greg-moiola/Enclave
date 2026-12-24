# EnclaveAI Architecture

Status: approved design baseline (2026-12-24)
Branch: `enclaveai-architecture`
Production branch `main_1` is not modified.

## Product principles

- EnclaveAI is an in-app assistant for Enclave only.
- Guiding principle: "NON VOGLIO CHE ESEGUA, VOGLIO CHE MI CAPISCA."
- Natural-language understanding, references, corrections, multi-step planning and contextual reasoning are first-class requirements.
- The model proposes and reasons; deterministic application code enforces identity, permissions, tool schemas, confirmations and execution results.
- Existing Enclave messaging, calls, notifications, profiles, groups, media and UI must be preserved.

## Technology decisions

- Existing Enclave frontend: JavaScript, HTML and CSS.
- Agent Engine: Python, designed for the selected Cloudflare Python runtime.
- API Gateway: Cloudflare Worker (JavaScript).
- Primary model: Gemma 4 through a provider adapter; validate the exact Workers AI model identifier, availability, limits and pricing before implementation.
- Identity and application data: existing Firebase project and services.
- Voice: one shared voice pipeline used by Normal Mode and Future Mode.
- Memory: advanced, categorized, user-controlled and consent-aware.
- Autonomy: autonomous for low-risk permitted actions; explicit confirmation for sensitive, irreversible or ambiguous actions.

## Runtime architecture

1. Enclave frontend sends typed or transcribed requests to the Gateway with a Firebase ID token.
2. Gateway validates origin, request shape, authentication, account status, rate limits and request size.
3. Gateway forwards a normalized request to the private Python Agent Engine using a Service Binding.
4. Python Agent Engine orchestrates context retrieval, model reasoning, planning, policy checks and tool dispatch.
5. Server-side tools execute through trusted backend adapters; UI-only tools return validated action intents to the authenticated Enclave client.
6. Every tool result is verified and returned to the planner. The agent reports success only when the relevant result is confirmed.
7. Gateway returns a stable response envelope with request ID, status, answer, action outcomes and confirmation requirements.

## Python modules

- `api/`: request/response schemas and route handlers.
- `engine/`: agent loop, planner, context manager and orchestration.
- `models/`: provider interface and Gemma 4 adapter.
- `memory/`: memory manager, consent, retrieval and storage adapters.
- `tools/`: registry, schemas, policy metadata, executor and Enclave adapters.
- `security/`: identity claims, authorization policy and input validation.
- `voice/`: server-side speech service adapters where required.
- `monitoring/`: structured events, tracing and diagnostics.

The Python Worker must remain compatible with the selected Cloudflare Python runtime. Avoid relying on unsupported native extensions, local filesystem persistence, multiprocessing or long-lived in-process state.

## Agent execution contract

The agent loop is:

1. Parse the user's goal without reducing the request to keyword matching.
2. Resolve references using the active conversation and permitted memory.
3. Identify missing or ambiguous entities and ask a focused clarification when needed.
4. Create a structured plan with independent goals and dependencies.
5. Check every proposed tool against the server-owned registry and deterministic policy.
6. Request confirmation only when policy requires it.
7. Execute permitted actions with idempotency keys and bounded retries.
8. Verify each result; represent partial completion and uncertainty honestly.
9. Update conversation context and eligible memory according to consent.
10. Produce a natural-language response.

The model cannot create tools, grant itself permissions, bypass confirmation, access secrets, or mark an action successful without a verified tool result.

## Autonomy policy

- Low risk: read-only searches, opening a chat, retrieving authorized information, preparing drafts.
- Permission-gated: sending messages, creating or editing reminders, modifying profile or conversation data. These may run autonomously only when the relevant user permission and product policy explicitly allow it.
- Confirmation-required: destructive or irreversible changes, sensitive disclosures, ambiguous recipients, actions with material external consequences, and any action outside existing grants.

Policy is deterministic and centrally versioned; the model cannot override it.

## Memory model

Memory is separate from raw conversation history. Each record must include:
- stable ID and category;
- content and provenance;
- creation and update timestamps;
- consent/purpose reference;
- retention or expiry policy;
- scope (user, conversation or project);
- review, correction and deletion support.

Categories: preferences, habits, user-designated personal facts, project context and operational state. Conversation history remains temporary unless the user separately authorizes an eligible memory. Never infer or store sensitive personal information without explicit authorization and applicable safeguards.

## Voice architecture

Normal Mode and Future Mode share one Voice Engine and one Agent Engine:
- Wake-word / activation manager;
- audio capture and lifecycle;
- speech-to-text adapter;
- transcript normalization;
- Agent Bridge;
- text-to-speech adapter;
- interruption, cancellation and state manager;
- structured diagnostics.

The UI modes may differ, but recognition, transcription, agent requests, error semantics and response handling must not fork. Browser and PWA background restrictions must be handled honestly; continuous wake-word availability cannot be promised when the operating system suspends the page.

Required diagnostic stages: `WAKE_DETECTED`, `AUDIO_CAPTURE_STARTED`, `TRANSCRIPTION_COMPLETED`, `AGENT_REQUEST_SENT`, `AGENT_RESPONSE_RECEIVED`, `VOICE_PLAYBACK_STARTED`, plus typed failure codes.

## Tool system

Every tool definition includes:
- stable name and version;
- input and output JSON schema;
- execution location (server or authenticated client);
- required permissions and risk tier;
- idempotency and retry policy;
- timeout and cancellation behavior;
- verification contract.

Client tools must be dispatched only through a narrow allowlisted adapter. Server tools must not accept arbitrary model-generated URLs, code or database queries.

## API contract

Requests and responses are versioned and validated. Each request carries a request ID, conversation ID, input type, input content, mode and minimal context. Responses distinguish at least:
- completed;
- awaiting_confirmation;
- clarification_required;
- partially_completed;
- failed;
- cancelled.

Never expose Firebase secrets, provider credentials or internal authorization material to the browser.

## Reliability and observability

- Structured correlation IDs across frontend, Gateway, Python Core and tools.
- Separate user-safe error codes from internal diagnostic detail.
- No secrets or raw sensitive content in logs.
- Bounded timeouts, retries and payload sizes.
- Idempotency for side-effecting tools.
- Explicit partial completion and safe recovery.
- Health checks for Gateway, Core, model provider and voice adapters.

## Deployment and preservation rules

- `main_1` remains production and is not modified during development.
- Build the new Agent Engine on `enclaveai-architecture`.
- Keep the currently published Enclave deployment and legacy production Workers until replacement functionality passes acceptance tests.
- Do not rotate Firebase or Cloudflare credentials as part of cleanup.
- Do not delete Firebase data, R2 media, notification, scheduler, storage or proactivity services without verified dependency analysis.
- Use isolated test resources and explicit rollback checkpoints.

## Acceptance gates

1. Core can be tested independently of the Enclave UI.
2. Gemma understands paraphrases, corrections, references and multi-intent requests.
3. Ambiguity produces a clarification rather than a guessed recipient or target.
4. Tool policy blocks unauthorized actions regardless of model output.
5. Multi-step plans handle dependencies, failures, retries and partial completion.
6. Memory respects category, consent, scope, retention and deletion.
7. Normal Mode and Future Mode use the same voice pipeline and error contract.
8. PC and supported PWA tests pass.
9. Existing Enclave functionality remains unchanged.
10. No release is promoted to production until all relevant gates pass.

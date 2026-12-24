# EnclaveAI Total Rebuild — Architecture Map

Status: discovery and isolation phase
Branch: `enclaveai-total-rebuild`
Production branch `main_1`: out of scope and must never be modified by this rebuild.

## Non-negotiable preservation boundary

The following are outside the AI rebuild and must remain byte-for-byte untouched unless a proven integration point requires a narrowly reviewed change:
- Firebase Auth and user profile flows.
- Private/group chat, messages, attachments, delivery/read state.
- WebRTC voice/video calls, call signalling, ICE candidates, incoming-call listeners and call UI.
- FCM tokens, notification permission flow, notification Worker and scheduler.
- Chat bubble themes, wallpapers, profile appearance, settings layout, Future Mode visual design.
- Existing NEXUS model assets and local analysis engine, until its new integration is separately tested.

Important naming distinction: the WebRTC call implementation in `js/script.js` and the Enclave Voice assistant in `js/enclave-voice.js` are different systems. Rebuild only the assistant voice pipeline; preserve real user-to-user calls.

## Existing AI surface discovered

### Frontend
- `js/script.js` is currently a large shared application module (about 12k lines). It contains chat/call/notifications and the EnclaveAI panel, AI settings, calendar/reminder integration, NEXUS orchestration, network calls and the public `window.EnclaveAI` bridge.
- `js/enclave-agent-engine.js` coordinates tool/action loops and validates model tool calls.
- `js/enclave-voice.js` owns assistant microphone capture, wake phrase/standby, Whisper upload, transcript handling, local command shortcuts, assistant speech playback, and calls `window.EnclaveAI.askFromVoice`.
- `js/mini-orb.js` is a visual-only renderer listening for `enclave:mini-orb` and `enclave:mini-orb-state` events.
- `js/future-mode.js` owns Future Mode navigation visuals and the `#futureVoiceButton` hit target. Its animation gates when the voice button becomes ready.
- `index.html` loads `js/script.js`, `js/enclave-voice.js`, and `js/mini-orb.js` as separate modules. The EnclaveAI panel is dynamically built by `script.js`; its visual structure and CSS must be preserved.
- `css/style.css`, `css/future-mode.css`, and `css/future-hub.css` style the existing interface. Visual changes are not part of this rebuild.

### Current frontend-to-backend coupling
- `script.js` currently points its EnclaveAI endpoint to `enclave-ai-python-test.gpvyw7wnf8.workers.dev` on this branch.
- `script.js` separately points transcription/TTS/chat voice requests to `enclave-voice.gpvyw7wnf8.workers.dev`.
- `window.EnclaveAI` currently exposes `transcribeFromVoice`, `speakFromVoice`, and `askFromVoice`; voice therefore shares some state/history with the text panel.
- The text path and voice path are not truly independent: both use shared AI history and the Agent Engine in the current design. This is a target to change.
- The current gateway Worker contains Firebase token validation, the tool catalogue, the main system prompt, tool/action validation and execution, plus NEXUS image-analysis and image-generation endpoints. It can fall back to a JS model if the Python binding fails; that masks whether Python is actually active.
- The current Python Worker is a model adapter, not yet the whole Agent Engine. It adds guidance and calls Workers AI Gemma 4, while tool execution remains in the JS gateway.

### Existing backend components
- `workers/enclave-ai/worker.js`: existing production EnclaveAI gateway. Do not edit/deploy during initial rebuild.
- `workers/enclave-ai-python-test/worker.js`: current test gateway, currently forwards inference to Python and can fall back to JavaScript inference. Do not use as the new architecture.
- `workers/enclave-ai-python/src/entry.py`: current Python inference adapter. Preserve as reference/rollback; do not overwrite.
- `workers/enclave-voice/worker.js`: legacy assistant voice service with separate Whisper, AI chat, summarization and ElevenLabs TTS paths. Replace only after new voice path is verified.
- `workers/enclave-proactivity/worker.js`: proactive notification service. It writes its own Firestore log and sends FCM. Keep isolated from core conversational requests; do not disable notifications or FCM.
- `workers/enclave-notification` and scheduler are not present in this branch tree and are out of scope; do not mutate them from this rebuild.

## New target architecture

1. **EnclaveAI Core (Python Worker):** one reasoning service with explicit request/response contracts, bounded context, deterministic validation, tool planning, structured errors, health/version endpoints, and observability. It must not depend on microphone, orb, browser UI, or Future Mode.
2. **EnclaveAI Gateway (edge adapter):** authenticate the Firebase user, enforce origin/rate/body limits, provide only the tools and scoped user context the caller may use, invoke Python through a Service Binding, validate the returned plan, and execute app actions only through explicit allowlisted handlers and confirmation rules.
3. **Independent Voice Client:** capture audio and send transcription requests; receive transcript; call the same EnclaveAI Core conversation API; play the returned text using a separately selected TTS provider/browser fallback. Voice failure must never block text chat.
4. **Voice transport:** initially use Cloudflare Workers AI Whisper for transcription and browser speech synthesis as a reliable fallback. Add paid/third-party TTS only behind a provider interface and only when credentials/quota are available. No key rotation.
5. **UI adapters:** existing text panel and Future Mode/mini-orb subscribe to stable UI events/contracts. Preserve markup, positions, CSS and interactions. The orb reflects actual listening/thinking/speaking states and is not the owner of the voice lifecycle.
6. **Feature integrations:** NEXUS remains a separate visual-analysis capability; calendar/reminders/proactivity remain separate domain services/storage and are exposed to the Core through narrowly scoped tools. They must not be coupled to Voice.
7. **Memory:** distinguish transient conversation context from durable user memory. Do not migrate, infer, or persist user facts silently. Durable memory must be explicit, user-controlled, and stored separately from chat messages.

## Rebuild sequence

- Phase A: finish dependency inventory and define API/event contracts (this document).
- Phase B: create new Python Core and automated contract/unit tests in new directories; no existing frontend or deployed Worker is changed.
- Phase C: create a new gateway Worker with isolated bindings and Firebase verification; never copy production secrets into source.
- Phase D: build the new text client adapter first and test text-only. It must work with Voice modules absent.
- Phase E: build the independent Voice client and transcription adapter; add Future Mode and mini-orb UI adapters without changing their visuals.
- Phase F: reconnect NEXUS, calendar, reminders and proactivity through explicit tool interfaces.
- Phase G: run regression checks for chat, calls, FCM, notifications, wallpapers, bubbles and settings; only then remove legacy AI files/workers from the rebuild branch.
- Phase H: deploy only the isolated test branch/workers, verify logs prove Python path use (no silent JS fallback), and ask the user to test before any production change.

## Critical regression traps
- Do not confuse `startVoiceCallButton` / WebRTC calls with assistant Voice.
- Do not delete the generic `voice` attachment option from chat.
- Do not remove legal-consent UI or microphone privacy consent; replace its implementation only after reviewing the consent contract.
- Do not delete Firestore `enclaveCalendar`, scheduled items, `enclaveAIProactivitySettings`, or proactivity logs.
- Do not alter the notification Worker, scheduler, FCM token lifecycle, or notification settings.
- Do not remove NEXUS binary/model assets as part of deleting the old chat/voice engine.
- Do not claim Python is in use unless Cloudflare traces/logs or a dedicated response marker prove it.

## Current phase outcome

The inventory and isolated foundations are now in the rebuild branch: a stateless Python Core, an authenticated Gateway with Python-only conversational routing and a server-owned tool catalogue, a new Agent Engine orchestrator, a transport-only AI client, and a push-to-talk Voice transport with VAD. The test branch frontend has been wired to these new clients while preserving the existing UI; the old Voice and Agent files are no longer loaded but are retained as rollback references until replacement tests pass. Python contract tests and JavaScript syntax/orchestration tests pass in GitHub Actions. No protected chat/call/FCM/profile/theme code, Firebase data, secrets, production Worker, production branch, or public deployment has been changed.

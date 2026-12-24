# EnclaveAI Total Rebuild — Architecture Map

Status: isolated v2 stack deployed; application integration and device validation in progress.
Branch: `enclaveai-total-rebuild`.
Production branch `main_1`: untouched and out of scope.

## Preservation boundary

The following must remain untouched:
- Firebase Auth and profile flows, except the existing legal-consent bridge needed to start the new Voice client.
- Private/group chat, messages, attachments, delivery/read state.
- WebRTC voice/video calls, call signalling, ICE candidates, incoming-call listeners and call UI.
- FCM tokens, notification permission flow, notification Worker and scheduler.
- Bubble themes, wallpapers, profile appearance, settings layout and Future Mode visuals.
- NEXUS local model assets and local analysis engine.

The assistant's Enclave Voice is not the same system as user-to-user WebRTC calls. Only the assistant Voice pipeline is being replaced.

## New deployed architecture

1. **Python Core — `workers/enclave-ai-core`:** Cloudflare Python Worker using Gemma 4. It validates requests, interprets context, returns natural-language answers or structured tool proposals. It is private behind a Service Binding.
2. **Gateway — `workers/enclave-ai-gateway`:** authenticates Firebase users, validates payloads, supplies a server-owned tool catalogue, and routes conversational reasoning to Python only. No JS model fallback.
3. **Typed Agent — `js/enclave-ai-agent.js`:** bounded tool loop, second allowlist, app action adapter, and success-only history commits.
4. **Typed Client — `js/enclave-ai-client.js`:** Firebase-authenticated transport and transient history.
5. **Voice Client — `js/enclave-voice-client.js`:** independent Agent/Client history, MediaRecorder + Whisper fallback, browser speech synthesis, bounded VAD and explicit state events.
6. **Voice UI adapter — `js/enclave-voice-ui.js`:** preserves the existing Future Mode button and mini-orb. Normal mode uses the wake phrase where browser recognition is available; Future Mode accepts natural speech without the wake phrase where supported. Both retain push-to-talk fallback.
7. **Existing feature bridge:** the new Agent calls the existing Enclave app actions. NEXUS local analysis, image routes, reminders, calendar, memory, and user-to-user calls remain separate app capabilities.

## Verification already completed

- Python Core contract tests pass in GitHub Actions.
- JavaScript syntax and Agent orchestration tests pass in GitHub Actions.
- Cloudflare deployment smoke test verifies the Gateway can reach the Python Core and reports `cloudflare-python-workers`.
- Unauthenticated chat requests are rejected with `401 AUTH_REQUIRED`.
- The new Gateway and Core are deployed separately from the legacy production AI and Voice Workers.
- The current GitHub Pages deployment still needs to be pointed at this rebuild branch before end-to-end browser/device testing.

## Remaining before legacy removal

- Publish `enclaveai-total-rebuild` as the temporary GitHub Pages test source.
- Test authenticated text chat, tool execution, NEXUS/image routes and voice on desktop + iOS PWA.
- Verify that calls, chat, FCM, notification scheduling, wallpapers, bubbles and settings remain unchanged.
- Inspect real Gateway/Core logs for successful authenticated inference.
- Only after these tests pass, remove the old assistant Voice/Agent files and retire the old AI/Voice Workers. Do not delete the rollback references earlier.

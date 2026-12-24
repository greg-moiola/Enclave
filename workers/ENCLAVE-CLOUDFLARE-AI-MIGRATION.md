# EnclaveAI — Cloudflare Workers AI migration

## Status
Implementation branch: `enclaveai-cloudflare-ai` (PR #1). Both Cloudflare Workers are deployed and verified at 100%. The production Pages branch `main_1` has not been merged or changed; the PR is intentionally left open for end-to-end testing before production rollout.

The original working state is preserved unchanged in `backup-before-nvidia-migration-2026-12-23`, based on commit `fc1ddf0bc34868bbb506e5c77ab732f74ba23b02`.

## Provider architecture
- Main EnclaveAI chat and action selection: `@cf/google/gemma-4-26b-a4b-it` through the existing `AI` binding.
- Image analysis: same Gemma 4 model, multimodal message with image data URI.
- Voice transcription: `@cf/openai/whisper-large-v3-turbo` through Workers AI.
- Voice chat and summaries: Gemma 4 through Workers AI.
- Image generation remains on the existing FLUX Workers AI model.
- Firebase authentication, Agent Engine, client action executor, memory policy, Future Mode, and browser speech synthesis are preserved.

## Tests performed
- Live Workers AI Gemma 4 text request succeeded.
- Live Gemma 4 forced function-call request succeeded and returned a valid `tool_calls` object.
- Live Gemma 4 vision request succeeded on a 16x16 test image and correctly described the red square.
- Live Whisper request with a one-second silent WAV succeeded and returned an empty transcript, as expected. A real spoken Italian sample still needs an end-to-end test from the Enclave PWA.
- Both production Worker endpoints have now been updated: `enclave-ai` v21 and `enclave-voice` v21, each deployed at 100%.
- Cloudflare settings were re-read after upload: the `AI` binding and existing Firebase/Groq/ElevenLabs bindings remain present; no secret values were changed.
- Live Worker source checks confirm Gemma 4 in both Workers, Whisper large-v3 Turbo in Voice, and no Groq transcription endpoint in the deployed Voice code.

## Free-tier limits
Workers AI Free includes a daily account-level Neurons allowance (currently 10,000 Neurons/day). The allowance is shared across all Workers AI models on the account, including Gemma, Whisper, and the existing FLUX image generation. Usage must be monitored; when the Free allowance is exhausted, requests can fail until reset. Do not enable paid overage or upgrade for this project without explicit approval.

Whisper's published per-minute price is a metering rate, not proof that all use is free. The actual Free-plan allowance and account-level Neurons usage determine whether requests fit inside the zero-cost budget. Do not promise unlimited transcription.

## Deployment completed
1. Both Workers already have the `AI` binding. No new API key was needed.
2. `enclave-ai` v21 and `enclave-voice` v21 are live at 100%.
3. Existing secrets and variables were preserved. Do not remove legacy Groq/ElevenLabs bindings during this migration; no secret rotation was performed.
4. PR #1 targets `main_1` and remains open/draft. Merge only after the preview tests are accepted.

## Verification still required from the Enclave preview
- Spoken Italian transcription from an actual iPhone/desktop recording.
- Full EnclaveAI chat round-trip with the Agent Engine.
- Tool action confirmation and multi-action behavior.
- NEXUS image analysis on a realistic image, including a large mobile photo.
- Voice chat and summaries.
- Confirm Workers AI Free usage remains within the account's daily Neurons allowance.

## Rollback
Return the Pages branch to `main_1` if it was changed for testing, and restore Worker source from the backup branch / recorded original source. No production changes have been made by this branch.

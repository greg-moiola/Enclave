# EnclaveAI — Cloudflare Workers AI migration

## Status
This is an isolated implementation branch: `enclaveai-nvidia-migration`. It is not deployed to Cloudflare Workers or the production Pages site.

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
- No production Worker has been deployed or changed.

## Free-tier limits
Workers AI Free includes a daily account-level Neurons allowance (currently 10,000 Neurons/day). The allowance is shared across all Workers AI models on the account, including Gemma, Whisper, and the existing FLUX image generation. Usage must be monitored; when the Free allowance is exhausted, requests can fail until reset. Do not enable paid overage or upgrade for this project without explicit approval.

Whisper's published per-minute price is a metering rate, not proof that all use is free. The actual Free-plan allowance and account-level Neurons usage determine whether requests fit inside the zero-cost budget. Do not promise unlimited transcription.

## Required manual setup before test deployment
1. The main `enclave-ai` Worker already has a Workers AI binding named `AI`; no new API key is required.
2. The `enclave-voice` Worker must also receive a Workers AI binding named `AI` in Cloudflare Dashboard before deploying its updated source.
3. Deploy only the two test Workers after explicit approval. Do not change secrets: NVIDIA and Groq are no longer required by these two source files. Keep existing Firebase and any dormant legacy TTS secrets untouched until the full path is verified.
4. The Pages site must point to `enclaveai-nvidia-migration` to test the front-end upload-size adjustment; production stays on `main_1`.

## Verification still required
- Spoken Italian transcription from an actual iPhone/desktop recording.
- Full EnclaveAI chat round-trip with the Agent Engine.
- Tool action confirmation and multi-action behavior.
- NEXUS image analysis on a realistic image, including a large mobile photo.
- Voice chat and summaries.
- Confirm Workers AI Free usage remains within the account's daily Neurons allowance.

## Rollback
Return the Pages branch to `main_1` if it was changed for testing, and restore Worker source from the backup branch / recorded original source. No production changes have been made by this branch.

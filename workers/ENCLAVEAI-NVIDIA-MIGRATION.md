# EnclaveAI provider migration — NVIDIA prototype

## Safety and deployment status

This branch is an isolated prototype. It is **not deployed** to either Cloudflare Worker or the production Pages site.

The original working tree is preserved at branch `backup-before-nvidia-migration-2026-12-23`, based on commit `fc1ddf0bc34868bbb506e5c77ab732f74ba23b02`.

## Important NVIDIA API Trial restriction

The NVIDIA-hosted Build API endpoint is a trial service. NVIDIA's API Trial Terms restrict access to internal testing/evaluation and expressly exclude production use or serving real end users. NVIDIA's Developer Program FAQ says production use requires an NVIDIA AI Enterprise license. The trial terms also require acceptance by an adult of legal age in the country.

Therefore, do not deploy this NVIDIA API integration to the live Enclave app or use it to serve real users under the free trial. Use it only for eligible internal testing after the account holder has lawfully accepted NVIDIA's terms. Do not send real user or personal data to the trial endpoint.

## Prototype changes in this branch

- `workers/enclave-ai/worker.js`: chat and image analysis now target NVIDIA NIM model `nvidia/nemotron-3.5-super-vl-120b-a12b`, with the NVIDIA API key expected as `NVIDIA_API_KEY`.
- `workers/enclave-voice/worker.js`: chat/summary route targets the same NVIDIA model; transcription now uses Cloudflare Workers AI Whisper Large v3 Turbo via `env.AI`.
- `js/enclave-voice.js`: provider-specific diagnostics renamed to NVIDIA / Cloudflare Whisper.
- The Agent Engine, action executor, Firebase auth, image generation (FLUX), TTS path, and UI were not intentionally redesigned.

## Required configuration for a separate, authorized test deployment

1. Create a NVIDIA API key only if the account holder is eligible to accept the NVIDIA API Trial Terms. Store it as Worker secret `NVIDIA_API_KEY` on the test Worker only. Never put it in frontend code or Git.
2. Add the Workers AI binding named `AI` to the test `enclave-voice` Worker. The main `enclave-ai` Worker already has this binding.
3. Deploy test Workers only after explicitly reviewing the trial restrictions and confirming no real end-user traffic or personal data is sent to NVIDIA.
4. Test text, function calling, multi-action Agent Engine flows, image understanding, and Italian transcription before considering any production architecture.

## Zero-cost production direction

For a live Enclave deployment with a strict €0 budget, evaluate a Workers AI model that remains available on the Free plan (for example `@cf/google/gemma-4-26b-a4b-it`) instead of the NVIDIA trial endpoint. Workers AI Free currently provides 10,000 Neurons/day across the account; requests fail after the quota is exhausted, rather than automatically billing on the Free plan. Monitor combined usage, including image generation and transcription.

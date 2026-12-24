# EnclaveAI Python Agent Engine

This is a separate Cloudflare Python Worker. It does not replace the Enclave web app,
Firebase, the existing JavaScript EnclaveAI gateway, image generation, image analysis,
or voice workers.

## Current responsibility

- Receive a validated conversation context and the existing EnclaveAI tool catalogue
  from the JavaScript gateway through a Cloudflare Service Binding.
- Add a focused agent-reasoning layer for natural language, references, compound goals,
  and clarification.
- Call the same Cloudflare Workers AI model currently used by EnclaveAI.
- Return the model response in the exact shape expected by the existing JavaScript gateway.
- Leave action validation, Firebase authentication, confirmations, and execution in the
  existing Enclave client/gateway.

The Python Worker has no public workers.dev endpoint. It is intended to be called only
through a Service Binding from the existing `enclave-ai` Worker.

## Deploy

The repository includes a manual GitHub Actions workflow:
`.github/workflows/deploy-enclave-ai-python.yml`.

Before running it, configure these GitHub Actions values:

- Secret `CLOUDFLARE_API_TOKEN`: a Cloudflare API token allowed to deploy Workers
  in the Enclave account.
- Variable `CLOUDFLARE_ACCOUNT_ID`: the Cloudflare account ID.

Then run **Actions → Deploy EnclaveAI Python Worker → Run workflow**.

## Integration and fallback

The JavaScript gateway will use the Python Worker only when the
`ENCLAVE_AGENT_ENGINE` Service Binding is configured. If that binding is absent,
the existing JavaScript Workers AI inference path remains active.

Do not remove the existing `AI` binding from `enclave-ai`: it is the fallback path
and is still used by image analysis and image generation.

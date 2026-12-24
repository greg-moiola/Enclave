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

## One-time deployment setup

A private placeholder Worker named `enclave-ai-python` has already been created in the
Cloudflare account, with its Workers AI binding present and its public workers.dev
subdomain disabled. The Python deployment replaces this placeholder.

### 1. Create a restricted Cloudflare API token

In Cloudflare, open **My Profile → API Tokens → Create Token**.

Create a custom token with:
- **Account permission:** Workers Scripts — Edit.
- **Account resource:** only the Enclave Cloudflare account.
- If the token editor offers Worker-level scope, restrict it to
  `enclave-ai-python`.

Do not use the Global API Key. Do not paste the token into chat or commit it to GitHub.

### 2. Add GitHub Actions values

In the GitHub repository `greg-moiola/Enclave`, open
**Settings → Secrets and variables → Actions**.

Under **Secrets**, add:
- `CLOUDFLARE_API_TOKEN`: the token created in step 1.

Under **Variables**, add:
- `CLOUDFLARE_ACCOUNT_ID`: `ec98c2097e839b580c2bf81b6db838c5`.
- `CLOUDFLARE_DEPLOY_ENABLED`: `true`.

### 3. Trigger the deployment

The workflow is `.github/workflows/deploy-enclave-ai-python.yml`.
It runs a Python syntax check and then deploys with `pywrangler`.

After saving the GitHub values, make a tiny edit to this README on branch
`enclaveai-python-engine` and commit it. This triggers the workflow without changing
the production app. Open **Actions → Deploy EnclaveAI Python Worker** and wait for the
run to complete successfully.

## Integration and fallback

The JavaScript gateway has a guarded Service Binding integration. It uses Python only
when the `ENCLAVE_AGENT_ENGINE` binding is configured. If that binding is absent,
the existing JavaScript Workers AI inference path remains active.

Do not remove the existing `AI` binding from `enclave-ai`: it is the fallback path
and is still used by image analysis and image generation.

# EnclaveAI Gateway v2

Isolated public edge gateway for the new Python Agent Engine. It is not deployed and does not replace the existing production Gateway.

## Required bindings and configuration

- Service Binding: ENCLAVE_AI_ENGINE -> enclave-ai-engine.
- FIREBASE_API_KEY: Firebase project's existing Web API key, configured as a Worker variable.
- GATEWAY_SHARED_SECRET: random secret configured independently as a secret on Gateway and Core; never commit it.
- ALLOWED_ORIGINS: comma-separated exact browser origins. The initial config includes the Enclave GitHub Pages origin only.

The Gateway verifies Firebase ID tokens through Firebase Identity Toolkit, rejects disabled or unverified accounts, derives the UID from Firebase's response (never from browser input), and calls the Core through a Service Binding.

## Deliberate deployment gate

Do not deploy this public Gateway until distributed rate limiting has been configured and tested. An in-memory counter is not an acceptable production rate limiter. Also test the actual Firebase verification request and the private Service Binding before connecting the Enclave frontend.

The Core must keep workers.dev disabled. Do not expose its internal endpoint publicly.

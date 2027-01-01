# Enclave MLS isolated prototype

This is an isolated research spike for evaluating `ts-mls` 2.0.1 with the selected MLS 1.0 cipher suite:

`MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519`

## Run

Requires Node.js 20+ and npm.

```bash
cd experiments/mls-prototype
npm install
npm run dev
```

Open the local URL printed by Vite and select **Avvia test Alice ↔ Bob**.

To check the production build:

```bash
npm run build
```

## What this spike exercises

- Creates independent Alice and Bob MLS client states.
- Creates an MLS group, adds Bob using KeyPackage + Commit + Welcome.
- Encrypts an application message and passes its encoded MLS bytes through a simulated transport.
- Checks that the plaintext byte sequence is absent from the transported message.
- Decrypts the message on Bob's state and compares the plaintext.
- Checks that unknown credentials and untrusted prior identity/key bindings are rejected by a fail-closed in-memory credential directory.
- Removes Bob with an MLS Remove proposal + Commit and attempts to process a later-epoch message using Bob's removed state.

## Verification status

The interactive demonstration has completed all 8 checks successfully. `npm run build` also succeeds with Vite 6.4.6, and `npm audit` reports 0 vulnerabilities. These checks validate this prototype path only; they are not a security audit or production approval.

## Strict limitations

- This remains a **single-browser-tab demonstration**: Alice and Bob have separate MLS state objects, but they are not independent browser profiles or physical devices.
- The credential directory is volatile in-memory state shared by the demo clients. It is not a secure account/device identity service, does not prove account ownership, and is not suitable for deployment.
- Production credential rotation is not implemented. The prototype only checks that a supplied prior credential is already trusted and belongs to the same identity.
- MLS private state is not persisted. Reloading loses all state.
- There is no network transport, server, Firestore, R2, Firebase Auth, push notification, group UI, media, or recovery mechanism.
- The demo does not constitute a security audit, production readiness test, or proof of forward secrecy/post-compromise security under Enclave's future persistence and device model.
- The test-only `unsafeTestingAuthenticationService` / `acceptAll` helpers are not imported or used.
- Do not copy this demo's in-memory trust directory into Enclave production.

## Why this is separate

Nothing in this directory is imported by the Enclave application. It has its own package manifest and Vite entry point. It does not modify existing chat code, EnclaveAI, Agent Engine, Voice, Calendar, reminders, Firebase rules/configuration, Cloudflare Workers, or R2.

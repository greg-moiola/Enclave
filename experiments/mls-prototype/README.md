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
- Checks that an unknown credential is rejected by a fail-closed in-memory credential directory.
- Removes Bob with an MLS Remove proposal + Commit and attempts to process a later-epoch message using Bob's removed state.

## Strict limitations

- This is a **single-browser-tab demonstration**, not two independent browser profiles or physical devices.
- The credential directory is volatile in-memory state shared by the demo clients. It is not a secure account/device identity service, does not prove account ownership, and is not suitable for deployment.
- Credential rotation intentionally fails closed and is not implemented.
- MLS private state is not persisted. Reloading loses all state.
- There is no network transport, server, Firestore, R2, Firebase Auth, push notification, group UI, media, or recovery mechanism.
- The demo does not constitute a security audit, production readiness test, or proof of forward secrecy/post-compromise security under Enclave's future persistence and device model.
- The test-only `unsafeTestingAuthenticationService` / `acceptAll` helpers are not imported or used.
- Do not copy this demo's in-memory trust directory into Enclave production.

## Why this is separate

Nothing in this directory is imported by the Enclave application. It has its own package manifest and Vite entry point. It does not modify existing chat code, EnclaveAI, Agent Engine, Voice, Calendar, reminders, Firebase rules/configuration, Cloudflare Workers, or R2.

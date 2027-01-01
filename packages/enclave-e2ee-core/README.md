# Enclave E2EE Core

Private, standalone client-side package. It is not imported by the Enclave application yet.

## Current implementation

- IndexedDB-backed storage for non-extractable Web Crypto `CryptoKey` objects.
- First-device bootstrap: generates a separate Ed25519 account signing key and device signing key.
- Account root signs a versioned device certificate binding account ID, account public key, device ID, and device public key.
- Certificate verification.
- Automatic first-entry bootstrap via `ensureAccountIdentityOnThisDevice`: creates an identity when none exists on this browser profile and reuses the same identity on subsequent entries.\n- Fails closed if an existing identity is incomplete or invalid; it never silently replaces it.\n- Existing historical conversations are out of scope and are not migrated or encrypted retroactively.

## Deliberate boundaries

- This package does not connect to Firebase, Firestore, Cloudflare, R2, or Enclave UI.
- It does not yet implement trusted-device pairing, account-key continuity/recovery, MLS, or chat encryption. New-device continuity remains a required next implementation step.
- It does not upload private keys. Private keys are stored as non-extractable CryptoKey objects in IndexedDB.
- IndexedDB is not a hardware secure enclave; XSS and same-origin compromise remain relevant threats.
- This is the first implementation increment, not a production-ready identity system. Browser persistence and Ed25519 support must be tested on real desktop and iOS Safari devices.

## Development

```sh
npm install
npm test
npm run typecheck
npm run build
```

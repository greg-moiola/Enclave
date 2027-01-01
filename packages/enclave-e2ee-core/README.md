# Enclave E2EE Core

Private, standalone client-side package. It is not imported by the Enclave application yet.

## Current implementation

- IndexedDB-backed storage for non-extractable Web Crypto `CryptoKey` objects.
- First-device bootstrap: generates a separate Ed25519 account signing key and device signing key.
- Account root signs a versioned device certificate binding account ID, account public key, device ID, and device public key.
- Certificate verification.
- Refuses to create a replacement account identity when one already exists.

## Deliberate boundaries

- This package does not connect to Firebase, Firestore, Cloudflare, R2, or Enclave UI.
- It does not yet implement trusted-device pairing, account-key continuity/recovery, MLS, or chat encryption.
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

# Enclave E2EE Core

Private, standalone client-side package. It is not imported by the Enclave application yet.

## Current implementation

- IndexedDB-backed storage for non-extractable Web Crypto `CryptoKey` objects.
- First-device bootstrap: generates a separate Ed25519 account signing key and device signing key.
- Account root signs a versioned device certificate binding account ID, account public key, device ID, and device public key.
- Certificate verification.
- An `AccountIdentityDirectory` contract for an authenticated backend adapter, with atomic `registerIfAbsent` semantics and an immutable public-key anchor.
- `ensureAccountIdentityOnThisDevice` creates the first account identity only when the directory has no anchor, then reuses verified local key material on later entries.
- If an account anchor already exists but the current browser has no local identity, bootstrap stops with `DEVICE_ENROLLMENT_REQUIRED`; it does not mint a competing account root.
- Directory failures fail closed. An unconfirmed first-device identity is not retained as an active identity.
- Existing historical conversations are out of scope and are not migrated or encrypted retroactively.

## Directory adapter requirements

The interface in `src/identity/account-identity-directory.ts` is a contract, not a Firebase implementation. Any future adapter must:

1. Bind reads and writes to the authenticated Enclave account ID.
2. Implement atomic create-if-absent semantics (for example, a Firestore transaction or create-only write).
3. Make the account public-key anchor immutable after the first successful registration.
4. Store public identity/certificate data only; never receive or generate private keys.
5. Reject attempts to replace an existing anchor during login or device enrollment.

Until a real adapter is implemented and security-reviewed, this Core cannot be connected to signup/login.

## Deliberate boundaries

- This package does not connect to Firebase, Firestore, Cloudflare, R2, or Enclave UI.
- Trusted-device pairing, delegated device certificates, revocation, MLS, and chat encryption are not implemented yet.
- Private keys are stored as non-extractable CryptoKey objects in IndexedDB. IndexedDB is not a hardware secure enclave; XSS and same-origin compromise remain relevant threats.
- This is an incremental engineering foundation, not a production-ready identity system. Browser persistence and Ed25519 support must be tested on real desktop and iOS Safari devices.
- The Core remains isolated from EnclaveAI, Agent Engine, Voice, Calendar, reminders, and production messaging.

## Development

```sh
npm install
npm test
npm run typecheck
npm run build
```

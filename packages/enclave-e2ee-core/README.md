# Enclave E2EE Core

Private, standalone client-side package. It is not imported by the Enclave application yet.

## Current implementation

- IndexedDB-backed storage for non-extractable Web Crypto `CryptoKey` objects.
- First-device bootstrap: separate Ed25519 account signing key and device signing key, with a root-signed device certificate.
- An immutable account identity anchor contract with atomic create-if-absent semantics.
- Automatic bootstrap reuses a verified primary or enrolled secondary device identity. A browser without an enrolled device is not allowed to create a competing account root.
- Trusted-device pairing requests contain a short-lived nonce, request ID, device public key, and Ed25519 proof of possession.
- An already trusted device authorizes the new device by signing a delegated certificate with its own device key; the account root private key is not exported to secondary devices.
- Delegated certificates carry a verifiable issuer-certificate chain, allowing an enrolled device to authorize another device.
- Pairing requests are one-time per approving device using an atomic IndexedDB claim.
- The request has strict JSON serialization/parsing for QR transport, payload size limits, and bounded certificate-chain verification.
- The new device verifies the certificate and proves that its locally stored pending private key matches the authorized public key before installing the enrolled identity.
- A device can sign a revocation for a direct child it enrolled. Verifiers can reject that device and all descendants by supplying the verified revocation records.
- A backend-neutral `DeviceSecurityDirectory` contract defines atomic publication and listing of public device certificates and signed revocations. Device IDs and revocation targets are immutable; identical retries are idempotent and conflicting replacements must be rejected.\n- An isolated `FirestoreE2EEDirectory` adapter uses a fresh Firebase Auth ID token for each REST request, Firestore create-if-absent commits, immutable conflict detection, and paginated account-scoped reads. It implements both the account identity anchor and device security directory contracts.
- Tests cover request proof, account mismatch, expiry, replay, certificate tampering, delegated certificate chains, QR payload parsing, revocation authority, descendant invalidation, and registry idempotency/conflict behavior.
- Existing historical conversations are out of scope and are not migrated or encrypted retroactively.

## Current API

- `createDevicePairingRequest(accountId, store)`: create a JSON-serializable pairing request on the new device.
- `approveDevicePairing(request, trustedDevice, store)`: approve on an enrolled device and return a signed delegated certificate.
- `completeDevicePairing(request, certificate, store)`: install the new device identity locally.
- `verifyDeviceCertificateChain(certificate)`: verify the root or delegated certificate chain.
- `ensureAccountIdentityOnThisDevice(accountId, store, directory)`: reuse an existing enrolled identity or create the first identity only when the account directory has no anchor.

## Directory adapter requirements

- `FirestoreE2EEDirectory` is a standalone Firestore REST adapter. It is not instantiated by the Enclave app and is not connected to the live Firebase project.\n- It stores only public identity anchors, certificate chains, and signed revocation statements as JSON payloads. Private keys and message/media plaintext are never sent.\n- It requires an injected Firebase Auth ID-token provider; Firestore Security Rules must independently bind `enclaveE2EEAccounts/{uid}` to `request.auth.uid`.
- Device records are public certificate chains; revocation records are public signed statements. No private keys, message plaintext, or media plaintext may be sent to the registry.
- Every write must be scoped to the authenticated Enclave account on the server. A caller-supplied account ID is only a scope selector, never authentication.
- Device certificate publication must be atomic create-if-absent on `deviceId`; a different certificate under an existing ID is a conflict, never an update.
- Revocation publication must be atomic create-if-absent on target device plus target certificate hash. Exact retries are idempotent; a different record for the same target certificate is a conflict.
- Reads must be account-scoped, complete, and sufficiently fresh. Callers must cryptographically verify every certificate and revocation record before trusting it and fail closed if the directory is unavailable, incomplete, or stale.
- The server is a storage/coordination layer, not the trust authority. Signatures and certificate chains remain the source of cryptographic authorization.

The in-memory directory used by contract tests is only a test double. Firestore adapter tests use mocked HTTP responses; they do not contact Firebase. A non-deployed rules draft is in `docs/E2EE-FIRESTORE-RULES-DRAFT.md`. Firestore Rules cannot verify Ed25519 signatures; every device must validate certificate chains and revocations locally. The rules draft is not production-ready and has not been applied to Firebase.

## Security boundaries still open

- The Firestore transport adapter and mocked tests exist, but no live Firestore connection, deployed Security Rules, or cross-device end-to-end synchronization test has been performed. The caller must fetch and verify current revocation records before certificate-chain verification.
- Revocation authority is hierarchical: a device can revoke only its direct children; revoking a parent invalidates its delegated descendants. Root-device loss/recovery still needs a separately reviewed account-continuity design.
- The local replay ledger prevents repeat approval on the same trusted device; a server-backed registry must coordinate device status and revocation across devices.
- The Core is not connected to Firebase, Firestore, Cloudflare, R2, signup/login, or Enclave UI.
- MLS messaging, ciphertext transport, media encryption, and notification changes are not implemented here.
- IndexedDB is not a hardware secure enclave; XSS and same-origin compromise remain relevant threats.
- No production security claim is made. Independent security review and desktop/iOS browser testing are still required.

## Development

```sh
npm install
npm test
npm run typecheck
npm run build
```

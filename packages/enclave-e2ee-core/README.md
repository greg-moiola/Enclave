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
- Tests cover request proof, account mismatch, expiry, replay, certificate tampering, delegated certificate chains, QR payload parsing, revocation authority, and descendant invalidation.
- Existing historical conversations are out of scope and are not migrated or encrypted retroactively.

## Current API

- `createDevicePairingRequest(accountId, store)`: create a JSON-serializable pairing request on the new device.
- `approveDevicePairing(request, trustedDevice, store)`: approve on an enrolled device and return a signed delegated certificate.
- `completeDevicePairing(request, certificate, store)`: install the new device identity locally.
- `verifyDeviceCertificateChain(certificate)`: verify the root or delegated certificate chain.
- `ensureAccountIdentityOnThisDevice(accountId, store, directory)`: reuse an existing enrolled identity or create the first identity only when the account directory has no anchor.

The request object is suitable for encoding into a QR payload, but QR rendering/scanning UI and the production account-directory adapter are not implemented yet.

## Directory adapter requirements

The interface in `src/identity/account-identity-directory.ts` is a contract, not a Firebase implementation. Any future adapter must bind reads/writes to the authenticated Enclave account, enforce atomic create-if-absent, keep the account public-key anchor immutable, and store public data only.

## Security boundaries still open

- Revocation signing and local verification are implemented, but no production revocation directory/registry or cross-device propagation exists yet. The caller must supply verified revocation records to certificate-chain verification.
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

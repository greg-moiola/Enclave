# ADR 0002 — Account identity and trusted-device enrollment

- Status: proposed design; recovery policy remains an explicit open decision
- Date: 2027-01-01
- Branch: `enclave-e2ee`

## 1. Problem

An Enclave account login (including Firebase Auth) is not a cryptographic identity. If the server or an attacker can register an arbitrary signing public key under an account UID, they could impersonate that account in MLS groups.

The Core therefore needs an account-to-device trust model that is independently verifiable by every MLS group member.

## 2. Proposed identity hierarchy

Use two distinct identity layers:

### Account Identity Authority (AIA)
- One long-lived Ed25519 signing key pair per Enclave account.
- The public key is the account's cryptographic identity anchor.
- Its fingerprint is stable and can be compared out of band.
- The private key is never uploaded to Firebase, Firestore, Cloudflare, R2, analytics, or logs.
- The private key must be protected at rest and only unlocked in an authorized client context.
- Firebase UID is included as an account locator in the signed identity record, but is not itself proof of identity.

### Device Identity
- Every browser installation/device generates its own unique MLS signing key pair and its own MLS encryption/key-package material.
- A device certificate binds: account identity fingerprint, account locator, device ID, device signing public key, certificate version, validity interval, and optional device label.
- The AIA signs the device certificate.
- The MLS BasicCredential identity contains a canonical, versioned encoding of the account/device identity and certificate reference. The exact byte encoding must be specified before implementation.
- Device private keys are never shared with another device.

This separation means each device has distinct MLS keys while all devices can prove membership in the same Enclave account identity.

## 3. Trusted-device enrollment

Proposed ceremony:

1. A new device generates its device signing key and MLS KeyPackage locally.
2. It creates a short-lived pairing request containing a random session identifier, a fresh ephemeral key-agreement public key, the new device public key, and a challenge.
3. An already trusted device scans or enters the pairing request and displays the account/device details for user approval.
4. The two devices establish an authenticated, encrypted, short-lived pairing channel using ephemeral key agreement and transcript-bound authentication. The exact construction must use vetted primitives and be reviewed; do not invent a protocol.
5. The trusted device authorizes the new device by signing its device certificate with the Account Identity Authority.
6. The new device verifies the certificate and proof of possession of its own private key.
7. The existing device and other active devices add the new device to each relevant MLS group through normal MLS proposals and commits. No server-side membership edit can substitute for this.
8. The new device starts receiving messages from the epochs in which it was admitted. It does not automatically receive historical plaintext or old epoch secrets.

Pairing requests expire quickly, are single-use, and are bound to the exact device key and transcript. A copied or replayed QR/pairing request must not be sufficient to enroll a device.

## 4. Credential validation rules

Every client must fail closed unless all checks succeed:

- The device certificate signature verifies under the expected Account Identity Authority public key.
- The certificate account locator and account identity fingerprint match the conversation's established account identity.
- The device ID and signing public key match the MLS credential being admitted.
- The device proves possession of the corresponding private key through the MLS protocol.
- The certificate is within its validity interval and is not revoked.
- The certificate version and encoding are supported.
- For a credential update or MLS UpdatePath, account identity continuity is preserved. A member must not be able to change its account identity merely by replacing a leaf credential.
- The application authentication service must validate the full binding; never use unsafe testing or accept-all authentication.

MLS group membership remains authoritative for who can read a group's current and future epochs. A valid account/device certificate alone does not grant access to a conversation.

## 5. Device revocation

Revocation has two distinct layers:

1. Account/device authority: create an authenticated revocation record for the device certificate.
2. MLS group membership: commit removal of that device from every affected group, advancing each group's epoch.

The revocation record prevents future enrollment or re-admission using the revoked certificate. MLS removal commits prevent the removed device from decrypting messages in later epochs.

A server-side device status flag is only a distribution hint; clients must verify the signed revocation record. A server must not be able to silently revoke, replace, or add cryptographic identities.

The Core must track incomplete revocation across groups. It must not report global revocation as complete until every known group has either processed the removal commit or is explicitly marked as pending/unreachable.

## 6. Account identity key storage and transfer

The Account Identity Authority private key is high-value account-wide authority. Its lifecycle needs a separate reviewed design covering:
- generation and secure local storage;
- import/use as a non-extractable signing key where possible;
- how trusted-device pairing authorizes another device without exposing the key to the server;
- how to handle device loss, account compromise, key rotation, and revocation;
- whether an offline recovery credential exists and how it is protected.

Do not store the account authority private key in plaintext IndexedDB. IndexedDB persistence of a non-extractable CryptoKey is useful but does not by itself protect against same-origin malicious script execution, browser profile compromise, or a compromised endpoint.

The pairing design must not assume a non-extractable key can be exported. If the chosen design requires transferring or backing up the authority key, it must explicitly specify a secure wrapping/envelope mechanism and minimize plaintext key exposure in memory.

## 7. Recovery policy — unresolved product/security decision

No silent Firebase/cloud recovery of private keys or MLS state is allowed.

If all trusted devices are lost, Enclave must not silently recreate the old cryptographic identity from email/password alone. That would let the account provider impersonate the user.

Two possible policies require a deliberate decision before implementation:

- **No recovery:** losing every trusted device means old E2EE history is permanently inaccessible; the user starts a new cryptographic identity.
- **Offline recovery kit:** the user creates and safely stores a high-entropy recovery secret or key material offline. Recovery can restore account identity authority under a carefully reviewed, rate-limited local ceremony. The recovery secret is never stored by Enclave's servers.

A recovery kit introduces its own theft, loss, phishing, entropy, usability, and secure-storage risks. Do not implement either policy implicitly. Until decided, recovery is a blocking open item for account identity implementation.

## 8. Required tests

- Login with the correct Firebase account but no trusted device credential must not join an existing MLS group.
- Unknown device certificate, forged certificate, wrong account binding, wrong public key, expired certificate, and revoked certificate are rejected.
- Pairing request replay, expiry, tampering, and transcript substitution are rejected.
- A device certificate cannot be swapped to another account or device ID.
- MLS Update and UpdatePath cannot silently change account identity.
- A newly enrolled device can join only through a valid MLS Welcome/commit flow.
- A removed device cannot decrypt later epochs.
- Revocation while one or more groups are offline remains visibly incomplete until those groups process removal.
- Account identity key rotation has a defined authenticated transition and cannot be triggered by Firebase account login alone.

## 9. Current decision boundary

This ADR is a design proposal, not implementation approval. The identity authority storage/transfer construction and recovery policy must be resolved before implementing the credential authority. No production service or Enclave application code is changed by this document.

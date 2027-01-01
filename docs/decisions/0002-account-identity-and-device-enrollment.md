# ADR 0002 — Automatic account identity and device provisioning

- Status: proposed design; cryptographic continuity and recovery mechanism require technical qualification
- Date: 2027-01-01
- Branch: `enclave-e2ee`

## 1. Product requirement

E2EE identity is an automatic part of an Enclave account. Users must not be asked to create, choose, copy, export, type, or manually manage cryptographic keys or recovery codes.

On registration, Enclave silently provisions the account's cryptographic identity and the first device's keys. The identity is bound to the Enclave account and is not exposed as a user-facing setup task.

This is an implementation requirement, not a claim that the account password alone can safely recreate private keys on every device.

## 2. Identity model

Keep account identity and device keys logically distinct:

### Account cryptographic identity
- Automatically created as part of account provisioning.
- Bound to the Enclave account's stable internal account identifier.
- Has a public identity record that other members can authenticate and associate with that account.
- Private authority material is generated and protected client-side; it must never be stored server-readable or written to logs.
- The user does not see or manage the key or its fingerprint during normal use.

### Device cryptographic identity
- Every browser installation/device automatically generates its own unique signing key pair and MLS KeyPackage material.
- Device credentials bind the account identity, account locator, device ID, device signing public key, credential version, and validity.
- A valid account authority signs or otherwise cryptographically authorizes the device credential.
- Each device has separate MLS state and private keys. Private device keys are not copied between devices.
- The user does not manually create or handle device keys.

### Account binding
- Firebase Auth UID is the account locator used to bind the identity record to the Enclave account; the UID by itself is not a cryptographic signing key.
- Public account/device identity records may be published for discovery, but clients must verify cryptographic authorization before accepting a device into MLS.
- A server must not be able to replace the account public key or register an arbitrary device key without a verifiable authorization rooted in the account's established cryptographic identity.

## 3. Automatic provisioning flow

### First registration / first device
1. The user completes ordinary Enclave registration and email verification.
2. Enclave's client automatically generates the account cryptographic identity and first device identity using vetted cryptographic APIs/library support.
3. Private key material is protected locally. Public identity and device credential records are associated with the account.
4. The first device is marked as the initial trusted device only after the client has completed the required proof-of-possession and account-binding checks.
5. The user sees the normal Enclave experience; no key setup screen or recovery-code prompt is introduced.

### Subsequent login / additional device
1. The user signs in normally.
2. The client detects whether this installation already has valid local cryptographic state.
3. If it does, it unlocks and validates that state according to the platform's secure-storage capabilities.
4. If it is a new installation, Enclave automatically starts device provisioning. It must not silently overwrite the account's established cryptographic identity or claim access to old conversation epochs merely because Firebase login succeeded.
5. The system must use a secure account-identity continuity mechanism to authorize the new device. The exact mechanism must be selected after evaluating platform passkeys/WebAuthn capabilities, trusted-device authorization, and encrypted key continuity.
6. Once authorized, the new device receives its own MLS credential and joins each conversation through normal MLS Welcome/commit operations. It receives messages from the epochs in which it was admitted; old history is not automatically decrypted unless a separately reviewed history-transfer mechanism exists.

The target UX is automatic and unobtrusive. A trusted-device approval or platform authentication step may be required as a security control, but users must never be asked to handle raw keys.

## 4. Credential validation rules

Every client must fail closed unless all checks succeed:

- The device credential is cryptographically authorized by the established account identity.
- Account locator and account identity match the conversation's established account identity.
- Device ID and signing public key match the MLS credential being admitted.
- The device proves possession of the corresponding private key through the MLS protocol.
- Credential validity, version, and revocation status are acceptable.
- For credential updates and MLS UpdatePath, account identity continuity is preserved.
- No login-only or server-only assertion may silently replace the established account identity.
- Never use `unsafeTestingAuthenticationService`, `acceptAll`, or equivalent permissive validation.

MLS group membership remains authoritative for who can read a group's current and future epochs. A valid account/device credential alone does not grant access to a conversation.

## 5. Device revocation

Revocation has two distinct layers:

1. Account/device authority: create an authenticated revocation record for the device credential.
2. MLS group membership: commit removal of that device from every affected group, advancing each group's epoch.

The revocation record prevents future enrollment or re-admission using the revoked credential. MLS removal commits prevent the removed device from decrypting messages in later epochs.

A server-side device status flag is only a distribution hint; clients must verify the signed revocation record. A server must not be able to silently revoke, replace, or add cryptographic identities.

The Core must track incomplete revocation across groups. It must not report global revocation as complete until every known group has either processed the removal commit or is explicitly marked as pending/unreachable.

## 6. Private-key continuity and recovery — internal system requirement

The product must not expose a manual recovery-kit workflow as the default. Key continuity must be designed as part of Enclave's automatic account/device lifecycle.

However, automatic UX does not remove the cryptographic recovery problem. If all trusted devices are lost, the system needs a secure way to re-establish account identity without allowing anyone who merely obtains the account password/session to impersonate the user.

Evaluate these approaches before implementation:
- platform-backed credentials/passkeys and their available secure key operations;
- trusted-device authorization and authenticated device-to-device transfer;
- encrypted account-key continuity material protected by a user-held authenticator/secret that the server cannot read;
- a recovery mechanism that is automatic or guided but never exposes raw private keys.

Do not assume Firebase email/password can safely derive or recover private keys. Do not store plaintext private keys or server-readable recovery secrets. Do not silently generate a new unrelated account identity and present it as continuity with the old one.

If no secure continuity path is available, the client must clearly treat the installation as a new cryptographic device and must not claim it can decrypt old epochs. The user-facing recovery behavior and history-access policy must be designed before implementation, but raw key handling must remain hidden from the user.

## 7. Required tests

- Normal account registration silently provisions the account identity and first device; no manual key or recovery-code step appears.
- Re-login on the same device reuses its valid local identity and MLS state.
- A new device is automatically detected and provisioned through the approved continuity flow.
- Login with the correct Firebase account but no valid cryptographic authorization cannot replace the established account identity or join existing groups.
- Unknown, forged, wrong-account, wrong-device, expired, and revoked credentials are rejected.
- Device credential replay and substitution are rejected.
- MLS Update and UpdatePath cannot silently change account identity.
- A newly authorized device joins only through valid MLS Welcome/commit flows.
- A removed device cannot decrypt later epochs.
- Device loss and account recovery do not permit server operators or a password-only attacker to impersonate the account.

## 8. Decision boundary

This ADR establishes the product requirement of automatic, invisible account-linked identity provisioning. It does not yet select the exact private-key continuity/recovery mechanism or authorize production implementation. That mechanism must be qualified against the supported browsers and mobile platforms before building the identity subsystem.

No production service or Enclave application code is changed by this document.

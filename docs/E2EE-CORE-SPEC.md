# Enclave E2EE Core — target architecture

Status: architecture baseline for implementation planning. This document does not approve a cryptographic library for production and does not authorize integration into the Enclave application.

Target branch: `enclave-e2ee`
Application branch: `enclaveai-chat-history` (published application branch; must be reconciled before any application integration)
Scope: end-to-end encrypted messaging core for private conversations and groups.

## 1. Product and security invariants

1. E2EE is mandatory for every new private conversation and group. There is no plaintext fallback and no user-facing disable switch.
2. Plaintext and private cryptographic key material exist only in an authorized client context. Servers relay/store opaque protocol messages and ciphertext.
3. Firebase Auth identifies an Enclave account for application access; it is not, by itself, a cryptographic device identity.
4. Every enrolled device has its own cryptographic identity and MLS state. Adding a device is an authenticated membership change, not a silent copy of account access.
5. MLS (RFC 9420) is the group protocol for both 1:1 conversations (two-member MLS groups) and multi-member groups. Do not invent a separate custom protocol for direct messages.
6. No custom cryptographic primitives, custom key derivation, or custom message encryption.
7. No server-side plaintext previews, quoted reply text, AI access, notification text, or media plaintext.
8. EnclaveAI, Agent Engine, Voice, Calendar, reminders, current production messaging, Firebase rules/configuration, Cloudflare Workers, and R2 are outside this implementation until separately reviewed and explicitly authorized.
9. No production merge, deploy, migration, or rule change without explicit approval.
10. No production security claim before independent security review and cross-platform testing.

## 2. High-level architecture

The E2EE Core is a standalone client-side module with a narrow adapter boundary. The Enclave UI must not implement MLS or manipulate private keys directly.

```
Enclave UI / application layer
          |
          | typed Core API (plaintext only at authorized client boundary)
          v
+-------------------------------------------+
|              Enclave E2EE Core            |
|                                           |
|  Conversation API       Device Identity   |
|  Message API            Credential Auth   |
|  Group Membership       MLS State Engine  |
|  Media Crypto           Local Persistence |
|  Sync / Recovery        Security Events   |
+-------------------------------------------+
          |                         |
          | opaque envelopes        | local encrypted/private state
          v                         v
   Transport Adapter          Local Secure Store
   (Firestore later)          (IndexedDB adapter)
          |
          v
   Storage / notification infrastructure
   (ciphertext and minimal metadata only)
```

The Core has no direct dependency on Firebase, Firestore, Cloudflare, R2, browser UI, or a specific transport. Those are adapters supplied by the host application.

## 3. Module boundaries

### 3.1 Device Identity and Credential Authority

Responsibilities:
- Create a cryptographic identity for each device.
- Bind an Enclave account identifier and device identifier to a cryptographic credential using a defined, authenticated enrollment ceremony.
- Verify credential signatures and account/device binding before admitting a credential into an MLS group.
- Support device enrollment, verification, revocation, and key-change visibility.
- Fail closed on unknown, mismatched, expired, revoked, or malformed credentials.

Requirements:
- Firebase UID is an account locator, not proof of possession of an MLS signing key.
- Account identity and first-device keys are provisioned automatically during normal registration; users never manually create or handle keys. Additional-device provisioning must preserve the established account identity through a secure continuity mechanism. A fresh login alone must not silently replace that identity or grant historical decryption access.
- Device credentials must have a documented version, validity/revocation state, and binding format.
- Key rotation must be an explicit, authenticated transition. A previous credential is not accepted merely because it was once seen.
- Never use `unsafeTestingAuthenticationService`, `unsafeAcceptAllAuthenticationService`, `acceptAll`, or equivalent permissive validation in any shared or deployed build.

### 3.2 MLS Engine

Responsibilities:
- Create and join MLS groups.
- Create/process proposals, commits, welcomes, and application messages.
- Enforce epoch and membership state transitions.
- Reject invalid signatures, malformed messages, wrong-group messages, stale/invalid state transitions, and messages that fail MLS authentication.
- Expose typed operations; do not expose raw private key material to the UI.

Initial profile under evaluation:
- MLS 1.0 cipher suite: `MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519`.
- Primary candidate for further qualification: `ts-mls@2.1.0` (MIT); the isolated prototype currently uses `2.0.1`. Version 2.1.0 is a research candidate, not an automatic upgrade or production approval.
- Alternative investigated: `@vanishing.page/webcrypto-mls`; not selected because the repository's top-level LICENSE is Big Time Public License 2.0.2 while a separate LICENSE_MIT file is also present. The actual package/license grant needs explicit clarification before commercial/product use.
- The primary candidate's maintainers explicitly state that it has not undergone a formal/professional security audit and is volunteer-maintained. This is a material production risk and requires independent review or a different qualified implementation.
- No library is approved for production at this stage. Browser compatibility, exact release provenance, API behavior, dependency tree, test vectors/interoperability, authentication hooks, and security review remain release gates.

The Core must isolate the protocol implementation behind an internal adapter so the application-facing API does not depend on library-specific types.

### 3.3 Local State and Secure Persistence

Responsibilities:
- Persist the MLS group state, key packages, pending proposals/commits, replay/delivery cursors, and required metadata locally.
- Store private key material using the strongest supported browser storage/cryptographic mechanisms.
- Version and migrate local state safely.
- Detect corrupt, rolled-back, missing, or incompatible state and fail closed rather than silently recreating access.

Design constraints:
- IndexedDB is a persistence mechanism, not a hardware-backed secure enclave. Same-origin script execution and XSS remain critical threats.
- Use non-extractable WebCrypto keys where the selected MLS implementation and browser support permit; document any extractable-key requirement.
- Never send private MLS state or private keys to Firestore, R2, Workers, analytics, crash reports, or logs.
- Logout, browser storage loss, profile reset, and device replacement require explicit, documented behavior.
- Key continuity/recovery is an internal system requirement, not a manual key-management task for users. Evaluate platform-backed credentials, trusted-device authorization, and encrypted continuity mechanisms; never assume email/password alone can safely recreate private keys or expose raw keys to users.

### 3.4 Transport Adapter

Responsibilities:
- Send and receive opaque MLS protocol messages and minimal routing metadata.
- Provide durable delivery, ordering hints, retry, duplicate delivery, and offline catch-up without interpreting plaintext.
- Authenticate the transport caller at the application layer, while leaving cryptographic membership authorization to MLS and credential validation.

The Core accepts a transport interface, not a Firestore SDK. A future Firestore adapter must be separately reviewed for rules, data model, quotas, metadata leakage, and ordering semantics.

### 3.5 Synchronization and Epoch Coordinator

Responsibilities:
- Serialize state transitions per group.
- Coordinate proposal/commit processing and application-message sends.
- Prevent application messages from being sent against stale or uncommitted epochs.
- Handle duplicate, delayed, missing, and out-of-order delivery deterministically.
- Recover from offline periods using authenticated MLS state transitions and bounded queues.

A transport acknowledgement is not proof that a message was accepted by the MLS group. Core state changes must be committed atomically to local persistence before acknowledging successful local processing.

### 3.6 Media Encryption

Responsibilities:
- Encrypt media on the sending device before upload.
- Authenticate media metadata and ciphertext.
- Decrypt only after successful authorization and integrity verification on a recipient device.
- Support bounded streaming/chunked encryption for large files without exposing plaintext to the server.

Media format, per-object key derivation, nonce management, chunk authentication, resumable upload, and key distribution must be specified and reviewed before implementation. Do not invent a home-grown media cipher; use a vetted construction/library and unique nonces.

### 3.7 Security Events and Observability

Allowed events include state-machine outcomes and non-sensitive error categories (e.g. invalid commit, unknown credential, local state unavailable). Logs must not contain plaintext, private keys, raw credentials, decrypted media, or full message contents. Avoid stable identifiers where they are not necessary.

## 4. Application-facing API contract (target)

The following names describe the intended surface, not implemented functions yet:

- `initialize(options)` — open local state and verify runtime compatibility.
- `createConversation(participants)` — create a two-member MLS group or multi-member group.
- `acceptInvitation(welcomeEnvelope)` — join after credential and Welcome validation.
- `sendMessage(conversationId, plaintext)` — encrypt and persist an MLS application message.
- `receiveEnvelope(envelope)` — validate, process, and persist an incoming MLS message.
- `addMember(conversationId, deviceCredential)` — propose and commit membership addition.
- `removeMember(conversationId, deviceId)` — commit removal and advance the epoch.
- `enrollDevice(accountAuthorization)` — execute a verified device enrollment ceremony.
- `revokeDevice(deviceId)` — revoke device membership and rotate affected groups.
- `encryptAttachment(conversationId, file)` / `decryptAttachment(conversationId, encryptedObject)`.
- `getConversationStatus(conversationId)` — return non-secret status and synchronization state.
- `lock()` / `close()` — release in-memory secrets and close local handles where possible.

API rules:
- Return typed success/error results; never silently fall back to plaintext.
- Make state-changing operations idempotent where possible and expose stable operation IDs for retry.
- Do not expose raw MLS secrets, ratchet state, or library-specific objects to UI code.
- Treat UI display text and metadata as untrusted input.
- Keep all plaintext parameters and return values within the authorized client boundary.

## 5. Data model principles

Server-visible records may contain only what delivery and product behavior require:
- opaque MLS protocol envelopes/ciphertext;
- conversation routing identifier;
- sender device routing identifier (pseudonymous where feasible);
- protocol/content type and schema version;
- sequence/delivery identifiers and timestamps;
- encrypted attachment object identifiers and ciphertext metadata;
- minimal membership/key-package distribution data that is public by protocol design.

Never store server-readable:
- message text;
- reply quote text;
- plaintext last-message previews;
- attachment plaintext or unencrypted thumbnails;
- private MLS state or private keys;
- plaintext notification bodies.

Metadata leakage must be documented: participants, timing, message sizes, traffic patterns, and some group-routing information may remain visible. E2EE does not automatically hide metadata.

## 6. Failure, recovery, and lifecycle rules

- Unknown or unauthenticated device: reject; no accept-all fallback.
- Invalid signature, malformed envelope, wrong group, invalid epoch transition: reject and record a non-sensitive security event.
- Missing local group state: do not reconstruct from server-held secrets; require a defined rejoin/recovery process.
- Lost device: revoke its MLS membership and rotate keys for every affected group.
- New device: automatically provision its own device keys through a verified account-identity continuity flow; it does not automatically decrypt historical epochs merely because the user logged in.
- Duplicate envelope: detect and handle idempotently without double-applying state transitions.
- Delayed/out-of-order commit: queue or reject according to a deterministic MLS-aware policy; never guess a state transition.
- Concurrent commits: serialize per group and define conflict resolution based on MLS semantics, not last-write-wins database behavior.
- App crash during processing: persist protocol state and delivery cursor atomically or replay safely.
- Notification: generic wake-up only; no message plaintext.
- AI: no automatic plaintext handoff to EnclaveAI. Any future AI access must be explicit, client-side, scoped, and separately designed.

## 7. Threat model and non-goals

Threats to address:
- malicious or compromised transport/storage provider;
- unauthorized account/device attempting group admission;
- forged, altered, replayed, duplicated, delayed, or out-of-order envelopes;
- removed members attempting to read later epochs;
- lost/stolen device and revoked credentials;
- local state corruption or rollback;
- malicious same-origin script/XSS and compromised dependencies;
- metadata exposure and traffic analysis.

Non-goals for the first implementation:
- hiding all metadata or traffic patterns;
- guaranteeing confidentiality on a compromised/unlocked endpoint;
- silent cloud key backup;
- server-side search over plaintext;
- server-side AI processing of encrypted messages;
- retroactively making historical plaintext confidential.

Security boundary: E2EE protects content in transit and at rest from infrastructure operators and unauthorized group members, but cannot protect plaintext displayed on a compromised endpoint or prevent an authorized recipient from copying it.

## 8. Implementation gates

### Gate A — Architecture and library qualification
- Review exact pinned library source, license, release provenance, dependencies, maintenance, supported browsers, and test vectors.
- Define the automatically provisioned account identity, device credential format, secure continuity flow, and device revocation.
- Define local state schema, crash consistency, and rollback handling.
- Define transport envelope schema and per-group synchronization state machine.
- Define media encryption format and metadata policy.
- Obtain independent cryptographic/security review plan.

### Gate B — Core implementation in isolation
- Build the Core as a standalone TypeScript module/package with no Enclave application imports.
- Keep transport and persistence behind interfaces with deterministic test adapters.
- Implement two independent browser contexts before connecting any production service.
- Add adversarial tests for tampering, replay, wrong group, invalid epoch, credential spoofing, removal, duplicate delivery, and concurrent commits.
- Add persistence/reload, crash recovery, offline catch-up, and device revocation tests.

### Gate C — Platform validation
- Desktop Chromium, iOS Safari/PWA, and Android Chrome.
- Verify browser crypto capabilities, IndexedDB durability, quota behavior, background/suspended-tab behavior, and upgrade compatibility.
- Run interoperability/test vectors and independent review.

### Gate D — Enclave integration design
- Reconcile `enclave-e2ee` with the latest `enclaveai-chat-history` branch in a controlled way before touching application files.
- Design an adapter for the existing chat UI without changing EnclaveAI, Voice, Calendar, reminders, or unrelated features.
- Review Firestore rules, Cloudflare/R2 adapters, notification behavior, metadata, and legacy-chat migration separately.
- Obtain explicit approval before any production integration, merge, or deployment.

## 9. Current implementation status

Already demonstrated in the isolated spike:
- MLS group creation, Welcome-based join, encrypted application-message round trip;
- plaintext byte-sequence absence from the demo transport payload;
- rejection of an unknown credential by a volatile prototype trust directory;
- removal commit and rejection of a later-epoch message by the removed client's updated state;
- successful Vite production build and zero npm audit findings at the time of the check.

Not yet implemented:
- independent browser/device clients and network relay;
- production-grade account/device credential authority;
- persistent local MLS state and recovery;
- robust synchronization, replay protection tests, concurrent commit handling;
- media encryption;
- cross-browser/mobile validation;
- independent security audit.

The existing prototype trust directory is demonstration-only. It is not a production identity system and its credential succession check is not a complete key-rotation protocol.

## 10. Repository and change boundary

All work in this phase stays under the isolated E2EE documentation/prototype paths on `enclave-e2ee`. Do not modify the published application branch, root application files, Firebase configuration/rules, Cloudflare Workers, R2, EnclaveAI, Agent Engine, Voice, Calendar, reminders, or production data.

Because `enclave-e2ee` diverged from `enclaveai-chat-history`, do not merge or rebase blindly. Before any application integration, compare current branch heads and port/reconcile the required application changes in a controlled, reviewed sequence.

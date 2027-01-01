# Enclave E2EE — architecture audit and implementation plan

Status: protocol selected; library evaluation in progress; isolated prototype is next. No application code or Firebase/Cloudflare configuration changed.

Target branch: `enclave-e2ee`
Base branch: `enclaveai-chat-history`

## Non-negotiable product requirements

- End-to-end encryption is mandatory for all new private conversations and groups.
- Plaintext must be created and consumed only on authorized user devices.
- Firestore, R2, notification services, and Enclave-operated infrastructure must not receive message plaintext or private encryption keys.
- No custom cryptographic algorithms.
- Existing production messaging remains untouched until the replacement has passed staged tests and a reviewed migration plan.
- EnclaveAI, Agent Engine, Voice, Calendar, and reminders are out of scope for the initial messaging E2EE implementation.

## Protocol decision

**Selected protocol: Messaging Layer Security (MLS), standardized in IETF RFC 9420.**

Use MLS for both one-to-one conversations (a group of two clients) and multi-member groups. This avoids inventing separate cryptographic systems for private and group messaging. MLS provides asynchronous group key establishment, forward secrecy, and post-compromise security across epochs; membership changes are handled through authenticated commits and key evolution.

The protocol is selected. This is not a claim that a particular JavaScript implementation is production-safe.

### Initial cryptographic profile

For the first browser prototype, begin with the widely supported MLS 1.0 suite:

`MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519`

Rationale: modern, well-established primitives and a practical WebCrypto path across current browsers. Keep the implementation crypto-agile so a future, independently reviewed post-quantum suite can be evaluated without redesigning Enclave's message storage format. Do not silently mix incompatible suites in one group.

Do not choose a novel or post-quantum suite solely because it sounds stronger: browser availability, interoperability, implementation maturity, and independent review matter as much as the algorithm names.

### Library evaluation — prototype candidate only

- **Primary prototype candidate: `ts-mls`**. Its current documentation describes an RFC 9420 TypeScript implementation for browsers, Node.js, and serverless runtimes, with a small dependency footprint and support for the standard X25519/Ed25519 suite. It also documents newer post-quantum options. It explicitly states that it has not received a formal security audit. It is therefore not approved for production.
- **Alternative to compare: `@vanishing.page/webcrypto-mls`**. It is browser/WebCrypto-oriented and documents non-extractable WebCrypto identity keys, IndexedDB persistence, and attachment encryption. It also requires Enclave to supply a real credential-authentication service; accepting all credentials is unsafe. Its project maturity and independent review must be assessed before adoption.
- Do not use Signal's current `libsignal` as a browser drop-in: its current TypeScript package is not a supported browser/PWA integration, and the old browser JavaScript repository is archived.

The next engineering task is a throwaway, isolated two-browser prototype comparing the candidates. Pin exact versions and lockfile integrity; inspect source, transitive dependencies, license, browser support, persistence, test vectors, maintenance, and security history. No library is installed into the Enclave application until this review is complete. No production security claim before independent review.

## Current code paths identified

- Text send: `js/script.js`, `sendMessage()` (around line 7809). Writes `text`, `replyTo.text`, sender, timestamp, edited and readBy to `chats/{chatId}/messages`.
- Chat metadata: `sendMessage()` and `sendEnclaveMediaMessage()` write plaintext `lastMessage` to `chats/{chatId}`. This must become a non-sensitive placeholder or an encrypted preview that only clients can decrypt.
- Media send: `uploadEnclaveMedia()` and `sendEnclaveMediaMessage()` (around lines 8079–8170). Current flow uploads original Blob to the Enclave Storage Worker / R2 before writing its object key to Firestore. Encryption must happen on-device before upload; the server must only see ciphertext.
- Media receive: `loadProtectedMediaIntoElement()` downloads the object and currently treats the response as renderable media. Client-side decryption must happen before creating the media object URL.
- Replies: `replyTo.text` duplicates plaintext and must be removed from server-visible message data. Store a target message ID and render the quoted text from the already-decrypted local message cache.
- Edit/delete: `editMessage()`, `deleteMessage()`, and `updateChatLastMessage()` assume plaintext message fields and need a client-side encrypted-message model.
- Message listener: `loadMessages()` reads Firestore snapshots and renders messages. It will need an asynchronous decrypt/verify stage before rendering, without allowing stale snapshots to overwrite a newly opened chat.
- Read receipts: `readBy` and timestamps can remain metadata if the product accepts that these reveal delivery/read activity. They do not need to expose message content.
- Notifications: the frontend calls the separate notification Worker with `chatId` and `messageId`. Notification delivery must remain generic and must not fetch or expose plaintext message text. Audit the Worker before making any change.
- EnclaveAI message access: `getEnclaveAIGroupMessages()` and `getEnclaveAIPrivateMessages()` currently read message text directly from Firestore. E2EE makes server-side/plain Firestore reads impossible. For this initial scope, do not change EnclaveAI; later define an explicit device-side, user-authorized handoff if users want AI to process decrypted chat content.
- Firestore rules: current `firestore.rules` allow participants to read message docs and constrain message writes/updates. Rules need a separate reviewed update for ciphertext envelopes, device/key-package publication, and membership changes. Rules alone cannot prove a client performed encryption.

## Required design decisions before implementation

1. **Device identity:** each device gets its own cryptographic identity; Firebase Auth UID alone is not a cryptographic identity.
2. **Credential authentication:** Enclave must bind MLS credentials and public keys to authenticated Enclave accounts and enrolled devices. Never use an accept-all authentication service. Key changes must be detectable and verifiable by users.
3. **Key storage:** keep private keys local, preferably non-extractable where supported; IndexedDB persistence and device recovery need a threat-model review. A lost browser database must not silently recreate old group membership from server-held secrets.
4. **Multi-device:** each enrolled device must be a cryptographic client/member; new-device enrollment and lost-device revocation must rotate keys. A Firebase account login alone must not grant decryption access.
5. **Group membership and ordering:** adding/removing a member must perform an MLS commit and advance the epoch. Firestore is transport/storage, not the cryptographic authority. Commit conflicts, offline catch-up, replay, duplicates, and out-of-order delivery need deterministic handling. Do not send application messages against an uncommitted/stale epoch.
6. **Backups:** no server-readable backup of private keys. Recovery needs an explicit user-controlled recovery secret or verified device-to-device transfer design.
7. **Legacy chats:** define a safe transition. Historical plaintext cannot be retroactively made confidential from infrastructure operators who may already have had access. Existing chats must not silently become unreadable.
8. **Metadata:** decide what remains visible (participant IDs, timestamps, message sizes, read receipts, group names, attachment type). E2EE does not automatically hide metadata or traffic patterns.
9. **AI boundary:** EnclaveAI must not silently receive decrypted chat content. Any future handoff must be explicit and occur from the authorized device.
10. **Security review:** test vectors, adversarial tests, dependency review, and independent cryptographic review before production claims.

## Staged implementation

### Phase 0 — completed discovery
Map the send, receive, edit, delete, reply, media, metadata, notification, Firestore-rules, group, and AI access paths. No runtime changes.

### Phase 1 — protocol and threat-model spike
Protocol selected: MLS. Compare the browser-compatible implementations above and build an isolated two-browser prototype with no production Firestore or R2 writes. Test credential binding, message round trips, tamper rejection, wrong-key rejection, persistence/reload, epoch commits, removal, and offline catch-up.

### Phase 2 — encrypted private-chat pilot
Implement device identity and encrypted text messages in a separate test path. Keep current production chat path intact. Verify tamper detection, wrong-key failure, replay handling, reload persistence, and multi-device behavior.

### Phase 3 — media and metadata
Encrypt media locally before R2 upload; decrypt only after authenticated download. Remove plaintext previews/reply quotes from server-visible records.

### Phase 4 — groups and membership
Add MLS group state, key rotations on add/remove, and recovery after offline periods.

### Phase 5 — migration and release
Only after review: migrate new conversations to mandatory E2EE, provide an explicit and safe treatment of existing conversations, update Firestore rules, notifications, UI indicators, and user documentation. No production rollout without explicit approval.

## Current status

MLS is the selected protocol. `ts-mls` is the first prototype candidate, not a production-approved dependency; `@vanishing.page/webcrypto-mls` remains the comparison candidate. No E2EE runtime code, dependency, Firebase rule, Worker, secret, or deployment has been changed. Production messaging and EnclaveAI remain untouched.


## Phase 1 — initial library evaluation (28 December 2026)

### `ts-mls` — first prototype candidate

Repository review of the current `main` branch and package metadata found:

- Current package version: `2.0.1`; declared license: MIT.
- The selected `MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519` suite is listed as supported without an additional optional cipher-suite package.
- The default crypto provider uses the browser Web Crypto API (`crypto.subtle`) for hashing and its default random source; signature operations are provided through the library's signature implementation.
- The package has browser-oriented test scripts and a documented browser use case.
- The library exposes an `AuthenticationService` interface. Its exported `unsafeTestingAuthenticationService` unconditionally returns success and is for tests only. It MUST NOT be used by Enclave, even temporarily in any shared or deployed environment.
- The library does not remove Enclave's responsibility for durable client state, device enrollment, credential-to-account binding, message delivery, offline synchronization, or key recovery.

**Assessment:** retain as the first isolated prototype candidate. MIT licensing and the documented browser crypto path make it the more practical starting point for Enclave's current static ES-module application. This is not a production approval or an independent security audit.

### `@vanishing.page/webcrypto-mls` — comparison candidate

Repository review found:

- It is a browser-focused fork of `ts-mls`, with documented WebCrypto usage, IndexedDB persistence helpers, and non-extractable WebCrypto signing-key examples.
- Its README's example imports an `acceptAll` credential validator. That is demonstration code only and must never be copied into Enclave.
- The repository package metadata declares version `0.1.0`, while its README badges/documentation show different version labels.
- Its package metadata refers to a custom `Big_Time` license rather than a clearly identified standard license. This is a release-blocking legal-review item until the exact license terms and redistribution rights are confirmed.

**Assessment:** do not install or adopt it unless its license, release/versioning, maintenance, and security posture are clarified.

### Enclave integration constraints discovered

- The application root currently has no `package.json`; the production frontend is loaded through browser ES modules and CDN imports. Introducing an npm dependency into the live application would therefore also introduce build/bundling decisions. The prototype must have its own isolated package manifest and build environment.
- No MLS package has been added to the Enclave application.
- No production Firebase collection, Firestore rule, Cloudflare Worker, R2 object, or secret is needed for the first prototype.
- The prototype must use two independent browser profiles/devices and a local-only or in-memory message transport. It must not connect to production chat collections.
- The prototype must use a real test credential validator that rejects unknown identities, altered public-key bindings, and invalid credential succession. The test-only accept-all validators are prohibited.
- Private MLS state must remain on the client. Persistence tests must explicitly verify what can and cannot be safely persisted in IndexedDB and what happens after reload, storage loss, logout, and device replacement.

### Phase 1 acceptance tests

The isolated prototype is not considered successful until all of these pass:

1. Two separate clients create identities and establish an MLS group using the selected cipher suite.
2. A sends a message; B decrypts the exact plaintext. The transport only sees encoded MLS ciphertext.
3. A modified ciphertext, a message from a non-member, and a message processed with the wrong group state are rejected.
4. A new browser session reloads persisted state and can continue the same group without exporting private keys to the server.
5. A membership addition is completed through a valid commit and welcome flow; the new member cannot decrypt messages from before joining.
6. A removal commit advances the epoch; the removed member cannot decrypt messages sent in the new epoch.
7. Duplicate, delayed, and out-of-order delivery is tested, including recovery after a client has been offline.
8. Credential validation rejects spoofed account/device bindings and never falls back to accept-all behavior.
9. The same test suite is run on desktop Chromium, iOS Safari/PWA, and Android Chrome before selecting a library for the next stage.

### Phase 1 implementation boundary

The next implementation artifact will be a self-contained prototype directory with its own dependency lockfile and test instructions. It will not be imported by `index.html` or `js/script.js`. It will not read or write Enclave's production Firestore or R2 resources.

The existing Enclave messaging path, EnclaveAI, Agent Engine, Voice, Calendar, reminders, Firebase configuration, Cloudflare Workers, and production deployment remain out of scope and unchanged.


## Isolated prototype artifact (28 December 2026)

A first browser-only prototype scaffold now lives at `experiments/mls-prototype/`:

- `package.json`: isolated dependency manifest for `ts-mls@2.0.1` and Vite; no root application dependency changes.
- `index.html`, `src/main.js`, `src/style.css`: a standalone two-client demonstration.
- `README.md`: run instructions, test scope, and explicit limitations.

The demo implements a volatile, fail-closed credential directory that only accepts pre-registered identity/public-key bindings. It deliberately rejects credential rotation and does not use `unsafeTestingAuthenticationService` or `acceptAll`. This is a local demonstration trust directory only, not a production account/device authentication design.

The demo attempts to exercise group creation, Bob's add/Welcome flow, encrypted application messaging, transport-byte plaintext absence, recipient decryption, unknown-credential rejection, Bob's removal commit, and rejection of a later-epoch message by the removed client.

**Execution status:** source scaffold committed; it has not yet been installed, built, or run in a browser in this environment. No claim is made that the runtime tests pass. The demo uses two independent MLS client states in one browser tab, not two independent browser profiles/devices. No MLS state is persisted. These are known prototype limitations, not production behavior.

Next gate: run `npm install`, `npm run build`, and the interactive test from a Codespace/browser; fix runtime/API issues before extending the prototype to real cross-tab/device transport or IndexedDB persistence.


## Phase 1 — initial single-tab prototype verification (1 January 2027)

The isolated `experiments/mls-prototype/` spike has now been installed and exercised in a browser.

- The eight interactive checks passed: client credential creation, group creation, Bob's Welcome join, encrypted application-message encoding, plaintext absence from the transported bytes, successful recipient decryption, rejection of an unknown credential, and rejection of a later-epoch message by Bob after the removal commit.
- The prototype credential directory checks both identity/public-key binding and the supplied prior credential's same-identity/trusted-key relationship. This volatile directory is not an account/device authentication service and does not implement a production credential-rotation policy.
- `npm run build` completed successfully using Vite 6.4.6.
- `npm audit` reported 0 vulnerabilities for the prototype dependency tree at verification time.
- The dependency lockfile is committed with the prototype.

**Current boundary:** Alice and Bob are still two MLS state objects running in one browser tab. There is no independent browser-profile/device transport, durable MLS state, IndexedDB recovery, Firestore/R2 integration, or production authentication. The eight checks are demonstration tests, not an independent security audit.

**Next gate:** add a local, opaque-message relay and run Alice and Bob in separate browser contexts with independent credentials and MLS state. The relay must forward opaque MLS protocol messages only; it must not hold private keys or plaintext. Keep the experiment isolated from Enclave production services. After that, test tampering, wrong-key rejection, persistence/reload, delayed/duplicate delivery, and membership changes across the independent clients.

No Enclave application files, production Firebase resources, Cloudflare Workers, R2 objects, EnclaveAI, Voice, Calendar, reminders, or production deployment were changed.


## Account identity and first-device bootstrap — implementation increment (1 January 2027)

The isolated Core now contains:

- `AccountIdentityDirectory`, a backend-adapter contract for reading and atomically registering an immutable account public-key anchor.
- First-device provisioning with a non-extractable Ed25519 account signing key and a separate device signing key.
- A signed first-device certificate and local IndexedDB persistence.
- `ensureAccountIdentityOnThisDevice` now requires the directory contract. It may create the account root only when no directory anchor exists. If an anchor exists and the current browser has no local keys, it returns `DEVICE_ENROLLMENT_REQUIRED` rather than creating a second root.
- Directory failures fail closed. The code does not treat Firebase Auth UID alone as proof of cryptographic identity.

The directory interface is not yet backed by Firestore or another service. Its implementation must use an authenticated account binding and atomic create-if-absent semantics; ordinary login must never replace an existing public-key anchor. The Core is still not connected to signup/login.

### CI verification

GitHub Actions run `53156809683`, for commit `0adc321fad8847bf8f05d935b80774a8c3902ba9`, completed successfully:

- TypeScript typecheck: passed.
- Automated tests: passed, including first-device creation/reuse, a second browser being refused until trusted enrollment, missing-key fail-closed behavior, and directory-outage fail-closed behavior.
- Build: passed.

### Remaining identity work

Trusted-device pairing is not implemented yet. The next code increment must establish a real proof-of-possession request, trusted-device approval, delegated device certificate chain, expiry/nonce/replay protection, account binding, and revocation semantics. A QR code may transport the handshake but is not itself the trust mechanism. Secondary devices must not receive the account root private key or create a new account root.

No Firebase adapter, application integration, production Firestore rule, Worker, secret, deployment, or EnclaveAI/Voice/Calendar/reminder code has been changed. The new directory contract is not production-ready until its backend adapter and the complete enrollment/revocation protocol are implemented and tested.


## Trusted-device pairing — Core implementation increment (1 January 2027)

The isolated Core now implements the cryptographic pairing protocol:

1. The secondary device generates its own non-extractable Ed25519 device key and a short-lived request containing account ID, unique request ID, 256-bit nonce, expiry, public key, and proof-of-possession signature.
2. The trusted device checks account binding, request expiry, proof of possession, its own certificate chain, and availability of its local device private key.
3. The trusted device signs a delegated device certificate with its **device signing key**, not by exporting or copying the account root private key.
4. Delegated certificates include their issuer certificate and a hash binding, allowing recursive verification of the chain back to the original account-root-signed device certificate.
5. The secondary device verifies the request/certificate binding and certificate chain, proves that its locally stored pending private key matches the authorized public key, and atomically installs its device key and enrolled-device record.
6. A trusted device keeps a local atomic replay ledger so the same request cannot be approved twice on that device.

The normal `ensureAccountIdentityOnThisDevice` bootstrap now recognizes a valid enrolled secondary identity and reuses its device key without requiring the account root private key on that device.

### Automated verification

GitHub Actions run `53157647448`, commit `53ae8d672a74acb91825b57079efa55982fd20e0`, completed successfully:

- TypeScript typecheck: passed.
- Tests: passed, including first-to-secondary pairing, secondary-to-third-device delegated certificate chains, wrong-account rejection, altered proof rejection, expiry, replay rejection, certificate tampering, and normal bootstrap continuity.
- Build: passed.

### Not yet implemented / not production-ready

- QR code rendering/scanning UI. The request is a JSON-serializable payload; UI transport still needs to be built.
- Production account identity directory adapter and authenticated server-side atomic registration.
- Cross-device device registry, revocation, revocation propagation, and membership/key rotation when a device is removed.
- MLS group enrollment and history-access policy for newly enrolled devices.
- iPhone Safari/PWA and desktop real-browser verification.
- Independent security review.

The local replay ledger is scoped to one trusted device. It is not a substitute for a server-backed device registry and revocation protocol. No production application, Firebase rules, Worker, secret, EnclaveAI, Voice, Calendar, reminder, or deployment code was changed.


## QR payload hardening and device revocation — implementation increment (1 January 2027)

Additional Core code now provides:

- Strict JSON serialization/parsing for the public pairing request intended for QR transport, including an 8 KiB payload ceiling and structural validation before cryptographic verification.
- Bounded delegated-certificate chain verification (maximum depth 16) and size checks on identity fields to limit malformed/untrusted QR payload abuse.
- Before signing an enrollment, the trusted device proves that its locally stored private key corresponds to the public key in its verified certificate.
- A child device can be revoked by the device that directly issued its delegated certificate. The revocation is signed by the issuer device key and binds the target certificate hash, target device ID, issuer certificate hash, timestamp, and reason.
- Certificate verification can receive a set of revocation records. A valid revocation invalidates the target device and all descendants whose certificate chains pass through it.
- A device cannot revoke a sibling or a device issued by another branch of the certificate tree.

The revocation model is hierarchical. A device can revoke only its direct children; revoking a parent invalidates its descendants. This avoids granting every secondary device global account-wide revocation authority. Loss/recovery of the original account-root device still requires a separate account-continuity design.

### CI verification

GitHub Actions run `53158135540`, commit `23cb81c8df63e4d7990441410f3732c50d74fa32`, completed successfully:

- TypeScript typecheck: passed.
- Tests: passed, including revocation signature verification, refusal of unauthorized revocation, and invalidation of delegated descendants.
- Build: passed.

### Remaining release gates

The Core still needs a production account identity directory adapter, a server-backed device/revocation registry with atomic writes and synchronization, QR camera/display UI, MLS group membership integration, offline/revocation propagation behavior, and real desktop/iOS browser testing. No application or production infrastructure has been connected or modified.

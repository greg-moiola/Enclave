# Enclave E2EE — architecture audit and implementation plan

Status: discovery only. No application code or Firebase/Cloudflare configuration changed.

Target branch: `enclave-e2ee`
Base branch: `enclaveai-chat-history`

## Non-negotiable product requirements

- End-to-end encryption is mandatory for all new private conversations and groups.
- Plaintext must be created and consumed only on authorized user devices.
- Firestore, R2, notification services, and Enclave-operated infrastructure must not receive message plaintext or private encryption keys.
- No custom cryptographic algorithms.
- Existing production messaging remains untouched until the replacement has passed staged tests and a reviewed migration plan.
- EnclaveAI, Agent Engine, Voice, Calendar, and reminders are out of scope for the initial messaging E2EE implementation.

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

## Cryptographic library decision — not approved yet

- Signal's current `libsignal` repository exposes TypeScript bindings but explicitly says use outside Signal is unsupported; its npm package is a native Node addon, not a browser-ready PWA drop-in. The old browser `libsignal-protocol-javascript` repository is archived and deprecated.
- MLS (RFC 9420) is a strong protocol candidate because it handles both 1:1 and group membership/key changes under one group protocol.
- Browser-oriented TypeScript MLS candidates exist, including `ts-mls` and `@vanishing.page/webcrypto-mls`, but their documentation warns that they have not received a formal security audit / require a real credential-authentication service. They are prototype candidates only, not production-approved dependencies.
- Do not install or deploy a cryptographic dependency until version, license, browser/PWA compatibility, authentication model, persistence model, test vectors, maintenance, and independent security review requirements have been assessed.

## Required design decisions before implementation

1. Device identity: each device gets its own cryptographic identity; Firebase Auth UID alone is not a cryptographic identity.
2. Device verification: bind public encryption credentials to the Enclave account and provide a way to detect identity/key changes.
3. Key storage: keep private keys local, preferably non-extractable where the selected protocol supports it; IndexedDB persistence and device recovery need a threat-model review.
4. Multi-device: each enrolled device must be a cryptographic member; new-device enrollment and lost-device revocation must rotate keys.
5. Group membership: adding/removing a member must perform protocol membership changes and rotate the group epoch/key material.
6. Backups: no server-readable backup of private keys. Recovery needs an explicit user-controlled recovery secret or device-to-device transfer design.
7. Legacy chats: define a safe transition. Historical plaintext cannot be retroactively made confidential from infrastructure operators who may already have had access. Existing chats must not silently become unreadable.
8. Metadata: decide what remains visible (participant IDs, timestamps, message sizes, read receipts, group names, attachment type).
9. AI boundary: EnclaveAI must not silently receive decrypted chat content. Any future handoff must be explicit and occur from the authorized device.
10. Security review: test vectors, adversarial tests, dependency review, and independent cryptographic review before production claims.

## Staged implementation

### Phase 0 — completed discovery
Map the send, receive, edit, delete, reply, media, metadata, notification, Firestore-rules, group, and AI access paths. No runtime changes.

### Phase 1 — protocol and threat-model spike
Compare browser-compatible MLS implementations and their authentication/persistence designs. Build an isolated two-device prototype with no production Firestore or R2 writes.

### Phase 2 — encrypted private-chat pilot
Implement device identity and encrypted text messages in a separate test path. Keep current production chat path intact. Verify tamper detection, wrong-key failure, replay handling, reload persistence, and multi-device behavior.

### Phase 3 — media and metadata
Encrypt media locally before R2 upload; decrypt only after authenticated download. Remove plaintext previews/reply quotes from server-visible records.

### Phase 4 — groups and membership
Add MLS group state, key rotations on add/remove, and recovery after offline periods.

### Phase 5 — migration and release
Only after review: migrate new conversations to mandatory E2EE, provide an explicit and safe treatment of existing conversations, update Firestore rules, notifications, UI indicators, and user documentation. No production rollout without explicit approval.

## Current status

No E2EE runtime code, dependency, Firebase rule, Worker, secret, or deployment has been changed. The only repository change intended by this discovery stage is this planning document.

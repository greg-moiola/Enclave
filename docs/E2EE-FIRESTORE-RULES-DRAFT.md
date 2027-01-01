# Firestore Rules draft — NOT DEPLOYED

This draft documents the minimum account-isolation and append-only behavior
expected by FirestoreE2EEDirectory. It must be reviewed against the live
Enclave rules before any deployment. Do not replace existing production rules
with this file.

The client adapter uses:
- /enclaveE2EEAccounts/{accountId}/identity/anchor
- /enclaveE2EEAccounts/{accountId}/deviceCertificates/{deviceId}
- /enclaveE2EEAccounts/{accountId}/deviceRevocations/{revocationId}

rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    function isOwner(accountId) {
      return request.auth != null && request.auth.uid == accountId;
    }

    function validPublicPayload() {
      return request.resource.data.keys().hasOnly(['payload'])
        && request.resource.data.payload is string
        && request.resource.data.payload.size() <= 262144;
    }

    match /enclaveE2EEAccounts/{accountId}/identity/{documentId} {
      allow read: if isOwner(accountId);
      allow create: if isOwner(accountId)
        && documentId == 'anchor'
        && validPublicPayload();
      allow update, delete: if false;
    }

    match /enclaveE2EEAccounts/{accountId}/deviceCertificates/{deviceId} {
      allow read: if isOwner(accountId);
      allow create: if isOwner(accountId)
        && validPublicPayload();
      allow update, delete: if false;
    }

    match /enclaveE2EEAccounts/{accountId}/deviceRevocations/{revocationId} {
      allow read: if isOwner(accountId);
      allow create: if isOwner(accountId)
        && validPublicPayload();
      allow update, delete: if false;
    }
  }
}

Important limitations:
- Firestore Rules can bind a path to Firebase Auth UID and enforce create-only
  records, but cannot verify Ed25519 signatures or MLS trust chains.
- The Core must cryptographically verify every certificate and revocation
  before using it. Never trust a record solely because Firestore returned it.
- A malicious authenticated client can still submit junk into its own account
  namespace and cause denial of service. A future trusted server verifier
  would be needed to validate signatures before accepting records.
- This draft is intentionally not wired into Firebase configuration and has
  not been deployed or tested against the live project.

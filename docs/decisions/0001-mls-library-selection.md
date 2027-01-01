# ADR 0001 — MLS implementation candidate

- Status: provisional candidate; production approval withheld
- Date: 2027-01-01
- Branch: `enclave-e2ee`
- Scope: selection of the MLS protocol implementation for Enclave E2EE Core

## Context

Enclave requires MLS (RFC 9420) for both 1:1 conversations and groups. The implementation must run in browser clients, support a durable local state model, expose strict credential-authentication hooks, and remain independent of Enclave's UI and backend adapters.

The isolated proof-of-concept currently uses `ts-mls@2.0.1`. Current registry information reports `ts-mls@2.1.0` as a newer release, so the prototype's pinned version must not be treated as the latest candidate.

## Candidates reviewed

### A. `ts-mls`

Observed positives:
- TypeScript MLS implementation targeting RFC 9420.
- Project documents browser, Node.js, and serverless use.
- The required baseline cipher suite `MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519` is listed as supported.
- Repository includes dedicated test, browser-test configuration, interop, and test-vector directories.
- Repository declares MIT licensing.
- The project exposes a credential-authentication context; the production application must supply a real identity-to-signing-key binding policy.

Observed risks:
- Project explicitly states it has not undergone a formal/professional security audit.
- Security policy describes it as volunteer-maintained by a single volunteer.
- The README's basic example uses `unsafeTestingAuthenticationService`; this is for demonstration only and must never be copied into Enclave's production configuration.
- The successful local prototype does not establish full browser compatibility, crash-safe persistence, secure device enrollment, or production readiness.

Decision:
- Keep `ts-mls@2.1.0` as the primary candidate for the next qualification phase, not as an approved dependency.
- Do not upgrade the existing isolated prototype automatically. First inspect the exact 2.1.0 package artifact, changelog, API changes, dependency lock, tests, and behavior against the current 2.0.1 prototype.
- Keep the selected cipher suite under evaluation; do not change suites merely because newer post-quantum suites are listed.

### B. `@vanishing.page/webcrypto-mls`

Observed positives:
- Browser-oriented fork of `ts-mls`.
- Documentation describes use of WebCrypto, non-extractable Ed25519 keys, IndexedDB persistence, and offline epoch catch-up.
- Documentation explicitly highlights that MLS does not itself bind an arbitrary identity string to a signature public key; the application must supply a fail-closed `AuthenticationService`.
- Documentation also highlights identity continuity checks across Update and UpdatePath operations.

Blocking issue:
- The repository's top-level `LICENSE` contains Big Time Public License 2.0.2 terms, including restrictions/conditions around commercial use.
- A separate `LICENSE_MIT` file is also present, but that alone does not establish that the fork's current source and published package are granted under MIT.
- Enclave must not assume the package is MIT-licensed or commercially usable without written clarification of the applicable license and covered files/artifacts.

Decision:
- Do not adopt or integrate this fork unless its author clarifies the license in writing and the exact npm artifact's license/provenance is verified.
- Its documentation remains useful as a design checklist, not as proof of production security.

## Provisional decision

Proceed with an adapter-based Enclave MLS Engine design and qualify `ts-mls@2.1.0` first. Keep the implementation replaceable until the release gates pass. Do not treat either candidate as audited or production-approved.

No cryptographic library can compensate for an incorrect credential authority, unsafe persistence, race-prone synchronization, compromised endpoint, or insecure integration.

## Required qualification checklist

Before accepting the candidate:
1. Inspect the exact npm tarball and verify integrity/provenance against the tagged source.
2. Review the changelog and API differences between 2.0.1 and 2.1.0.
3. Inspect the full dependency tree and license metadata.
4. Run the library's browser tests and relevant MLS test vectors.
5. Test the chosen cipher suite in desktop Chromium and iOS Safari/PWA.
6. Design and test a fail-closed credential service that binds Enclave account + device identity to the MLS signing public key.
7. Enforce identity continuity during credential updates and UpdatePath validation.
8. Test local state persistence with non-extractable CryptoKeys, crash/reload, storage quota/eviction, and epoch catch-up.
9. Obtain independent security review before production use.

## Change boundary

This ADR and all follow-up work remain on `enclave-e2ee`. No application integration, production dependency change, Firebase rule/configuration change, Worker change, merge, or deployment is authorized by this decision.

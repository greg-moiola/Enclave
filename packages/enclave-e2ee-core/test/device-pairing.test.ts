import "fake-indexeddb/auto";
import { afterEach, describe, expect, it } from "vitest";
import { webcrypto } from "node:crypto";
import { IndexedDbKeyStore } from "../src/storage/indexeddb-key-store.js";
import { provisionFirstDevice } from "../src/identity/provision-first-device.js";
import { ensureAccountIdentityOnThisDevice } from "../src/identity/ensure-account-identity.js";
import type { AccountIdentityAnchor, AccountIdentityDirectory, RegisterAccountIdentityResult } from "../src/identity/account-identity-directory.js";
import {
  approveDevicePairing,
  completeDevicePairing,
  createDeviceRevocation,
  createDevicePairingRequest,
  verifyDeviceCertificateChain,
  serializeDevicePairingRequest,
  parseDevicePairingRequest
} from "../src/identity/device-pairing.js";

const stores: IndexedDbKeyStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

async function createStore() {
  const store = await IndexedDbKeyStore.open(`enclave-pairing-${crypto.randomUUID()}`);
  stores.push(store);
  return store;
}

async function createTrustedDevice() {
  const store = await createStore();
  const result = await provisionFirstDevice("pairing-account", store, webcrypto);
  if (!result.ok) throw new Error(result.message);
  return { store, identity: result.identity };
}

describe("trusted-device pairing", () => {
  it("creates a signed request, approves it, and installs the delegated certificate", async () => {
    const trusted = await createTrustedDevice();
    const newDeviceStore = await createStore();

    const request = await createDevicePairingRequest("pairing-account", newDeviceStore, webcrypto);
    expect(request.ok).toBe(true);
    if (!request.ok) return;

    const approval = await approveDevicePairing(
      request.value, trusted.identity, trusted.store, webcrypto
    );
    expect(approval.ok).toBe(true);
    if (!approval.ok) return;

    expect(await verifyDeviceCertificateChain(approval.value, webcrypto)).toBe(true);

    const completed = await completeDevicePairing(
      request.value, approval.value, newDeviceStore, webcrypto
    );
    expect(completed.ok).toBe(true);
    if (!completed.ok) return;

    expect(completed.value.kind).toBe("secondary-device");
    expect(completed.value.accountPublicKey).toBe(trusted.identity.accountPublicKey);
    expect(completed.value.deviceId).toBe(request.value.deviceId);
    expect(await newDeviceStore.getKey(`account-signing:pairing-account`)).toBeUndefined();
    expect((await newDeviceStore.getKey(
      `device-signing:pairing-account:${request.value.deviceId}`
    ))?.extractable).toBe(false);
  });

  it("allows an enrolled device to authorize a further device through a certificate chain", async () => {
    const root = await createTrustedDevice();
    const secondStore = await createStore();
    const secondRequest = await createDevicePairingRequest("pairing-account", secondStore, webcrypto);
    expect(secondRequest.ok).toBe(true);
    if (!secondRequest.ok) return;

    const secondApproval = await approveDevicePairing(
      secondRequest.value, root.identity, root.store, webcrypto
    );
    expect(secondApproval.ok).toBe(true);
    if (!secondApproval.ok) return;
    const second = await completeDevicePairing(
      secondRequest.value, secondApproval.value, secondStore, webcrypto
    );
    expect(second.ok).toBe(true);
    if (!second.ok) return;

    const thirdStore = await createStore();
    const thirdRequest = await createDevicePairingRequest("pairing-account", thirdStore, webcrypto);
    expect(thirdRequest.ok).toBe(true);
    if (!thirdRequest.ok) return;

    const thirdApproval = await approveDevicePairing(
      thirdRequest.value, second.value, secondStore, webcrypto
    );
    expect(thirdApproval.ok).toBe(true);
    if (!thirdApproval.ok) return;

    expect(await verifyDeviceCertificateChain(thirdApproval.value, webcrypto)).toBe(true);
    expect(thirdApproval.value.issuerDeviceId).toBe(second.value.deviceId);
    expect(thirdApproval.value.issuerCertificate.version).toBe(2);
  });

  it("rejects a modified request and a request for another account", async () => {
    const trusted = await createTrustedDevice();
    const newStore = await createStore();
    const request = await createDevicePairingRequest("pairing-account", newStore, webcrypto);
    expect(request.ok).toBe(true);
    if (!request.ok) return;

    const tampered = { ...request.value, devicePublicKey: request.value.nonce };
    const invalidProof = await approveDevicePairing(tampered, trusted.identity, trusted.store, webcrypto);
    expect(invalidProof).toMatchObject({ ok: false, code: "INVALID_PROOF_OF_POSSESSION" });

    const wrongAccount = await approveDevicePairing(
      request.value,
      { ...trusted.identity, accountId: "different-account" },
      trusted.store,
      webcrypto
    );
    expect(wrongAccount).toMatchObject({ ok: false, code: "WRONG_ACCOUNT" });
  });

  it("rejects expired requests and prevents replay on the approving device", async () => {
    const trusted = await createTrustedDevice();
    const newStore = await createStore();
    const now = 1_800_000_000_000;
    const request = await createDevicePairingRequest("pairing-account", newStore, webcrypto, now);
    expect(request.ok).toBe(true);
    if (!request.ok) return;

    const expired = await approveDevicePairing(
      request.value, trusted.identity, trusted.store, webcrypto, now + 6 * 60 * 1000
    );
    expect(expired).toMatchObject({ ok: false, code: "REQUEST_EXPIRED" });

    const approved = await approveDevicePairing(
      request.value, trusted.identity, trusted.store, webcrypto, now
    );
    expect(approved.ok).toBe(true);

    const replay = await approveDevicePairing(
      request.value, trusted.identity, trusted.store, webcrypto, now
    );
    expect(replay).toMatchObject({ ok: false, code: "REQUEST_ALREADY_APPROVED" });
  });


  it("reuses a paired secondary identity through the normal account bootstrap", async () => {
    const root = await createTrustedDevice();
    const anchor: AccountIdentityAnchor = {
      accountId: root.identity.accountId,
      accountPublicKey: root.identity.accountPublicKey,
      firstDeviceCertificate: root.identity.certificate,
      createdAt: root.identity.certificate.issuedAt
    };
    const directory: AccountIdentityDirectory = {
      get: async accountId => accountId === anchor.accountId ? anchor : undefined,
      registerIfAbsent: async candidate => {
        const result: RegisterAccountIdentityResult = candidate.accountId === anchor.accountId
          ? { status: "exists", anchor }
          : { status: "created", anchor: candidate };
        return result;
      }
    };
    const secondaryStore = await createStore();
    const request = await createDevicePairingRequest(root.identity.accountId, secondaryStore, webcrypto);
    expect(request.ok).toBe(true);
    if (!request.ok) return;
    const approval = await approveDevicePairing(request.value, root.identity, root.store, webcrypto);
    expect(approval.ok).toBe(true);
    if (!approval.ok) return;
    const completed = await completeDevicePairing(request.value, approval.value, secondaryStore, webcrypto);
    expect(completed.ok).toBe(true);
    if (!completed.ok) return;

    const ensured = await ensureAccountIdentityOnThisDevice(
      root.identity.accountId, secondaryStore, directory, webcrypto
    );
    expect(ensured.ok).toBe(true);
    if (!ensured.ok) return;
    expect(ensured.identity.deviceId).toBe(request.value.deviceId);
    expect(ensured.identity.accountPublicKey).toBe(root.identity.accountPublicKey);
  });



  it("revokes a direct child and invalidates its delegated descendants", async () => {
    const root = await createTrustedDevice();
    const secondStore = await createStore();
    const secondRequest = await createDevicePairingRequest("pairing-account", secondStore, webcrypto);
    expect(secondRequest.ok).toBe(true);
    if (!secondRequest.ok) return;
    const secondApproval = await approveDevicePairing(secondRequest.value, root.identity, root.store, webcrypto);
    expect(secondApproval.ok).toBe(true);
    if (!secondApproval.ok) return;
    const second = await completeDevicePairing(secondRequest.value, secondApproval.value, secondStore, webcrypto);
    expect(second.ok).toBe(true);
    if (!second.ok) return;

    const thirdStore = await createStore();
    const thirdRequest = await createDevicePairingRequest("pairing-account", thirdStore, webcrypto);
    expect(thirdRequest.ok).toBe(true);
    if (!thirdRequest.ok) return;
    const thirdApproval = await approveDevicePairing(thirdRequest.value, second.value, secondStore, webcrypto);
    expect(thirdApproval.ok).toBe(true);
    if (!thirdApproval.ok) return;

    const revocation = await createDeviceRevocation(
      second.value.certificate, root.identity, root.store, "device-lost", webcrypto
    );
    expect(revocation.ok).toBe(true);
    if (!revocation.ok) return;

    expect(await verifyDeviceCertificateChain(second.value.certificate, webcrypto)).toBe(true);
    expect(await verifyDeviceCertificateChain(second.value.certificate, webcrypto, Date.now(), [revocation.value])).toBe(false);
    expect(await verifyDeviceCertificateChain(thirdApproval.value, webcrypto, Date.now(), [revocation.value])).toBe(false);

    const tampered = { ...revocation.value, reason: "user-removed" as const };
    expect(await verifyDeviceCertificateChain(second.value.certificate, webcrypto, Date.now(), [tampered])).toBe(true);
  });

  it("does not allow a device to revoke a device it did not directly enroll", async () => {
    const root = await createTrustedDevice();
    const secondStore = await createStore();
    const request = await createDevicePairingRequest("pairing-account", secondStore, webcrypto);
    expect(request.ok).toBe(true);
    if (!request.ok) return;
    const approval = await approveDevicePairing(request.value, root.identity, root.store, webcrypto);
    expect(approval.ok).toBe(true);
    if (!approval.ok) return;
    const second = await completeDevicePairing(request.value, approval.value, secondStore, webcrypto);
    expect(second.ok).toBe(true);
    if (!second.ok) return;

    const thirdStore = await createStore();
    const thirdRequest = await createDevicePairingRequest("pairing-account", thirdStore, webcrypto);
    expect(thirdRequest.ok).toBe(true);
    if (!thirdRequest.ok) return;
    const thirdApproval = await approveDevicePairing(thirdRequest.value, second.value, secondStore, webcrypto);
    expect(thirdApproval.ok).toBe(true);
    if (!thirdApproval.ok) return;

    const unauthorized = await createDeviceRevocation(
      thirdApproval.value, root.identity, root.store, "user-removed", webcrypto
    );
    expect(unauthorized).toMatchObject({ ok: false, code: "REVOCATION_NOT_AUTHORIZED" });
  });

  it("round-trips the public pairing request as a QR-safe JSON payload", async () => {
    const newDeviceStore = await createStore();
    const request = await createDevicePairingRequest("pairing-account", newDeviceStore, webcrypto);
    expect(request.ok).toBe(true);
    if (!request.ok) return;

    const payload = serializeDevicePairingRequest(request.value);
    const parsed = parseDevicePairingRequest(payload);
    expect(parsed).toEqual({ ok: true, value: request.value });
    expect(parseDevicePairingRequest("{broken")).toMatchObject({
      ok: false,
      code: "INVALID_REQUEST"
    });
    expect(parseDevicePairingRequest("x".repeat(9000))).toMatchObject({
      ok: false,
      code: "INVALID_REQUEST"
    });
  });

  it("rejects a modified delegated certificate", async () => {
    const trusted = await createTrustedDevice();
    const newStore = await createStore();
    const request = await createDevicePairingRequest("pairing-account", newStore, webcrypto);
    expect(request.ok).toBe(true);
    if (!request.ok) return;
    const approved = await approveDevicePairing(request.value, trusted.identity, trusted.store, webcrypto);
    expect(approved.ok).toBe(true);
    if (!approved.ok) return;

    const tampered = { ...approved.value, devicePublicKey: approved.value.issuerDevicePublicKey };
    expect(await verifyDeviceCertificateChain(tampered, webcrypto)).toBe(false);
  });
});

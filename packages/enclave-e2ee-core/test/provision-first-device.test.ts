import "fake-indexeddb/auto";
import { afterEach, describe, expect, it } from "vitest";
import { webcrypto } from "node:crypto";
import { IndexedDbKeyStore } from "../src/storage/indexeddb-key-store.js";
import {
  provisionFirstDevice,
  verifyDeviceCertificate
} from "../src/identity/provision-first-device.js";

const stores: IndexedDbKeyStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

describe("first-device identity provisioning", () => {
  it("creates an account identity, a device identity and a verifiable certificate", async () => {
    const store = await IndexedDbKeyStore.open(
      `enclave-test-${crypto.randomUUID()}`
    );
    stores.push(store);

    const result = await provisionFirstDevice("test-account-123", store, webcrypto);

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.identity.accountPublicKey).not.toBe(result.identity.devicePublicKey);
    expect(await verifyDeviceCertificate(result.identity.certificate, webcrypto)).toBe(true);

    const tampered = {
      ...result.identity.certificate,
      accountId: "another-account"
    };
    expect(await verifyDeviceCertificate(tampered, webcrypto)).toBe(false);

    const accountPrivateKey = await store.getKey("account-signing:test-account-123");
    const devicePrivateKey = await store.getKey(
      `device-signing:test-account-123:${result.identity.deviceId}`
    );

    expect(accountPrivateKey?.extractable).toBe(false);
    expect(devicePrivateKey?.extractable).toBe(false);
  });

  it("refuses to silently replace an existing account identity", async () => {
    const store = await IndexedDbKeyStore.open(
      `enclave-test-${crypto.randomUUID()}`
    );
    stores.push(store);

    const first = await provisionFirstDevice("same-account", store, webcrypto);
    expect(first.ok).toBe(true);

    const second = await provisionFirstDevice("same-account", store, webcrypto);
    expect(second).toMatchObject({
      ok: false,
      code: "ACCOUNT_IDENTITY_ALREADY_EXISTS"
    });
  });
});

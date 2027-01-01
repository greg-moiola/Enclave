import "fake-indexeddb/auto";
import { afterEach, describe, expect, it } from "vitest";
import { webcrypto } from "node:crypto";
import { IndexedDbKeyStore } from "../src/storage/indexeddb-key-store.js";
import {
  ensureAccountIdentityOnThisDevice
} from "../src/identity/ensure-account-identity.js";
import type {
  AccountIdentityAnchor,
  AccountIdentityDirectory,
  RegisterAccountIdentityResult
} from "../src/identity/account-identity-directory.js";

const stores: IndexedDbKeyStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

async function createStore() {
  const store = await IndexedDbKeyStore.open(`enclave-ensure-${crypto.randomUUID()}`);
  stores.push(store);
  return store;
}

class MemoryIdentityDirectory implements AccountIdentityDirectory {
  private readonly anchors = new Map<string, AccountIdentityAnchor>();

  async get(accountId: string): Promise<AccountIdentityAnchor | undefined> {
    return this.anchors.get(accountId);
  }

  async registerIfAbsent(anchor: AccountIdentityAnchor): Promise<RegisterAccountIdentityResult> {
    const existing = this.anchors.get(anchor.accountId);
    if (existing) return { status: "exists", anchor: existing };
    this.anchors.set(anchor.accountId, anchor);
    return { status: "created", anchor };
  }
}

describe("automatic account identity bootstrap", () => {
  it("creates the first account identity and reuses it on later entries", async () => {
    const store = await createStore();
    const directory = new MemoryIdentityDirectory();

    const first = await ensureAccountIdentityOnThisDevice(
      "existing-enclave-account", store, directory, webcrypto
    );
    const second = await ensureAccountIdentityOnThisDevice(
      "existing-enclave-account", store, directory, webcrypto
    );

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) return;

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.identity.accountPublicKey).toBe(first.identity.accountPublicKey);
    expect(second.identity.deviceId).toBe(first.identity.deviceId);
  });

  it("does not create a second account root on a different browser", async () => {
    const directory = new MemoryIdentityDirectory();
    const firstDeviceStore = await createStore();
    const secondDeviceStore = await createStore();

    const first = await ensureAccountIdentityOnThisDevice(
      "one-account-two-devices", firstDeviceStore, directory, webcrypto
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    const second = await ensureAccountIdentityOnThisDevice(
      "one-account-two-devices", secondDeviceStore, directory, webcrypto
    );

    expect(second).toMatchObject({
      ok: false,
      code: "DEVICE_ENROLLMENT_REQUIRED"
    });
    expect(await secondDeviceStore.getRecord("identity:one-account-two-devices")).toBeUndefined();
  });

  it("fails closed rather than generating a replacement if local key material is missing", async () => {
    const store = await createStore();
    const directory = new MemoryIdentityDirectory();
    const first = await ensureAccountIdentityOnThisDevice(
      "account-with-missing-key", store, directory, webcrypto
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    await store.deleteKey("account-signing:account-with-missing-key");

    const next = await ensureAccountIdentityOnThisDevice(
      "account-with-missing-key", store, directory, webcrypto
    );
    expect(next).toMatchObject({ ok: false, code: "IDENTITY_STATE_INCOMPLETE" });
  });

  it("fails closed when the account identity directory is unavailable", async () => {
    const store = await createStore();
    const unavailable: AccountIdentityDirectory = {
      get: async () => { throw new Error("offline"); },
      registerIfAbsent: async () => { throw new Error("offline"); }
    };

    const result = await ensureAccountIdentityOnThisDevice(
      "offline-account", store, unavailable, webcrypto
    );

    expect(result).toMatchObject({
      ok: false,
      code: "IDENTITY_DIRECTORY_UNAVAILABLE"
    });
    expect(await store.getRecord("identity:offline-account")).toBeUndefined();
  });
});

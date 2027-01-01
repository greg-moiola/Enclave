import "fake-indexeddb/auto";
import { afterEach, describe, expect, it } from "vitest";
import { webcrypto } from "node:crypto";
import { IndexedDbKeyStore } from "../src/storage/indexeddb-key-store.js";
import { ensureAccountIdentityOnThisDevice } from "../src/identity/ensure-account-identity.js";

const stores: IndexedDbKeyStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

async function createStore() {
  const store = await IndexedDbKeyStore.open(`enclave-ensure-${crypto.randomUUID()}`);
  stores.push(store);
  return store;
}

describe("automatic account identity bootstrap", () => {
  it("creates identity on first entry and reuses the same identity on later entries", async () => {
    const store = await createStore();
    const first = await ensureAccountIdentityOnThisDevice("existing-enclave-account", store, webcrypto);
    const second = await ensureAccountIdentityOnThisDevice("existing-enclave-account", store, webcrypto);

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) return;

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.identity.accountPublicKey).toBe(first.identity.accountPublicKey);
    expect(second.identity.deviceId).toBe(first.identity.deviceId);
  });

  it("fails closed rather than generating a replacement if local key material is missing", async () => {
    const store = await createStore();
    const first = await ensureAccountIdentityOnThisDevice("account-with-missing-key", store, webcrypto);
    expect(first.ok).toBe(true);
    if (!first.ok) return;

    await store.deleteKey(`account-signing:account-with-missing-key`);

    const next = await ensureAccountIdentityOnThisDevice("account-with-missing-key", store, webcrypto);
    expect(next).toMatchObject({ ok: false, code: "IDENTITY_STATE_INCOMPLETE" });
  });
});

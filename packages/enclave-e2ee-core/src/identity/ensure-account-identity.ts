import type { KeyStore } from "../storage/indexeddb-key-store.js";
import {
  provisionFirstDevice,
  verifyDeviceCertificate,
  type ProvisionedIdentity,
  type ProvisionResult
} from "./provision-first-device.js";

export type EnsureIdentityResult =
  | { ok: true; identity: ProvisionedIdentity; created: boolean }
  | {
      ok: false;
      code: "CRYPTO_UNAVAILABLE" | "PROVISIONING_FAILED" | "IDENTITY_STATE_INCOMPLETE" | "IDENTITY_INVALID";
      message: string;
    };

/**
 * First app-entry bootstrap for an account on this browser profile.
 *
 * Existing local identity is reused. Missing/corrupt key material is never
 * silently replaced: that requires the separately designed trusted-device
 * continuity flow. Historical chat records are deliberately out of scope.
 */
export async function ensureAccountIdentityOnThisDevice(
  accountId: string,
  store: KeyStore,
  cryptoProvider: Crypto = globalThis.crypto
): Promise<EnsureIdentityResult> {
  if (!accountId.trim()) {
    return { ok: false, code: "PROVISIONING_FAILED", message: "An authenticated account identifier is required." };
  }

  const recordId = `identity:${accountId}`;
  const existing = await store.getRecord<ProvisionedIdentity>(recordId);

  if (existing) {
    if (
      existing.accountId !== accountId ||
      !existing.deviceId ||
      !existing.accountPublicKey ||
      !existing.devicePublicKey ||
      existing.certificate?.accountId !== accountId ||
      existing.certificate?.deviceId !== existing.deviceId ||
      existing.certificate?.accountPublicKey !== existing.accountPublicKey ||
      existing.certificate?.devicePublicKey !== existing.devicePublicKey ||
      !await verifyDeviceCertificate(existing.certificate, cryptoProvider)
    ) {
      return { ok: false, code: "IDENTITY_INVALID", message: "The stored account identity or device certificate is invalid." };
    }

    const accountKey = await store.getKey(`account-signing:${accountId}`);
    const deviceKey = await store.getKey(`device-signing:${accountId}:${existing.deviceId}`);
    if (!accountKey || !deviceKey) {
      return { ok: false, code: "IDENTITY_STATE_INCOMPLETE", message: "The existing identity is missing local private-key material; it must not be replaced automatically." };
    }

    return { ok: true, identity: existing, created: false };
  }

  const created: ProvisionResult = await provisionFirstDevice(accountId, store, cryptoProvider);
  if (created.ok) return { ok: true, identity: created.identity, created: true };

  // Another tab may have completed the first-device bootstrap concurrently.
  if (created.code === "ACCOUNT_IDENTITY_ALREADY_EXISTS") {
    const raced = await store.getRecord<ProvisionedIdentity>(recordId);
    if (raced && raced.accountId === accountId &&
        await verifyDeviceCertificate(raced.certificate, cryptoProvider) &&
        await store.getKey(`account-signing:${accountId}`) &&
        await store.getKey(`device-signing:${accountId}:${raced.deviceId}`)) {
      return { ok: true, identity: raced, created: false };
    }
    return { ok: false, code: "IDENTITY_STATE_INCOMPLETE", message: "Identity provisioning raced but the complete local identity could not be verified." };
  }

  return { ok: false, code: created.code === "CRYPTO_UNAVAILABLE" ? "CRYPTO_UNAVAILABLE" : "PROVISIONING_FAILED", message: created.message };
}

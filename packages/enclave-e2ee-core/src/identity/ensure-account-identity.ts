import type { AccountIdentityDirectory, AccountIdentityAnchor } from "./account-identity-directory.js";
import type { KeyStore } from "../storage/indexeddb-key-store.js";
import {
  provisionFirstDevice,
  verifyDeviceCertificate,
  type ProvisionedIdentity,
  type ProvisionResult
} from "./provision-first-device.js";
import {
  verifyDeviceCertificateChain,
  type EnrolledDeviceIdentity
} from "./device-pairing.js";

export type EnsureIdentityResult =
  | { ok: true; identity: ProvisionedIdentity | EnrolledDeviceIdentity; created: boolean }
  | {
      ok: false;
      code:
        | "CRYPTO_UNAVAILABLE"
        | "PROVISIONING_FAILED"
        | "IDENTITY_STATE_INCOMPLETE"
        | "IDENTITY_INVALID"
        | "DEVICE_ENROLLMENT_REQUIRED"
        | "IDENTITY_DIRECTORY_UNAVAILABLE";
      message: string;
    };

function anchorFromIdentity(identity: ProvisionedIdentity): AccountIdentityAnchor {
  return {
    accountId: identity.accountId,
    accountPublicKey: identity.accountPublicKey,
    firstDeviceCertificate: identity.certificate,
    createdAt: identity.certificate.issuedAt
  };
}

async function validAnchor(
  anchor: AccountIdentityAnchor,
  accountId: string,
  cryptoProvider: Crypto
): Promise<boolean> {
  return anchor.accountId === accountId &&
    !!anchor.accountPublicKey &&
    anchor.firstDeviceCertificate.accountId === accountId &&
    anchor.firstDeviceCertificate.accountPublicKey === anchor.accountPublicKey &&
    await verifyDeviceCertificate(anchor.firstDeviceCertificate, cryptoProvider);
}

/**
 * Automatic account-identity bootstrap for the first device, and safe reuse
 * for a device that already has local key material.
 *
 * The directory is an authenticated backend adapter with atomic,
 * immutable create-if-absent semantics. If an account anchor already exists
 * but this browser has no local identity, this function refuses to mint a
 * second account root and returns DEVICE_ENROLLMENT_REQUIRED.
 *
 * Historical chat records are deliberately out of scope.
 */
export async function ensureAccountIdentityOnThisDevice(
  accountId: string,
  store: KeyStore,
  directory: AccountIdentityDirectory,
  cryptoProvider: Crypto = globalThis.crypto
): Promise<EnsureIdentityResult> {
  if (!accountId.trim()) {
    return { ok: false, code: "PROVISIONING_FAILED", message: "An authenticated account identifier is required." };
  }

  const recordId = `identity:${accountId}`;
  let anchor: AccountIdentityAnchor | undefined;

  try {
    anchor = await directory.get(accountId);
  } catch {
    return {
      ok: false,
      code: "IDENTITY_DIRECTORY_UNAVAILABLE",
      message: "The account identity directory could not be reached. No new identity was created."
    };
  }

  const enrolled = await store.getRecord<EnrolledDeviceIdentity>(`enrolled-device:${accountId}`);
  if (enrolled) {
    if (
      !anchor ||
      !await validAnchor(anchor, accountId, cryptoProvider) ||
      enrolled.kind !== "secondary-device" ||
      enrolled.accountId !== accountId ||
      enrolled.accountPublicKey !== anchor.accountPublicKey ||
      enrolled.certificate.version !== 2 ||
      enrolled.certificate.accountId !== accountId ||
      enrolled.certificate.accountPublicKey !== anchor.accountPublicKey ||
      enrolled.certificate.deviceId !== enrolled.deviceId ||
      enrolled.certificate.devicePublicKey !== enrolled.devicePublicKey ||
      !await verifyDeviceCertificateChain(enrolled.certificate, cryptoProvider)
    ) {
      return { ok: false, code: "IDENTITY_INVALID", message: "The enrolled device certificate or account anchor is invalid." };
    }

    const deviceKey = await store.getKey(`device-signing:${accountId}:${enrolled.deviceId}`);
    if (!deviceKey) {
      return { ok: false, code: "IDENTITY_STATE_INCOMPLETE", message: "The enrolled device is missing its local private key; it must not be replaced automatically." };
    }
    return { ok: true, identity: enrolled, created: false };
  }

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

    if (anchor && !await validAnchor(anchor, accountId, cryptoProvider)) {
      return { ok: false, code: "IDENTITY_INVALID", message: "The published account identity anchor is invalid." };
    }

    if (!anchor) {
      try {
        const registration = await directory.registerIfAbsent(anchorFromIdentity(existing));
        anchor = registration.anchor;
      } catch {
        return {
          ok: false,
          code: "IDENTITY_DIRECTORY_UNAVAILABLE",
          message: "The local identity is intact, but its account anchor could not be confirmed."
        };
      }
    }

    if (
      !await validAnchor(anchor, accountId, cryptoProvider) ||
      anchor.accountPublicKey !== existing.accountPublicKey
    ) {
      return { ok: false, code: "IDENTITY_INVALID", message: "The local identity does not match the immutable account identity anchor." };
    }

    return { ok: true, identity: existing, created: false };
  }

  if (anchor) {
    if (!await validAnchor(anchor, accountId, cryptoProvider)) {
      return { ok: false, code: "IDENTITY_INVALID", message: "The published account identity anchor is invalid." };
    }
    return {
      ok: false,
      code: "DEVICE_ENROLLMENT_REQUIRED",
      message: "This account already has a cryptographic identity on another device. A trusted device must authorize this device."
    };
  }

  const created: ProvisionResult = await provisionFirstDevice(accountId, store, cryptoProvider);
  if (!created.ok) {
    if (created.code === "ACCOUNT_IDENTITY_ALREADY_EXISTS") {
      return {
        ok: false,
        code: "IDENTITY_STATE_INCOMPLETE",
        message: "Another local session is provisioning this identity. Retry after it completes."
      };
    }
    return {
      ok: false,
      code: created.code === "CRYPTO_UNAVAILABLE" ? "CRYPTO_UNAVAILABLE" : "PROVISIONING_FAILED",
      message: created.message
    };
  }

  try {
    const registration = await directory.registerIfAbsent(anchorFromIdentity(created.identity));
    if (
      registration.anchor.accountId === accountId &&
      registration.anchor.accountPublicKey === created.identity.accountPublicKey &&
      await validAnchor(registration.anchor, accountId, cryptoProvider)
    ) {
      return { ok: true, identity: created.identity, created: registration.status === "created" };
    }

    // A different device won the atomic first-registration race. Remove only
    // the just-created, unpublished local bundle; never replace the winner.
    await store.deleteKey(`account-signing:${accountId}`);
    await store.deleteKey(`device-signing:${accountId}:${created.identity.deviceId}`);
    await store.deleteRecord(recordId);

    return {
      ok: false,
      code: "DEVICE_ENROLLMENT_REQUIRED",
      message: "Another device established this account identity first. Continue by pairing with a trusted device."
    };
  } catch {
    // The directory outcome is unknown. Remove the unconfirmed local identity
    // so a retry cannot mistake it for a successfully registered account.
    try {
      await store.deleteKey(`account-signing:${accountId}`);
      await store.deleteKey(`device-signing:${accountId}:${created.identity.deviceId}`);
      await store.deleteRecord(recordId);
    } catch {
      // Preserve the directory failure; the next entry will fail closed.
    }

    return {
      ok: false,
      code: "IDENTITY_DIRECTORY_UNAVAILABLE",
      message: "The account identity could not be registered. No unconfirmed identity will be used."
    };
  }
}

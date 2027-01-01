import type { KeyStore } from "../storage/indexeddb-key-store.js";

export interface DeviceCertificate {
  version: 1;
  accountId: string;
  accountPublicKey: string;
  deviceId: string;
  devicePublicKey: string;
  issuedAt: number;
  signature: string;
}

export interface ProvisionedIdentity {
  accountId: string;
  accountPublicKey: string;
  deviceId: string;
  devicePublicKey: string;
  certificate: DeviceCertificate;
}

export type ProvisionResult =
  | { ok: true; identity: ProvisionedIdentity }
  | { ok: false; code: "ACCOUNT_IDENTITY_ALREADY_EXISTS" | "CRYPTO_UNAVAILABLE" | "PROVISIONING_FAILED"; message: string };

const encoder = new TextEncoder();

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function certificatePayload(certificate: Omit<DeviceCertificate, "signature">): ArrayBuffer {
  // Fixed field order: this is the signed wire representation, not generic JSON canonicalization.
  const encoded = encoder.encode(JSON.stringify([
    certificate.version,
    certificate.accountId,
    certificate.accountPublicKey,
    certificate.deviceId,
    certificate.devicePublicKey,
    certificate.issuedAt
  ]));
  // Return a definite ArrayBuffer: newer TypeScript DOM typings reject the
  // broader ArrayBufferLike type exposed by Uint8Array.buffer.
  const payload = new ArrayBuffer(encoded.byteLength);
  new Uint8Array(payload).set(encoded);
  return payload;
}

function keyIds(accountId: string, deviceId: string) {
  return {
    account: `account-signing:${accountId}`,
    device: `device-signing:${accountId}:${deviceId}`,
    record: `identity:${accountId}`
  };
}

/**
 * First-device bootstrap only.
 *
 * Creates an account signing identity and a separate device signing identity,
 * stores both non-extractable private CryptoKeys locally, and signs the device
 * certificate with the account key. It deliberately refuses to overwrite an
 * existing account identity. Additional devices require a separate trusted
 * enrollment flow and must not call this function.
 */
export async function provisionFirstDevice(
  accountId: string,
  store: KeyStore,
  cryptoProvider: Crypto = globalThis.crypto
): Promise<ProvisionResult> {
  if (!accountId.trim()) {
    return { ok: false, code: "PROVISIONING_FAILED", message: "An authenticated account identifier is required." };
  }

  if (!cryptoProvider?.subtle || !cryptoProvider?.getRandomValues) {
    return { ok: false, code: "CRYPTO_UNAVAILABLE", message: "Web Crypto is unavailable in this runtime." };
  }

  const ids = keyIds(accountId, cryptoProvider.randomUUID());
  try {
    const accountPair = await cryptoProvider.subtle.generateKey(
      { name: "Ed25519" },
      false,
      ["sign", "verify"]
    ) as CryptoKeyPair;

    const devicePair = await cryptoProvider.subtle.generateKey(
      { name: "Ed25519" },
      false,
      ["sign", "verify"]
    ) as CryptoKeyPair;

    const accountPublicKey = toBase64Url(new Uint8Array(
      await cryptoProvider.subtle.exportKey("raw", accountPair.publicKey)
    ));
    const devicePublicKey = toBase64Url(new Uint8Array(
      await cryptoProvider.subtle.exportKey("raw", devicePair.publicKey)
    ));

    const unsignedCertificate = {
      version: 1 as const,
      accountId,
      accountPublicKey,
      deviceId: ids.device.slice(`device-signing:${accountId}:`.length),
      devicePublicKey,
      issuedAt: Date.now()
    };

    const signature = await cryptoProvider.subtle.sign(
      { name: "Ed25519" },
      accountPair.privateKey,
      certificatePayload(unsignedCertificate)
    );

    const certificate: DeviceCertificate = {
      ...unsignedCertificate,
      signature: toBase64Url(new Uint8Array(signature))
    };

    const identity: ProvisionedIdentity = {
      accountId,
      accountPublicKey,
      deviceId: unsignedCertificate.deviceId,
      devicePublicKey,
      certificate
    };

    await store.putIdentityBundle({
      accountKeyId: ids.account,
      accountKey: accountPair.privateKey,
      deviceKeyId: ids.device,
      deviceKey: devicePair.privateKey,
      recordId: ids.record,
      record: identity
    });

    return { ok: true, identity };
  } catch (error) {
    // IndexedDB may surface a uniqueness violation as a transaction abort
    // rather than exposing the original ConstraintError in every runtime.
    // Re-read the authoritative record to distinguish an existing identity
    // from an unrelated storage/crypto failure (including concurrent tabs).
    try {
      const existingIdentity = await store.getRecord<ProvisionedIdentity>(ids.record);
      if (existingIdentity) {
        return {
          ok: false,
          code: "ACCOUNT_IDENTITY_ALREADY_EXISTS",
          message: "This account already has a cryptographic identity. Use the trusted-device enrollment flow."
        };
      }
    } catch {
      // Preserve the original provisioning failure if the diagnostic read fails.
    }

    return {
      ok: false,
      code: "PROVISIONING_FAILED",
      message: error instanceof Error ? error.message : "Identity provisioning failed."
    };
  }
}

/** Verifies the account-root signature over a device certificate. */
export async function verifyDeviceCertificate(
  certificate: DeviceCertificate,
  cryptoProvider: Crypto = globalThis.crypto
): Promise<boolean> {
  try {
    const decode = (value: string) => {
      const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
      const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
      return Uint8Array.from(atob(padded), character => character.charCodeAt(0));
    };

    const publicKey = await cryptoProvider.subtle.importKey(
      "raw",
      decode(certificate.accountPublicKey),
      { name: "Ed25519" },
      false,
      ["verify"]
    );

    const { signature, ...unsignedCertificate } = certificate;
    return await cryptoProvider.subtle.verify(
      { name: "Ed25519" },
      publicKey,
      decode(signature),
      certificatePayload(unsignedCertificate)
    );
  } catch {
    return false;
  }
}

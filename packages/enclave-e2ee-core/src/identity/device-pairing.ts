import type { KeyStore } from "../storage/indexeddb-key-store.js";
import {
  verifyDeviceCertificate,
  type DeviceCertificate,
  type ProvisionedIdentity
} from "./provision-first-device.js";

export interface DelegatedDeviceCertificate {
  version: 2;
  accountId: string;
  accountPublicKey: string;
  deviceId: string;
  devicePublicKey: string;
  issuedAt: number;
  expiresAt: number;
  issuerDeviceId: string;
  issuerDevicePublicKey: string;
  issuerCertificate: DeviceCertificateChain;
  issuerCertificateHash: string;
  signature: string;
}

export type DeviceCertificateChain = DeviceCertificate | DelegatedDeviceCertificate;

export interface DevicePairingRequest {
  version: 1;
  purpose: "enclave-device-pairing";
  accountId: string;
  requestId: string;
  nonce: string;
  deviceId: string;
  devicePublicKey: string;
  issuedAt: number;
  expiresAt: number;
  proofOfPossession: string;
}

export interface DeviceRevocation {
  version: 1;
  accountId: string;
  targetDeviceId: string;
  targetCertificateHash: string;
  issuerDeviceId: string;
  issuerCertificateHash: string;
  issuerCertificate: DeviceCertificateChain;
  issuedAt: number;
  reason: "device-lost" | "device-compromised" | "user-removed";
  signature: string;
}

export interface EnrolledDeviceIdentity {
  kind: "secondary-device";
  accountId: string;
  accountPublicKey: string;
  deviceId: string;
  devicePublicKey: string;
  certificate: DelegatedDeviceCertificate;
  enrolledAt: number;
}

export interface TrustedDevice {
  accountId: string;
  accountPublicKey: string;
  deviceId: string;
  devicePublicKey: string;
  certificate: DeviceCertificateChain;
}

export type PairingErrorCode =
  | "INVALID_REQUEST"
  | "REQUEST_EXPIRED"
  | "WRONG_ACCOUNT"
  | "INVALID_PROOF_OF_POSSESSION"
  | "TRUSTED_DEVICE_INVALID"
  | "TRUSTED_DEVICE_KEY_MISSING"
  | "REQUEST_ALREADY_APPROVED"
  | "PAIRING_STORAGE_FAILED"
  | "INVALID_CERTIFICATE"
  | "PENDING_DEVICE_KEY_MISSING"
  | "REVOCATION_NOT_AUTHORIZED"
  | "REVOCATION_KEY_MISSING";

export type PairingResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: PairingErrorCode; message: string };

const encoder = new TextEncoder();
const REQUEST_TTL_MS = 5 * 60 * 1000;
const CLOCK_SKEW_MS = 30 * 1000;
const CHILD_CERTIFICATE_TTL_MS = 365 * 24 * 60 * 60 * 1000;

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/g, "");
}

function fromBase64Url(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) throw new Error("Invalid base64url");
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
  return Uint8Array.from(atob(padded), character => character.charCodeAt(0));
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const result = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(result).set(bytes);
  return result;
}

function payloadBuffer(value: unknown): ArrayBuffer {
  return toArrayBuffer(encoder.encode(JSON.stringify(value)));
}

function requestPayload(request: Omit<DevicePairingRequest, "proofOfPossession">): unknown[] {
  return [
    request.version,
    request.purpose,
    request.accountId,
    request.requestId,
    request.nonce,
    request.deviceId,
    request.devicePublicKey,
    request.issuedAt,
    request.expiresAt
  ];
}

function certificatePayload(certificate: Omit<DelegatedDeviceCertificate, "signature" | "issuerCertificate">): unknown[] {
  return [
    certificate.version,
    certificate.accountId,
    certificate.accountPublicKey,
    certificate.deviceId,
    certificate.devicePublicKey,
    certificate.issuedAt,
    certificate.expiresAt,
    certificate.issuerDeviceId,
    certificate.issuerDevicePublicKey,
    certificate.issuerCertificateHash
  ];
}

async function certificateHash(certificate: DeviceCertificateChain, cryptoProvider: Crypto): Promise<string> {
  const digest = await cryptoProvider.subtle.digest("SHA-256", payloadBuffer(certificate));
  return toBase64Url(new Uint8Array(digest));
}

async function verifyCertificateAtDepth(
  certificate: DeviceCertificateChain,
  cryptoProvider: Crypto,
  now: number,
  depth: number,
  revocations: readonly DeviceRevocation[] = []
): Promise<boolean> {
  try {
    if (depth > 16) return false;
    if (certificate.version === 1) {
      return await verifyDeviceCertificate(certificate, cryptoProvider);
    }

    if (
      certificate.version !== 2 ||
      !certificate.accountId ||
      certificate.accountId.length > 256 ||
      !certificate.accountPublicKey ||
      certificate.accountPublicKey.length > 256 ||
      !certificate.deviceId ||
      certificate.deviceId.length > 128 ||
      !certificate.devicePublicKey ||
      certificate.devicePublicKey.length > 256 ||
      !certificate.issuerDeviceId ||
      certificate.issuerDeviceId.length > 128 ||
      !certificate.issuerDevicePublicKey ||
      certificate.issuerDevicePublicKey.length > 256 ||
      !Number.isFinite(certificate.issuedAt) ||
      !Number.isFinite(certificate.expiresAt) ||
      certificate.issuedAt > now + CLOCK_SKEW_MS ||
      certificate.expiresAt <= now ||
      certificate.expiresAt <= certificate.issuedAt
    ) return false;

    const issuer = certificate.issuerCertificate;
    if (
      issuer.accountId !== certificate.accountId ||
      issuer.accountPublicKey !== certificate.accountPublicKey ||
      issuer.deviceId !== certificate.issuerDeviceId ||
      issuer.devicePublicKey !== certificate.issuerDevicePublicKey ||
      !await verifyCertificateAtDepth(issuer, cryptoProvider, now, depth + 1, revocations) ||
      await certificateHash(issuer, cryptoProvider) !== certificate.issuerCertificateHash
    ) return false;

    if (await isCertificateRevoked(certificate, revocations, cryptoProvider, now, depth)) return false;

    const issuerKey = await cryptoProvider.subtle.importKey(
      "raw",
      toArrayBuffer(fromBase64Url(certificate.issuerDevicePublicKey)),
      { name: "Ed25519" },
      false,
      ["verify"]
    );
    const { signature, issuerCertificate: _parent, ...signedFields } = certificate;
    return await cryptoProvider.subtle.verify(
      { name: "Ed25519" },
      issuerKey,
      toArrayBuffer(fromBase64Url(signature)),
      payloadBuffer(certificatePayload(signedFields))
    );
  } catch {
    return false;
  }
}

export async function verifyDeviceCertificateChain(
  certificate: DeviceCertificateChain,
  cryptoProvider: Crypto = globalThis.crypto,
  now = Date.now(),
  revocations: readonly DeviceRevocation[] = []
): Promise<boolean> {
  return verifyCertificateAtDepth(certificate, cryptoProvider, now, 0, revocations);
}


function revocationPayload(record: Omit<DeviceRevocation, "signature" | "issuerCertificate">): unknown[] {
  return [
    record.version,
    record.accountId,
    record.targetDeviceId,
    record.targetCertificateHash,
    record.issuerDeviceId,
    record.issuerCertificateHash,
    record.issuedAt,
    record.reason
  ];
}

async function verifyRevocationRecord(
  record: DeviceRevocation,
  target: DelegatedDeviceCertificate,
  cryptoProvider: Crypto,
  now: number,
  depth: number,
  revocations: readonly DeviceRevocation[]
): Promise<boolean> {
  try {
    if (
      depth > 16 ||
      record.version !== 1 ||
      record.accountId !== target.accountId ||
      record.targetDeviceId !== target.deviceId ||
      record.issuerDeviceId !== target.issuerDeviceId ||
      record.issuerCertificateHash !== target.issuerCertificateHash ||
      record.issuerCertificate.deviceId !== target.issuerDeviceId ||
      record.issuerCertificate.accountId !== target.accountId ||
      record.issuedAt < target.issuedAt ||
      record.issuedAt > now + CLOCK_SKEW_MS ||
      !["device-lost", "device-compromised", "user-removed"].includes(record.reason) ||
      await certificateHash(target, cryptoProvider) !== record.targetCertificateHash ||
      await certificateHash(record.issuerCertificate, cryptoProvider) !== record.issuerCertificateHash ||
      !await verifyCertificateAtDepth(record.issuerCertificate, cryptoProvider, now, depth + 1, revocations)
    ) return false;

    const issuerKey = await cryptoProvider.subtle.importKey(
      "raw",
      toArrayBuffer(fromBase64Url(record.issuerCertificate.devicePublicKey)),
      { name: "Ed25519" },
      false,
      ["verify"]
    );
    const { signature, issuerCertificate: _issuer, ...signedFields } = record;
    return await cryptoProvider.subtle.verify(
      { name: "Ed25519" },
      issuerKey,
      toArrayBuffer(fromBase64Url(signature)),
      payloadBuffer(revocationPayload(signedFields))
    );
  } catch {
    return false;
  }
}

async function isCertificateRevoked(
  certificate: DelegatedDeviceCertificate,
  revocations: readonly DeviceRevocation[],
  cryptoProvider: Crypto,
  now: number,
  depth: number
): Promise<boolean> {
  const targetHash = await certificateHash(certificate, cryptoProvider);
  for (const record of revocations) {
    if (
      record.targetDeviceId === certificate.deviceId &&
      record.targetCertificateHash === targetHash &&
      await verifyRevocationRecord(record, certificate, cryptoProvider, now, depth + 1, revocations)
    ) return true;
  }
  return false;
}

/** Revoke a direct child device using its certified parent device key. */
export async function createDeviceRevocation(
  target: DelegatedDeviceCertificate,
  issuerDevice: TrustedDevice | ProvisionedIdentity | EnrolledDeviceIdentity,
  store: KeyStore,
  reason: DeviceRevocation["reason"],
  cryptoProvider: Crypto = globalThis.crypto,
  now = Date.now()
): Promise<PairingResult<DeviceRevocation>> {
  if (
    target.accountId !== issuerDevice.accountId ||
    target.issuerDeviceId !== issuerDevice.deviceId ||
    target.issuerDevicePublicKey !== issuerDevice.devicePublicKey ||
    await certificateHash(issuerDevice.certificate, cryptoProvider) !== target.issuerCertificateHash ||
    !await verifyDeviceCertificateChain(target, cryptoProvider, now) ||
    !await verifyDeviceCertificateChain(issuerDevice.certificate, cryptoProvider, now)
  ) {
    return { ok: false, code: "REVOCATION_NOT_AUTHORIZED", message: "Only the device that directly enrolled this device can revoke it." };
  }

  const privateKey = await store.getKey(`device-signing:${issuerDevice.accountId}:${issuerDevice.deviceId}`);
  if (!privateKey || privateKey.type !== "private") {
    return { ok: false, code: "REVOCATION_KEY_MISSING", message: "The issuer device's private signing key is unavailable." };
  }

  try {
    const challenge = cryptoProvider.getRandomValues(new Uint8Array(32));
    const proof = await cryptoProvider.subtle.sign({ name: "Ed25519" }, privateKey, toArrayBuffer(challenge));
    const publicKey = await cryptoProvider.subtle.importKey(
      "raw",
      toArrayBuffer(fromBase64Url(issuerDevice.devicePublicKey)),
      { name: "Ed25519" },
      false,
      ["verify"]
    );
    if (!await cryptoProvider.subtle.verify({ name: "Ed25519" }, publicKey, proof, toArrayBuffer(challenge))) {
      return { ok: false, code: "REVOCATION_KEY_MISSING", message: "The issuer private key does not match its certified public key." };
    }

    const unsigned = {
      version: 1 as const,
      accountId: target.accountId,
      targetDeviceId: target.deviceId,
      targetCertificateHash: await certificateHash(target, cryptoProvider),
      issuerDeviceId: issuerDevice.deviceId,
      issuerCertificateHash: target.issuerCertificateHash,
      issuerCertificate: issuerDevice.certificate,
      issuedAt: now,
      reason
    };
    const signature = await cryptoProvider.subtle.sign(
      { name: "Ed25519" },
      privateKey,
      payloadBuffer(revocationPayload(unsigned))
    );
    return {
      ok: true,
      value: { ...unsigned, signature: toBase64Url(new Uint8Array(signature)) }
    };
  } catch {
    return { ok: false, code: "PAIRING_STORAGE_FAILED", message: "The device revocation could not be signed." };
  }
}

/** Compact JSON payload for QR transport. It contains public data and signatures only. */
export function serializeDevicePairingRequest(request: DevicePairingRequest): string {
  return JSON.stringify(request);
}

/** Parse an untrusted QR payload; cryptographic validation still occurs during approval. */
export function parseDevicePairingRequest(payload: string): PairingResult<DevicePairingRequest> {
  if (payload.length > 8192) {
    return { ok: false, code: "INVALID_REQUEST", message: "The pairing QR payload is too large." };
  }
  try {
    const value = JSON.parse(payload) as Partial<DevicePairingRequest>;
    if (
      value.version !== 1 ||
      value.purpose !== "enclave-device-pairing" ||
      typeof value.accountId !== "string" ||
      typeof value.requestId !== "string" ||
      typeof value.nonce !== "string" ||
      typeof value.deviceId !== "string" ||
      typeof value.devicePublicKey !== "string" ||
      typeof value.issuedAt !== "number" ||
      typeof value.expiresAt !== "number" ||
      typeof value.proofOfPossession !== "string"
    ) {
      return { ok: false, code: "INVALID_REQUEST", message: "The QR payload is not a valid Enclave device-pairing request." };
    }
    return { ok: true, value: value as DevicePairingRequest };
  } catch {
    return { ok: false, code: "INVALID_REQUEST", message: "The QR payload is malformed." };
  }
}

function validRequestWindow(request: DevicePairingRequest, now: number): boolean {
  return request.version === 1 &&
    request.purpose === "enclave-device-pairing" &&
    !!request.accountId &&
    !!request.requestId &&
    !!request.deviceId &&
    !!request.devicePublicKey &&
    !!request.nonce &&
    Number.isFinite(request.issuedAt) &&
    Number.isFinite(request.expiresAt) &&
    request.issuedAt <= now + CLOCK_SKEW_MS &&
    request.expiresAt > now &&
    request.expiresAt > request.issuedAt &&
    request.expiresAt - request.issuedAt <= REQUEST_TTL_MS;
}

async function verifyPairingRequest(
  request: DevicePairingRequest,
  cryptoProvider: Crypto,
  now: number
): Promise<boolean> {
  if (!validRequestWindow(request, now)) return false;
  try {
    const publicKey = await cryptoProvider.subtle.importKey(
      "raw",
      toArrayBuffer(fromBase64Url(request.devicePublicKey)),
      { name: "Ed25519" },
      false,
      ["verify"]
    );
    const { proofOfPossession: _proof, ...unsigned } = request;
    return await cryptoProvider.subtle.verify(
      { name: "Ed25519" },
      publicKey,
      toArrayBuffer(fromBase64Url(request.proofOfPossession)),
      payloadBuffer(requestPayload(unsigned))
    );
  } catch {
    return false;
  }
}

/** Create a short-lived, self-authenticating request for the new device. */
export async function createDevicePairingRequest(
  accountId: string,
  store: KeyStore,
  cryptoProvider: Crypto = globalThis.crypto,
  now = Date.now()
): Promise<PairingResult<DevicePairingRequest>> {
  if (!accountId.trim() || !cryptoProvider?.subtle) {
    return { ok: false, code: "INVALID_REQUEST", message: "An authenticated account and Web Crypto are required." };
  }

  try {
    const deviceId = cryptoProvider.randomUUID();
    const keyPair = await cryptoProvider.subtle.generateKey(
      { name: "Ed25519" },
      false,
      ["sign", "verify"]
    ) as CryptoKeyPair;
    const devicePublicKey = toBase64Url(new Uint8Array(
      await cryptoProvider.subtle.exportKey("raw", keyPair.publicKey)
    ));
    const unsigned = {
      version: 1 as const,
      purpose: "enclave-device-pairing" as const,
      accountId,
      requestId: cryptoProvider.randomUUID(),
      nonce: toBase64Url(cryptoProvider.getRandomValues(new Uint8Array(32))),
      deviceId,
      devicePublicKey,
      issuedAt: now,
      expiresAt: now + REQUEST_TTL_MS
    };
    const proofOfPossession = await cryptoProvider.subtle.sign(
      { name: "Ed25519" },
      keyPair.privateKey,
      payloadBuffer(requestPayload(unsigned))
    );
    await store.putKey(`pending-device-signing:${accountId}:${deviceId}`, keyPair.privateKey);

    return {
      ok: true,
      value: { ...unsigned, proofOfPossession: toBase64Url(new Uint8Array(proofOfPossession)) }
    };
  } catch {
    return { ok: false, code: "PAIRING_STORAGE_FAILED", message: "The pairing request could not be created or stored locally." };
  }
}

/** Approve a request on a trusted device; only its device key signs the delegation. */
export async function approveDevicePairing(
  request: DevicePairingRequest,
  trustedDevice: TrustedDevice | ProvisionedIdentity,
  store: KeyStore,
  cryptoProvider: Crypto = globalThis.crypto,
  now = Date.now()
): Promise<PairingResult<DelegatedDeviceCertificate>> {
  if (request.accountId !== trustedDevice.accountId) {
    return { ok: false, code: "WRONG_ACCOUNT", message: "The request belongs to a different Enclave account." };
  }
  if (!validRequestWindow(request, now)) {
    return { ok: false, code: "REQUEST_EXPIRED", message: "The pairing request is invalid or has expired. Create a new QR request." };
  }
  if (!await verifyPairingRequest(request, cryptoProvider, now)) {
    return { ok: false, code: "INVALID_PROOF_OF_POSSESSION", message: "The new device could not prove possession of its private key." };
  }

  const parentCertificate = trustedDevice.certificate as DeviceCertificateChain;
  if (
    trustedDevice.accountPublicKey !== parentCertificate.accountPublicKey ||
    trustedDevice.devicePublicKey !== parentCertificate.devicePublicKey ||
    trustedDevice.deviceId !== parentCertificate.deviceId ||
    !await verifyDeviceCertificateChain(parentCertificate, cryptoProvider, now)
  ) {
    return { ok: false, code: "TRUSTED_DEVICE_INVALID", message: "The authorizing device certificate chain is invalid." };
  }

  const parentKey = await store.getKey(`device-signing:${trustedDevice.accountId}:${trustedDevice.deviceId}`);
  if (!parentKey || parentKey.type !== "private") {
    return { ok: false, code: "TRUSTED_DEVICE_KEY_MISSING", message: "The trusted device's private signing key is unavailable." };
  }

  try {
    // Confirm the locally stored private key actually belongs to the public
    // key in the trusted device's verified certificate before consuming the
    // one-time request.
    const challenge = cryptoProvider.getRandomValues(new Uint8Array(32));
    const keyProof = await cryptoProvider.subtle.sign(
      { name: "Ed25519" },
      parentKey,
      toArrayBuffer(challenge)
    );
    const trustedPublicKey = await cryptoProvider.subtle.importKey(
      "raw",
      toArrayBuffer(fromBase64Url(trustedDevice.devicePublicKey)),
      { name: "Ed25519" },
      false,
      ["verify"]
    );
    if (!await cryptoProvider.subtle.verify(
      { name: "Ed25519" },
      trustedPublicKey,
      keyProof,
      toArrayBuffer(challenge)
    )) {
      return { ok: false, code: "TRUSTED_DEVICE_KEY_MISSING", message: "The trusted device key does not match its certified public key." };
    }

    const claimed = await store.claimPairingRequest(request.requestId, request.expiresAt, now);
    if (!claimed) {
      return { ok: false, code: "REQUEST_ALREADY_APPROVED", message: "This pairing request has already been approved on this device." };
    }

    const parentExpiry = parentCertificate.version === 2 ? parentCertificate.expiresAt : Number.POSITIVE_INFINITY;
    const unsigned = {
      version: 2 as const,
      accountId: request.accountId,
      accountPublicKey: trustedDevice.accountPublicKey,
      deviceId: request.deviceId,
      devicePublicKey: request.devicePublicKey,
      issuedAt: now,
      expiresAt: Math.min(now + CHILD_CERTIFICATE_TTL_MS, parentExpiry),
      issuerDeviceId: trustedDevice.deviceId,
      issuerDevicePublicKey: trustedDevice.devicePublicKey,
      issuerCertificate: parentCertificate,
      issuerCertificateHash: await certificateHash(parentCertificate, cryptoProvider)
    };
    const signature = await cryptoProvider.subtle.sign(
      { name: "Ed25519" },
      parentKey,
      payloadBuffer(certificatePayload(unsigned))
    );
    return {
      ok: true,
      value: { ...unsigned, signature: toBase64Url(new Uint8Array(signature)) }
    };
  } catch {
    return { ok: false, code: "PAIRING_STORAGE_FAILED", message: "The request could not be safely claimed or the device certificate could not be signed." };
  }
}

/** Complete pairing on the new device and persist only its own private key. */
export async function completeDevicePairing(
  request: DevicePairingRequest,
  certificate: DelegatedDeviceCertificate,
  store: KeyStore,
  cryptoProvider: Crypto = globalThis.crypto,
  now = Date.now()
): Promise<PairingResult<EnrolledDeviceIdentity>> {
  if (
    !await verifyPairingRequest(request, cryptoProvider, now) ||
    certificate.accountId !== request.accountId ||
    certificate.deviceId !== request.deviceId ||
    certificate.devicePublicKey !== request.devicePublicKey ||
    !certificate.accountPublicKey ||
    !await verifyDeviceCertificateChain(certificate, cryptoProvider, now)
  ) {
    return { ok: false, code: "INVALID_CERTIFICATE", message: "The received device certificate is invalid or does not match this pairing request." };
  }

  const pendingId = `pending-device-signing:${request.accountId}:${request.deviceId}`;
  const pendingKey = await store.getKey(pendingId);
  if (!pendingKey || pendingKey.type !== "private") {
    return { ok: false, code: "PENDING_DEVICE_KEY_MISSING", message: "The private key for this pairing request is not present on this device." };
  }

  try {
    const challenge = cryptoProvider.getRandomValues(new Uint8Array(32));
    const signature = await cryptoProvider.subtle.sign({ name: "Ed25519" }, pendingKey, challenge);
    const publicKey = await cryptoProvider.subtle.importKey(
      "raw",
      toArrayBuffer(fromBase64Url(request.devicePublicKey)),
      { name: "Ed25519" },
      false,
      ["verify"]
    );
    if (!await cryptoProvider.subtle.verify({ name: "Ed25519" }, publicKey, signature, toArrayBuffer(challenge))) {
      return { ok: false, code: "INVALID_CERTIFICATE", message: "The pending private key does not match the authorized device public key." };
    }

    const identity: EnrolledDeviceIdentity = {
      kind: "secondary-device",
      accountId: request.accountId,
      accountPublicKey: certificate.accountPublicKey,
      deviceId: request.deviceId,
      devicePublicKey: request.devicePublicKey,
      certificate,
      enrolledAt: now
    };
    await store.putEnrolledDeviceBundle({
      deviceKeyId: `device-signing:${request.accountId}:${request.deviceId}`,
      deviceKey: pendingKey,
      recordId: `enrolled-device:${request.accountId}`,
      record: identity
    });
    await store.deleteKey(pendingId);
    return { ok: true, value: identity };
  } catch {
    return { ok: false, code: "PAIRING_STORAGE_FAILED", message: "The enrolled device identity could not be stored safely." };
  }
}

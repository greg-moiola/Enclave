import type { DeviceRevocation, DeviceCertificateChain } from "./device-pairing.js";

/**
 * Result of an atomic, immutable publication.
 *
 * "exists" means the exact same public record was already present.
 * "conflict" means the stable identity key is occupied by different data;
 * callers must never overwrite or silently accept that record.
 */
export type DirectoryPublishResult =
  | { status: "created" }
  | { status: "exists" }
  | { status: "conflict" };

/**
 * Account-scoped public device-security registry contract.
 *
 * Implementations must:
 * - derive/verify the authenticated account on the server side (the accountId
 *   argument is a requested scope, never proof of authentication);
 * - enforce atomic create-if-absent on deviceId and revocation target identity;
 * - reject cross-account records and immutable-record replacement;
 * - return only public certificates and signed revocation records;
 * - never accept private keys, plaintext, or client-supplied authorization
 *   decisions as server authority.
 *
 * This interface is deliberately backend-neutral. It is not a Firestore
 * implementation and does not itself verify signatures or authentication.
 * Callers must cryptographically validate every returned record and fail
 * closed when the registry cannot be read or its state is stale.
 */
export interface DeviceSecurityDirectory {
  publishDeviceCertificateIfAbsent(
    accountId: string,
    certificate: DeviceCertificateChain
  ): Promise<DirectoryPublishResult>;

  listDeviceCertificates(accountId: string): Promise<readonly DeviceCertificateChain[]>;

  publishDeviceRevocationIfAbsent(
    accountId: string,
    revocation: DeviceRevocation
  ): Promise<DirectoryPublishResult>;

  listDeviceRevocations(accountId: string): Promise<readonly DeviceRevocation[]>;
}

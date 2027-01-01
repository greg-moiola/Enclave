import type { DeviceCertificate } from "./provision-first-device.js";

/**
 * Public, immutable account-identity anchor.
 *
 * Implementations must provide an atomic create-if-absent operation backed by
 * the authenticated account ID. Once written, accountPublicKey must never be
 * replaced by an ordinary login or device-enrollment request.
 */
export interface AccountIdentityAnchor {
  accountId: string;
  accountPublicKey: string;
  firstDeviceCertificate: DeviceCertificate;
  createdAt: number;
}

export type RegisterAccountIdentityResult =
  | { status: "created"; anchor: AccountIdentityAnchor }
  | { status: "exists"; anchor: AccountIdentityAnchor };

/**
 * Backend adapter contract. The server stores public data only; it must never
 * receive or generate account/device private keys.
 */
export interface AccountIdentityDirectory {
  get(accountId: string): Promise<AccountIdentityAnchor | undefined>;
  registerIfAbsent(anchor: AccountIdentityAnchor): Promise<RegisterAccountIdentityResult>;
}

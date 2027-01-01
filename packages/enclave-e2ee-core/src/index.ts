export {
  provisionFirstDevice,
  verifyDeviceCertificate
} from "./identity/provision-first-device.js";

export type {
  DeviceCertificate,
  ProvisionedIdentity,
  ProvisionResult
} from "./identity/provision-first-device.js";

export {
  IndexedDbKeyStore
} from "./storage/indexeddb-key-store.js";

export type {
  KeyStore
} from "./storage/indexeddb-key-store.js";

export {
  ensureAccountIdentityOnThisDevice
} from "./identity/ensure-account-identity.js";

export type {
  EnsureIdentityResult
} from "./identity/ensure-account-identity.js";

export type {
  AccountIdentityAnchor,
  AccountIdentityDirectory,
  RegisterAccountIdentityResult
} from "./identity/account-identity-directory.js";

export type {
  DeviceSecurityDirectory,
  DirectoryPublishResult
} from "./identity/device-security-directory.js";

export {
  createDevicePairingRequest,
  approveDevicePairing,
  createDeviceRevocation,
  completeDevicePairing,
  verifyDeviceCertificateChain,
  serializeDevicePairingRequest,
  parseDevicePairingRequest
} from "./identity/device-pairing.js";

export type {
  DevicePairingRequest,
  DeviceRevocation,
  DelegatedDeviceCertificate,
  DeviceCertificateChain,
  EnrolledDeviceIdentity,
  TrustedDevice,
  PairingErrorCode,
  PairingResult
} from "./identity/device-pairing.js";

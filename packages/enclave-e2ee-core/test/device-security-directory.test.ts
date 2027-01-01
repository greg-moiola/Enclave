import { describe, expect, it } from "vitest";
import type { DeviceCertificate } from "../src/identity/provision-first-device.js";
import type { DeviceRevocation, DeviceCertificateChain } from "../src/identity/device-pairing.js";
import type {
  DeviceSecurityDirectory,
  DirectoryPublishResult
} from "../src/identity/device-security-directory.js";

function rootCertificate(
  accountId: string,
  deviceId: string,
  accountPublicKey = `account-key-${accountId}`,
  devicePublicKey = `device-key-${deviceId}`
): DeviceCertificate {
  return {
    version: 1,
    accountId,
    accountPublicKey,
    deviceId,
    devicePublicKey,
    issuedAt: 1_800_000_000_000,
    signature: `signature-${deviceId}`
  };
}

/**
 * Test-only adapter that models the atomic uniqueness constraints expected
 * from a backend. It intentionally does not claim to authenticate callers
 * or verify cryptographic signatures.
 */
class MemoryDeviceSecurityDirectory implements DeviceSecurityDirectory {
  private readonly certificates = new Map<string, Map<string, DeviceCertificateChain>>();
  private readonly revocations = new Map<string, Map<string, DeviceRevocation>>();

  async publishDeviceCertificateIfAbsent(
    accountId: string,
    certificate: DeviceCertificateChain
  ): Promise<DirectoryPublishResult> {
    if (certificate.accountId !== accountId) return { status: "conflict" };
    const accountRecords = this.certificates.get(accountId) ?? new Map();
    const existing = accountRecords.get(certificate.deviceId);
    if (existing) {
      return JSON.stringify(existing) === JSON.stringify(certificate)
        ? { status: "exists" }
        : { status: "conflict" };
    }
    accountRecords.set(certificate.deviceId, structuredClone(certificate));
    this.certificates.set(accountId, accountRecords);
    return { status: "created" };
  }

  async listDeviceCertificates(accountId: string): Promise<readonly DeviceCertificateChain[]> {
    return [...(this.certificates.get(accountId)?.values() ?? [])].map(value => structuredClone(value));
  }

  async publishDeviceRevocationIfAbsent(
    accountId: string,
    revocation: DeviceRevocation
  ): Promise<DirectoryPublishResult> {
    if (revocation.accountId !== accountId) return { status: "conflict" };
    const accountRecords = this.revocations.get(accountId) ?? new Map();
    const key = `${revocation.targetDeviceId}:${revocation.targetCertificateHash}`;
    const existing = accountRecords.get(key);
    if (existing) {
      return JSON.stringify(existing) === JSON.stringify(revocation)
        ? { status: "exists" }
        : { status: "conflict" };
    }
    accountRecords.set(key, structuredClone(revocation));
    this.revocations.set(accountId, accountRecords);
    return { status: "created" };
  }

  async listDeviceRevocations(accountId: string): Promise<readonly DeviceRevocation[]> {
    return [...(this.revocations.get(accountId)?.values() ?? [])].map(value => structuredClone(value));
  }
}

function revocationRecord(
  certificate: DeviceCertificate,
  reason: DeviceRevocation["reason"] = "device-lost"
): DeviceRevocation {
  return {
    version: 1,
    accountId: certificate.accountId,
    targetDeviceId: certificate.deviceId,
    targetCertificateHash: `hash-${certificate.deviceId}`,
    issuerDeviceId: "root-device",
    issuerCertificateHash: "root-certificate-hash",
    issuerCertificate: rootCertificate(certificate.accountId, "root-device"),
    issuedAt: certificate.issuedAt + 1,
    reason,
    signature: `signed-revocation-${certificate.deviceId}`
  };
}

describe("device security directory contract", () => {
  it("publishes a device certificate once and treats an identical retry as idempotent", async () => {
    const directory = new MemoryDeviceSecurityDirectory();
    const certificate = rootCertificate("account-a", "device-a");

    await expect(directory.publishDeviceCertificateIfAbsent("account-a", certificate))
      .resolves.toEqual({ status: "created" });
    await expect(directory.publishDeviceCertificateIfAbsent("account-a", certificate))
      .resolves.toEqual({ status: "exists" });
    await expect(directory.listDeviceCertificates("account-a"))
      .resolves.toEqual([certificate]);
  });

  it("rejects replacement of an existing device ID with different certificate data", async () => {
    const directory = new MemoryDeviceSecurityDirectory();
    const original = rootCertificate("account-a", "device-a");
    const replacement = rootCertificate("account-a", "device-a", "different-account-key");

    await directory.publishDeviceCertificateIfAbsent("account-a", original);
    await expect(directory.publishDeviceCertificateIfAbsent("account-a", replacement))
      .resolves.toEqual({ status: "conflict" });
    await expect(directory.listDeviceCertificates("account-a")).resolves.toEqual([original]);
  });

  it("keeps records isolated by account and rejects cross-account publication", async () => {
    const directory = new MemoryDeviceSecurityDirectory();
    const certificate = rootCertificate("account-a", "device-a");

    await expect(directory.publishDeviceCertificateIfAbsent("account-b", certificate))
      .resolves.toEqual({ status: "conflict" });
    await directory.publishDeviceCertificateIfAbsent("account-a", certificate);
    await expect(directory.listDeviceCertificates("account-b")).resolves.toEqual([]);
  });

  it("publishes revocations immutably and makes exact retries idempotent", async () => {
    const directory = new MemoryDeviceSecurityDirectory();
    const target = rootCertificate("account-a", "device-child");
    const revocation = revocationRecord(target);

    await expect(directory.publishDeviceRevocationIfAbsent("account-a", revocation))
      .resolves.toEqual({ status: "created" });
    await expect(directory.publishDeviceRevocationIfAbsent("account-a", revocation))
      .resolves.toEqual({ status: "exists" });
    await expect(directory.listDeviceRevocations("account-a")).resolves.toEqual([revocation]);
  });

  it("rejects a second, different revocation for the same certificate identity", async () => {
    const directory = new MemoryDeviceSecurityDirectory();
    const target = rootCertificate("account-a", "device-child");
    const first = revocationRecord(target, "device-lost");
    const conflicting = revocationRecord(target, "device-compromised");

    await directory.publishDeviceRevocationIfAbsent("account-a", first);
    await expect(directory.publishDeviceRevocationIfAbsent("account-a", conflicting))
      .resolves.toEqual({ status: "conflict" });
    await expect(directory.listDeviceRevocations("account-a")).resolves.toEqual([first]);
  });

  it("rejects cross-account revocations", async () => {
    const directory = new MemoryDeviceSecurityDirectory();
    const revocation = revocationRecord(rootCertificate("account-a", "device-child"));

    await expect(directory.publishDeviceRevocationIfAbsent("account-b", revocation))
      .resolves.toEqual({ status: "conflict" });
    await expect(directory.listDeviceRevocations("account-b")).resolves.toEqual([]);
  });

  it("returns defensive copies so callers cannot mutate stored registry state", async () => {
    const directory = new MemoryDeviceSecurityDirectory();
    const certificate = rootCertificate("account-a", "device-a");
    await directory.publishDeviceCertificateIfAbsent("account-a", certificate);

    const returned = await directory.listDeviceCertificates("account-a");
    (returned[0] as DeviceCertificate).devicePublicKey = "tampered";
    await expect(directory.listDeviceCertificates("account-a"))
      .resolves.toEqual([certificate]);
  });
});

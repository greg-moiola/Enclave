import { describe, expect, it, vi } from "vitest";
import {
  FirestoreDirectoryError,
  FirestoreE2EEDirectory
} from "../src/adapters/firestore-e2ee-directory.js";
import type { DeviceRevocation, DeviceCertificateChain } from "../src/identity/device-pairing.js";

function response(status: number, body: unknown = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

function rootCertificate(accountId = "firebase-uid-1", deviceId = "device-001"): DeviceCertificateChain {
  return {
    version: 1,
    accountId,
    accountPublicKey: "account-public-key",
    deviceId,
    devicePublicKey: "device-public-key",
    issuedAt: 1_800_000_000_000,
    signature: "signed-root-certificate"
  };
}

function revocation(accountId = "firebase-uid-1"): DeviceRevocation {
  return {
    version: 1,
    accountId,
    targetDeviceId: "device-child",
    targetCertificateHash: "abcdefghijklmnop_1234567890",
    issuerDeviceId: "device-parent",
    issuerCertificateHash: "parent_certificate_hash",
    issuerCertificate: rootCertificate(accountId, "device-parent"),
    issuedAt: 1_800_000_000_100,
    reason: "device-lost",
    signature: "signed-revocation"
  };
}

function firestoreDocument(path: string, value: unknown) {
  return {
    name: `projects/enclave-test/databases/(default)/documents/${path}`,
    fields: { payload: { stringValue: JSON.stringify(value) } }
  };
}

function makeDirectory(fetcher: typeof fetch, token = "firebase-id-token") {
  return new FirestoreE2EEDirectory({
    projectId: "enclave-test",
    getIdToken: async () => token,
    fetch: fetcher
  });
}

describe("Firestore E2EE directory adapter", () => {
  it("uses the current Firebase ID token and atomically creates a device certificate", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(200, { writeResults: [{}] }));
    const directory = makeDirectory(fetcher);
    const certificate = rootCertificate();

    await expect(directory.publishDeviceCertificateIfAbsent("firebase-uid-1", certificate))
      .resolves.toEqual({ status: "created" });

    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toContain("/projects/enclave-test/databases/%28default%29/documents:commit");
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer firebase-id-token");
    const body = JSON.parse(String(init?.body));
    expect(body.writes[0].currentDocument).toEqual({ exists: false });
    expect(body.writes[0].update.fields.payload.stringValue).toBe(JSON.stringify(certificate));
  });

  it("treats a concurrent identical create as idempotent and rejects a conflicting replacement", async () => {
    const certificate = rootCertificate();
    const path = "enclaveE2EEAccounts/firebase-uid-1/deviceCertificates/device-001";
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(response(409, { error: { status: "ALREADY_EXISTS" } }))
      .mockResolvedValueOnce(response(200, firestoreDocument(path, certificate)));
    const directory = makeDirectory(fetcher);

    await expect(directory.publishDeviceCertificateIfAbsent("firebase-uid-1", certificate))
      .resolves.toEqual({ status: "exists" });

    const changed = { ...certificate, devicePublicKey: "attacker-key" };
    const conflictFetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(response(409))
      .mockResolvedValueOnce(response(200, firestoreDocument(path, certificate)));
    const conflictDirectory = makeDirectory(conflictFetcher);
    await expect(conflictDirectory.publishDeviceCertificateIfAbsent("firebase-uid-1", changed))
      .resolves.toEqual({ status: "conflict" });
  });

  it("lists every page of device certificates and sends authentication on each page", async () => {
    const first = rootCertificate("firebase-uid-1", "device-001");
    const second = rootCertificate("firebase-uid-1", "device-002");
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(response(200, {
        documents: [firestoreDocument("unused", first)],
        nextPageToken: "page-two"
      }))
      .mockResolvedValueOnce(response(200, {
        documents: [firestoreDocument("unused", second)]
      }));
    const directory = makeDirectory(fetcher);

    await expect(directory.listDeviceCertificates("firebase-uid-1"))
      .resolves.toEqual([first, second]);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(String(fetcher.mock.calls[1]![0])).toContain("pageToken=page-two");
    for (const call of fetcher.mock.calls) {
      expect(new Headers(call[1]?.headers).get("Authorization")).toBe("Bearer firebase-id-token");
    }
  });

  it("publishes signed revocation statements under a stable immutable document key", async () => {
    const record = revocation();
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(200));
    const directory = makeDirectory(fetcher);

    await expect(directory.publishDeviceRevocationIfAbsent("firebase-uid-1", record))
      .resolves.toEqual({ status: "created" });
    const body = JSON.parse(String(fetcher.mock.calls[0]![1]?.body));
    expect(body.writes[0].update.name).toContain(
      "/deviceRevocations/device-child__abcdefghijklmnop_1234567890"
    );
  });

  it("rejects cross-account writes before making a network request", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const directory = makeDirectory(fetcher);

    await expect(directory.publishDeviceCertificateIfAbsent("firebase-uid-2", rootCertificate()))
      .resolves.toEqual({ status: "conflict" });
    await expect(directory.publishDeviceRevocationIfAbsent("firebase-uid-2", revocation()))
      .resolves.toEqual({ status: "conflict" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("fails closed when the ID token is missing or Firestore denies access", async () => {
    const noToken = makeDirectory(vi.fn<typeof fetch>(), "");
    await expect(noToken.listDeviceCertificates("firebase-uid-1"))
      .rejects.toBeInstanceOf(FirestoreDirectoryError);

    const denied = makeDirectory(vi.fn<typeof fetch>().mockResolvedValue(response(403)));
    await expect(denied.listDeviceCertificates("firebase-uid-1"))
      .rejects.toMatchObject({ status: 403 });
  });

  it("validates account and device document IDs before issuing requests", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const directory = makeDirectory(fetcher);
    await expect(directory.listDeviceCertificates("../other-account"))
      .rejects.toBeInstanceOf(FirestoreDirectoryError);
    expect(fetcher).not.toHaveBeenCalled();
  });
});

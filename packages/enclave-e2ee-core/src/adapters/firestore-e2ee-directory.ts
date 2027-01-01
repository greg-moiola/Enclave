import type {
  AccountIdentityAnchor,
  AccountIdentityDirectory,
  RegisterAccountIdentityResult
} from "../identity/account-identity-directory.js";
import type {
  DeviceSecurityDirectory,
  DirectoryPublishResult
} from "../identity/device-security-directory.js";
import type {
  DeviceRevocation,
  DeviceCertificateChain
} from "../identity/device-pairing.js";

const DEFAULT_API_BASE = "https://firestore.googleapis.com/v1";
const DEFAULT_DATABASE_ID = "(default)";
const ACCOUNT_COLLECTION = "enclaveE2EEAccounts";
const DEVICE_CERTIFICATES = "deviceCertificates";
const DEVICE_REVOCATIONS = "deviceRevocations";
const IDENTITY_DOCUMENT = "identity/anchor";
const PAGE_SIZE = 1000;

export interface FirestoreE2EEDirectoryOptions {
  projectId: string;
  getIdToken: () => Promise<string>;
  databaseId?: string;
  apiBaseUrl?: string;
  fetch?: typeof fetch;
}

export class FirestoreDirectoryError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    readonly code?: string
  ) {
    super(message);
    this.name = "FirestoreDirectoryError";
  }
}

interface FirestoreDocument {
  name?: string;
  fields?: {
    payload?: { stringValue?: string };
  };
}

interface FirestoreListResponse {
  documents?: FirestoreDocument[];
  nextPageToken?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value).sort().map(key =>
      `${JSON.stringify(key)}:${canonicalJson(value[key])}`
    ).join(",")}}`;
  }
  return JSON.stringify(value);
}

function validateDocumentId(value: string, label: string): void {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(value)) {
    throw new FirestoreDirectoryError(`Invalid ${label} for Firestore document path.`);
  }
}

function parsePayload<T>(document: FirestoreDocument, path: string): T {
  const payload = document.fields?.payload?.stringValue;
  if (typeof payload !== "string" || payload.length > 256_000) {
    throw new FirestoreDirectoryError(`Firestore document at ${path} has no valid public payload.`);
  }
  try {
    return JSON.parse(payload) as T;
  } catch {
    throw new FirestoreDirectoryError(`Firestore document at ${path} contains malformed JSON.`);
  }
}

/**
 * Firebase Firestore REST adapter for public E2EE identity metadata.
 *
 * The adapter sends a Firebase Auth ID token on every request. Firestore
 * Security Rules must independently bind the account path to request.auth.uid.
 * It stores only serialized public certificates, account anchors, and signed
 * revocation statements. Private CryptoKeys and message/media plaintext are
 * not accepted by any method.
 *
 * This is a transport/storage adapter, not a cryptographic trust authority.
 * Consumers must verify every certificate chain and revocation signature.
 */
export class FirestoreE2EEDirectory implements AccountIdentityDirectory, DeviceSecurityDirectory {
  private readonly projectId: string;
  private readonly databaseId: string;
  private readonly apiBaseUrl: string;
  private readonly getIdToken: () => Promise<string>;
  private readonly fetcher: typeof fetch;

  constructor(options: FirestoreE2EEDirectoryOptions) {
    if (!/^[a-z][a-z0-9-]{3,62}$/.test(options.projectId)) {
      throw new FirestoreDirectoryError("A valid Firebase project ID is required.");
    }
    if (typeof options.getIdToken !== "function") {
      throw new FirestoreDirectoryError("A Firebase Auth ID-token provider is required.");
    }
    this.projectId = options.projectId;
    this.databaseId = options.databaseId ?? DEFAULT_DATABASE_ID;
    this.apiBaseUrl = (options.apiBaseUrl ?? DEFAULT_API_BASE).replace(/\/$/, "");
    this.getIdToken = options.getIdToken;
    this.fetcher = options.fetch ?? globalThis.fetch.bind(globalThis);
  }

  private documentsRoot(): string {
    return `${this.apiBaseUrl}/projects/${encodeURIComponent(this.projectId)}/databases/${encodeURIComponent(this.databaseId)}/documents`;
  }

  private accountPath(accountId: string): string {
    validateDocumentId(accountId, "account ID");
    return `${ACCOUNT_COLLECTION}/${accountId}`;
  }

  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    let token: string;
    try {
      token = await this.getIdToken();
    } catch {
      throw new FirestoreDirectoryError("Firebase authentication could not provide an ID token.");
    }
    if (!token || token.length > 16_384) {
      throw new FirestoreDirectoryError("A valid Firebase Auth ID token is required.");
    }

    let response: Response;
    try {
      response = await this.fetcher(`${this.documentsRoot()}/${path}`, {
        ...init,
        headers: {
          Accept: "application/json",
          ...(init.body ? { "Content-Type": "application/json" } : {}),
          ...(init.headers ?? {}),
          Authorization: `Bearer ${token}`
        }
      });
    } catch {
      throw new FirestoreDirectoryError("Firestore directory is unreachable.");
    }
    return response;
  }

  private async readDocument<T>(path: string): Promise<T | undefined> {
    const response = await this.request(path);
    if (response.status === 404) return undefined;
    if (!response.ok) {
      throw new FirestoreDirectoryError(
        `Firestore read failed with HTTP ${response.status}.`,
        response.status
      );
    }
    const document = await response.json() as FirestoreDocument;
    return parsePayload<T>(document, path);
  }

  private async createImmutable(
    path: string,
    value: unknown
  ): Promise<"created" | "exists" | "conflict"> {
    const payload = JSON.stringify(value);
    const documentName = `${this.documentsRoot()}/${path}`;
    const commitPath = `${this.documentsRoot()}:commit`;
    let token: string;
    try {
      token = await this.getIdToken();
    } catch {
      throw new FirestoreDirectoryError("Firebase authentication could not provide an ID token.");
    }
    if (!token || token.length > 16_384) {
      throw new FirestoreDirectoryError("A valid Firebase Auth ID token is required.");
    }

    let response: Response;
    try {
      response = await this.fetcher(commitPath, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({
          writes: [{
            update: {
              name: documentName,
              fields: { payload: { stringValue: payload } }
            },
            currentDocument: { exists: false }
          }]
        })
      });
    } catch {
      throw new FirestoreDirectoryError("Firestore directory is unreachable.");
    }

    if (response.ok) return "created";

    // A concurrent writer may have won the create-if-absent race. Read the
    // authoritative document before deciding whether this is an exact retry
    // or an immutable-record conflict. Permission/network failures stay errors.
    const existing = await this.readDocument<unknown>(path);
    if (existing === undefined) {
      throw new FirestoreDirectoryError(
        `Firestore immutable create failed with HTTP ${response.status}.`,
        response.status
      );
    }
    return canonicalJson(existing) === canonicalJson(value) ? "exists" : "conflict";
  }

  private async listCollection<T>(collectionPath: string): Promise<readonly T[]> {
    const records: T[] = [];
    let pageToken: string | undefined;
    do {
      const query = new URLSearchParams({ pageSize: String(PAGE_SIZE) });
      if (pageToken) query.set("pageToken", pageToken);
      const response = await this.request(`${collectionPath}?${query.toString()}`);
      if (!response.ok) {
        throw new FirestoreDirectoryError(
          `Firestore directory listing failed with HTTP ${response.status}.`,
          response.status
        );
      }
      const page = await response.json() as FirestoreListResponse;
      for (const document of page.documents ?? []) {
        records.push(parsePayload<T>(document, collectionPath));
      }
      pageToken = page.nextPageToken || undefined;
    } while (pageToken);
    return records;
  }

  async get(accountId: string): Promise<AccountIdentityAnchor | undefined> {
    const path = `${this.accountPath(accountId)}/${IDENTITY_DOCUMENT}`;
    return this.readDocument<AccountIdentityAnchor>(path);
  }

  async registerIfAbsent(anchor: AccountIdentityAnchor): Promise<RegisterAccountIdentityResult> {
    if (
      anchor.firstDeviceCertificate.accountId !== anchor.accountId ||
      anchor.firstDeviceCertificate.accountPublicKey !== anchor.accountPublicKey ||
      anchor.firstDeviceCertificate.version !== 1
    ) {
      throw new FirestoreDirectoryError("The account identity anchor is internally inconsistent.");
    }
    const path = `${this.accountPath(anchor.accountId)}/${IDENTITY_DOCUMENT}`;
    const status = await this.createImmutable(path, anchor);
    if (status === "created") return { status: "created", anchor };
    const existing = await this.readDocument<AccountIdentityAnchor>(path);
    if (!existing) throw new FirestoreDirectoryError("The account identity anchor disappeared after registration.");
    return { status: "exists", anchor: existing };
  }

  async publishDeviceCertificateIfAbsent(
    accountId: string,
    certificate: DeviceCertificateChain
  ): Promise<DirectoryPublishResult> {
    if (certificate.accountId !== accountId) return { status: "conflict" };
    validateDocumentId(certificate.deviceId, "device ID");
    const path = `${this.accountPath(accountId)}/${DEVICE_CERTIFICATES}/${certificate.deviceId}`;
    return { status: await this.createImmutable(path, certificate) };
  }

  async listDeviceCertificates(accountId: string): Promise<readonly DeviceCertificateChain[]> {
    const path = `${this.accountPath(accountId)}/${DEVICE_CERTIFICATES}`;
    const certificates = await this.listCollection<DeviceCertificateChain>(path);
    if (certificates.some(certificate => certificate.accountId !== accountId)) {
      throw new FirestoreDirectoryError("Firestore returned a cross-account device certificate.");
    }
    return certificates;
  }

  async publishDeviceRevocationIfAbsent(
    accountId: string,
    revocation: DeviceRevocation
  ): Promise<DirectoryPublishResult> {
    if (revocation.accountId !== accountId) return { status: "conflict" };
    validateDocumentId(revocation.targetDeviceId, "revoked device ID");
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(revocation.targetCertificateHash)) {
      throw new FirestoreDirectoryError("Invalid target certificate hash.");
    }
    const documentId = `${revocation.targetDeviceId}__${revocation.targetCertificateHash}`;
    const path = `${this.accountPath(accountId)}/${DEVICE_REVOCATIONS}/${documentId}`;
    return { status: await this.createImmutable(path, revocation) };
  }

  async listDeviceRevocations(accountId: string): Promise<readonly DeviceRevocation[]> {
    const path = `${this.accountPath(accountId)}/${DEVICE_REVOCATIONS}`;
    const revocations = await this.listCollection<DeviceRevocation>(path);
    if (revocations.some(revocation => revocation.accountId !== accountId)) {
      throw new FirestoreDirectoryError("Firestore returned a cross-account device revocation.");
    }
    return revocations;
  }
}

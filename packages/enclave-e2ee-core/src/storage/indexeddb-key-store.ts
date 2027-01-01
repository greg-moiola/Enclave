export interface KeyStore {
  getKey(id: string): Promise<CryptoKey | undefined>;
  putKey(id: string, key: CryptoKey): Promise<void>;
  deleteKey(id: string): Promise<void>;
  getRecord<T>(id: string): Promise<T | undefined>;
  putRecord<T>(id: string, value: T): Promise<void>;
  deleteRecord(id: string): Promise<void>;
  claimPairingRequest(requestId: string, expiresAt: number, now?: number): Promise<boolean>;
  putEnrolledDeviceBundle(input: { deviceKeyId: string; deviceKey: CryptoKey; recordId: string; record: unknown }): Promise<void>;
  putIdentityBundle(input: {
    accountKeyId: string;
    accountKey: CryptoKey;
    deviceKeyId: string;
    deviceKey: CryptoKey;
    recordId: string;
    record: unknown;
  }): Promise<void>;
  close(): void;
}

const DATABASE_VERSION = 1;
const KEY_STORE = "cryptoKeys";
const RECORD_STORE = "records";

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error ?? new Error("IndexedDB transaction aborted"));
    transaction.onerror = () => reject(transaction.error ?? new Error("IndexedDB transaction failed"));
  });
}

/**
 * Stores non-extractable CryptoKey objects using the browser's structured-clone
 * support. IndexedDB is persistence, not a hardware security boundary.
 */
export class IndexedDbKeyStore implements KeyStore {
  private constructor(private readonly database: IDBDatabase) {}

  static async open(
    databaseName = "enclave-e2ee-core",
    factory: IDBFactory = indexedDB
  ): Promise<IndexedDbKeyStore> {
    const request = factory.open(databaseName, DATABASE_VERSION);

    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(KEY_STORE)) {
        database.createObjectStore(KEY_STORE);
      }
      if (!database.objectStoreNames.contains(RECORD_STORE)) {
        database.createObjectStore(RECORD_STORE);
      }
    };

    const database = await requestResult(request);
    return new IndexedDbKeyStore(database);
  }

  async getKey(id: string): Promise<CryptoKey | undefined> {
    const transaction = this.database.transaction(KEY_STORE, "readonly");
    const result = await requestResult(transaction.objectStore(KEY_STORE).get(id)) as CryptoKey | undefined;
    await transactionDone(transaction);
    return result;
  }

  async putKey(id: string, key: CryptoKey): Promise<void> {
    const transaction = this.database.transaction(KEY_STORE, "readwrite");
    transaction.objectStore(KEY_STORE).put(key, id);
    await transactionDone(transaction);
  }

  async deleteKey(id: string): Promise<void> {
    const transaction = this.database.transaction(KEY_STORE, "readwrite");
    transaction.objectStore(KEY_STORE).delete(id);
    await transactionDone(transaction);
  }

  async getRecord<T>(id: string): Promise<T | undefined> {
    const transaction = this.database.transaction(RECORD_STORE, "readonly");
    const result = await requestResult(transaction.objectStore(RECORD_STORE).get(id)) as T | undefined;
    await transactionDone(transaction);
    return result;
  }

  async putRecord<T>(id: string, value: T): Promise<void> {
    const transaction = this.database.transaction(RECORD_STORE, "readwrite");
    transaction.objectStore(RECORD_STORE).put(value, id);
    await transactionDone(transaction);
  }

  async deleteRecord(id: string): Promise<void> {
    const transaction = this.database.transaction(RECORD_STORE, "readwrite");
    transaction.objectStore(RECORD_STORE).delete(id);
    await transactionDone(transaction);
  }

  async putIdentityBundle(input: {
    accountKeyId: string;
    accountKey: CryptoKey;
    deviceKeyId: string;
    deviceKey: CryptoKey;
    recordId: string;
    record: unknown;
  }): Promise<void> {
    // One transaction prevents a crash from leaving half an identity behind.
    // add() also makes account-root creation single-writer: an existing root
    // cannot be silently overwritten by a second registration attempt.
    const transaction = this.database.transaction([KEY_STORE, RECORD_STORE], "readwrite");
    transaction.objectStore(KEY_STORE).add(input.accountKey, input.accountKeyId);
    transaction.objectStore(KEY_STORE).add(input.deviceKey, input.deviceKeyId);
    transaction.objectStore(RECORD_STORE).add(input.record, input.recordId);
    await transactionDone(transaction);
  }

  async claimPairingRequest(requestId: string, expiresAt: number, now = Date.now()): Promise<boolean> {
    if (!requestId || expiresAt <= now) return false;
    const transaction = this.database.transaction(RECORD_STORE, "readwrite");
    try {
      transaction.objectStore(RECORD_STORE).add({ expiresAt, claimedAt: now }, `pairing-approved:${requestId}`);
      await transactionDone(transaction);
      return true;
    } catch (error) {
      // IndexedDB implementations do not all expose duplicate-add failures
      // with the same exception name. Re-read after the aborted transaction;
      // the durable record is the authoritative replay check.
      try {
        const check = this.database.transaction(RECORD_STORE, "readonly");
        const existing = await requestResult(check.objectStore(RECORD_STORE).get(`pairing-approved:${requestId}`));
        await transactionDone(check);
        if (existing) return false;
      } catch {
        // Preserve the original storage error if the diagnostic read fails.
      }
      throw error;
    }
  }

  async putEnrolledDeviceBundle(input: {
    deviceKeyId: string;
    deviceKey: CryptoKey;
    recordId: string;
    record: unknown;
  }): Promise<void> {
    const transaction = this.database.transaction([KEY_STORE, RECORD_STORE], "readwrite");
    transaction.objectStore(KEY_STORE).add(input.deviceKey, input.deviceKeyId);
    transaction.objectStore(RECORD_STORE).add(input.record, input.recordId);
    await transactionDone(transaction);
  }

  close(): void {
    this.database.close();
  }
}

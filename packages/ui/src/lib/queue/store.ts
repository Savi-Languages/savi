import type { QueuedEvent } from "./events";

// ── Stores ───────────────────────────────────────────────────────────────

export interface QueueStore {
  put(event: QueuedEvent): Promise<void>;
  getAll(): Promise<QueuedEvent[]>;
  delete(id: string): Promise<void>;
  count(): Promise<number>;
  claimLegacy(account: string, owner?: string): Promise<number>;
}

export function eventOwner(event: QueuedEvent): string | undefined {
  if (event.owner) {
    try {
      const key = JSON.parse(event.owner);
      if (Array.isArray(key) && typeof key[1] === "string") return key[1];
    } catch {
      // Unknown owner formats stay quarantined.
    }
    return undefined;
  }
  if (event.account) return event.account;
  if (
    event.kind === "netflixImport" ||
    event.kind === "targetFeedback" ||
    event.kind === "flaggedWords" ||
    event.kind === "vocabulary"
  )
    return event.payload.account;
  return undefined;
}

function sortOldestFirst(events: QueuedEvent[]): QueuedEvent[] {
  return [...events].sort(
    (a, b) => a.ts - b.ts || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

/**
 * In-memory fallback with IndexedDB put-by-key semantics (same id overwrites).
 */
export class MemoryQueueStore implements QueueStore {
  private map = new Map<string, QueuedEvent>();

  async put(event: QueuedEvent): Promise<void> {
    if (event.kind === "netflixImport" && this.map.has(event.id)) return;
    this.map.set(event.id, event);
  }
  async claimLegacy(account: string, owner?: string): Promise<number> {
    let claimed = 0;
    for (const [id, event] of this.map) {
      if (event.owner || eventOwner(event)) continue;
      this.map.set(id, { ...event, account, owner });
      claimed++;
    }
    return claimed;
  }

  async getAll(): Promise<QueuedEvent[]> {
    return sortOldestFirst([...this.map.values()]);
  }

  async delete(id: string): Promise<void> {
    this.map.delete(id);
  }

  async count(): Promise<number> {
    return this.map.size;
  }
}

export const DB_NAME = "savi-player";
const DB_VERSION = 1;
export const STORE_NAME = "event_queue";

export class IndexedDbQueueStore implements QueueStore {
  private dbPromise: Promise<IDBDatabase> | null = null;

  constructor(private readonly factory: IDBFactory = indexedDB) {}

  private open(): Promise<IDBDatabase> {
    if (!this.dbPromise) {
      const opening = new Promise<IDBDatabase>((resolve, reject) => {
        const req = this.factory.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME, { keyPath: "id" });
          }
        };
        req.onsuccess = () => {
          const db = req.result;
          const forget = () => {
            if (this.dbPromise === opening) this.dbPromise = null;
          };
          db.onclose = forget;
          db.onversionchange = () => {
            db.close();
            forget();
          };
          resolve(db);
        };
        req.onerror = () =>
          reject(req.error ?? new Error("indexedDB open failed"));
      });
      this.dbPromise = opening;
      void opening.catch(() => {
        if (this.dbPromise === opening) this.dbPromise = null;
      });
    }
    return this.dbPromise;
  }

  private async withStore<T>(
    mode: IDBTransactionMode,
    run: (store: IDBObjectStore) => IDBRequest<T>,
  ): Promise<T> {
    const db = await this.open();
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, mode);
      const req = run(tx.objectStore(STORE_NAME));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () =>
        reject(tx.error ?? new Error("indexedDB transaction failed"));
      tx.onabort = () =>
        reject(tx.error ?? new Error("indexedDB transaction aborted"));
    });
  }

  async put(event: QueuedEvent): Promise<void> {
    if (event.kind === "netflixImport") {
      // The first accepted interpretation wins even if two tabs submit it.
      await this.withStore("readwrite", (store) => {
        const existing = store.getKey(event.id);
        existing.onsuccess = () => {
          if (existing.result === undefined) store.add(event);
        };
        return existing;
      });
      return;
    }
    await this.withStore("readwrite", (s) => s.put(event));
  }

  async getAll(): Promise<QueuedEvent[]> {
    const rows = await this.withStore(
      "readonly",
      (s) => s.getAll() as IDBRequest<QueuedEvent[]>,
    );
    return sortOldestFirst(rows ?? []);
  }

  async delete(id: string): Promise<void> {
    await this.withStore("readwrite", (s) => s.delete(id));
  }

  // One readwrite transaction also serializes recovery from different tabs.
  async claimLegacy(account: string, owner?: string): Promise<number> {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const request = tx.objectStore(STORE_NAME).openCursor();
      let claimed = 0;
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor) return;
        const event = cursor.value as QueuedEvent;
        if (!event.owner && !eventOwner(event)) {
          cursor.update({ ...event, account, owner });
          claimed++;
        }
        cursor.continue();
      };
      tx.oncomplete = () => resolve(claimed);
      tx.onabort = tx.onerror = () => reject(tx.error);
    });
  }

  async count(): Promise<number> {
    return this.withStore("readonly", (s) => s.count());
  }
}

/** Feature-detect IndexedDB; vitest (node) exercises the memory fallback. */
export function createQueueStore(): QueueStore {
  if (typeof indexedDB !== "undefined") {
    try {
      return new IndexedDbQueueStore();
    } catch {
      // fall through to memory
    }
  }
  return new MemoryQueueStore();
}

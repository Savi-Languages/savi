import { api } from "./instances";
import { ApiError } from "./api";
import {
  emptyReadingProgress,
  readingSummary,
  type ReadingDocument,
  type ReadingRecord,
  type ReadingProgress,
  type ReadingSummary,
} from "./reading";

export interface ReadingCache {
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  all<T>(prefix: string): Promise<T[]>;
}
export class IndexedReadingCache implements ReadingCache {
  private async db(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open("savi-reading-cache", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("cache");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () =>
        reject(
          Error("Reading storage unavailable. Check device storage and retry."),
        );
    });
  }
  async get<T>(key: string): Promise<T | undefined> {
    const db = await this.db();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("cache");
      const req = tx.objectStore("cache").get(key);
      req.onsuccess = () => resolve(req.result);
      tx.oncomplete = () => db.close();
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    });
  }
  async put<T>(key: string, value: T): Promise<void> {
    const db = await this.db();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("cache", "readwrite");
      tx.objectStore("cache").put(value, key);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onabort = tx.onerror = () => {
        db.close();
        reject(
          Error(
            "Could not save reading on this device. Check available storage.",
          ),
        );
      };
    });
  }
  async all<T>(prefix: string): Promise<T[]> {
    const db = await this.db();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("cache");
      const result: T[] = [];
      const req = tx
        .objectStore("cache")
        .openCursor(IDBKeyRange.bound(prefix, prefix + "\uffff"));
      req.onsuccess = () => {
        const c = req.result;
        if (c) {
          result.push(c.value);
          c.continue();
        }
      };
      tx.oncomplete = () => {
        db.close();
        resolve(result);
      };
      tx.onerror = () => {
        db.close();
        reject(tx.error);
      };
    });
  }
}
export function readingAccountScope(): string {
  const token = api.token;
  if (!token) throw Error("Sign in to open your reading library.");
  // Decode only for local cache isolation; the server remains the auth authority.
  let owner: string;
  if (token.startsWith("dev:")) owner = token;
  else {
    try {
      const encoded = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
      const p = JSON.parse(atob(encoded));
      if (typeof p.sub !== "string" || !p.sub) throw Error();
      owner = `${p.iss ?? ""}:${p.sub}`;
    } catch {
      throw Error("Your session needs refreshing. Sign in again.");
    }
  }
  return `${api.baseUrl}|${owner}`;
}
interface Cached {
  record: ReadingRecord;
  pending: boolean;
}
export class ReadingRepository {
  private prefix: string;
  private tasks = new Map<string, Promise<unknown>>();
  constructor(
    readonly scope = readingAccountScope(),
    readonly cache: ReadingCache = new IndexedReadingCache(),
    private readonly requestFn = readingRequest,
  ) {
    this.prefix = `account:${scope}:`;
  }
  private key(id: string) {
    return this.prefix + "book:" + id;
  }
  private serial<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.tasks.get(id) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(fn);
    this.tasks.set(id, next);
    void next
      .finally(() => {
        if (this.tasks.get(id) === next) this.tasks.delete(id);
      })
      .catch(() => {});
    return next;
  }
  async list(): Promise<{
    books: ReadingSummary[];
    offline: boolean;
    pending: number;
  }> {
    const cached = await this.cache.all<Cached>(this.prefix + "book:");
    try {
      const remote = await this.requestFn<{ books: ReadingSummary[] }>(
        "",
        "GET",
        undefined,
        this.scope,
      );
      const map = new Map(remote.books.map((b) => [b.id, b]));
      for (const c of cached)
        if (c.pending) map.set(c.record.document.id, readingSummary(c.record));
      await this.cache.put(this.prefix + "index", remote.books);
      return {
        books: [...map.values()],
        offline: false,
        pending: cached.filter((c) => c.pending).length,
      };
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 0) throw e;
      const index =
        (await this.cache.get<ReadingSummary[]>(this.prefix + "index")) ?? [];
      const map = new Map(index.map((b) => [b.id, b]));
      for (const c of cached)
        map.set(c.record.document.id, readingSummary(c.record));
      return {
        books: [...map.values()],
        offline: true,
        pending: cached.filter((c) => c.pending).length,
      };
    }
  }
  async open(id: string): Promise<Cached> {
    const cached = await this.cache.get<Cached>(this.key(id));
    if (cached?.pending) return cached;
    try {
      const record = await this.requestFn<ReadingRecord>(
        "/" + id,
        "GET",
        undefined,
        this.scope,
      );
      await this.cache.put(this.key(id), { record, pending: false });
      return { record, pending: false };
    } catch (e) {
      if (cached && e instanceof ApiError && e.status === 0) return cached;
      throw e;
    }
  }
  async add(document: ReadingDocument, audio?: Blob): Promise<Cached> {
    if (audio) await this.setAudio(document.id, audio);
    const record: ReadingRecord = {
      document,
      progress: emptyReadingProgress(),
      version: 0,
      updatedAtMs: Date.now(),
    };
    await this.cache.put(this.key(document.id), { record, pending: true });
    return this.sync(document.id);
  }
  async save(id: string, progress: ReadingProgress): Promise<Cached> {
    return this.serial(id, async () => {
      const old = await this.cache.get<Cached>(this.key(id));
      if (!old) throw Error("Reading is not cached. Reopen it before saving.");
      const next = {
        record: { ...old.record, progress, updatedAtMs: Date.now() },
        pending: true,
      };
      await this.cache.put(this.key(id), next);
      return this.flush(next);
    });
  }
  async sync(id: string): Promise<Cached> {
    return this.serial(id, async () => {
      const c = await this.cache.get<Cached>(this.key(id));
      if (!c) throw Error("Reading not found on this device.");
      return this.flush(c);
    });
  }
  async syncAll(): Promise<void> {
    for (const c of await this.cache.all<Cached>(this.prefix + "book:"))
      if (c.pending) await this.sync(c.record.document.id);
  }
  private async flush(c: Cached): Promise<Cached> {
    if (!c.pending) return c;
    let record = c.record;
    try {
      if (record.version === 0) {
        const created = await this.requestFn<ReadingRecord>(
          "",
          "POST",
          record.document,
          this.scope,
        );
        record = { ...created, progress: record.progress };
        await this.cache.put(this.key(record.document.id), {
          record,
          pending: true,
        });
      }
      const saved = await this.requestFn<ReadingRecord>(
        "/" + record.document.id,
        "PUT",
        { expectedVersion: record.version, progress: record.progress },
        this.scope,
      );
      const clean = { record: saved, pending: false };
      await this.cache.put(this.key(record.document.id), clean);
      return clean;
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 0) throw e;
      return { record, pending: true };
    }
  }
  /** Conflict resolution is explicit. Do not silently overwrite a newer device. */
  async useCloudVersion(id: string): Promise<ReadingRecord> {
    return this.serial(id, async () => {
      const r = await this.requestFn<ReadingRecord>(
        "/" + id,
        "GET",
        undefined,
        this.scope,
      );
      await this.cache.put(this.key(id), { record: r, pending: false });
      return r;
    });
  }
  async audio(id: string): Promise<Blob | undefined> {
    const saved = await this.cache.get<
      Blob | { bytes: ArrayBuffer; type: string }
    >(this.prefix + "audio:" + id);
    return saved instanceof Blob
      ? saved
      : saved
        ? new Blob([saved.bytes], { type: saved.type })
        : undefined;
  }
  async setAudio(id: string, audio: Blob): Promise<void> {
    await this.cache.put(this.prefix + "audio:" + id, {
      bytes: await audio.arrayBuffer(),
      type: audio.type,
    });
  }
}
async function readingRequest<T>(
  path: string,
  method: string,
  body: unknown,
  scope: string,
): Promise<T> {
  if (readingAccountScope() !== scope)
    throw new ApiError(401, "Account changed. Reopen your reading library.");
  let response: Response;
  try {
    response = await api.fetchRaw(`${api.baseUrl}/v2/reading${path}`, {
      method,
      headers: {
        authorization: `Bearer ${api.token}`,
        "content-type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError(
      0,
      "Reading sync unavailable. Changes are saved on this device.",
    );
  }
  if (readingAccountScope() !== scope)
    throw new ApiError(401, "Account changed. Reopen your reading library.");
  if (!response.ok) {
    const detail = await response.json().catch(() => null);
    throw new ApiError(
      response.status,
      detail?.error ?? "Could not sync reading.",
    );
  }
  return response.json();
}

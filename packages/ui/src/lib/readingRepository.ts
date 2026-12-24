import { RequestTimeoutError, withRequestTimeout } from "./requestTimeout";
import { api } from "./instances";
import { ApiError } from "./api";
import {
  checkReadingBookmarkCount,
  emptyReadingProgress,
  readingSummary,
  validateReadingDocument,
  type ReadingDocument,
  type ReadingRecord,
  type ReadingProgress,
  type ReadingSummary,
} from "./reading";
import { getTranscriptSync } from "./transcriptSyncSettings";

export interface ReadingCache {
  has?(key: string): Promise<boolean>;
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  delete?(key: string): Promise<void>;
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
  async has(key: string): Promise<boolean> {
    const db = await this.db();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("cache");
      const req = tx.objectStore("cache").getKey(key);
      tx.oncomplete = () => {
        db.close();
        resolve(req.result !== undefined);
      };
      tx.onabort = tx.onerror = () => {
        db.close();
        reject(
          Error("Audio availability could not be checked on this device."),
        );
      };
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
  async delete(key: string): Promise<void> {
    const db = await this.db();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("cache", "readwrite");
      tx.objectStore("cache").delete(key);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onabort = tx.onerror = () => {
        db.close();
        reject(Error("Could not remove reading from this device."));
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
  // Decode only for local cache isolation; the server remains the auth
  // authority.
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
const readingTasks = new Map<string, Promise<unknown>>();
/**
 * Serializes cache/network mutations across repositories and, where supported,
 * tabs.
 */
export function withReadingLock<T>(
  key: string,
  fn: () => Promise<T>,
): Promise<T> {
  const previous = readingTasks.get(key) ?? Promise.resolve();
  const next = previous
    .catch(() => {})
    .then(() =>
      typeof navigator !== "undefined" && navigator.locks
        ? navigator.locks.request("savi-reading:" + key, fn)
        : fn(),
    );
  readingTasks.set(key, next);
  void next
    .finally(() => {
      if (readingTasks.get(key) === next) readingTasks.delete(key);
    })
    .catch(() => {});
  return next;
}
export function reconcileReadingProgress(
  cloud: ReadingProgress,
  before: ReadingProgress,
  current: ReadingProgress,
): ReadingProgress {
  const merged = { ...cloud };
  for (const field of [
    "sentence",
    "audioMs",
    "startedAtMs",
    "lastReadAtMs",
    "finished",
    "archived",
    "audioFileId",
  ] as const) {
    if (before[field] !== current[field])
      Object.assign(merged, { [field]: current[field] });
  }
  const old = new Set(before.bookmarks);
  const now = new Set(current.bookmarks);
  const bookmarks = new Set(cloud.bookmarks);
  for (const index of old) if (!now.has(index)) bookmarks.delete(index);
  for (const index of now) if (!old.has(index)) bookmarks.add(index);
  merged.bookmarks = [...bookmarks];
  return merged;
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v).sort(([a], [b]) => a.localeCompare(b)),
        )
      : v,
  );
}
const unavailable = (e: unknown) =>
  e instanceof ApiError && (e.status === 0 || e.status >= 500);
interface Cached {
  record: ReadingRecord;
  pending: boolean;
  lastAttempt?: { version: number; progress: ReadingProgress };
}
export interface StoredReadingAudio {
  bytes: ArrayBuffer;
  type: string;
}
export interface ReadingAudioSource {
  url: string;
  type: string;
}
export interface ReadingAudioStorage {
  has(scope: string, id: string): Promise<boolean>;
  read(scope: string, id: string): Promise<Blob | undefined>;
  write(
    scope: string,
    id: string,
    audio: Blob | StoredReadingAudio,
  ): Promise<void>;
  remove(scope: string, id: string): Promise<void>;
  source?(scope: string, id: string): Promise<ReadingAudioSource | undefined>;
}
let configuredAudioStorage: ReadingAudioStorage | undefined;
/** Native hosts install persistent app-files storage before rendering. */
export function configureReadingAudioStorage(
  storage: ReadingAudioStorage | undefined,
): void {
  configuredAudioStorage = storage;
}
export class ReadingRepository {
  private prefix: string;
  constructor(
    readonly scope = readingAccountScope(),
    readonly cache: ReadingCache = new IndexedReadingCache(),
    private readonly requestFn = readingRequest,
    private readonly audioStorage = configuredAudioStorage,
  ) {
    this.prefix = `account:${scope}:`;
  }
  private key(id: string) {
    return this.prefix + "book:" + id;
  }
  private serial<T>(id: string, fn: () => Promise<T>): Promise<T> {
    return withReadingLock(this.key(id), fn);
  }

  /** Return only device state so a library can paint before cloud refresh. */
  async listCached(): Promise<{
    books: ReadingSummary[];
    pending: number;
  }> {
    const cached = await this.cache.all<Cached>(this.prefix + "book:");
    const index =
      (await this.cache.get<ReadingSummary[]>(this.prefix + "index")) ?? [];
    const map = new Map(index.map((book) => [book.id, book]));
    for (const item of cached)
      map.set(item.record.document.id, readingSummary(item.record));
    return {
      books: [...map.values()],
      pending: cached.filter((item) => item.pending).length,
    };
  }

  async list(): Promise<{
    books: ReadingSummary[];
    offline: boolean;
    pending: number;
    episodeSyncAvailable?: boolean;
  }> {
    const cached = await this.cache.all<Cached>(this.prefix + "book:");
    try {
      const remote = await this.requestFn<{
        books: ReadingSummary[];
        capabilities?: string[];
      }>("", "GET", undefined, this.scope);
      const map = new Map(remote.books.map((b) => [b.id, b]));
      for (const c of cached)
        if (c.pending) map.set(c.record.document.id, readingSummary(c.record));
      return {
        books: [...map.values()],
        episodeSyncAvailable:
          remote.capabilities?.includes("episode-reading-v1") ?? false,
        offline: false,
        pending: cached.filter((c) => c.pending).length,
      };
    } catch (e) {
      if (!unavailable(e)) throw e;
      return {
        books: cached.map(({ record }) => readingSummary(record)),
        offline: true,
        pending: cached.filter((c) => c.pending).length,
      };
    }
  }
  async open(id: string): Promise<Cached> {
    const cached = await this.serial(id, () =>
      this.cache.get<Cached>(this.key(id)),
    );
    if (cached?.pending) return cached;
    return withReadingLock("sync:" + this.key(id), async () => {
      const local = await this.cache.get<Cached>(this.key(id));
      if (local?.pending) return local;
      try {
        const record = await this.requestFn<ReadingRecord>(
          "/" + id,
          "GET",
          undefined,
          this.scope,
        );
        return this.serial(id, async () => {
          const latest = await this.cache.get<Cached>(this.key(id));
          if (
            latest?.pending ||
            (latest && latest.record.version > record.version)
          )
            return latest;
          await this.cache.put(this.key(id), { record, pending: false });
          return { record, pending: false };
        });
      } catch (e) {
        if (unavailable(e)) {
          const latest = await this.cache.get<Cached>(this.key(id));
          if (latest) return latest;
        }
        throw e;
      }
    });
  }
  async add(
    document: ReadingDocument,
    audio?: Blob | StoredReadingAudio,
  ): Promise<Cached> {
    validateReadingDocument(document);
    const fresh = await this.serial(document.id, async () => {
      const existing = await this.cache.get<Cached>(this.key(document.id));
      if (
        existing &&
        canonical(existing.record.document) !== canonical(document)
      )
        throw new ApiError(
          409,
          "This document ID already has different content.",
        );
      // Converting seconds to milliseconds can expand compact alignment
      // JSON beyond the cloud request limit even when the source fits.
      if (
        !existing &&
        new Blob([JSON.stringify(document)]).size > 16 * 1024 * 1024
      )
        throw Error("Converted reading exceeds 16 MB. Split it before import.");
      if (audio) await this.writeAudio(document.id, audio);
      if (existing) return false;
      const record: ReadingRecord = {
        document,
        progress: emptyReadingProgress(),
        version: 0,
        updatedAtMs: Date.now(),
      };
      const next = { record, pending: true };
      await this.cache.put(this.key(document.id), next);
      return true;
    });
    return this.syncPending(document.id, fresh);
  }

  async save(
    id: string,
    update:
      | ReadingProgress
      | ((current: Readonly<ReadingProgress>) => ReadingProgress),
    baseline?: { current: ReadingProgress },
    mode: "checkpoint" | "sync" = "sync",
  ): Promise<Cached> {
    const local = await this.serial(id, async () => {
      const old = await this.cache.get<Cached>(this.key(id));
      if (!old) throw Error("Reading is not cached. Reopen it before saving.");
      const progress =
        typeof update === "function" ? update(old.record.progress) : update;
      // Compare inside the lock so queued saves from this reader see
      // their own previous write, while another tab cannot overwrite it.
      if (
        baseline &&
        canonical(baseline.current) !== canonical(old.record.progress)
      ) {
        if (canonical(progress) === canonical(baseline.current)) return old;
        throw new ApiError(
          409,
          "Progress changed in another tab. Reopen this book.",
        );
      }
      checkReadingBookmarkCount(
        old.record.progress.bookmarks.length,
        progress.bookmarks.length,
      );
      if (
        baseline &&
        !old.pending &&
        canonical(progress) === canonical(old.record.progress)
      )
        return old;
      const next = {
        record: { ...old.record, progress, updatedAtMs: Date.now() },
        pending: true,
        lastAttempt: old.lastAttempt,
      };
      await this.cache.put(this.key(id), next);
      if (baseline) baseline.current = progress;
      return next;
    });
    if (mode === "checkpoint" || !local.pending) return local;
    return this.sync(id);
  }

  sync(id: string): Promise<Cached> {
    return this.syncPending(id, false);
  }

  // Serialize requests separately so even a stalled network cannot
  // block an IndexedDB checkpoint or reopening a pending book.
  private syncPending(id: string, fresh: boolean): Promise<Cached> {
    return withReadingLock("sync:" + this.key(id), async () => {
      const c = await this.serial(id, () => this.cached(id));
      return this.flush(c, fresh);
    });
  }

  private async cached(id: string): Promise<Cached> {
    const cached = await this.cache.get<Cached>(this.key(id));
    if (!cached) throw Error("Reading not found on this device.");
    return cached;
  }
  async syncAll(): Promise<void> {
    const failures: string[] = [];
    for (const c of await this.cache.all<Cached>(this.prefix + "book:"))
      if (c.pending) {
        try {
          await this.sync(c.record.document.id);
        } catch (e) {
          failures.push(
            `${c.record.document.title}: ` +
              `${e instanceof Error ? e.message : String(e)}`,
          );
        }
      }
    if (failures.length) throw Error(failures.join("\n"));
  }

  private async flush(c: Cached, newImport = false): Promise<Cached> {
    if (!c.pending) return c;
    let record = c.record;
    const id = record.document.id;
    const sent = canonical(record.progress);
    const captured =
      !!record.document.source || record.document.origin === "device-capture";
    if (captured && !getTranscriptSync().enabled) return c;
    try {
      if (captured && record.version === 0) {
        const capabilities = await this.requestFn<{ capabilities?: string[] }>(
          "",
          "GET",
          undefined,
          this.scope,
          true,
        );
        // Do not send episode documents to an older server which would silently
        // strip their provenance. Keep the full local reading usable until
        // rollout.
        if (
          (record.document.source &&
            !capabilities.capabilities?.includes("episode-reading-v1")) ||
          (record.document.origin === "device-capture" &&
            !capabilities.capabilities?.includes("device-capture-reading-v1"))
        )
          return { record, pending: true };
      }
      if (captured && !getTranscriptSync().enabled) return c;
      if (record.version === 0) {
        const created = await this.requestFn<ReadingRecord>(
          "",
          "POST",
          record.document,
          this.scope,
        );
        if (
          created.version > 1 &&
          canonical(record.progress) !== canonical(emptyReadingProgress()) &&
          canonical(record.progress) !== canonical(created.progress)
        )
          throw new ApiError(
            409,
            "Progress changed on another device. Reload before saving.",
          );
        record = {
          ...created,
          progress:
            canonical(record.progress) === canonical(emptyReadingProgress())
              ? created.progress
              : record.progress,
        };
        record = await this.serial(id, async () => {
          const local = await this.cached(id);
          if (canonical(local.record.progress) !== sent) {
            if (created.version > 1) {
              throw new ApiError(409, "Progress changed. Reopen this book.");
            }
            record = { ...local.record, version: created.version };
          }
          await this.cache.put(this.key(id), { record, pending: true });
          return record;
        });
      }
      // Resolve an uncertain PUT before replacing its evidence with a
      // newer offline edit. A failed GET leaves lastAttempt intact.
      // Older servers ignore the query and return the entire record.
      // Only the mutable fields belong in a progress acknowledgement.
      const path = "/" + record.document.id + "?compact=true";
      type Ack = Omit<ReadingRecord, "document">;
      let saved: Ack | undefined;
      if (c.lastAttempt) {
        const remote = await this.requestFn<Ack>(
          path,
          "GET",
          undefined,
          this.scope,
        );
        if (remote.version !== record.version) {
          if (
            remote.version !== c.lastAttempt.version + 1 ||
            canonical(remote.progress) !== canonical(c.lastAttempt.progress)
          )
            throw new ApiError(
              409,
              "Progress changed on another device. Reload before saving.",
            );
          if (canonical(remote.progress) === canonical(record.progress))
            saved = remote;
          else record = { ...record, version: remote.version };
        }
      }
      if (!saved) {
        // Persist the attempted version *before* sending, including
        // when a tab closes before it ever receives the reply.
        await this.serial(id, async () => {
          const local = await this.cached(id);
          await this.cache.put(this.key(id), {
            ...local,
            record: { ...local.record, version: record.version },
            lastAttempt: {
              version: record.version,
              progress: record.progress,
            },
          });
        });
        if (captured && !getTranscriptSync().enabled)
          return this.serial(id, () => this.cached(id));
        saved = await this.requestFn<Ack>(
          path,
          "PUT",
          { expectedVersion: record.version, progress: record.progress },
          this.scope,
        );
      }
      const ack = saved;
      return await this.serial(id, async () => {
        const local = await this.cached(id);
        const newer =
          canonical(local.record.progress) !== canonical(record.progress);
        const result = {
          record: newer
            ? { ...local.record, version: ack.version }
            : {
                document: record.document,
                progress: ack.progress,
                updatedAtMs: ack.updatedAtMs,
                version: ack.version,
              },
          pending: newer,
        };
        await this.cache.put(this.key(id), result);
        return result;
      });
    } catch (e) {
      if (
        newImport &&
        record.version === 0 &&
        e instanceof ApiError &&
        [400, 413, 422].includes(e.status)
      ) {
        await this.serial(id, async () => {
          const local = await this.cached(id);
          if (canonical(local.record.progress) !== sent) return;
          await this.cache.delete?.(this.key(id));
          await this.deleteAudio(id);
        });
      }
      if (!unavailable(e)) throw e;
      return this.serial(id, () => this.cached(id));
    }
  }
  /**
   * Conflict resolution is explicit. Do not silently overwrite a newer device.
   */
  async useCloudVersion(id: string): Promise<ReadingRecord> {
    const key = this.key(id);
    // Capture the user's choice before waiting behind any network retries.
    const baseline = withReadingLock(key, () => this.cache.get<Cached>(key));
    return withReadingLock("sync:" + key, async () => {
      const before = await baseline;
      const r = await this.requestFn<ReadingRecord>(
        "/" + id,
        "GET",
        undefined,
        this.scope,
      );
      return withReadingLock(key, async () => {
        const latest = await this.cache.get<Cached>(key);
        const progress =
          latest && before
            ? reconcileReadingProgress(
                r.progress,
                before.record.progress,
                latest.record.progress,
              )
            : r.progress;
        const next =
          latest && canonical(progress) !== canonical(r.progress)
            ? {
                record: {
                  ...r,
                  progress,
                  updatedAtMs: latest.record.updatedAtMs,
                },
                pending: true,
              }
            : { record: r, pending: false };
        await this.cache.put(key, next);
        return next.record;
      });
    });
  }
  async hasAudio(id: string): Promise<boolean> {
    const key = this.prefix + "audio:" + id;
    if (this.audioStorage && (await this.audioStorage.has(this.scope, id)))
      return true;
    // IndexedDB checks the key without materializing hundreds of MB of audio.
    return this.cache.has
      ? this.cache.has(key)
      : (await this.cache.get(key)) !== undefined;
  }
  private async legacyAudio(id: string): Promise<Blob | undefined> {
    const saved = await this.cache.get<
      Blob | { bytes: ArrayBuffer; type: string }
    >(this.prefix + "audio:" + id);
    return saved instanceof Blob
      ? saved
      : saved
        ? new Blob([saved.bytes], { type: saved.type })
        : undefined;
  }
  /** Move an old WebView-owned blob only after the native copy can be read. */
  private async migrateAudio(id: string): Promise<Blob | undefined> {
    const legacy = await this.legacyAudio(id);
    if (!legacy || !this.audioStorage) return legacy;
    await this.audioStorage.write(this.scope, id, legacy);
    if (!(await this.audioStorage.has(this.scope, id)))
      throw Error("The persistent audiobook copy could not be verified.");
    await this.cache.delete?.(this.prefix + "audio:" + id);
    return legacy;
  }
  // Reading legacy audio may migrate it. Serialize these reads with writes.
  audio(id: string): Promise<Blob | undefined> {
    return this.serial(id, () => this.readAudio(id));
  }
  private async readAudio(id: string): Promise<Blob | undefined> {
    if (!this.audioStorage) return this.legacyAudio(id);
    const durable = await this.audioStorage.read(this.scope, id);
    if (durable) return durable;
    const migrated = await this.migrateAudio(id);
    return migrated
      ? ((await this.audioStorage.read(this.scope, id)) ?? migrated)
      : undefined;
  }
  audioSource(id: string): Promise<ReadingAudioSource | undefined> {
    return this.serial(id, () => this.resolveAudioSource(id));
  }
  private async resolveAudioSource(
    id: string,
  ): Promise<ReadingAudioSource | undefined> {
    if (!this.audioStorage?.source) return undefined;
    if (await this.audioStorage.has(this.scope, id))
      return this.audioStorage.source(this.scope, id);
    if (!(await this.migrateAudio(id))) return undefined;
    return this.audioStorage.source(this.scope, id);
  }
  restoreAudio(id: string, downloaded: Blob): Promise<Blob> {
    return this.serial(id, async () => {
      const local = await this.readAudio(id);
      if (local) return local;
      await this.writeAudio(id, downloaded);
      return downloaded;
    });
  }
  setAudio(id: string, audio: Blob | StoredReadingAudio): Promise<void> {
    return this.serial(id, () => this.writeAudio(id, audio));
  }
  audioRevision(id: string) {
    return this.serial(id, () =>
      this.cache.get<string>(this.prefix + "audio-revision:" + id),
    );
  }
  private async writeAudio(
    id: string,
    audio: Blob | StoredReadingAudio,
  ): Promise<void> {
    // Invalidate outstanding uploads before replacing the recording.
    await this.cache.put(
      this.prefix + "audio-revision:" + id,
      crypto.randomUUID(),
    );
    if (this.audioStorage) {
      await this.audioStorage.write(this.scope, id, audio);
      if (!(await this.audioStorage.has(this.scope, id)))
        throw Error("The persistent audiobook copy could not be verified.");
      await this.cache.delete?.(this.prefix + "audio:" + id);
      return;
    }
    await this.cache.put(
      this.prefix + "audio:" + id,
      audio instanceof Blob
        ? { bytes: await audio.arrayBuffer(), type: audio.type }
        : audio,
    );
  }
  removeAudio(id: string): Promise<void> {
    return this.serial(id, () => this.deleteAudio(id));
  }
  private async deleteAudio(id: string): Promise<void> {
    await this.cache.put(
      this.prefix + "audio-revision:" + id,
      crypto.randomUUID(),
    );
    await this.audioStorage?.remove(this.scope, id);
    await this.cache.delete?.(this.prefix + "audio:" + id);
  }
}
async function readingRequest<T>(
  path: string,
  method: string,
  body: unknown,
  scope: string,
  live = false,
): Promise<T> {
  if (readingAccountScope() !== scope)
    throw new ApiError(401, "Account changed. Reopen your reading library.");
  try {
    return await withRequestTimeout(async (signal) => {
      let response: Response;
      try {
        response = await api.fetchRaw(`${api.baseUrl}/v2/reading${path}`, {
          method,
          signal,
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
        throw new ApiError(
          401,
          "Account changed. Reopen your reading library.",
        );
      // Cached capabilities and acknowledgements cannot authorize
      // an upload or reconcile a write with an uncertain result.
      if (
        (live || path.endsWith("?compact=true")) &&
        response.headers.get("x-savi-offline") === "1"
      )
        throw new ApiError(0, "Reading is waiting for a live connection.");
      if (!response.ok) {
        const detail = await response.json().catch(() => null);
        if (readingAccountScope() !== scope)
          throw new ApiError(
            401,
            "Account changed. Reopen your reading library.",
          );
        // A missing collection route means this server has not enabled reading.
        // Preserve individual-book 404s and all auth/conflict errors as
        // failures.
        const missingService =
          path === "" && (response.status === 404 || response.status === 405);
        throw new ApiError(
          response.status,
          missingService
            ? "Reading sync isn’t available yet. Please try again later."
            : (detail?.error ?? "Could not sync reading."),
        );
      }
      try {
        return await response.json();
      } catch {
        throw new ApiError(
          0,
          "Reading service returned an unreadable response. Showing local " +
            "data.",
        );
      } finally {
        if (readingAccountScope() !== scope)
          throw new ApiError(
            401,
            "Account changed. Reopen your reading library.",
          );
      }
    });
  } catch (error) {
    if (error instanceof RequestTimeoutError)
      throw new ApiError(
        0,
        "Reading sync timed out. Changes are saved on this device.",
      );
    throw error;
  }
}

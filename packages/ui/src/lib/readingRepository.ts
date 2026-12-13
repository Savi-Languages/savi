import { RequestTimeoutError, withRequestTimeout } from "./requestTimeout";
import { api } from "./instances";
import { ApiError } from "./api";
import {
  emptyReadingProgress,
  readingSummary,
  validateReadingDocument,
  type ReadingDocument,
  type ReadingRecord,
  type ReadingProgress,
  type ReadingSummary,
} from "./reading";
import { getTranscriptSync } from "./transcriptSyncSettings";
import {
  capturedReading,
  editMarks,
  markWrites,
  mergeMarks,
  newMarks,
  type ReadingMarks,
} from "./readingMarks";

export interface ReadingCache {
  has?(key: string): Promise<boolean>;
  keys?(prefix: string): Promise<string[]>;
  get<T>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  /** Commit a document and its lookup entry together when supported. */
  putMany?(entries: ReadonlyArray<readonly [string, unknown]>): Promise<void>;
  delete?(key: string): Promise<void>;
  all<T>(prefix: string): Promise<T[]>;
  scan?<T>(prefix: string, visit: (value: T) => void): Promise<void>;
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
  private async matchingKeys(query: IDBValidKey | IDBKeyRange) {
    const db = await this.db();
    try {
      return await new Promise<string[]>((resolve, reject) => {
        const tx = db.transaction("cache");
        const req = tx.objectStore("cache").getAllKeys(query);
        tx.oncomplete = () => resolve(req.result.map(String));
        tx.onabort = tx.onerror = () =>
          reject(
            Error("Audio availability could not be checked on this device."),
          );
      });
    } finally {
      db.close();
    }
  }
  async has(key: string): Promise<boolean> {
    return (await this.matchingKeys(key)).length > 0;
  }
  keys(prefix: string): Promise<string[]> {
    return this.matchingKeys(IDBKeyRange.bound(prefix, prefix + "\uffff"));
  }
  async get<T>(key: string): Promise<T | undefined> {
    const db = await this.db();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("cache");
      const req = tx.objectStore("cache").get(key);
      tx.oncomplete = () => {
        db.close();
        resolve(req.result);
      };
      tx.onabort = tx.onerror = () => {
        db.close();
        reject(Error("Could not read from this device. Try again."));
      };
    });
  }
  put<T>(key: string, value: T): Promise<void> {
    return this.putMany([[key, value]]);
  }
  async putMany(entries: ReadonlyArray<readonly [string, unknown]>) {
    const db = await this.db();
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction("cache", "readwrite");
        tx.oncomplete = () => resolve();
        tx.onabort = tx.onerror = () =>
          reject(
            Error(
              "Could not save reading on this device. Check available storage.",
            ),
          );
        try {
          const store = tx.objectStore("cache");
          for (const [key, value] of entries) store.put(value, key);
        } catch (error) {
          tx.abort();
          reject(error);
        }
      });
    } finally {
      db.close();
    }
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
    const rows: T[] = [];
    await this.scan<T>(prefix, (row) => rows.push(row));
    return rows;
  }
  async scan<T>(prefix: string, visit: (value: T) => void): Promise<void> {
    const db = await this.db();
    return new Promise((resolve, reject) => {
      const tx = db.transaction("cache");
      const req = tx
        .objectStore("cache")
        .openCursor(IDBKeyRange.bound(prefix, prefix + "\uffff"));
      req.onsuccess = () => {
        const c = req.result;
        if (c) {
          visit(c.value);
          c.continue();
        }
      };
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onabort = tx.onerror = () => {
        db.close();
        reject(Error("Could not open your reading library. Try again."));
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
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v).sort(([a], [b]) => a.localeCompare(b)),
        )
      : v,
  );
}
class ReadingServiceMissing extends ApiError {}
export function readingAccessDenied(error: unknown) {
  return error instanceof ApiError && [401, 403].includes(error.status);
}
const unavailable = (e: unknown) =>
  e instanceof ReadingServiceMissing ||
  (e instanceof ApiError && (e.status === 0 || e.status >= 500));
function transcriptLookup(episodeKey: string, sidecarHash: string) {
  return encodeURIComponent(JSON.stringify([episodeKey, sidecarHash]));
}
export interface CachedReading {
  record: ReadingRecord;
  // pending belongs to the legacy document/version API. Progress has
  // its own persistent outbox, including when transcripts stay private.
  roaming?: ReadingMarks;
  pending: boolean;
  lastAttempt?: { version: number; progress: ReadingProgress };
}
type Cached = CachedReading;
interface ReadingCheckpoint {
  id: string;
  captured: boolean;
  pending: boolean;
  progressPending?: boolean;
}
function checkpoint({ record, pending, roaming }: Cached): ReadingCheckpoint {
  const captured = capturedReading(record.document);
  if (!captured) return { id: record.document.id, pending, captured };
  const p = record.progress;
  const progressPending = roaming
    ? !!roaming.dirty.length
    : !!(
        p.startedAtMs ||
        p.sentence ||
        p.audioMs ||
        p.finished ||
        p.bookmarks.length
      );
  return { id: record.document.id, pending, captured, progressPending };
}

// A resume or reconnect should not deserialize every novel or transcript.
// Write the small sync index atomically, including during native recovery.
export async function storeReadingCopy(
  cache: ReadingCache,
  scope: string,
  book: Cached,
  transcriptKey?: string,
) {
  const meta = checkpoint(book);
  const key = `account:${scope}:book:${meta.id}`;
  const index = `account:${scope}:checkpoint:${meta.id}`;
  if (cache.putMany) {
    const entries: [string, unknown][] = [
      [key, book],
      [index, meta],
    ];
    if (transcriptKey) entries.push([transcriptKey, true]);
    try {
      await cache.putMany(entries);
      return;
    } catch {
      // Give the document priority if the derived entries exceed quota.
      // Missing index rows are repaired on the next sync.
      await cache.delete?.(index).catch(() => {});
    }
  }
  await cache.put(key, book);
}
export interface EpisodeReadingStorage {
  restore(scope: string, cache: ReadingCache): Promise<void>;
  save(scope: string, book: CachedReading): Promise<void>;
  remove(scope: string, id: string): Promise<void>;
}
let episodeStorage: EpisodeReadingStorage | undefined;
export function configureEpisodeReadingStorage(storage: EpisodeReadingStorage) {
  episodeStorage = storage;
}
export interface StoredReadingAudio {
  bytes: ArrayBuffer;
  type: string;
}
export class ReadingRepository {
  private prefix: string;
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
  private transcriptKey(id: string, document: ReadingDocument) {
    const source = document.source;
    const digest =
      source?.transcriptScope === "raw-track"
        ? transcriptLookup(source.episodeKey, source.sidecarHash)
        : "-";
    return this.prefix + "raw-transcript:" + digest + ":" + id;
  }
  private async putBook(id: string, cached: Cached) {
    // A legacy document acknowledgement must not discard bookmark
    // removals or the stable per-device writer on an opted-in book.
    if (!cached.roaming && capturedReading(cached.record.document)) {
      const old = await this.cache.get<Cached>(this.key(id));
      if (old?.roaming) cached = { ...cached, roaming: old.roaming };
    }
    if (cached.record.document.source && episodeStorage) {
      await episodeStorage.save(this.scope, cached).catch(async (error) => {
        // Keep the device copy usable even if its native backup is full.
        await storeReadingCopy(this.cache, this.scope, cached);
        throw error;
      });
    }
    await storeReadingCopy(
      this.cache,
      this.scope,
      cached,
      this.transcriptKey(id, cached.record.document),
    );
  }
  private async savedIndex(): Promise<ReadingSummary[]> {
    const index = await this.cache.get<ReadingSummary[]>(this.prefix + "index");
    return Array.isArray(index) ? index : [];
  }
  private signedIn() {
    try {
      return this.scope === readingAccountScope();
    } catch {
      return false;
    }
  }

  private async tracked(book: Cached): Promise<ReadingMarks> {
    if (book.roaming) return book.roaming;
    const { document, progress, updatedAtMs } = book.record;
    // Migrate the original edit time, never the time of this upgrade.
    const baseline = emptyReadingProgress();
    if (progress.startedAtMs) baseline.sentence = -1;
    return editMarks(
      await newMarks(document),
      baseline,
      progress,
      progress.lastReadAtMs || updatedAtMs || 1,
    );
  }

  // Never keep a network lock across a local checkpoint. Commit the new
  // state only if the reader has not moved while we were waiting.
  private async readMarks(
    cached: Cached,
    accept?: (record: ReadingRecord, progressOnly?: boolean) => boolean,
  ): Promise<Cached> {
    const { record } = cached;
    const key = this.key(record.document.id);
    const state = await this.tracked(cached);
    const remote = await withRequestTimeout(
      () => api.getSettings("readingMarks", true),
      4000,
    ).catch(() => null);
    return withReadingLock(key + ":local", async () => {
      if (!this.signedIn()) throw new ApiError(401, "Account changed.");
      const latest = await this.cache.get<Cached>(key);
      if (
        !latest ||
        canonical(latest.record.progress) !== canonical(record.progress)
      )
        return latest ?? cached;
      const merged = remote
        ? mergeMarks(state, record, remote.settings)
        : { state, progress: record.progress };
      const updated = { ...record, progress: merged.progress };
      const changed =
        canonical(record.progress) !== canonical(updated.progress);
      if (changed && accept && !accept(updated, true)) return latest;
      const result = { ...latest, roaming: merged.state, record: updated };
      if (
        changed ||
        !latest.roaming ||
        latest.roaming.clock !== merged.state.clock
      )
        await this.putBook(record.document.id, result);
      return result;
    });
  }

  private async uploadMarks(cached: Cached): Promise<Cached> {
    const id = cached.record.document.id;
    const key = this.key(id);
    const state = await this.tracked(cached);
    if (cached.roaming && !state.dirty.length) return cached;
    // Persist the writer before sending. A lost response then retries the
    // same settings keys with the original edit timestamps.
    const saved = await withReadingLock(key + ":local", async () => {
      const latest = await this.cache.get<Cached>(key);
      if (!latest || latest.roaming) return latest;
      const seeded = { ...latest, roaming: state };
      await this.putBook(id, seeded);
      return seeded;
    });
    if (!saved?.roaming?.dirty.length) return saved ?? cached;
    const attempt = saved.roaming;
    try {
      for (const { key, value, at } of markWrites(attempt)) {
        if (!this.signedIn()) return saved;
        const row = await withRequestTimeout(() =>
          api.putSetting(key, value, at),
        );
        if (canonical(row.value) !== canonical(value)) return saved;
      }
    } catch {
      // Durable progress remains queued through outages and token expiry.
      return saved;
    }
    return withReadingLock(key + ":local", async () => {
      const latest = await this.cache.get<Cached>(key);
      if (
        !latest ||
        !this.signedIn() ||
        canonical(latest.roaming) !== canonical(attempt)
      )
        return latest ?? saved;
      const clean = { ...latest, roaming: { ...attempt, dirty: [] } };
      await this.putBook(id, clean);
      return clean;
    });
  }
  private serial<T>(id: string, fn: () => Promise<T>): Promise<T> {
    return withReadingLock(this.key(id), async () => {
      await episodeStorage?.restore(this.scope, this.cache);
      return fn();
    });
  }

  async cachedEpisodeTranscript(episodeKey: string, sidecarHash: string) {
    if (readingAccountScope() !== this.scope) return;
    await episodeStorage?.restore(this.scope, this.cache);
    let latest: ReadingRecord | undefined;
    const consider = (book: Cached) => {
      const record = book?.record;
      if (!Array.isArray(record?.document?.sentences)) return false;
      const source = record.document.source;
      if (
        source?.episodeKey === episodeKey &&
        source.sidecarHash === sidecarHash &&
        source.transcriptScope === "raw-track" &&
        (!latest || record.updatedAtMs > latest.updatedAtMs)
      )
        latest = record;
      return true;
    };
    if (this.cache.keys) {
      const books = this.prefix + "book:";
      const lookup = this.prefix + "raw-transcript:";
      const [bookKeys, hints] = await Promise.all([
        this.cache.keys(books),
        this.cache.keys(lookup),
      ]);
      const indexed = new Set<string>();
      const matches = new Set<string>();
      const wanted = transcriptLookup(episodeKey, sidecarHash);
      for (const hint of hints) {
        const split = hint.indexOf(":", lookup.length);
        if (split < 0) continue;
        const id = hint.slice(split + 1);
        indexed.add(id);
        if (hint.slice(lookup.length, split) === wanted) matches.add(id);
      }
      const missing: Array<[string, true]> = [];
      const visit = (id: string, book: Cached) => {
        if (consider(book) && !indexed.has(id))
          missing.push([this.transcriptKey(id, book.record.document), true]);
      };
      if (!hints.length && bookKeys.length && this.cache.scan) {
        // One cursor and one small index write for a pre-index library.
        await this.cache.scan<Cached>(books, (book) => {
          if (book?.record?.document) visit(book.record.document.id, book);
        });
      } else {
        for (const key of bookKeys) {
          const id = key.slice(books.length);
          if (indexed.has(id) && !matches.has(id)) continue;
          const book = await this.cache.get<Cached>(key);
          if (book) visit(id, book);
        }
      }
      if (missing.length) {
        try {
          if (this.cache.putMany) await this.cache.putMany(missing);
          else
            for (const [key, value] of missing)
              await this.cache.put(key, value);
        } catch {
          // Indexing is optional. Keep saved subtitles readable on a full disk.
        }
      }
    } else {
      await this.eachBook(consider);
    }
    if (readingAccountScope() === this.scope) return latest?.document.sentences;
  }

  private async eachBook(visit: (book: Cached) => void) {
    await episodeStorage?.restore(this.scope, this.cache);
    const prefix = this.prefix + "book:";
    if (this.cache.scan) return this.cache.scan<Cached>(prefix, visit);
    for (const book of await this.cache.all<Cached>(prefix)) visit(book);
  }

  async pendingChanges(): Promise<ReadingCheckpoint[]> {
    const pending: ReadingCheckpoint[] = [];
    if (!this.cache.keys || !this.cache.putMany) {
      await this.eachBook((book) => {
        const row = checkpoint(book);
        if (row.pending || row.progressPending) pending.push(row);
      });
      return pending;
    }
    await episodeStorage?.restore(this.scope, this.cache);
    const prefix = this.prefix + "checkpoint:";
    const keys = await this.cache.keys(this.prefix + "book:");
    const rows = await this.cache.all<ReadingCheckpoint>(prefix);
    const indexed = new Map(rows.map((row) => [row.id, row]));
    for (const key of keys) {
      const id = key.slice(this.key("").length);
      // Upgrade pre-index books once, without racing a reader checkpoint.
      const row =
        indexed.get(id) ??
        (await withReadingLock(key + ":local", async () => {
          const book = await this.cache.get<Cached>(key);
          if (!book) return;
          const meta = checkpoint(book);
          await this.cache.put(prefix + id, meta).catch(() => {});
          return meta;
        }));
      if (
        row &&
        (row.pending ||
          row.progressPending ||
          (row.captured && row.progressPending === undefined))
      )
        pending.push(row);
    }
    return pending;
  }

  async list(onCached?: (books: ReadingSummary[]) => void): Promise<{
    books: ReadingSummary[];
    offline: boolean;
    serviceMissing?: boolean;
    pending: number;
    candidates: ReadingSummary[];
    episodeSyncAvailable?: boolean;
  }> {
    // Start the cloud read while IndexedDB is opening. A long recording
    // can take longer to decode on a phone than the network round trip.
    let forbidden = false;
    const fetched = this.requestFn<{
      books: ReadingSummary[];
      capabilities?: string[];
    }>("", "GET", undefined, this.scope).then(
      (remote) => ({ ok: true as const, remote }),
      (error: unknown) => {
        forbidden = readingAccessDenied(error);
        return { ok: false as const, error };
      },
    );
    const index = await this.savedIndex();
    const indexed = new Map(index.map((book) => [book.id, book]));
    const cached: {
      book: ReadingSummary;
      pending: boolean;
      roaming?: ReadingMarks;
    }[] = [];
    const candidates: ReadingSummary[] = [];
    let previewed = false;
    await this.eachBook(({ record, pending, roaming }) => {
      const book = readingSummary(record);
      cached.push({ book, pending, roaming });
      if (
        (pending && (!roaming || getTranscriptSync().enabled)) ||
        roaming?.dirty.length
      )
        candidates.push(book);
      // Render a usable first screen without retaining the rest of the
      // library's sentence arrays. Every previewed row has been read.
      if (onCached && !forbidden && !previewed && cached.length === 8) {
        previewed = true;
        onCached(
          cached.map(({ book, pending }) => {
            const prior = indexed.get(book.id);
            return !pending && prior && prior.version >= book.version
              ? prior
              : book;
          }),
        );
      }
    });
    const summaries = (rows: ReadingSummary[], includeLocal: boolean) => {
      const books = new Map(rows.map((book) => [book.id, book]));
      for (const { book, pending } of cached) {
        const known = books.get(book.id);
        if (
          pending ||
          (known
            ? book.version > known.version
            : includeLocal || !!book.source || !!book.origin)
        )
          books.set(book.id, book);
      }
      return [...books.values()];
    };
    if (onCached && !forbidden) {
      const preview = summaries(index, true);
      if (preview.length) onCached(preview);
    }
    const result = await fetched;
    // One settings snapshot for the visible library, never a request for
    // each book. The local preview above does not wait on the network.
    if (!forbidden && this.signedIn() && cached.some((row) => row.roaming)) {
      const result = await withRequestTimeout(
        () => api.getSettings("readingShelf"),
        4000,
      ).catch(() => null);
      if (!this.signedIn()) throw new ApiError(401, "Account changed.");
      if (result) {
        const byPrefix = new Map<string, typeof result.settings>();
        for (const [key, value] of Object.entries(result.settings)) {
          if (!key.startsWith("rd1_")) continue;
          const prefix = key.slice(0, 37);
          const group = byPrefix.get(prefix) ?? {};
          group[key] = value;
          byPrefix.set(prefix, group);
        }
        for (const row of cached) {
          if (!row.roaming) continue;
          const group = byPrefix.get(row.roaming.prefix);
          if (!group) continue;
          const { progress } = mergeMarks(row.roaming, row.book, group);
          row.book = { ...row.book, progress };
          row.pending = true;
        }
      }
    }
    const queue = { pending: candidates.length, candidates };
    if (!result.ok) {
      if (!unavailable(result.error)) throw result.error;
      const serviceMissing = result.error instanceof ReadingServiceMissing;
      return {
        books: summaries(serviceMissing ? [] : index, true),
        offline: true,
        serviceMissing,
        ...queue,
      };
    }
    const { remote } = result;
    // A full offline cache must still allow reading the live shelf.
    await this.cache.put(this.prefix + "index", remote.books).catch(() => {});
    return {
      books: summaries(remote.books, false),
      episodeSyncAvailable:
        remote.capabilities?.includes("episode-reading-v1") ?? false,
      offline: false,
      ...queue,
    };
  }
  async open(
    id: string,
    acceptRemote?: (record: ReadingRecord, progressOnly?: boolean) => boolean,
  ): Promise<Cached> {
    return this.serial(id, async () => {
      const cached = await this.cache.get<Cached>(this.key(id));
      if (cached?.roaming && !this.signedIn())
        throw new ApiError(401, "Account changed.");
      if (
        cached &&
        capturedReading(cached.record.document) &&
        this.signedIn() &&
        (cached.pending || !getTranscriptSync().enabled)
      )
        return this.readMarks(cached, acceptRemote);
      if (cached?.pending) return cached;
      try {
        const record = await this.requestFn<ReadingRecord>(
          "/" + id,
          "GET",
          undefined,
          this.scope,
        );
        const result = await withReadingLock(
          this.key(id) + ":local",
          async () => {
            const latest = await this.cache.get<Cached>(this.key(id));
            if (latest?.pending) return latest;
            if (latest?.roaming) {
              // Only the document revision comes from the transcript route.
              // The progress snapshot has its own per-field clocks.
              const next = {
                ...latest,
                record: { ...record, progress: latest.record.progress },
              };
              await this.putBook(id, next);
              return next;
            }
            if (latest && acceptRemote && !acceptRemote(record)) return latest;
            await this.putBook(id, { record, pending: false });
            return { record, pending: false };
          },
        );
        return capturedReading(result.record.document) && this.signedIn()
          ? this.readMarks(result, acceptRemote)
          : result;
      } catch (e) {
        if (!cached && e instanceof ApiError && e.status === 0)
          throw new ApiError(0, "This book hasn’t downloaded yet.");
        if (!cached || !unavailable(e)) throw e;
        return withReadingLock(this.key(id) + ":local", async () => {
          const local = await this.cache.get<Cached>(this.key(id));
          if (!local) throw e;
          if (local.pending) return local;
          // Documents are immutable. The last library refresh can contain a
          // newer position even if the learner hasn't reopened the full book.
          const index = await this.savedIndex();
          const summary = index.find((book) => book.id === id);
          if (!summary || summary.version <= local.record.version) return local;
          const record = {
            document: local.record.document,
            progress: summary.progress,
            version: summary.version,
            updatedAtMs: summary.updatedAtMs,
          };
          if (acceptRemote && !acceptRemote(record)) return local;
          const restored = { record, pending: false };
          await this.putBook(id, restored);
          return restored;
        });
      }
    });
  }
  async add(
    document: ReadingDocument,
    audio?: Blob | StoredReadingAudio,
    initialProgress: ReadingProgress = emptyReadingProgress(),
  ): Promise<Cached> {
    validateReadingDocument(document);
    return this.serial(document.id, async () => {
      const existing = await this.cache.get<Cached>(this.key(document.id));
      if (
        existing &&
        canonical(existing.record.document) !== canonical(document)
      )
        throw new ApiError(
          409,
          "This document ID already has different content.",
        );
      if (audio) await this.setAudio(document.id, audio);
      if (existing) return this.flush(existing);
      const record: ReadingRecord = {
        document,
        progress: initialProgress,
        version: 0,
        updatedAtMs: Date.now(),
      };
      const next = { record, pending: true };
      await this.putBook(document.id, next);
      return this.flush(next, true);
    });
  }

  async save(
    id: string,
    progress: ReadingProgress,
    localOnly = false,
  ): Promise<Cached> {
    const write = async () => {
      const old = await this.cache.get<Cached>(this.key(id));
      if (!old) throw Error("Reading is not cached. Reopen it before saving.");
      if (localOnly && canonical(old.record.progress) === canonical(progress))
        return old;
      const next: Cached = {
        ...old,
        record: { ...old.record, progress, updatedAtMs: Date.now() },
        pending: true,
        lastAttempt: old.lastAttempt,
      };
      if (capturedReading(old.record.document) && this.signedIn()) {
        next.roaming = editMarks(
          await this.tracked(old),
          old.record.progress,
          progress,
          next.record.updatedAtMs,
        );
      }
      await this.putBook(id, next);
      return next;
    };
    if (localOnly) {
      await episodeStorage?.restore(this.scope, this.cache);
      return withReadingLock(this.key(id) + ":local", write);
    }
    return this.serial(id, async () =>
      this.flush(await withReadingLock(this.key(id) + ":local", write)),
    );
  }
  async sync(id: string, capabilities?: string[]): Promise<Cached> {
    return this.serial(id, async () => {
      const c = await this.cache.get<Cached>(this.key(id));
      if (!c) throw Error("Reading not found on this device.");
      return this.flush(c, false, capabilities);
    });
  }
  async syncAll(
    candidates?: ReadingSummary[] | ReadingCheckpoint[],
    privateOnly = false,
  ): Promise<boolean> {
    const pending = candidates ?? (await this.pendingChanges());
    const failures: string[] = [];
    let synced = false;
    let capabilities: string[] | undefined;
    for (const book of pending) {
      const captured =
        "captured" in book
          ? book.captured
          : !!book.source || book.origin === "device-capture";
      const uploadContent =
        captured && !privateOnly && getTranscriptSync().enabled;
      if (
        captured &&
        !uploadContent &&
        (!this.signedIn() ||
          ("progressPending" in book && book.progressPending === false))
      )
        continue;
      try {
        if (captured && this.signedIn()) {
          await this.serial(book.id, async () => {
            const cached = await this.cache.get<Cached>(this.key(book.id));
            if (cached) await this.uploadMarks(cached);
          });
          if (!uploadContent) continue;
        }
        if (captured && privateOnly) continue;
        // One capability check per batch, never one shelf GET per episode.
        if (uploadContent && !capabilities)
          capabilities = await this.capabilities();
        const result = await this.sync(book.id, capabilities);
        if (!result.pending) synced = true;
      } catch (e) {
        if (readingAccessDenied(e)) throw e;
        if (unavailable(e)) break;
        failures.push(
          ("title" in book ? book.title : "Reading") +
            ": " +
            (e instanceof Error ? e.message : String(e)),
        );
      }
    }
    if (failures.length) throw Error(failures.join("\n"));
    return synced;
  }

  private async capabilities() {
    const result = await this.requestFn<{ capabilities?: string[] }>(
      "",
      "GET",
      undefined,
      this.scope,
    );
    return result.capabilities ?? [];
  }

  private async flush(
    c: Cached,
    newImport = false,
    capabilities?: string[],
  ): Promise<Cached> {
    const captured = capturedReading(c.record.document);
    if (captured && this.signedIn()) c = await this.uploadMarks(c);
    if (!c.pending) return c;
    let record = c.record;
    // Only the opt-in path below can post a document.
    if (captured && !getTranscriptSync().enabled) return c;
    let creating = false;
    try {
      if (captured) {
        capabilities ??= await this.capabilities();
        // Do not send episode documents to an older server which would silently
        // strip their provenance. Keep the full local reading usable until
        // rollout.
        if (
          (record.document.source &&
            !capabilities.includes("episode-reading-v1")) ||
          (record.document.origin === "device-capture" &&
            !capabilities.includes("device-capture-reading-v1"))
        )
          return { record, pending: true };
      }
      if (captured && !getTranscriptSync().enabled) return c;
      if (record.version === 0) {
        creating = true;
        const created = await this.requestFn<ReadingRecord>(
          "",
          "POST",
          record.document,
          this.scope,
        );
        creating = false;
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
        await withReadingLock(
          this.key(record.document.id) + ":local",
          async () => {
            const latest = await this.cache.get<Cached>(
              this.key(record.document.id),
            );
            if (
              latest &&
              canonical(latest.record.progress) !== canonical(c.record.progress)
            )
              record = { ...record, progress: latest.record.progress };
            await this.putBook(record.document.id, {
              record,
              pending: true,
            });
          },
        );
      }
      if (captured && !getTranscriptSync().enabled)
        return { record, pending: true };
      let saved: ReadingRecord;
      try {
        saved = await this.requestFn<ReadingRecord>(
          "/" + record.document.id,
          "PUT",
          { expectedVersion: record.version, progress: record.progress },
          this.scope,
        );
      } catch (e) {
        if (e instanceof ApiError && e.status === 409 && c.lastAttempt) {
          const remote = await this.requestFn<ReadingRecord>(
            "/" + record.document.id,
            "GET",
            undefined,
            this.scope,
          );
          const committed =
            remote.version === c.lastAttempt.version + 1 &&
            canonical(remote.progress) === canonical(c.lastAttempt.progress);
          if (!committed) throw e;
          if (canonical(remote.progress) === canonical(record.progress)) {
            saved = remote;
          } else {
            record = { ...record, version: remote.version };
            try {
              if (captured && !getTranscriptSync().enabled)
                return { record, pending: true };
              saved = await this.requestFn<ReadingRecord>(
                "/" + record.document.id,
                "PUT",
                { expectedVersion: record.version, progress: record.progress },
                this.scope,
              );
            } catch (retryError) {
              if (unavailable(retryError)) await this.rememberAttempt(record);
              throw retryError;
            }
          }
        } else {
          if (unavailable(e)) await this.rememberAttempt(record);
          throw e;
        }
      }
      return withReadingLock(
        this.key(record.document.id) + ":local",
        async () => {
          const latest = await this.cache.get<Cached>(
            this.key(record.document.id),
          );
          const changed =
            latest &&
            canonical(latest.record.progress) !== canonical(record.progress);
          const clean: Cached = changed
            ? {
                record: {
                  ...saved,
                  progress: latest.record.progress,
                  updatedAtMs: latest.record.updatedAtMs,
                },
                pending: true,
              }
            : { record: saved, pending: false };
          await this.putBook(record.document.id, clean);
          return clean;
        },
      );
    } catch (e) {
      if (
        newImport &&
        creating &&
        e instanceof ApiError &&
        [400, 413, 422].includes(e.status)
      ) {
        const id = record.document.id;
        await withReadingLock(this.key(id) + ":local", async () => {
          const latest = await this.cache.get<Cached>(this.key(id));
          // Never roll back a previously accepted offline import, or a
          // checkpoint edited while this first POST was in flight.
          if (
            !latest ||
            latest.record.updatedAtMs !== record.updatedAtMs ||
            canonical(latest.record.progress) !== canonical(record.progress)
          )
            return;
          if (record.document.source)
            await episodeStorage?.remove(this.scope, id);
          await this.cache.delete?.(this.key(id));
          await this.cache.delete?.(this.prefix + "checkpoint:" + id);
          await this.cache.delete?.(this.transcriptKey(id, record.document));
          await this.cache.delete?.(this.prefix + "audio:" + id);
        });
      }
      if (!unavailable(e)) throw e;
      return (
        (await this.cache.get<Cached>(this.key(record.document.id))) ?? {
          record,
          pending: true,
        }
      );
    }
  }
  private async rememberAttempt(record: ReadingRecord): Promise<void> {
    await withReadingLock(this.key(record.document.id) + ":local", async () => {
      const latest = await this.cache.get<Cached>(this.key(record.document.id));
      await this.putBook(record.document.id, {
        record: {
          ...record,
          progress: latest?.record.progress ?? record.progress,
        },
        pending: true,
        lastAttempt: { version: record.version, progress: record.progress },
      });
    });
  }
  /**
   * Conflict resolution is explicit. Do not silently overwrite a newer device.
   */
  async useCloudVersion(id: string): Promise<ReadingRecord> {
    return this.serial(id, async () => {
      const r = await this.requestFn<ReadingRecord>(
        "/" + id,
        "GET",
        undefined,
        this.scope,
      );
      await this.putBook(id, { record: r, pending: false });
      return r;
    });
  }
  async hasAudio(id: string): Promise<boolean> {
    const key = this.prefix + "audio:" + id;
    // IndexedDB checks the key without materializing hundreds of MB of audio.
    return this.cache.has
      ? this.cache.has(key)
      : (await this.cache.get(key)) !== undefined;
  }
  async localAudioIds(ids: readonly string[]): Promise<Set<string>> {
    const prefix = this.prefix + "audio:";
    if (this.cache.keys) {
      const keys = await this.cache.keys(prefix);
      return new Set(keys.map((key) => key.slice(prefix.length)));
    }
    const local = new Set<string>();
    await Promise.all(
      ids.map(async (id) => {
        if (await this.hasAudio(id)) local.add(id);
      }),
    );
    return local;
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
  async setAudio(id: string, audio: Blob | StoredReadingAudio): Promise<void> {
    await this.cache.put(
      this.prefix + "audio:" + id,
      audio instanceof Blob
        ? { bytes: await audio.arrayBuffer(), type: audio.type }
        : audio,
    );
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
  try {
    return await withRequestTimeout(async (signal) => {
      let response: Response;
      try {
        response = await api.fetchRaw(`${api.baseUrl}/v2/reading${path}`, {
          method,
          signal,
          // The repository reconciles offline records against a versioned
          // index. A cached HTTP 200 would masquerade as fresh cloud progress.
          cache: "no-store",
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
      if (!response.ok) {
        const detail = await response.json().catch(() => null);
        if (response.status === 404 || response.status === 405) {
          if (path === "")
            throw new ReadingServiceMissing(
              response.status,
              "This server does not provide Reading sync.",
            );
          // A deployed Reading API returns a JSON error for a missing book.
          // A blank router 404 can also mean that the whole API is absent.
          if (!detail?.error) await readingRequest("", "GET", undefined, scope);
        }
        throw new ApiError(
          response.status,
          detail?.error ?? "Could not sync reading.",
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

import { withRequestTimeout } from "./requestTimeout";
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
import {
  capturedReading,
  editMarks,
  mergeMarks,
  type ReadingMarks,
} from "./readingMarks";
import {
  type Cached,
  withReadingLock,
  canonical,
  readingAccessDenied,
  unavailable,
  ReadingServiceMissing,
} from "./reading/progress";
import {
  episodeStorage,
  type StoredReadingAudio,
} from "./reading/audioStorage";
import { SyncedReadingStorage } from "./reading/SyncedReadingStorage";

export { type ReadingCache, IndexedReadingCache } from "./reading/cache";
export {
  type EpisodeReadingStorage,
  configureEpisodeReadingStorage,
  type StoredReadingAudio,
  type ReadingAudioSource,
  type ReadingAudioStorage,
  configureReadingAudioStorage,
} from "./reading/audioStorage";
export {
  readingAccountScope,
  withReadingLock,
  reconcileReadingProgress,
  readingAccessDenied,
  type CachedReading,
  storeReadingCopy,
} from "./reading/progress";

export class ReadingRepository extends SyncedReadingStorage {
  async listCached(): Promise<{ books: ReadingSummary[]; pending: number }> {
    const index = new Map(
      (await this.savedIndex()).map((book) => [book.id, book]),
    );
    const books: ReadingSummary[] = [];
    let pending = 0;
    await this.eachBook(({ record, pending: dirty, roaming }) => {
      const book = readingSummary(record);
      const prior = index.get(book.id);
      books.push(
        !dirty && prior && prior.version > book.version ? prior : book,
      );
      if (dirty || roaming?.dirty.length) pending++;
    });
    return { books, pending };
  }

  async list(
    onCached?: (books: ReadingSummary[]) => void,
    onOnlineTitles?: (books: ReadingSummary[]) => void,
  ): Promise<{
    books: ReadingSummary[];
    /** Cached titles without local text. Never expose as readable books. */
    onlineOnly?: ReadingSummary[];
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
    const savedIds = new Set(cached.map(({ book }) => book.id));
    const downloaded = index.filter(({ id }) => savedIds.has(id));
    const onlineOnly = index.filter(({ id }) => !savedIds.has(id));
    if (!forbidden && onlineOnly.length) onOnlineTitles?.(onlineOnly);
    if (onCached && !forbidden) {
      const preview = summaries(downloaded, true);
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
        books: summaries(serviceMissing ? [] : downloaded, true),
        onlineOnly: serviceMissing ? [] : onlineOnly,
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
    await episodeStorage?.restore(this.scope, this.cache);
    const pending = await this.cache.get<Cached>(this.key(id));
    if (
      pending?.pending &&
      !pending.roaming &&
      !capturedReading(pending.record.document)
    )
      return pending;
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
            if (
              latest?.pending ||
              (latest && latest.record.version > record.version)
            )
              return latest;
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
        if (!unavailable(e)) throw e;
        return withReadingLock(this.key(id) + ":local", async () => {
          const local = await this.cache.get<Cached>(this.key(id));
          if (!local) {
            if (e instanceof ApiError && e.status === 0)
              throw new ApiError(0, "This book hasn’t downloaded yet.");
            throw e;
          }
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
      if (
        !existing &&
        !capturedReading(document) &&
        new Blob([JSON.stringify(document)]).size > 16 * 1024 * 1024
      )
        throw Error("Converted reading exceeds 16 MB. Split it before import.");
      if (audio) await this.setAudio(document.id, audio);
      if (existing) return this.flush(existing);
      const record: ReadingRecord = {
        document,
        progress: initialProgress,
        version: 0,
        updatedAtMs: Date.now(),
      };
      const next = { record, pending: true, bookmarkBase: [] };
      await this.putBook(document.id, next);
      return this.flush(next, true);
    });
  }

  async save(
    id: string,
    update:
      | ReadingProgress
      | ((current: Readonly<ReadingProgress>) => ReadingProgress),
    baselineOrLocal?: { current: ReadingProgress } | boolean,
    mode: "checkpoint" | "sync" = "sync",
  ): Promise<Cached> {
    const baseline =
      typeof baselineOrLocal === "object" ? baselineOrLocal : undefined;
    const localOnly = baselineOrLocal === true || mode === "checkpoint";
    const write = async () => {
      const old = await this.cache.get<Cached>(this.key(id));
      if (!old) throw Error("Reading is not cached. Reopen it before saving.");
      const progress =
        typeof update === "function" ? update(old.record.progress) : update;
      if (
        baseline &&
        canonical(baseline.current) !== canonical(old.record.progress)
      ) {
        if (canonical(progress) === canonical(baseline.current))
          return { book: old, sync: false };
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
        (localOnly || baseline) &&
        canonical(old.record.progress) === canonical(progress)
      )
        return { book: old, sync: old.pending };
      const next: Cached = {
        ...old,
        record: { ...old.record, progress, updatedAtMs: Date.now() },
        pending: true,
        lastAttempt: old.lastAttempt,
      };
      if (!capturedReading(old.record.document) && !old.pending)
        next.bookmarkBase = old.record.progress.bookmarks;
      if (capturedReading(old.record.document) && this.signedIn()) {
        // Once a transcript has been uploaded its position and bookmarks
        // travel in the revision-scoped settings outbox. Sending the same
        // move through the document API too can replay a stale revision.
        next.pending =
          old.pending ||
          old.record.version === 0 ||
          progress.archived !== old.record.progress.archived ||
          progress.audioFileId !== old.record.progress.audioFileId;
        next.roaming = editMarks(
          await this.tracked(old),
          old.record.progress,
          progress,
          next.record.updatedAtMs,
        );
      }
      await this.putBook(id, next);
      if (baseline) baseline.current = progress;
      return { book: next, sync: true };
    };
    if (localOnly) await episodeStorage?.restore(this.scope, this.cache);
    const saved = await withReadingLock(this.key(id) + ":local", write);
    return localOnly || !saved.sync ? saved.book : this.sync(id);
  }
}

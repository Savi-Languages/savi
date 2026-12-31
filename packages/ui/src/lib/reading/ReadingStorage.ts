import { sampleLines } from "../recommendationSample";
import { withRequestTimeout } from "../requestTimeout";
import { api } from "../instances";
import { ApiError } from "../api";
import {
  emptyReadingProgress,
  type ReadingDocument,
  type ReadingProgress,
  type ReadingRecord,
  type ReadingSummary,
} from "../reading";
import {
  capturedReading,
  editMarks,
  markWrites,
  mergeMarks,
  newMarks,
  positionRevision,
  type ReadingMarks,
} from "../readingMarks";
import {
  readingAccountScope,
  transcriptLookup,
  type Cached,
  storeReadingCopy,
  withReadingLock,
  canonical,
  type ReadingCheckpoint,
  checkpoint,
} from "./progress";
import { type ReadingCache, IndexedReadingCache } from "./cache";
import {
  configuredAudioStorage,
  episodeStorage,
  type StoredReadingAudio,
  type ReadingAudioSource,
} from "./audioStorage";
import { readingRequest } from "./request";

export abstract class ReadingStorage {
  protected prefix: string;
  constructor(
    readonly scope = readingAccountScope(),
    readonly cache: ReadingCache = new IndexedReadingCache(),
    protected readonly requestFn = readingRequest,
    private readonly audioStorage = configuredAudioStorage,
  ) {
    this.prefix = `account:${scope}:`;
  }
  protected key(id: string) {
    return this.prefix + "book:" + id;
  }
  protected transcriptKey(id: string, document: ReadingDocument) {
    const source = document.source;
    const digest =
      source?.transcriptScope === "raw-track"
        ? transcriptLookup(source.episodeKey, source.sidecarHash)
        : "-";
    return this.prefix + "raw-transcript:" + digest + ":" + id;
  }
  protected async putBook(id: string, cached: Cached) {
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
  protected async savedIndex(): Promise<ReadingSummary[]> {
    const index = await this.cache.get<ReadingSummary[]>(this.prefix + "index");
    return Array.isArray(index) ? index : [];
  }
  protected signedIn() {
    try {
      return this.scope === readingAccountScope();
    } catch {
      return false;
    }
  }

  protected async tracked(book: Cached): Promise<ReadingMarks> {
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

  private async liveMarks(fresh: true | "after-pending") {
    const result = await withRequestTimeout(
      () => api.getSettings("readingMarks", { fresh }),
      4000,
    );
    // Native storage can supply an offline snapshot even for a fresh GET.
    // It cannot confirm a choice or authorize overwriting another position.
    if (result.offline)
      throw new ApiError(0, "Reconnect to check both positions.");
    return result.settings;
  }

  // Never keep a network lock across a local checkpoint. Commit the new
  // state only if the reader has not moved while we were waiting.
  protected async readMarks(
    cached: Cached,
    accept?: (record: ReadingRecord, progressOnly?: boolean) => boolean,
  ): Promise<Cached> {
    const { record } = cached;
    const key = this.key(record.document.id);
    const state = await this.tracked(cached);
    const remote = await this.liveMarks(true).catch(() => null);
    return withReadingLock(key + ":local", async () => {
      if (!this.signedIn()) throw new ApiError(401, "Account changed.");
      const latest = await this.cache.get<Cached>(key);
      if (
        !latest ||
        canonical(latest.record.progress) !== canonical(record.progress)
      )
        return latest ?? cached;
      const merged = remote
        ? mergeMarks(state, record, remote)
        : {
            state: { ...state, seenPosition: state.seenPosition ?? "" },
            progress: record.progress,
          };
      const updated = { ...record, progress: merged.progress };
      const changed =
        canonical(record.progress) !== canonical(updated.progress);
      if (changed && accept && !accept(updated, true)) return latest;
      const result = { ...latest, roaming: merged.state, record: updated };
      if (
        changed ||
        !latest.roaming ||
        latest.roaming.clock !== merged.state.clock ||
        latest.roaming.seenPosition !== merged.state.seenPosition ||
        latest.roaming.dirty.length !== merged.state.dirty.length
      )
        await this.putBook(record.document.id, result);
      return result;
    });
  }

  protected async checkMarks(record: ReadingRecord, marks: ReadingMarks) {
    if (!this.signedIn()) throw new ApiError(401, "Account changed.");
    const settings = await this.liveMarks("after-pending");
    if (!this.signedIn()) throw new ApiError(401, "Account changed.");
    return mergeMarks(marks, record, settings);
  }

  protected async confirmMarks(
    before: Cached,
    roaming: ReadingMarks,
    progress: ReadingProgress,
  ) {
    const id = before.record.document.id;
    const key = this.key(id);
    return withReadingLock(key + ":local", async () => {
      const latest = await this.cache.get<Cached>(key);
      if (!this.signedIn() || canonical(latest) !== canonical(before))
        throw Error("Your place changed. Check the latest positions.");
      const next = {
        ...before,
        record: { ...before.record, progress, updatedAtMs: roaming.clock },
        roaming,
      };
      await this.putBook(id, next);
      return next;
    });
  }

  protected async uploadMarks(cached: Cached): Promise<Cached> {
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
    const moving = attempt.dirty.includes(-1);
    if (moving) {
      const checked = await this.checkMarks(saved.record, attempt).catch(
        () => null,
      );
      // A failed read cannot authorize replacing another offline position.
      if (!checked) return saved;
      if (checked.confirmed)
        return this.confirmMarks(saved, checked.state, checked.progress);
      if (checked.conflict)
        throw new ApiError(
          409,
          "Progress changed on another device. Check both positions.",
        );
    }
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
      const clean = {
        ...latest,
        roaming: {
          ...attempt,
          dirty: [],
          seenPosition: moving
            ? positionRevision(attempt)
            : attempt.seenPosition,
          seenAt: moving ? attempt.position?.[0] : attempt.seenAt,
        },
      };
      await this.putBook(id, clean);
      return clean;
    });
  }
  protected serial<T>(id: string, fn: () => Promise<T>): Promise<T> {
    return withReadingLock(this.key(id), async () => {
      await episodeStorage?.restore(this.scope, this.cache);
      return fn();
    });
  }

  async cachedRecord(id: string) {
    if (!this.signedIn()) throw Error("Account changed. Reopen Search.");
    const saved = await this.cache.get<Cached>(this.key(id));
    if (!this.signedIn()) throw Error("Account changed. Reopen Search.");
    return saved?.record.document.id === id ? saved.record : undefined;
  }

  async cachedDocument(id: string) {
    return (await this.cachedRecord(id))?.document;
  }

  async recommendationSample(id: string, sentence?: number) {
    const empty = { words: new Set<string>(), speed: 0 };
    if (readingAccountScope() !== this.scope) return empty;
    const cached = await this.cache.get<Cached>(this.key(id));
    const doc = cached?.record.document;
    if (!doc || doc.id !== id || readingAccountScope() !== this.scope)
      return empty;
    // The shelf can have newer synced progress than the saved document.
    const start = sentence ?? cached?.record.progress.sentence ?? 0;
    if (!Number.isInteger(start) || start < 0 || start >= doc.sentences.length)
      return empty;
    return sampleLines(doc.sentences.slice(start, start + 20), doc.lang);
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

  protected async eachBook(visit: (book: Cached) => void) {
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
          await this.cache.put(prefix + id, meta).catch(() => {
            // Use the computed checkpoint even if the index cannot be cached.
          });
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
  async hasAudio(id: string): Promise<boolean> {
    const key = this.prefix + "audio:" + id;
    if (this.audioStorage && (await this.audioStorage.has(this.scope, id)))
      return true;
    // IndexedDB checks the key without materializing hundreds of MB of audio.
    return this.cache.has
      ? this.cache.has(key)
      : (await this.cache.get(key)) !== undefined;
  }
  async localAudioIds(ids: readonly string[]): Promise<Set<string>> {
    const prefix = this.prefix + "audio:";
    if (this.cache.keys && !this.audioStorage) {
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
    return withReadingLock(this.prefix + "audio:" + id, () =>
      this.readAudio(id),
    );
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
    return withReadingLock(this.prefix + "audio:" + id, () =>
      this.resolveAudioSource(id),
    );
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
  restoreAudio(id: string, downloaded: Blob, check = () => {}): Promise<Blob> {
    return withReadingLock(this.prefix + "audio:" + id, async () => {
      check();
      const local = await this.readAudio(id);
      check();
      if (local) return local;
      await this.writeAudio(id, downloaded);
      return downloaded;
    });
  }
  setAudio(id: string, audio: Blob | StoredReadingAudio): Promise<void> {
    return withReadingLock(this.prefix + "audio:" + id, () =>
      this.writeAudio(id, audio),
    );
  }
  audioRevision(id: string) {
    return withReadingLock(this.prefix + "audio:" + id, () =>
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
  removeLocalAudio(id: string): Promise<void> {
    return withReadingLock(this.prefix + "audio:" + id, () =>
      this.deleteAudio(id),
    );
  }
  removeAudio(id: string): Promise<void> {
    return this.removeLocalAudio(id);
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

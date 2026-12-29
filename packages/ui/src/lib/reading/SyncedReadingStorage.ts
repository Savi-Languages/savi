import { ApiError } from "../api";
import {
  emptyReadingProgress,
  type ReadingRecord,
  type ReadingSummary,
} from "../reading";
import { getTranscriptSync } from "../transcriptSyncSettings";
import { capturedReading } from "../readingMarks";
import {
  type Cached,
  withReadingLock,
  canonical,
  type ReadingCheckpoint,
  readingAccessDenied,
  unavailable,
  reconcileReadingProgress,
} from "./progress";
import { episodeStorage } from "./audioStorage";
import { ReadingStorage } from "./ReadingStorage";

export abstract class SyncedReadingStorage extends ReadingStorage {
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

  protected async flush(
    c: Cached,
    newImport = false,
    capabilities?: string[],
    original = c.record.progress,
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
            // The PUT acknowledges the snapshot written here. This can include
            // server progress restored by POST or an edit made during creation.
            original = record.progress;
            await this.putBook(record.document.id, {
              record,
              pending: true,
            });
          },
        );
      }
      if (captured && !getTranscriptSync().enabled)
        return { record, pending: true };
      const id = record.document.id;
      const path = "/" + id + "?compact=true";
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
        await this.rememberAttempt(record);
        if (captured && !getTranscriptSync().enabled)
          return (await this.cache.get<Cached>(this.key(id))) ?? c;
        saved = await this.requestFn<Ack>(
          path,
          "PUT",
          { expectedVersion: record.version, progress: record.progress },
          this.scope,
        );
      }
      const ack: ReadingRecord = { ...saved, document: record.document };
      return withReadingLock(
        this.key(record.document.id) + ":local",
        async () => {
          const latest = await this.cache.get<Cached>(
            this.key(record.document.id),
          );
          const changed =
            latest && canonical(latest.record.progress) !== canonical(original);
          const clean: Cached = changed
            ? {
                record: {
                  ...ack,
                  progress: latest.record.progress,
                  updatedAtMs: latest.record.updatedAtMs,
                },
                pending: true,
              }
            : { record: ack, pending: false };
          await this.putBook(record.document.id, clean);
          return clean;
        },
      );
    } catch (e) {
      if (
        newImport &&
        !captured &&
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
          await this.removeLocalAudio(id);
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
          ...(latest?.record ?? record),
          version: record.version,
        },
        pending: true,
        lastAttempt: { version: record.version, progress: record.progress },
      });
    });
  }
  /**
   * Conflict resolution is explicit. Do not silently overwrite a newer device.
   */
  async previewProgress(id: string): Promise<ReadingRecord> {
    return this.requestFn<ReadingRecord>(
      "/" + id,
      "GET",
      undefined,
      this.scope,
    );
  }

  async resolvePlace(
    local: ReadingRecord,
    remote: ReadingRecord,
    choice: "device" | "cloud",
  ): Promise<ReadingRecord> {
    const id = local.document.id;
    return this.serial(id, async () => {
      const cached = await this.cache.get<Cached>(this.key(id));
      if (
        !cached ||
        remote.document.id !== id ||
        canonical(cached.record.progress) !== canonical(local.progress)
      )
        throw Error("Your place changed. Check the latest positions.");
      const selected = choice === "cloud" ? remote : local;
      const progress = {
        ...remote.progress,
        sentence: selected.progress.sentence,
        audioMs: selected.progress.audioMs,
        lastReadAtMs: selected.progress.lastReadAtMs,
        finished: selected.progress.finished,
        bookmarks: Array.from(
          new Set([...remote.progress.bookmarks, ...local.progress.bookmarks]),
        ).sort((a, b) => a - b),
      };
      if (canonical(progress) === canonical(remote.progress)) {
        const latest = await this.previewProgress(id);
        return withReadingLock(this.key(id) + ":local", async () => {
          const current = await this.cache.get<Cached>(this.key(id));
          if (
            latest.version !== remote.version ||
            canonical(current?.record.progress) !== canonical(local.progress)
          )
            throw Error("Your place changed. Check the latest positions.");
          await this.putBook(id, {
            ...cached,
            record: latest,
            pending: false,
            lastAttempt: undefined,
          });
          return latest;
        });
      }
      const result = await this.flush(
        {
          ...cached,
          record: { ...remote, progress },
          pending: true,
          lastAttempt: undefined,
        },
        false,
        undefined,
        local.progress,
      );
      if (result.pending) throw Error("Could not sync. Check both positions.");
      return result.record;
    });
  }

  async useCloudVersion(id: string): Promise<ReadingRecord> {
    const key = this.key(id);
    // Capture the user's choice before waiting behind any network retries.
    const baseline = withReadingLock(key + ":local", () =>
      this.cache.get<Cached>(key),
    );
    return this.serial(id, async () => {
      const before = await baseline;
      const r = await this.requestFn<ReadingRecord>(
        "/" + id,
        "GET",
        undefined,
        this.scope,
      );
      return withReadingLock(key + ":local", async () => {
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
        await this.putBook(id, next);
        return next.record;
      });
    });
  }
}

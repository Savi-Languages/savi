import { withRequestTimeout } from "../requestTimeout";
import { api } from "../instances";
import { ApiError } from "../api";
import {
  checkReadingBookmarkCount,
  type ReadingDocument,
  type ReadingProgress,
  emptyReadingProgress,
  type ReadingRecord,
  type ReadingSummary,
} from "../reading";
import { getTranscriptSync } from "../transcriptSyncSettings";
import {
  capturedReading,
  editMarks,
  markWrites,
  newMarks,
  positionRevision,
} from "../readingMarks";
import {
  type Cached,
  withReadingLock,
  canonical,
  type ReadingCheckpoint,
  readingAccessDenied,
  unavailable,
  mergeBookmarks,
  reconcileReadingProgress,
} from "./progress";
import { episodeStorage } from "./audioStorage";
import { ReadingStorage } from "./ReadingStorage";

export abstract class SyncedReadingStorage extends ReadingStorage {
  async sync(id: string, mode?: string[] | "progress-only"): Promise<Cached> {
    return this.serial(id, async () => {
      const c = await this.cache.get<Cached>(this.key(id));
      if (!c) throw Error("Reading not found on this device.");
      // Reader events can precede the account's consent refresh. Leave
      // transcript uploads to the account sync, even with a cached opt-in.
      if (mode === "progress-only" && capturedReading(c.record.document))
        return this.signedIn() ? this.uploadMarks(c) : c;
      return this.flush(c, false, Array.isArray(mode) ? mode : undefined);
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
    resolvingFrom?: ReadingProgress,
  ): Promise<Cached> {
    let original = resolvingFrom ?? c.record.progress;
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
              bookmarkBase: created.progress.bookmarks,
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
      let acknowledgedBookmarks: number[] | undefined;
      if (c.lastAttempt?.resolvingFrom) {
        const attempt = c.lastAttempt;
        const remote = await this.previewProgress(id);
        if (
          remote.version !== attempt.version + 1 ||
          canonical(remote.progress) !== canonical(attempt.progress)
        )
          throw new ApiError(
            409,
            "Progress changed on another device. Check both positions.",
          );
        // A checkpoint made after a lost reply belongs on top of the
        // confirmed choice, not on the pre-resolution device position.
        original = c.lastAttempt.resolvingFrom;
        saved = remote;
      } else if (c.lastAttempt) {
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
          else {
            acknowledgedBookmarks = remote.progress.bookmarks;
            record = { ...record, version: remote.version };
          }
        }
      }
      if (!saved) {
        await this.rememberAttempt(
          record,
          resolvingFrom,
          acknowledgedBookmarks,
        );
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
                  progress: reconcileReadingProgress(
                    ack.progress,
                    original,
                    latest.record.progress,
                  ),
                  updatedAtMs: latest.record.updatedAtMs,
                },
                pending: true,
                bookmarkBase: ack.progress.bookmarks,
              }
            : {
                record: ack,
                pending: false,
                ...(resolvingFrom || c.lastAttempt?.resolvingFrom
                  ? { bookmarkBase: c.bookmarkBase }
                  : {}),
              };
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
  private async rememberAttempt(
    record: ReadingRecord,
    resolvingFrom?: ReadingProgress,
    acknowledgedBookmarks?: number[],
  ): Promise<void> {
    await withReadingLock(this.key(record.document.id) + ":local", async () => {
      const latest = await this.cache.get<Cached>(this.key(record.document.id));
      if (
        resolvingFrom &&
        (!this.signedIn() ||
          !latest ||
          canonical(latest.record.document) !== canonical(record.document) ||
          canonical(latest.record.progress) !== canonical(resolvingFrom))
      )
        throw Error("Your place changed. Check the latest positions.");
      await this.putBook(record.document.id, {
        record:
          resolvingFrom && latest
            ? latest.record
            : { ...(latest?.record ?? record), version: record.version },
        pending: true,
        bookmarkBase: acknowledgedBookmarks ?? latest?.bookmarkBase,
        lastAttempt: {
          version: record.version,
          progress: record.progress,
          resolvingFrom,
        },
      });
    });
  }
  /**
   * Conflict resolution is explicit. Do not silently overwrite a newer device.
   */
  async previewProgress(id: string): Promise<ReadingRecord> {
    if (!this.signedIn()) throw Error("Account changed.");
    const remote = await this.requestFn<ReadingRecord>(
      "/" + id,
      "GET",
      undefined,
      this.scope,
    );
    const cached = await this.cache.get<Cached>(this.key(id));
    if (!this.signedIn()) throw Error("Account changed.");
    if (
      !cached ||
      !remote ||
      remote.document.id !== id ||
      canonical(cached.record.document) !== canonical(remote.document) ||
      !remote.document.sentences[remote.progress.sentence]
    )
      throw Error("Reading changed. Reopen the current edition.");
    return remote;
  }

  async comparePlaces(document: ReadingDocument) {
    if (!this.signedIn()) throw Error("Account changed.");
    const cached = await this.cache.get<Cached>(this.key(document.id));
    if (!this.signedIn()) throw Error("Account changed.");
    if (
      !cached ||
      canonical(document) !== canonical(cached.record.document) ||
      !document.sentences[cached.record.progress.sentence]
    )
      throw Error("Reading changed. Reopen the current edition.");
    const local = cached.record;
    if (capturedReading(document) && cached.roaming) {
      const marks = await this.checkMarks(local, cached.roaming);
      if (marks.conflict && marks.remote && marks.revision) {
        return {
          local,
          remote: {
            ...local,
            progress: marks.remote,
            markRevision: marks.revision,
          },
        };
      }
      if (!getTranscriptSync().enabled)
        throw Error("Your place changed. Reopen this book.");
    }
    return { local, remote: await this.previewProgress(document.id) };
  }

  // Private transcripts use numeric settings under a per-revision key.
  // Resolve through those same rows without requesting the document.
  private async resolveMarks(
    local: ReadingRecord,
    remote: ReadingRecord,
    revision: string,
    selected: ReadingProgress,
  ) {
    const id = local.document.id;
    const key = this.key(id);
    const cached = await this.cache.get<Cached>(key);
    if (
      !cached?.roaming ||
      canonical(local.document) !== canonical(cached.record.document) ||
      canonical(remote.document) !== canonical(local.document) ||
      cached.roaming.prefix !== (await newMarks(local.document)).prefix
    )
      throw Error("Reading changed. Reopen the current edition.");
    const marks = cached.roaming;
    const checked = await this.checkMarks(cached.record, marks);
    const samePlace = (progress: ReadingProgress) =>
      progress.sentence === selected.sentence &&
      progress.audioMs === selected.audioMs &&
      progress.finished === selected.finished;
    const acknowledged =
      checked.remote &&
      samePlace(checked.remote) &&
      checked.revision === positionRevision(marks);
    if (checked.confirmed && samePlace(checked.progress))
      return (await this.confirmMarks(cached, checked.state, checked.progress))
        .record;
    if (
      !marks.dirty.length &&
      acknowledged &&
      samePlace(cached.record.progress)
    )
      return cached.record;
    if (
      !checked.remote ||
      checked.revision !== revision ||
      canonical(checked.remote) !== canonical(remote.progress) ||
      canonical(cached.record.progress) !== canonical(local.progress)
    )
      throw Error("Your place changed. Check the latest positions.");
    const progress = {
      ...checked.progress,
      sentence: selected.sentence,
      audioMs: selected.audioMs,
      finished: selected.finished,
    };
    const decided = editMarks(
      { ...checked.state, seenAt: checked.state.clock },
      { ...progress, sentence: -1 },
      progress,
      Date.now(),
    );
    const before = {
      ...cached,
      roaming: { ...marks, choosing: decided.position },
    };
    await withReadingLock(key + ":local", async () => {
      const latest = await this.cache.get<Cached>(key);
      if (!this.signedIn() || canonical(latest) !== canonical(cached))
        throw Error("Your place changed. Check the latest positions.");
      await this.putBook(id, before);
    });
    // A position is the final acknowledgement. Retrying bookmarks writes
    // identical rows with their original timestamps.
    const writes = markWrites(decided);
    writes.sort(
      (a, b) => Number(a.key.endsWith("_p")) - Number(b.key.endsWith("_p")),
    );
    for (const { key, value, at } of writes) {
      if (!this.signedIn()) throw Error("Account changed.");
      const row = await withRequestTimeout(() =>
        api.putSetting(key, value, at),
      );
      if (row.value !== value)
        throw Error("Your place changed. Check both positions.");
    }
    const after = await this.checkMarks(local, before.roaming);
    if (!after.confirmed)
      throw Error("Your place changed. Check the latest positions.");
    return (await this.confirmMarks(before, after.state, after.progress))
      .record;
  }

  async resolvePlace(
    local: ReadingRecord,
    remote: ReadingRecord & { markRevision?: string },
    choice: "device" | "cloud",
  ): Promise<ReadingRecord> {
    const id = local.document.id;
    return this.serial(id, async () => {
      if (!this.signedIn()) throw Error("Account changed.");
      if (remote.markRevision)
        return this.resolveMarks(
          local,
          remote,
          remote.markRevision,
          (choice === "device" ? local : remote).progress,
        );
      const latest = await this.previewProgress(id);
      const cached = await this.cache.get<Cached>(this.key(id));
      if (!this.signedIn()) throw Error("Account changed.");
      if (
        !cached ||
        canonical(local.document) !== canonical(latest.document) ||
        canonical(remote.document) !== canonical(latest.document) ||
        canonical(cached.record.document) !== canonical(latest.document)
      )
        throw Error("Reading changed. Reopen the current edition.");
      const selected = choice === "cloud" ? remote : local;
      const progress = {
        ...remote.progress,
        sentence: selected.progress.sentence,
        audioMs: selected.progress.audioMs,
        audioFileId: selected.progress.audioFileId,
        lastReadAtMs: selected.progress.lastReadAtMs,
        finished: selected.progress.finished,
        // Older pending records lack a base. Preserve both sets in that case.
        bookmarks: mergeBookmarks(
          remote.progress.bookmarks,
          !cached.pending &&
            cached.record.version === local.version &&
            canonical(cached.record.progress) === canonical(local.progress)
            ? local.progress.bookmarks
            : (cached.bookmarkBase ?? []),
          local.progress.bookmarks,
        ).sort((a, b) => a - b),
      };
      checkReadingBookmarkCount(
        remote.progress.bookmarks.length,
        progress.bookmarks.length,
      );
      const unchanged =
        latest.version === remote.version &&
        canonical(latest.progress) === canonical(remote.progress);
      const matches = canonical(latest.progress) === canonical(progress);
      const confirmed =
        matches &&
        !cached.pending &&
        cached.record.version === latest.version &&
        canonical(cached.record.progress) === canonical(progress);
      const alreadySaved =
        matches &&
        latest.version === remote.version + 1 &&
        (confirmed ||
          (cached.lastAttempt?.version === remote.version &&
            canonical(cached.lastAttempt.progress) === canonical(progress)));
      if (
        (!unchanged && !alreadySaved) ||
        (canonical(cached.record.progress) !== canonical(local.progress) &&
          !confirmed)
      )
        throw Error("Your place changed. Check the latest positions.");
      if (matches) {
        return withReadingLock(this.key(id) + ":local", async () => {
          const current = await this.cache.get<Cached>(this.key(id));
          if (
            !this.signedIn() ||
            !current ||
            canonical(current.record) !== canonical(cached.record)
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
      if (!this.signedIn()) throw Error("Account changed.");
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
                bookmarkBase: r.progress.bookmarks,
              }
            : { record: r, pending: false };
        await this.putBook(id, next);
        return next.record;
      });
    });
  }
}

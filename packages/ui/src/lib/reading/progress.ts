import { api } from "../instances";
import { ApiError } from "../api";
import type { ReadingRecord, ReadingProgress } from "./document";
import { capturedReading, type ReadingMarks } from "../readingMarks";
import type { ReadingCache } from "./cache";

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
    .catch(() => {
      // The previous caller receives its error. Keep the next task runnable.
    })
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
    .catch(() => {
      // The returned promise reports errors. This chain handles cleanup only.
    });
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
  merged.bookmarks = mergeBookmarks(
    cloud.bookmarks,
    before.bookmarks,
    current.bookmarks,
  );
  return merged;
}

export function mergeBookmarks(
  cloud: number[],
  before: number[],
  current: number[],
) {
  const old = new Set(before);
  const now = new Set(current);
  const bookmarks = new Set(cloud);
  for (const index of old) if (!now.has(index)) bookmarks.delete(index);
  for (const index of now) if (!old.has(index)) bookmarks.add(index);
  return [...bookmarks];
}

export function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v).sort(([a], [b]) => a.localeCompare(b)),
        )
      : v,
  );
}
export class ReadingServiceMissing extends ApiError {}
export function readingAccessDenied(error: unknown) {
  return error instanceof ApiError && [401, 403].includes(error.status);
}
export const unavailable = (e: unknown) =>
  e instanceof ReadingServiceMissing ||
  (e instanceof ApiError && (e.status === 0 || e.status >= 500));
export function transcriptLookup(episodeKey: string, sidecarHash: string) {
  return encodeURIComponent(JSON.stringify([episodeKey, sidecarHash]));
}
export interface CachedReading {
  record: ReadingRecord;
  // pending belongs to the legacy document/version API. Progress has
  // its own persistent outbox, including when transcripts stay private.
  roaming?: ReadingMarks;
  pending: boolean;
  // The last synced passage indices, for applying only this device's edits.
  // Retain through an immediate repeat of a confirmed position choice.
  bookmarkBase?: number[];
  lastAttempt?: {
    version: number;
    progress: ReadingProgress;
    // A choice can differ from both copies. Keep the original checkpoint
    // until the server confirms the exact choice, even across a restart.
    resolvingFrom?: ReadingProgress;
  };
}
export type Cached = CachedReading;
export interface ReadingCheckpoint {
  id: string;
  captured: boolean;
  pending: boolean;
  progressPending?: boolean;
}
export function checkpoint({
  record,
  pending,
  roaming,
}: Cached): ReadingCheckpoint {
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
      await cache.delete?.(index).catch(() => {
        // A later sync can rebuild the index if storage is unavailable.
      });
    }
  }
  await cache.put(key, book);
}

import { api, daemonApi, positions, queue } from "./instances";
import { readingAccountScope, ReadingRepository } from "./readingRepository";
import {
  getTranscriptSync,
  loadTranscriptSync,
} from "./transcriptSyncSettings";
import type { DrainResult } from "./offlineQueue";
import { withRequestTimeout } from "./requestTimeout";

export async function pendingProgress() {
  const repository = new ReadingRepository();
  const [books, activity] = await Promise.all([
    repository.pendingChanges(),
    queue.count(),
  ]);
  if (repository.scope !== readingAccountScope())
    throw Error("Account changed");
  const deviceOnly = getTranscriptSync().enabled
    ? 0
    : books.filter((book) => book.captured).length;
  return {
    activity,
    reading: books.filter(
      (book) =>
        !book.captured ||
        getTranscriptSync().enabled ||
        book.progressPending !== false,
    ).length,
    listening: positions.pendingCount(),
    deviceOnly,
  };
}

async function syncReading(repository: ReadingRepository) {
  const pending = await repository.pendingChanges();
  if (!pending.length || repository.scope !== readingAccountScope()) return;
  // A different device may have turned transcript uploads off while this
  // one was disconnected. Verify first, and fail closed if unreachable.
  if (pending.some((book) => book.captured)) {
    try {
      await withRequestTimeout(() => loadTranscriptSync(api));
    } catch {
      // An unresponsive settings request cannot block ordinary books or
      // authorize a transcript upload using a previous session's choice.
      if (repository.scope === readingAccountScope())
        await repository.syncAll(pending, true);
      throw Error("Could not verify transcript settings");
    }
  }
  if (repository.scope === readingAccountScope())
    await repository.syncAll(pending);
}

const runs = new Map<string, Promise<DrainResult>>();
const listeners = new Set<() => void>();
export function onProgressSync(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Each queue owns its retry policy. A failed activity upload must not
 * prevent a bookmark or resume point reaching a second device. */
export async function syncAccountProgress() {
  const scope = readingAccountScope();
  const running = runs.get(scope);
  if (running) return running;
  const run = Promise.allSettled([
    withRequestTimeout(() => queue.drain(api, daemonApi), 30_000),
    positions.retryPending(),
    syncReading(new ReadingRepository(scope)),
  ])
    .then((results) => {
      if (scope !== readingAccountScope()) throw Error("Account changed");
      const [activity, listening, reading] = results;
      if (
        activity.status === "rejected" ||
        listening.status === "rejected" ||
        reading.status === "rejected"
      )
        throw Error("Some changes could not sync.");
      return activity.value;
    })
    .finally(() => {
      runs.delete(scope);
      for (const listener of listeners) listener();
    });
  runs.set(scope, run);
  return run;
}

export function startProgressSync() {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const sync = () => {
    void syncAccountProgress().catch(() => {
      // Each store retains unacknowledged changes for the next attempt.
    });
  };
  const wake = () => {
    if (document.hidden) return;
    clearTimeout(timer);
    timer = setTimeout(sync, 250);
  };
  sync();
  window.addEventListener("online", wake);
  document.addEventListener("visibilitychange", wake);
  return () => {
    clearTimeout(timer);
    window.removeEventListener("online", wake);
    document.removeEventListener("visibilitychange", wake);
  };
}

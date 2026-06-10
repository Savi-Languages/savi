// App-wide singletons (module-level, never recreated on re-render — same
// posture as ondoku's audioPlayer singleton).

import { ApiClient } from "./api";
import { OfflineQueue, createQueueStore } from "./offlineQueue";

export const api = new ApiClient();
export const queue = new OfflineQueue(createQueueStore());

/**
 * Fire-and-forget drain. Safe to call after every enqueue and on 'online':
 * OfflineQueue.drain is single-flight and stops on the first failure, so
 * spamming this is cheap.
 */
export function drainSoon(): void {
  void queue.drain(api).catch(() => {
    // Daemon unreachable — events stay queued for the next drain.
  });
}

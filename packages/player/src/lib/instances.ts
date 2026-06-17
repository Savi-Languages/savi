// App-wide singletons (module-level, never recreated on re-render — same
// posture as ondoku's audioPlayer singleton).

import { ApiClient } from "./api";
import { EpisodeCache } from "./episodeCache";
import { OfflineQueue, createQueueStore } from "./offlineQueue";
import { PlaybackPositions } from "./playbackPosition";

export const api = new ApiClient();
export const queue = new OfflineQueue(createQueueStore());

/** Per-episode resume points (localStorage), so a reload picks up where the
 *  listener left off instead of restarting at 0. */
export const positions = new PlaybackPositions();

/**
 * Offline episode downloads (Cache API). baseUrl/token are read per call so
 * settings changes apply without a reload; `caches` is absent in non-secure
 * contexts (plain-http LAN dev), where downloads degrade to unavailable.
 */
export const episodeCache = new EpisodeCache({
  cacheStorage: () => (typeof caches !== "undefined" ? caches : null),
  fetchFn: (input, init) => fetch(input, init),
  getBaseUrl: () => api.baseUrl,
  getToken: () => api.token,
});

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

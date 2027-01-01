// App-wide singletons (module-level, never recreated on re-render — same
// posture as ondoku's audioPlayer singleton).

import { accountSubject } from "./accountSubject";
import { ApiClient } from "./api";
import { DriveClient } from "./drive";
import { EpisodeCache } from "./episodeCache";
import { OfflineQueue, createQueueStore } from "./offlineQueue";
import { trackAnalyticsEvent } from "./analytics";
import { noticeMissingRoute, PlaybackPositions } from "./playbackPosition";

// TWO backends. `api` = the CLOUD (words report + mark-known — the source of
// truth). `daemonApi` = the LOCAL DAEMON (re-listen: episodes, audio,
// synthesis, takes, and the heard/flag playback events). The desktop host
// points daemonApi at its embedded daemon; on web it stays unconfigured until
// the cloud-audio PR gives re-listen a cloud source. Keeping them separate is
// why an episodes failure now names the daemon and a words failure names the
// cloud.
export const api = new ApiClient();
// Own storage namespace — sharing keys with `api` clobbered the daemon's LAN
// token with the cloud JWT (daemon then 401'd every re-listen call).
export const daemonApi = new ApiClient({ storagePrefix: "savi.daemon." });
export const queue = new OfflineQueue(
  createQueueStore(),
  () => {
    try {
      return accountSubject(api.token);
    } catch {
      return null;
    }
  },
  () => {
    try {
      return JSON.stringify([
        new URL(api.baseUrl).origin,
        accountSubject(api.token),
      ]);
    } catch {
      return null;
    }
  },
);

/** The user's own Google Drive, for audio sync. The access token is minted by
 *  the cloud broker (`api.getDriveToken`) and held only in memory. The desktop
 *  host swaps in the Tauri fetch (googleapis.com is on its allowlist); web uses
 *  the browser's fetch (Drive v3 supports CORS). */
export const drive = new DriveClient({
  mintToken: () => api.getDriveToken(),
  fetchFn: (input, init) => fetch(input, init),
});

/** Per-episode resume points, so a reload picks up where the listener left off
 *  instead of restarting at 0. Local storage first; the cloud copy (LWW) lets
 *  another device pick up from here too. */
export const positions = new PlaybackPositions(undefined, {
  remote: noticeMissingRoute(
    {
      get: (key) => api.getPlaybackPosition(key),
      put: (key, row, opts) => api.putPlaybackPosition(key, row, opts),
    },
    () => {
      // Resume still works on each device; only the cross-device half is off.
      // Most likely the cloud is older than this app — compare /v2/info.
      console.warn(
        "savi: playback positions are NOT syncing across devices — the " +
          "cloud has no /v2/playback-positions (HTTP 404). " +
          "Resume works per device only. Check /v2/info: the cloud is " +
          "probably older than this app (a PR web preview talks to the " +
          "live cloud).",
      );
      trackAnalyticsEvent({
        event: "playback_position_sync_unavailable",
        properties: { status: 404 },
      });
    },
  ),
});

/**
 * Offline episode downloads (Cache API). Audio lives on the daemon, so
 * baseUrl/token come from daemonApi (read per call so settings changes apply
 * without a reload); `caches` is absent in non-secure contexts (plain-http LAN
 * dev), where downloads degrade to unavailable.
 */
function downloadOwner() {
  try {
    // Only a device-local random label is shared with the worker.
    const key =
      "savi.downloads:" +
      JSON.stringify([api.baseUrl, accountSubject(api.token)]);
    const current = localStorage.getItem(key);
    if (current && /^[0-9a-f-]{36}$/.test(current)) return current;
    const owner = crypto.randomUUID();
    localStorage.setItem(key, owner);
    return owner;
  } catch {
    return undefined;
  }
}
if (typeof navigator !== "undefined") {
  navigator.serviceWorker?.addEventListener("message", (event) => {
    if (
      event.data?.type === "SAVI_DOWNLOAD_OWNER" &&
      event.source &&
      event.source === navigator.serviceWorker.controller
    )
      event.ports[0]?.postMessage({ owner: downloadOwner() });
  });
}
export const episodeCache = new EpisodeCache({
  searchOwner: downloadOwner,
  cacheStorage: () => (typeof caches !== "undefined" ? caches : null),
  fetchFn: (input, init) => fetch(input, init),
  getBaseUrl: () => daemonApi.baseUrl,
  getToken: () => daemonApi.token,
});

/**
 * Fire-and-forget drain. Safe to call after every enqueue and on 'online':
 * OfflineQueue.drain is single-flight and stops on transient failures;
 * permanent heard-ID conflicts stay queued without blocking later events.
 * Routes markKnown → cloud, heard/flag → daemon.
 */
export function drainSoon(): void {
  // Both the periodic retry and per-grade writes reach this entry point.
  // Resume on the existing online listener, leaving pending events intact.
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;
  void import("./reviewRetirement")
    .then((module) => module.drainVocabularyRetirements())
    .catch(() => {
      // Persisted source deletions remain pending until their cloud receipt
      // arrives.
    });
  void queue.drain(api, daemonApi).catch(() => {
    // A backend was unreachable — events stay queued for the next drain.
  });
}

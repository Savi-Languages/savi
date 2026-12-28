// Episode download cache — the app-side half of offline playback.
//
// downloadEpisode() fetches the sidecar JSON and the FULL audio file with
// the Authorization header (a normal fetch can send headers; the <audio>
// element cannot) and puts both into a per-episode cache via the Cache API
// directly. The service worker therefore never needs the token: it only
// READS these caches and serves range slices out of them.
//
// Cache layout (one cache per episode, so removal is a single delete):
//   cache name : "savi-episode-<id>" — keyed by EPISODE ID, never by token
//   entries : <baseUrl>/v2/episodes/<id> (sidecar JSON)
//                <baseUrl>/v2/episodes/<id>/audio  (full 200 audio body)
//
// Keys are normalized by construction: downloadEpisode builds them from
// baseUrl + path with NO query string, so no ?token= can ever appear in a
// cache key. Lookups (here and in src/sw.ts) go through matchByPathname,
// which compares pathnames only — this both ignores any query on the
// incoming request (the <audio> src carries ?token=) and keeps downloads
// readable if the configured baseUrl origin later changes.

import type { EpisodeSummary, Sidecar } from "./types";

export const EPISODE_CACHE_PREFIX = "savi-episode-";

export function episodeCacheName(episodeId: string): string {
  return EPISODE_CACHE_PREFIX + episodeId;
}

export function episodeIdFromCacheName(cacheName: string): string | null {
  return cacheName.startsWith(EPISODE_CACHE_PREFIX)
    ? cacheName.slice(EPISODE_CACHE_PREFIX.length)
    : null;
}

export function sidecarPath(episodeId: string): string {
  return `/v2/episodes/${encodeURIComponent(episodeId)}`;
}

export function audioPath(episodeId: string): string {
  return `${sidecarPath(episodeId)}/audio`;
}

/**
 * Find a cached response whose request URL has exactly this pathname,
 * regardless of origin or query string. Episode caches hold two entries,
 * so the scan is trivial.
 */
export async function matchByPathname(
  cache: Cache,
  pathname: string,
): Promise<Response | undefined> {
  for (const key of await cache.keys()) {
    if (new URL(key.url).pathname === pathname) return cache.match(key);
  }
  return undefined;
}

// ── EpisodeCache ─────────────────────────────────────────────────────────

export interface EpisodeCacheDeps {
  /**
   * Lazy: Cache API is missing in node and in non-secure (plain-http) contexts.
   */
  cacheStorage(): CacheStorage | null;
  fetchFn: typeof fetch;
  getBaseUrl(): string;
  getToken(): string | null;
}

export class EpisodeCache {
  constructor(private readonly deps: EpisodeCacheDeps) {}

  /** False on plain-http dev or browsers without the Cache API. */
  get available(): boolean {
    return this.deps.cacheStorage() !== null;
  }

  private requireCaches(): CacheStorage {
    const cs = this.deps.cacheStorage();
    if (!cs)
      throw new Error("Offline downloads need a secure (HTTPS) context.");
    return cs;
  }

  /**
   * Fetch both responses before changing a download. If the audio write
   * fails, restore the previous metadata alongside the untouched audio.
   */
  async downloadEpisode(
    episodeId: string,
    captureId?: string | null,
    revision?: number | null,
  ): Promise<void> {
    const cs = this.requireCaches();
    const base = this.deps.getBaseUrl();
    const token = this.deps.getToken();
    const headers: Record<string, string> = token
      ? { authorization: `Bearer ${token}` }
      : {};

    // token-free keys by construction
    const sidecarUrl = base + sidecarPath(episodeId);
    const audioUrl = base + audioPath(episodeId);

    const cache = await cs.open(episodeCacheName(episodeId));
    const keys = await cache.keys();
    const existing = (path: string) =>
      keys.find((key) => new URL(key.url).pathname === path);
    const sidecar = existing(sidecarPath(episodeId));
    const audio = existing(audioPath(episodeId));
    const previous = sidecar && audio && (await cache.match(sidecar));
    let wroteMetadata = false;
    try {
      const sidecarRes = await this.deps.fetchFn(sidecarUrl, {
        headers,
        cache: "reload",
      });
      if (!sidecarRes.ok) {
        throw new Error(`Sidecar download failed: HTTP ${sidecarRes.status}`);
      }
      const audioRes = await this.deps.fetchFn(audioUrl, {
        headers,
        cache: "reload",
      });
      if (!audioRes.ok) {
        throw new Error(`Audio download failed: HTTP ${audioRes.status}`);
      }
      if (audioRes.status !== 200) {
        // The SW range-serves out of this body — a partial (206) response
        // must never be cached as if it were the whole file.
        throw new Error(`Audio download was partial: HTTP ${audioRes.status}`);
      }
      const metadata = new Headers(sidecarRes.headers);
      if (captureId)
        metadata.set("x-savi-capture", encodeURIComponent(captureId));
      if (revision) metadata.set("x-savi-revision", String(revision));
      const snapshot = new Response(sidecarRes.body, { headers: metadata });
      await cache.put(sidecar ?? new Request(sidecarUrl), snapshot);
      wroteMetadata = true;
      await cache.put(audio ?? new Request(audioUrl), audioRes);
    } catch (e) {
      if (!previous) await cs.delete(episodeCacheName(episodeId));
      else if (wroteMetadata && sidecar) await cache.put(sidecar, previous);
      throw e;
    }
  }

  /** True only when BOTH the sidecar and the audio entry are present. */
  async isDownloaded(episodeId: string): Promise<boolean> {
    const cs = this.deps.cacheStorage();
    if (!cs) return false;
    if (!(await cs.has(episodeCacheName(episodeId)))) return false;
    const cache = await cs.open(episodeCacheName(episodeId));
    const sidecar = await matchByPathname(cache, sidecarPath(episodeId));
    const audio = await matchByPathname(cache, audioPath(episodeId));
    return sidecar !== undefined && audio !== undefined;
  }

  async saved(episodeId: string, kind: "audio" | "sidecar") {
    if (await this.isDownloaded(episodeId)) {
      const cache = await this.requireCaches().open(
        episodeCacheName(episodeId),
      );
      const path = kind === "audio" ? audioPath : sidecarPath;
      const res = await matchByPathname(cache, path(episodeId));
      if (res?.ok) return res;
    }
    throw Error("Saved recording unavailable. Retry the download.");
  }

  async removeDownload(episodeId: string): Promise<boolean> {
    const cs = this.deps.cacheStorage();
    if (!cs) return false;
    return cs.delete(episodeCacheName(episodeId));
  }

  /** Ids of episodes with a COMPLETE download (partial caches are skipped). */
  async listDownloaded(): Promise<string[]> {
    const cs = this.deps.cacheStorage();
    if (!cs) return [];
    const ids: string[] = [];
    for (const name of await cs.keys()) {
      const id = episodeIdFromCacheName(name);
      if (id !== null && (await this.isDownloaded(id))) ids.push(id);
    }
    return ids.sort();
  }

  /**
   * EpisodeSummary rows reconstructed from cached sidecars — lets the
   * episode list render downloaded episodes when /v2/episodes is
   * unreachable. Mirrors the daemon's summary derivation (durationMs =
   * last line's endMs). Episodes with unreadable sidecars are skipped.
   */
  async listDownloadedSummaries(): Promise<EpisodeSummary[]> {
    const cs = this.deps.cacheStorage();
    if (!cs) return [];
    const summaries: EpisodeSummary[] = [];
    for (const id of await this.listDownloaded()) {
      try {
        const cache = await cs.open(episodeCacheName(id));
        const res = await matchByPathname(cache, sidecarPath(id));
        if (!res) continue;
        const sidecar = (await res.json()) as Sidecar;
        const stamp = Number(res.headers.get("x-savi-revision"));
        const capture = res.headers.get("x-savi-capture");
        summaries.push({
          id,
          ...(stamp > 0 ? { createdAtMs: stamp } : {}),
          ...(capture ? { captureId: decodeURIComponent(capture) } : {}),
          title: sidecar.title,
          lang: sidecar.lang,
          lineCount: sidecar.lines.length,
          durationMs:
            sidecar.lines.length > 0
              ? sidecar.lines[sidecar.lines.length - 1].endMs
              : 0,
          // Take count isn't cached offline; the dashboard needs the daemon
          // anyway, so default to 1 (no chip) when listing downloaded episodes.
          takeCount: 1,
        });
      } catch {
        // Corrupt entry — leave it out rather than break the whole list.
      }
    }
    return summaries;
  }
}

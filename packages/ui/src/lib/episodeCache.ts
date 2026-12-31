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
//                <baseUrl>/v2/episodes/<id>/audio  (first saved audio)
// On refresh the sidecar names a new audio generation, written in full
// before that sidecar is published. Legacy copies need no migration.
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

const generationHeader = "x-savi-audio-generation";
const generationPath = (id: string, generation: string) =>
  sidecarPath(id) + "/saved/" + generation + "/audio";

function matchesCapture(sidecar: Response, captureId?: string | null) {
  const saved = sidecar.headers.get("x-savi-capture");
  return !saved || !captureId || saved === encodeURIComponent(captureId);
}

/** Both app and service worker must serve a committed audio/transcript pair. */
export async function savedPair(
  storage: CacheStorage,
  id: string,
  captureId?: string | null,
  owner?: () => string | undefined | Promise<string | undefined>,
) {
  const name = episodeCacheName(id);
  if (!(await storage.has(name))) return;
  const cache = await storage.open(name);
  // A refresh may retire the first generation between these two reads.
  for (let attempt = 0; attempt < 2; attempt++) {
    const sidecar = await matchByPathname(cache, sidecarPath(id));
    if (sidecar?.status !== 200 || !matchesCapture(sidecar, captureId)) return;
    const generation = sidecar.headers.get(generationHeader);
    if (generation && !/^[0-9a-f-]{36}$/.test(generation)) return;
    const audio = await matchByPathname(
      cache,
      generation ? generationPath(id, generation) : audioPath(id),
    );
    if (audio?.status === 200) {
      const tag = sidecar.headers.get("x-savi-search-owner");
      if (tag && tag !== (await owner?.())) return;
      return { sidecar, audio };
    }
  }
}

const writers = new Map<string, Promise<unknown>>();
function writeEpisode<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const name = episodeCacheName(id);
  if (typeof navigator !== "undefined" && navigator.locks)
    return navigator.locks.request(name, fn);
  const previous = writers.get(name) ?? Promise.resolve();
  const job = previous.then(fn, fn);
  writers.set(name, job);
  const done = () => {
    if (writers.get(name) === job) writers.delete(name);
  };
  void job.then(done, done);
  return job;
}

// Chunked transfers may have no Content-Length. Inspect the staged response
// without buffering a second copy of a potentially large recording.
async function checkAudio(cache: Cache, audio: Request) {
  const reader = (await cache.match(audio))?.body?.getReader();
  if (reader) {
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value.byteLength) return;
      }
    } finally {
      void reader.cancel().catch(() => {
        // A failed stream can reject cancellation with the original error.
      });
    }
  }
  throw Error("The downloaded recording is empty.");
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
  searchOwner?(): string | undefined;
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

  // Called inside the episode lock, including for removals without a
  // capture id. A hidden copy must never look like an empty slot to a writer.
  private async checkOwner(
    storage: CacheStorage,
    id: string,
    owner: string | undefined,
    capture?: string | null,
    revision?: number | null,
  ) {
    const name = episodeCacheName(id);
    const saved = (await storage.has(name))
      ? await matchByPathname(await storage.open(name), sidecarPath(id))
      : undefined;
    const tag = saved?.headers.get("x-savi-search-owner");
    if ((tag && tag !== owner) || owner !== this.deps.searchOwner?.())
      throw Error("Use the original profile to manage this download.");
    // A refresh can finish while the removal confirmation is open. A null
    // revision identifies an old unversioned copy. Omitted means unchecked.
    const stamp = Number(saved?.headers.get("x-savi-revision")) || null;
    if (
      saved &&
      (!matchesCapture(saved, capture) ||
        (revision !== undefined && stamp !== revision))
    )
      throw Error("The download changed. Refresh before removing it.");
  }

  /** Commit with a single metadata write after staging the complete audio. */
  async downloadEpisode(
    episodeId: string,
    captureId?: string | null,
    revision?: number | null,
  ): Promise<void> {
    const cs = this.requireCaches();
    const base = this.deps.getBaseUrl();
    const token = this.deps.getToken();
    const owner = this.deps.searchOwner?.();
    const headers: Record<string, string> = token
      ? { authorization: `Bearer ${token}` }
      : {};

    // token-free keys by construction
    const sidecarUrl = base + sidecarPath(episodeId);
    const audioUrl = base + audioPath(episodeId);

    const check = () => {
      if (
        base !== this.deps.getBaseUrl() ||
        token !== this.deps.getToken() ||
        owner !== this.deps.searchOwner?.()
      )
        throw Error("Connection changed during download. Try again.");
    };
    return writeEpisode(episodeId, async () => {
      await this.checkOwner(cs, episodeId, owner);
      check();
      const sidecarRes = await this.deps.fetchFn(sidecarUrl, {
        headers,
        cache: "reload",
      });
      if (sidecarRes.status !== 200) {
        throw new Error(`Sidecar download failed: HTTP ${sidecarRes.status}`);
      }
      check();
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
      const text = await sidecarRes.text();
      if (!Array.isArray(JSON.parse(text)?.lines))
        throw Error("The downloaded transcript is invalid.");
      if (!audioRes.body || audioRes.headers.get("content-length") === "0")
        throw Error("The downloaded recording is empty.");
      check();
      const name = episodeCacheName(episodeId);
      const cache = await cs.open(name);
      const keys = await cache.keys();
      const path = sidecarPath(episodeId);
      const sidecar = keys.find((k) => new URL(k.url).pathname === path);
      const generation = keys.length ? crypto.randomUUID() : undefined;
      const audio = new Request(
        generation ? base + generationPath(episodeId, generation) : audioUrl,
      );
      const metadata = new Headers(sidecarRes.headers);
      metadata.delete("x-savi-search-owner");
      if (owner) metadata.set("x-savi-search-owner", owner);
      metadata.delete("x-savi-capture");
      metadata.delete("x-savi-revision");
      metadata.delete(generationHeader);
      if (generation) metadata.set(generationHeader, generation);
      if (captureId)
        metadata.set("x-savi-capture", encodeURIComponent(captureId));
      if (revision) metadata.set("x-savi-revision", String(revision));
      try {
        await cache.put(audio, audioRes);
        await checkAudio(cache, audio);
        check();
        await cache.put(
          sidecar ?? new Request(sidecarUrl),
          new Response(text, { headers: metadata }),
        );
      } catch (error) {
        if (!keys.length) await cs.delete(name);
        else await cache.delete(audio).catch(() => false);
        throw error;
      }
      // Old and interrupted versions are now unreachable. A cleanup error
      // must not roll back the newly published pair.
      for (const key of keys) {
        const old = new URL(key.url).pathname;
        if (old === audioPath(episodeId) || old.startsWith(path + "/saved/"))
          await cache.delete(key).catch(() => false);
      }
    });
  }

  /** True only when BOTH the sidecar and the audio entry are present. */
  async isDownloaded(episodeId: string): Promise<boolean> {
    const cs = this.deps.cacheStorage();
    const owner = this.deps.searchOwner?.();
    const pair = cs && (await savedPair(cs, episodeId, null, () => owner));
    return !!pair && this.deps.searchOwner?.() === owner;
  }

  async saved(
    episodeId: string,
    kind: "audio" | "sidecar",
    captureId?: string | null,
  ) {
    const cs = this.deps.cacheStorage();
    const owner = this.deps.searchOwner?.();
    const pair = cs && (await savedPair(cs, episodeId, captureId, () => owner));
    if (pair && this.deps.searchOwner?.() === owner) return pair[kind];
    throw Error("Saved recording unavailable. Retry the download.");
  }

  async removeDownload(
    episodeId: string,
    captureId?: string | null,
    revision?: number | null,
  ): Promise<boolean> {
    const cs = this.deps.cacheStorage();
    if (!cs) return false;
    const owner = this.deps.searchOwner?.();
    return writeEpisode(episodeId, async () => {
      await this.checkOwner(cs, episodeId, owner, captureId, revision);
      return cs.delete(episodeCacheName(episodeId));
    });
  }

  /** Ids of episodes with a COMPLETE download (partial caches are skipped). */
  async listDownloaded(): Promise<string[]> {
    const owner = this.deps.searchOwner?.();
    const cs = this.deps.cacheStorage();
    if (!cs) return [];
    const ids: string[] = [];
    for (const name of await cs.keys()) {
      const id = episodeIdFromCacheName(name);
      if (id !== null && (await savedPair(cs, id, null, () => owner)))
        ids.push(id);
    }
    return owner === this.deps.searchOwner?.() ? ids.sort() : [];
  }

  /**
   * EpisodeSummary rows reconstructed from cached sidecars — lets the
   * episode list render downloaded episodes when /v2/episodes is
   * unreachable. Mirrors the daemon's summary derivation (durationMs =
   * last line's endMs). Episodes with unreadable sidecars are skipped.
   */
  // Only newly attributed downloads can enter account-scoped search.
  // Existing anonymous copies remain playable through Downloads.
  async searchPair(id: string, capture?: string | null) {
    const owner = this.deps.searchOwner?.();
    const storage = this.deps.cacheStorage();
    const pair =
      owner &&
      storage &&
      (await savedPair(storage, id, capture, this.deps.searchOwner));
    if (
      !pair ||
      pair.sidecar.headers.get("x-savi-search-owner") !== owner ||
      this.deps.searchOwner?.() !== owner
    )
      throw Error("Download unavailable for this profile.");
    return pair;
  }

  async listDownloadedSummaries(searchOnly = false): Promise<EpisodeSummary[]> {
    const owner = this.deps.searchOwner?.();
    const cs = this.deps.cacheStorage();
    if (!cs) return [];
    const summaries: EpisodeSummary[] = [];
    for (const name of (await cs.keys()).sort()) {
      const id = episodeIdFromCacheName(name);
      if (id === null) continue;
      try {
        const res = (await savedPair(cs, id, null, () => owner))?.sidecar;
        if (!res) continue;
        if (
          searchOnly &&
          (!owner || res.headers.get("x-savi-search-owner") !== owner)
        )
          continue;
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
    return owner === this.deps.searchOwner?.() ? summaries : [];
  }
}

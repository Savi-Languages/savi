// savi player service worker — offline-first shell + downloaded-episode serving.
//
// BUILD: compiled by a second Vite pass (vite.sw.config.ts) into a single
// self-contained classic-script IIFE at dist/sw.js — no Workbox, no runtime
// deps, no import statements in the output (registered WITHOUT
// {type:"module"} for maximum iOS Safari compatibility). The precache list
// and cache version are injected at build time via `define` from the main
// build's Vite manifest.
//
// ROUTING (GET only — POSTs pass through untouched; the app's offlineQueue
// owns write buffering and the SW must never intercept or re-order it):
//   /v2/episodes/<id>/audio  → if episode cache has the full body, serve
//                               real 206 range slices from it (iOS <audio>
//                               sends Range requests — see rangeResponse.ts);
//                               otherwise plain network passthrough.
//   /v2/*                    → network-first; offline fallback to the cached
//                               sidecar for downloaded episodes (and refresh
//                               the cached sidecar on successful fetches).
//   same-origin /assets/*     → cache-first (Vite content-hashes these).
//   same-origin navigations   → network-first with cached-shell fallback.
//   everything else           → untouched (falls through to the network).
//
// Episode caches ("savi-episode-<id>") are written by src/lib/episodeCache.ts
// with token-free keys; lookups here match by pathname, so ?token= on <audio>
// requests never reaches a cache key. Shell caches are versioned by content
// hash; activate deletes stale shell caches but NEVER episode caches.

import { driveAudioFileId } from "./lib/driveAudioPath";
import { driveAudioHeaders, planDriveRange, upstreamRangeHeader } from "./lib/driveRange";
import { audioPath, episodeCacheName, matchByPathname, sidecarPath } from "./lib/episodeCache";
import { buildRangeResponse } from "./lib/rangeResponse";

// Injected by vite.sw.config.ts `define`.
declare const __PRECACHE_MANIFEST__: string[];
declare const __SW_VERSION__: string;

// tsconfig uses lib DOM (the app side); lib.webworker conflicts with it, so
// the handful of worker-global shapes used here are declared locally.
interface ExtendableEventLike extends Event {
  waitUntil(promise: Promise<unknown>): void;
}
interface FetchEventLike extends ExtendableEventLike {
  readonly request: Request;
  respondWith(response: Response | Promise<Response>): void;
}
interface SwGlobal {
  addEventListener(type: "install" | "activate", listener: (e: ExtendableEventLike) => void): void;
  addEventListener(type: "fetch", listener: (e: FetchEventLike) => void): void;
  addEventListener(type: "message", listener: (e: MessageEvent) => void): void;
  skipWaiting(): Promise<void>;
  clients: { claim(): Promise<void> };
  caches: CacheStorage;
  location: { origin: string };
}

const sw = self as unknown as SwGlobal;

const SHELL_CACHE_PREFIX = "savi-shell-";
const SHELL_CACHE = SHELL_CACHE_PREFIX + __SW_VERSION__;

const AUDIO_RE = /^\/v2\/episodes\/([^/]+)\/audio$/;
const SIDECAR_RE = /^\/v2\/episodes\/([^/]+)$/;

// The Drive access token, delivered by the page (DRIVE_TOKEN message) and held
// in memory only — never cached, dies with the worker. The /drive-audio proxy
// injects it as the Authorization header the <audio> element cannot set.
let driveToken: string | null = null;

// ── Lifecycle ────────────────────────────────────────────────────────────

sw.addEventListener("install", (event) => {
  event.waitUntil(
    sw.caches.open(SHELL_CACHE).then((cache) =>
      // cache:"reload" bypasses the HTTP cache so the precache is fresh.
      cache.addAll(__PRECACHE_MANIFEST__.map((url) => new Request(url, { cache: "reload" }))),
    ),
  );
  // No skipWaiting() here: updates wait until the page applies them
  // (SKIP_WAITING message) or all clients close — the update-prompt pattern.
});

sw.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const names = await sw.caches.keys();
      await Promise.all(
        names
          // Stale shell versions only — episode caches are user data.
          .filter((n) => n.startsWith(SHELL_CACHE_PREFIX) && n !== SHELL_CACHE)
          .map((n) => sw.caches.delete(n)),
      );
      await sw.clients.claim();
    })(),
  );
});

sw.addEventListener("message", (event) => {
  const data: unknown = event.data;
  if (typeof data !== "object" || data === null) return;
  const msg = data as { type?: unknown; token?: unknown };
  if (msg.type === "SKIP_WAITING") {
    void sw.skipWaiting();
  } else if (msg.type === "DRIVE_TOKEN" && typeof msg.token === "string") {
    driveToken = msg.token;
  }
});

// ── Fetch routing ────────────────────────────────────────────────────────

sw.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return; // writes pass through — offlineQueue owns them

  const url = new URL(request.url);

  // Drive media: proxy to googleapis with the bearer the page handed us,
  // forwarding the Range header so <audio> scrubbing streams (206 passthrough).
  const driveFileId = driveAudioFileId(url.pathname);
  if (driveFileId) {
    event.respondWith(serveDriveAudio(request, driveFileId));
    return;
  }

  const audioMatch = AUDIO_RE.exec(url.pathname);
  if (audioMatch) {
    event.respondWith(serveAudio(request, decodeURIComponent(audioMatch[1])));
    return;
  }

  if (url.pathname.startsWith("/v2/")) {
    event.respondWith(serveApi(request, url.pathname));
    return;
  }

  if (url.origin !== sw.location.origin) return; // foreign statics: not ours

  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(cacheFirst(request));
    return;
  }

  event.respondWith(networkFirstShell(request));
});

/** Drive file sizes, memoized per worker lifetime. Needed because a 206 must
 *  state the total (`bytes start-end/TOTAL`) and the media response cannot get
 *  it from upstream — see lib/driveRange.ts. Only successes are cached, so a
 *  transient metadata failure retries on the next request rather than pinning
 *  the file to "unknown size" for the life of the worker. */
const driveSizes = new Map<string, number>();

async function driveFileSize(
  fileId: string,
  auth: Record<string, string>,
): Promise<number | null> {
  const memo = driveSizes.get(fileId);
  if (memo !== undefined) return memo;
  try {
    const res = await fetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?fields=size`,
      { headers: auth },
    );
    if (!res.ok) return null;
    const body = (await res.json()) as { size?: unknown };
    const size = Number(body.size);
    if (!Number.isFinite(size) || size <= 0) return null;
    driveSizes.set(fileId, size);
    return size;
  } catch {
    return null;
  }
}

/**
 * Drive media proxy. The token rides ONLY as an Authorization header here (never
 * a query string — a token in a URL leaks into logs/history); the <audio>
 * element requests the token-free /drive-audio/<id> URL. 401 when the page
 * hasn't primed a token yet (it re-primes + retries).
 *
 * The response is built from scratch, NOT cloned from Drive's: `Content-Range`
 * is invisible on a cross-origin response, so cloning shipped a 206 that had
 * lost it and <audio> refused the source. See lib/driveRange.ts.
 */
async function serveDriveAudio(request: Request, fileId: string): Promise<Response> {
  if (!driveToken) {
    return new Response("drive token not primed", { status: 401 });
  }
  const auth: Record<string, string> = { authorization: `Bearer ${driveToken}` };
  const total = await driveFileSize(fileId, auth);
  const plan = planDriveRange(request.headers.get("range"), total);

  if (plan.kind === "unsatisfiable") {
    return new Response(null, { status: 416, headers: { "content-range": `bytes */${plan.total}` } });
  }

  const headers = { ...auth };
  const range = upstreamRangeHeader(plan);
  if (range) headers.range = range;
  const upstream = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`;
  const res = await fetch(upstream, { headers });
  if (res.status !== 200 && res.status !== 206) {
    return new Response(`drive audio ${res.status}`, { status: res.status });
  }

  // Drive may ignore the Range and answer 200 with the whole file; describe what
  // actually came back, never what we asked for.
  const served = plan.kind === "range" && res.status === 206 ? plan : ({ kind: "full" } as const);
  return new Response(res.body, {
    status: served.kind === "range" ? 206 : 200,
    headers: driveAudioHeaders(served, total),
  });
}

/**
 * Audio: serve range slices from the cached full body when the episode is
 * downloaded; plain passthrough otherwise (the daemon's ServeFile already
 * answers Range requests itself when online).
 */
async function serveAudio(request: Request, episodeId: string): Promise<Response> {
  const cacheName = episodeCacheName(episodeId);
  if (await sw.caches.has(cacheName)) {
    const cache = await sw.caches.open(cacheName);
    const cached = await matchByPathname(cache, audioPath(episodeId));
    if (cached) {
      // Cache.match returns a fresh copy each call, so consuming it is safe.
      const body = await cached.arrayBuffer();
      const built = buildRangeResponse(body, request.headers.get("range"), cached.headers.get("content-type"));
      return new Response(built.body, {
        status: built.status,
        statusText: built.statusText,
        headers: built.headers,
      });
    }
  }
  return fetch(request);
}

/**
 * JSON API: network-first. Successful sidecar fetches refresh an existing
 * download's copy (never create one); offline sidecar requests fall back to
 * the downloaded copy.
 */
async function serveApi(request: Request, pathname: string): Promise<Response> {
  const sidecarMatch = SIDECAR_RE.exec(pathname);
  const episodeId = sidecarMatch ? decodeURIComponent(sidecarMatch[1]) : null;

  try {
    const response = await fetch(request);
    if (episodeId !== null && response.ok) {
      await refreshSidecar(episodeId, response.clone());
    }
    return response;
  } catch (err) {
    if (episodeId !== null) {
      const fallback = await cachedSidecar(episodeId);
      if (fallback) return fallback;
    }
    throw err;
  }
}

async function cachedSidecar(episodeId: string): Promise<Response | undefined> {
  if (!(await sw.caches.has(episodeCacheName(episodeId)))) return undefined;
  const cache = await sw.caches.open(episodeCacheName(episodeId));
  return matchByPathname(cache, sidecarPath(episodeId));
}

async function refreshSidecar(episodeId: string, response: Response): Promise<void> {
  try {
    if (!(await sw.caches.has(episodeCacheName(episodeId)))) return;
    const cache = await sw.caches.open(episodeCacheName(episodeId));
    // Re-put under the existing (normalized, token-free) key.
    for (const key of await cache.keys()) {
      if (new URL(key.url).pathname === sidecarPath(episodeId)) {
        await cache.put(key, response);
        return;
      }
    }
  } catch {
    // Refresh is best-effort; the page already has the network response.
  }
}

/** Hashed build assets are immutable: cache hit wins, misses fill the cache. */
async function cacheFirst(request: Request): Promise<Response> {
  const cache = await sw.caches.open(SHELL_CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) await cache.put(request, response.clone());
  return response;
}

/**
 * Shell (navigations, manifest, icon): prefer the network so deploys land,
 * keep the cache fresh, and fall back to it offline. Navigations fall back
 * to the precached "/" (single-page app).
 */
async function networkFirstShell(request: Request): Promise<Response> {
  const cache = await sw.caches.open(SHELL_CACHE);
  const cacheKey = request.mode === "navigate" ? "/" : request;
  try {
    const response = await fetch(request);
    if (response.ok) await cache.put(cacheKey, response.clone());
    return response;
  } catch (err) {
    const cached = await cache.match(cacheKey);
    if (cached) return cached;
    throw err;
  }
}

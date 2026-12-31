// savi player service worker — offline-first shell + downloaded-episode
// serving.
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
//   /v2/*                    → prefer a saved transcript alongside its audio.
//   same-origin /assets/*     → cache-first (Vite content-hashes these).
//   same-origin navigations   → network-first with cached-shell fallback.
//   everything else           → untouched (falls through to the network).
//
// Episode caches ("savi-episode-<id>") are written by src/lib/episodeCache.ts
// with token-free keys; lookups here match by pathname, so ?token= on <audio>
// requests never reaches a cache key. Shell caches are versioned by content
// hash; activate deletes stale shell caches but NEVER episode caches.

import { driveAudioFileId } from "./lib/driveAudioPath";
import { createDriveAudioProxy } from "./lib/driveProxy";
import { savedPair } from "./lib/episodeCache";
import { buildRangeResponse } from "./lib/rangeResponse";
import {
  DRIVE_AUDIO_SCOPE,
  requestDriveToken,
  supportsScopedDriveAudio,
  supportsWorkerCapability,
  type TokenClients,
} from "./lib/swDriveToken";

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
  readonly clientId: string;
  respondWith(response: Response | Promise<Response>): void;
}
interface SwGlobal {
  addEventListener(
    type: "install" | "activate",
    listener: (e: ExtendableEventLike) => void,
  ): void;
  addEventListener(type: "fetch", listener: (e: FetchEventLike) => void): void;
  addEventListener(type: "message", listener: (e: MessageEvent) => void): void;
  skipWaiting(): Promise<void>;
  clients: TokenClients & { claim(): Promise<void> };
  caches: CacheStorage;
  registration: Pick<ServiceWorkerRegistration, "active">;
  location: { origin: string };
}

const sw = self as unknown as SwGlobal;

const SHELL_CACHE_PREFIX = "savi-shell-";
const SHELL_CACHE = SHELL_CACHE_PREFIX + __SW_VERSION__;
const DOWNLOAD_SCOPE = "SAVI_PROFILE_DOWNLOADS";

const AUDIO_RE = /^\/v2\/episodes\/([^/]+)\/audio$/;
const SIDECAR_RE = /^\/v2\/episodes\/([^/]+)$/;

// ── Lifecycle ────────────────────────────────────────────────────────────

sw.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await sw.caches.open(SHELL_CACHE);
      await cache.addAll(
        __PRECACHE_MANIFEST__.map(
          (url) => new Request(url, { cache: "reload" }),
        ),
      );
      // Replace older controllers that could share a recording or Drive
      // session across learners. Ordinary updates still wait for idle tabs.
      const active = sw.registration.active;
      if (
        active &&
        (!(await supportsScopedDriveAudio(active)) ||
          !(await supportsWorkerCapability(active, DOWNLOAD_SCOPE)))
      )
        await sw.skipWaiting();
    })(),
  );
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
  const msg = data as { type?: unknown };
  if (msg.type === DRIVE_AUDIO_SCOPE || msg.type === DOWNLOAD_SCOPE) {
    event.ports[0]?.postMessage(msg.type);
  } else if (msg.type === "SKIP_WAITING") {
    void sw.skipWaiting();
  }
});

// ── Fetch routing ────────────────────────────────────────────────────────

sw.addEventListener("fetch", (event) => {
  const { request } = event;
  // writes pass through — offlineQueue owns them
  if (request.method !== "GET") return;

  const url = new URL(request.url);

  // Drive media: proxy to googleapis with the bearer the page handed us,
  // forwarding the Range header so <audio> scrubbing streams (206 passthrough).
  const driveFileId = driveAudioFileId(url.pathname);
  if (driveFileId) {
    event.respondWith(driveAudio.serve(request, driveFileId, event.clientId));
    return;
  }

  if (
    (url.searchParams.get("original") === "1" || request.cache === "reload") &&
    (AUDIO_RE.test(url.pathname) || SIDECAR_RE.test(url.pathname))
  )
    return;
  const audioMatch = AUDIO_RE.exec(url.pathname);
  if (audioMatch) {
    event.respondWith(
      serveAudio(
        request,
        decodeURIComponent(audioMatch[1]),
        url.searchParams.get("capture"),
        event.clientId,
      ),
    );
    return;
  }

  if (url.pathname.startsWith("/v2/")) {
    event.respondWith(serveApi(request, url, event.clientId));
    return;
  }

  if (url.origin !== sw.location.origin) return; // foreign statics: not ours

  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(cacheFirst(request));
    return;
  }

  event.respondWith(networkFirstShell(request));
});

/** The /drive-audio proxy (lib/driveProxy.ts). Its per-file state — the last
 *  size seen, the lookup in flight — lives as long as this worker. */
const driveAudio = createDriveAudioProxy({
  driveFetch,
  hasToken: async (clientId) => (await driveTokenFor(clientId, false)) !== null,
});

// The page owns credentials and expires them on sign-out. Never keep a
// worker-wide bearer or share an in-flight token request across tabs.
function driveTokenFor(clientId: string, force: boolean) {
  return requestDriveToken(sw.clients, clientId, force);
}

/** GET a Drive URL with the bearer, re-pulling the token and retrying ONCE on a
 *  401 (an expired token, or one minted before a worker restart). `null` when
 *  no page could supply a token at all. */
async function driveFetch(
  url: string,
  headers: Record<string, string>,
  clientId: string,
  signal?: AbortSignal,
): Promise<Response | null> {
  let token = await driveTokenFor(clientId, false);
  if (!token) return null;
  let res = await fetch(url, {
    headers: { ...headers, authorization: `Bearer ${token}` },
    cache: "no-store",
    signal,
  });
  if (res.status === 401) {
    token = await driveTokenFor(clientId, true);
    if (!token) return res;
    res = await fetch(url, {
      headers: { ...headers, authorization: `Bearer ${token}` },
      cache: "no-store",
      signal,
    });
  }
  return res;
}

/**
 * Audio: serve range slices from the cached full body when the episode is
 * downloaded; plain passthrough otherwise (the daemon's ServeFile already
 * answers Range requests itself when online).
 */
async function serveAudio(
  request: Request,
  episodeId: string,
  captureId: string | null,
  clientId: string,
): Promise<Response> {
  const cached = (
    await savedPair(sw.caches, episodeId, captureId, () =>
      downloadOwner(clientId),
    )
  )?.audio;
  if (cached) {
    // Cache.match returns a fresh copy each call, so consuming it is safe.
    const body = await cached.arrayBuffer();
    const built = buildRangeResponse(
      body,
      request.headers.get("range"),
      cached.headers.get("content-type"),
    );
    return new Response(built.body, {
      status: built.status,
      statusText: built.statusText,
      headers: built.headers,
    });
  }
  return fetch(request);
}

// Ask only the requesting page. Never put the local label in a URL or
// network header, or reuse a previous answer after an account switch.
async function downloadOwner(clientId: string) {
  if (!clientId) return;
  const client = await sw.clients.get(clientId).catch(() => undefined);
  if (!client) return;
  return new Promise<string | undefined>((resolve) => {
    const channel = new MessageChannel();
    const finish = (owner?: string) => {
      clearTimeout(timer);
      channel.port1.close();
      resolve(owner);
    };
    const timer = setTimeout(() => finish(), 1500);
    channel.port1.onmessage = (e) => {
      const owner = e.data?.owner;
      finish(typeof owner === "string" ? owner : undefined);
    };
    try {
      client.postMessage({ type: "SAVI_DOWNLOAD_OWNER" }, [channel.port2]);
    } catch {
      channel.port2.close();
      finish();
    }
  });
}

/** A saved transcript belongs to the same revision as its audio. */
async function serveApi(request: Request, url: URL, clientId: string) {
  const match = SIDECAR_RE.exec(url.pathname);
  if (match) {
    const saved = (
      await savedPair(
        sw.caches,
        decodeURIComponent(match[1]),
        url.searchParams.get("capture"),
        () => downloadOwner(clientId),
      )
    )?.sidecar;
    if (saved) return saved;
  }
  return fetch(request);
}

/** Hashed build assets are immutable: cache hit wins, misses fill the cache. */
async function cacheFirst(request: Request): Promise<Response> {
  const cache = await sw.caches.open(SHELL_CACHE);
  // The preload and the module request can carry different Origin headers.
  // The hashed URL identifies the exact asset in both cases.
  const key = request.url;
  const cached = await cache.match(key);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.status === 200) {
    try {
      await cache.put(key, response.clone());
    } catch {
      // An exhausted cache must still let the online asset reach the page.
    }
  }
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

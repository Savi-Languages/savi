// Where an episode's audio + sidecar come from, and how the <audio> element
// gets them. Three cases:
//  - daemon    : the local daemon URL (desktop, local episodes) — has ?token=.
//  - drive-sw  : /drive-audio/<fileId>, intercepted by the service worker,
//                which adds the Drive bearer the <audio> element can't set and
//                streams Drive's 206 through (web / phone PWA).
//  - drive-blob: no service worker (Tauri webview) — fetch the whole file with
//                the bearer and hand back an object URL (episodes are ~10-15MB;
//                WebKit range-serves blob URLs natively).

import { daemonApi, drive, episodeCache } from "./instances";
import { driveAudioUrl } from "./driveAudioPath";
import {
  answerDriveTokenRequests,
  supportsScopedDriveAudio,
} from "./swDriveToken";
import type { LibraryEpisode } from "./driveLibrary";
import type { Sidecar } from "./types";
import type { RangeFetcher } from "./clipPlayback";

export interface ResolvedAudio {
  url: string;
  /** Revoke an object URL when the player unmounts (drive-blob only). */
  revoke?: () => void;
}

/** Read a resolved recording using the same transport as its player. */
export async function resolvedAudioBlob(source: ResolvedAudio): Promise<Blob> {
  try {
    const response = source.url.startsWith(daemonApi.baseUrl + "/")
      ? await daemonApi.fetchRaw(source.url)
      : await fetch(source.url);
    if (!response.ok) throw Error("Original episode audio is unavailable.");
    return await response.blob();
  } finally {
    source.revoke?.();
  }
}

type HostAudio = {
  audio(episode: LibraryEpisode): Promise<ResolvedAudio>;
  sidecar(episode: LibraryEpisode): Promise<Sidecar>;
};
let hostAudio: HostAudio | null = null;
/** Mobile downloads to native account-scoped files, outside the JS bridge. */
export function configureHostAudio(host: HostAudio | null): void {
  hostAudio = host;
}

let answering = false;
const scopedWorkers = new WeakMap<ServiceWorker, Promise<boolean>>();

/** Enable proxy playback only after the controller confirms per-page tokens. */
export async function primeServiceWorkerToken(): Promise<boolean> {
  const serviceWorker = globalThis.navigator?.serviceWorker;
  const controller = serviceWorker?.controller;
  if (!controller) return false;
  let verified = scopedWorkers.get(controller);
  if (!verified) {
    verified = supportsScopedDriveAudio(controller).then((supported) => {
      if (!supported) scopedWorkers.delete(controller);
      return supported;
    });
    scopedWorkers.set(controller, verified);
  }
  if (!(await verified) || serviceWorker.controller !== controller)
    return false;
  if (!answering) {
    answering = true;
    answerDriveTokenRequests(serviceWorker, (force) =>
      force ? drive.renewAccessToken() : drive.accessToken(),
    );
  }
  return true;
}

function originalAudio(ep: LibraryEpisode) {
  const url = daemonApi.audioUrl(ep.id);
  // A blob URL already identifies one recording. Adding a daemon query
  // would change the object key and make it unplayable.
  if (url.startsWith("blob:")) return url;
  const param =
    ep.playback === "original"
      ? "original=1"
      : ep.captureId
        ? "capture=" + encodeURIComponent(ep.captureId)
        : "";
  return param ? url + (url.includes("?") ? "&" : "?") + param : url;
}

/** Resolve an audio source using the scoped proxy or an owned blob URL. */
export async function resolveAudioUrl(
  episode: LibraryEpisode,
  signal?: AbortSignal,
): Promise<ResolvedAudio> {
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  if (hostAudio) return hostAudio.audio(episode);
  if (episode.playback === "saved") {
    if (episode.source !== "daemon") throw Error("Download unavailable.");
    const response = await episodeCache.saved(
      episode.id,
      "audio",
      episode.captureId,
    );
    const blob = await response.blob();
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    const url = URL.createObjectURL(blob);
    return { url, revoke: () => URL.revokeObjectURL(url) };
  }
  if (episode.source === "daemon") {
    return { url: originalAudio(episode) };
  }
  const fileId = episode.drive!.audioFileId;
  const proxyReady = await primeServiceWorkerToken();
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  if (proxyReady) {
    // Chromium can reuse buffered media across account changes without
    // asking the worker. Keep one opaque URL per player, stable for seeks.
    const playback = crypto.getRandomValues(new Uint32Array(3)).join("-");
    return { url: `${driveAudioUrl(fileId)}?playback=${playback}` };
  }
  const res = await drive.getMedia(fileId, null, signal);
  if (!res.ok) throw new Error(`Drive audio ${res.status}`);
  // Force audio/mp4: Drive's alt=media serves the bytes as octet-stream (and
  // the Tauri fetch doesn't carry a usable blob type), and WebKit's <audio>
  // rejects anything that isn't exactly audio/mp4 ("source not supported") —
  // the same reason the daemon forces this MIME when serving local audio.
  const blob = new Blob([await res.arrayBuffer()], { type: "audio/mp4" });
  if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
  const url = URL.createObjectURL(blob);
  return { url, revoke: () => URL.revokeObjectURL(url) };
}

/** Fetch the sidecar for an episode (daemon JSON,
   or the Drive sidecar file). */
export async function resolveSidecar(
  episode: LibraryEpisode,
): Promise<Sidecar> {
  if (hostAudio) return hostAudio.sidecar(episode);
  if (episode.playback === "saved") {
    if (episode.source !== "daemon") throw Error("Download unavailable.");
    return (
      await episodeCache.saved(episode.id, "sidecar", episode.captureId)
    ).json();
  }
  if (episode.source === "daemon")
    return episode.playback === "original"
      ? daemonApi.getSidecar(episode.id, true)
      : episode.captureId
        ? daemonApi.getSidecar(episode.id, false, episode.captureId)
        : daemonApi.getSidecar(episode.id);
  const res = await drive.getMedia(episode.drive!.sidecarFileId);
  if (!res.ok) throw new Error(`Drive sidecar ${res.status}`);
  return (await res.json()) as Sidecar;
}

/**
 * Fetch one Drive byte range the way the current host can actually READ it.
 *
 * Inside a page, a direct googleapis fetch is CORS-filtered: Google's
 * `Access-Control-Expose-Headers` list omits `Content-Range`, so the 206
 * arrives with its one load-bearing header invisible and the range reader
 * below can only throw ("range response without Content-Range") — every clip
 * "fails" and review cards fall back to TTS, while the SAME request works on
 * the desktop because Tauri's fetch issues from Rust, exempt from CORS
 * filtering.
 *
 * So when a service worker controls the page, go through its same-origin
 * `/drive-audio` proxy instead: same bytes, no CORS filter, and the proxy
 * GUARANTEES a Content-Range on every 206 (driveRange.ts). With no service
 * worker — the Tauri webview, or SW-less dev (run `--sw` when touching
 * playback) — the direct request stays.
 */
async function driveRangeResponse(
  fileId: string,
  range: string,
  signal?: AbortSignal,
): Promise<Response> {
  if (!(await primeServiceWorkerToken())) {
    return drive.getMedia(fileId, range, signal);
  }
  // Deliberately the PAGE fetch: the request must pass through the service
  // worker to be proxied, which is also why it needs no bearer of its own.
  return fetch(driveAudioUrl(fileId), {
    headers: { Range: range },
    cache: "no-store",
    signal,
  });
}

/**
 * A byte-range reader for an episode's audio.
 *
 * This is what makes MSE clip playback work on BOTH hosts with one code path:
 * JS issues the request, so it can carry the daemon token in the URL or the
 * Drive bearer in a header — the thing an `<audio>` element cannot do, and the
 * reason the desktop otherwise had to download whole files.
 *
 * The total size comes from `Content-Range` (`bytes 0-4095/3033146`), since the
 * index lives at the end of the file and cannot be located without it.
 */
export function episodeRangeFetcher(episode: LibraryEpisode): RangeFetcher {
  return async (start: number, end: number, signal?: AbortSignal) => {
    const range = `bytes=${start}-${end}`;
    const res =
      episode.source === "daemon"
        ? // `daemonApi.fetchRaw`, NOT the global `fetch`. The daemon sends no
          // `Access-Control-*` headers, so a webview-origin request to it is
          // rejected before the caller sees a byte:
          //
          //   Origin http://localhost:1420 is not allowed by
          //   Access-Control-Allow-Origin. Status code: 206
          //
          // The desktop injects a Tauri HTTP fetch that issues from Rust and
          // is not bound by that rule — which is why every OTHER daemon call
          // works, and why this one line made local episodes fall back to
          // synthetic speech while Drive episodes played perfectly. The
          // re-listen player hid it: an `<audio src=…>` is a no-cors media
          // load, so the same file that "plays fine in the library" was
          // unreadable to the code that needs its bytes.
          await daemonApi.fetchRaw(originalAudio(episode), {
            headers: { Range: range },
            signal,
          })
        : await driveRangeResponse(episode.drive!.audioFileId, range, signal);
    if (!res.ok) throw new Error(`episode audio ${res.status}`);

    const contentRange = res.headers.get("Content-Range");
    const total = contentRange ? Number(contentRange.split("/")[1]) : NaN;
    let bytes = new Uint8Array(await res.arrayBuffer());

    // A server that IGNORES Range answers 200 with the entire file. Trusting
    // that would hand the caller the whole episode where it asked for two
    // seconds — and since the clip is appended in `sequence` mode, which lays
    // media down at zero regardless of its internal timestamps, playback would
    // start at the beginning of the episode. That is not a subtle failure: it
    // plays the intro music instead of the line, confidently and with no
    // error anywhere.
    //
    // We have the bytes, so slice the window ourselves. Slow, but correct —
    // and correctness is the part that cannot be recovered later.
    const askedFor = end - start + 1;
    if (res.status !== 206 && bytes.byteLength > askedFor) {
      console.warn(
        `savi: ${episode.id} audio ignored Range (asked ${askedFor}B, got ` +
          `${bytes.byteLength}B) — slicing locally`,
      );
      const whole = bytes;
      bytes = whole.subarray(start, Math.min(end + 1, whole.byteLength));
      return { bytes, totalSize: whole.byteLength };
    }

    if (Number.isFinite(total) && total > 0) {
      // A 206 whose payload is not the window we asked for is worse than an
      // error: every offset computed from it is wrong by an unknown amount.
      if (bytes.byteLength > askedFor) {
        throw new Error(
          `range mismatch: asked ${askedFor}B, got ${bytes.byteLength}B`,
        );
      }
      return { bytes, totalSize: total };
    }
    if (res.status !== 206) return { bytes, totalSize: bytes.byteLength };
    throw new Error("range response without Content-Range");
  };
}

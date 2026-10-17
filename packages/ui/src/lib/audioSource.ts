// Where an episode's audio + sidecar come from, and how the <audio> element
// gets them. Three cases:
//  - daemon    : the local daemon URL (desktop, local episodes) — has ?token=.
//  - drive-sw  : /drive-audio/<fileId>, intercepted by the service worker,
//                which adds the Drive bearer the <audio> element can't set and
//                streams Drive's 206 through (web / phone PWA). Apple WebKit
//                gets /drive-hls/<fileId>.m3u8 instead — an HLS playlist the
//                SW builds over the same file — with /drive-audio as fallback.
//  - drive-blob: no service worker (Tauri webview) — fetch the whole file with
//                the bearer and hand back an object URL (episodes are ~10-15MB;
//                WebKit range-serves blob URLs natively).

import { daemonApi, drive } from "./instances";
import { driveAudioUrl, driveHlsUrl } from "./driveAudioPath";
import { answerDriveTokenRequests, DRIVE_TOKEN } from "./swDriveToken";
import type { LibraryEpisode } from "./driveLibrary";
import type { Sidecar } from "./types";
import type { RangeFetcher } from "./clipPlayback";

export interface ResolvedAudio {
  url: string;
  /** Revoke an object URL when the player unmounts (drive-blob only). */
  revoke?: () => void;
  /** Play this instead if `url` fails (the HLS playlist → the plain proxy):
   *  never worse than before the playlist existed. */
  fallbackUrl?: string;
}

/**
 * Apple WebKit (Safari, every iPhone browser): it downloads a whole fragmented
 * MP4 before playing it through `<audio src>`, but streams HLS natively.
 * Keyed on the ENGINE, not on `canPlayType` alone: Chrome on Android also
 * answers "maybe" for HLS, and it streams the indexed file fine as it is.
 */
export function prefersNativeHls(): boolean {
  try {
    if (typeof navigator === "undefined" || navigator.vendor !== "Apple Computer, Inc.") return false;
    return document.createElement("audio").canPlayType("application/vnd.apple.mpegurl") !== "";
  } catch {
    return false;
  }
}

function hasServiceWorker(): boolean {
  return typeof navigator !== "undefined" && Boolean(navigator.serviceWorker?.controller);
}

let answering = false;

/** Mint a Drive access token and hand it to the service worker, so its
 *  /drive-audio proxy can authenticate. Must complete before the <audio>
 *  element issues the request. No-op when there's no controlling SW.
 *
 *  Also (once per page) starts answering the worker's token REQUESTS: the
 *  pushed token dies with the worker, which mobile browsers kill freely, and
 *  a restarted worker pulls a fresh one instead of failing the media request
 *  (see swDriveToken.ts). */
export async function primeServiceWorkerToken(): Promise<void> {
  if (!hasServiceWorker()) return;
  if (!answering) {
    answering = true;
    answerDriveTokenRequests(navigator.serviceWorker, async (force) => {
      if (force) drive.clearToken();
      return (await daemonApiDriveToken()).accessToken;
    });
  }
  const { accessToken } = await daemonApiDriveToken();
  navigator.serviceWorker.controller?.postMessage({ type: DRIVE_TOKEN, token: accessToken });
}

// The Drive token is minted by the CLOUD client (`api`), not the daemon — but
// audioSource only imports the daemon/drive singletons. Reach the cloud client
// through the drive singleton's minter to avoid a wider import cycle.
async function daemonApiDriveToken(): Promise<{ accessToken: string }> {
  // DriveClient.accessToken mints (and caches) via the cloud broker.
  return { accessToken: await drive.accessToken() };
}

/** Resolve the `<audio>` src for an episode. For drive-sw, primes the SW token
 *  first; for drive-blob, fetches the file and returns an object URL + revoke. */
export async function resolveAudioUrl(episode: LibraryEpisode): Promise<ResolvedAudio> {
  if (episode.source === "daemon") {
    return { url: daemonApi.audioUrl(episode.id) };
  }
  const fileId = episode.drive!.audioFileId;
  if (hasServiceWorker()) {
    await primeServiceWorkerToken();
    if (prefersNativeHls()) {
      const known = episode.durationMs > 0 ? episode.durationMs : null;
      return { url: driveHlsUrl(fileId, known), fallbackUrl: driveAudioUrl(fileId) };
    }
    return { url: driveAudioUrl(fileId) };
  }
  const res = await drive.getMedia(fileId);
  if (!res.ok) throw new Error(`Drive audio ${res.status}`);
  // Force audio/mp4: Drive's alt=media serves the bytes as octet-stream (and
  // the Tauri fetch doesn't carry a usable blob type), and WebKit's <audio>
  // rejects anything that isn't exactly audio/mp4 ("source not supported") —
  // the same reason the daemon forces this MIME when serving local audio.
  const blob = new Blob([await res.arrayBuffer()], { type: "audio/mp4" });
  const url = URL.createObjectURL(blob);
  return { url, revoke: () => URL.revokeObjectURL(url) };
}

/** Fetch the sidecar for an episode (daemon JSON, or the Drive sidecar file). */
export async function resolveSidecar(episode: LibraryEpisode): Promise<Sidecar> {
  if (episode.source === "daemon") return daemonApi.getSidecar(episode.id);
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
async function driveRangeResponse(fileId: string, range: string): Promise<Response> {
  if (!hasServiceWorker()) {
    return drive.getMedia(fileId, range);
  }
  await primeServiceWorkerToken();
  // Deliberately the PAGE fetch: the request must pass through the service
  // worker to be proxied, which is also why it needs no bearer of its own.
  return fetch(driveAudioUrl(fileId), { headers: { Range: range } });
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
  return async (start: number, end: number) => {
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
          await daemonApi.fetchRaw(daemonApi.audioUrl(episode.id), {
            headers: { Range: range },
          })
        : await driveRangeResponse(episode.drive!.audioFileId, range);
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
        `savi: ${episode.id} audio ignored Range (asked ${askedFor}B, got ${bytes.byteLength}B) — slicing locally`,
      );
      const whole = bytes;
      bytes = whole.subarray(start, Math.min(end + 1, whole.byteLength));
      return { bytes, totalSize: whole.byteLength };
    }

    if (Number.isFinite(total) && total > 0) {
      // A 206 whose payload is not the window we asked for is worse than an
      // error: every offset computed from it is wrong by an unknown amount.
      if (bytes.byteLength > askedFor) {
        throw new Error(`range mismatch: asked ${askedFor}B, got ${bytes.byteLength}B`);
      }
      return { bytes, totalSize: total };
    }
    if (res.status !== 206) return { bytes, totalSize: bytes.byteLength };
    throw new Error("range response without Content-Range");
  };
}

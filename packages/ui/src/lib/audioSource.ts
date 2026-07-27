// Where an episode's audio + sidecar come from, and how the <audio> element
// gets them. Three cases:
//  - daemon    : the local daemon URL (desktop, local episodes) — has ?token=.
//  - drive-sw  : /drive-audio/<fileId>, intercepted by the service worker,
//                which adds the Drive bearer the <audio> element can't set and
//                streams Drive's 206 through (web / phone PWA).
//  - drive-blob: no service worker (Tauri webview) — fetch the whole file with
//                the bearer and hand back an object URL (episodes are ~10-15MB;
//                WebKit range-serves blob URLs natively).

import { daemonApi, drive } from "./instances";
import { driveAudioUrl } from "./driveAudioPath";
import type { LibraryEpisode } from "./driveLibrary";
import type { Sidecar } from "./types";
import type { RangeFetcher } from "./clipPlayback";

export interface ResolvedAudio {
  url: string;
  /** Revoke an object URL when the player unmounts (drive-blob only). */
  revoke?: () => void;
}

function hasServiceWorker(): boolean {
  return typeof navigator !== "undefined" && Boolean(navigator.serviceWorker?.controller);
}

/** Mint a Drive access token and hand it to the service worker, so its
 *  /drive-audio proxy can authenticate. Must complete before the <audio>
 *  element issues the request. No-op when there's no controlling SW. */
export async function primeServiceWorkerToken(): Promise<void> {
  if (!hasServiceWorker()) return;
  const { accessToken } = await daemonApiDriveToken();
  navigator.serviceWorker.controller?.postMessage({ type: "DRIVE_TOKEN", token: accessToken });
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
        ? await fetch(daemonApi.audioUrl(episode.id), { headers: { Range: range } })
        : await drive.getMedia(episode.drive!.audioFileId, range);
    if (!res.ok) throw new Error(`episode audio ${res.status}`);

    const contentRange = res.headers.get("Content-Range");
    const total = contentRange ? Number(contentRange.split("/")[1]) : NaN;
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (Number.isFinite(total) && total > 0) return { bytes, totalSize: total };

    // No Content-Range means the server ignored the request and sent the whole
    // file. Treat that as the total rather than trusting a header that isn't
    // there — the fetch was expensive but the bytes are still correct.
    if (res.status !== 206) return { bytes, totalSize: bytes.byteLength };
    throw new Error("range response without Content-Range");
  };
}

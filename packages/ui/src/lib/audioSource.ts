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

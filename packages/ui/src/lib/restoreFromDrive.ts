// Download a Drive-synced episode back onto the local daemon disk — the
// inverse of the audio-sync upload. Used when disconnecting Drive so the
// library isn't stranded in a Drive the app can no longer read. Desktop-only
// (there's no local disk to restore to on web).

import type { ApiClient } from "./api";
import type { DriveClient } from "./drive";
import type { DriveEpisode } from "./driveLibrary";

/** Base64 of a byte array, chunked so large audio blobs don't blow the call
 *  stack (String.fromCharCode(...bigArray) throws). `btoa` is a global in both
 *  browsers and node. */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  // Small chunk: `fromCharCode(...args)` is bounded by the engine's argument
  // limit, which is lower on JavaScriptCore (the Tauri webview) than V8.
  const chunk = 0x2000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function mediaBytes(
  drive: Pick<DriveClient, "getMedia">,
  fileId: string,
  what: string,
): Promise<Uint8Array> {
  const res = await drive.getMedia(fileId);
  if (!res.ok)
    throw new Error(`downloading ${what} failed (Drive ${res.status})`);
  return new Uint8Array(await res.arrayBuffer());
}

/**
 * Pull one episode's files from Drive and write them back through the daemon's
 * restore endpoint. Throws on any download/write failure so the caller can
 * count successes and STOP before disconnecting if something went wrong (never
 * revoke access while a restore is incomplete).
 */
export async function restoreEpisodeFromDrive(
  drive: Pick<DriveClient, "getMedia">,
  daemonApi: Pick<ApiClient, "restoreEpisode">,
  ep: DriveEpisode,
): Promise<void> {
  const audio = bytesToBase64(await mediaBytes(drive, ep.audioFileId, "audio"));
  const sidecarRes = await drive.getMedia(ep.sidecarFileId);
  if (!sidecarRes.ok)
    throw new Error(`downloading sidecar failed (Drive ${sidecarRes.status})`);
  const sidecarJson = await sidecarRes.text();
  const recapBase64 = ep.recapFileId
    ? bytesToBase64(await mediaBytes(drive, ep.recapFileId, "recap"))
    : undefined;

  await daemonApi.restoreEpisode(ep.episodeId, {
    sidecarJson,
    audioBase64: audio,
    recapBase64,
  });
}

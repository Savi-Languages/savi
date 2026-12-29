import { invoke } from "@tauri-apps/api/core";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import {
  api,
  prepareEpisodeVocabulary,
  type Sidecar,
  drive as driveSingleton,
  getAudioSyncForSession,
  openEpisodeIds,
  type SyncFileKind,
} from "@savi/ui";
import { type DriveSyncDeps, bytesPath, baseLang } from "./metadata";

export async function fetchBytes(
  deps: DriveSyncDeps,
  daemonBase: string,
  daemonAuth: Record<string, string>,
  episodeId: string,
  kind: SyncFileKind,
  expectedSize: number,
  expectedSha256?: string,
): Promise<Uint8Array> {
  const res = await deps.fetchFn(`${daemonBase}${bytesPath(episodeId, kind)}`, {
    headers: daemonAuth,
  });
  if (!res.ok) throw new Error(`daemon ${kind} bytes ${res.status}`);
  const buffer = await res.arrayBuffer();
  if (buffer.byteLength !== expectedSize || !expectedSha256)
    throw new Error("Recording changed during sync");
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", buffer));
  const sha256 = Array.from(hash, (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  if (sha256 !== expectedSha256)
    throw new Error("Recording changed during sync");
  return new Uint8Array(buffer);
}

export function isRateLimit(e: unknown): boolean {
  return (
    typeof e === "object" &&
    e !== null &&
    (e as { rateLimited?: boolean }).rateLimited === true
  );
}

// ── Loop ───────────────────────────────────────────────────────────────────

interface ServerInfo {
  url: string;
  token: string;
  tls: boolean;
}

export function tauriDeps(): DriveSyncDeps {
  return {
    getDaemon: async () => {
      const info = await invoke<ServerInfo>("get_server_info");
      return { url: info.url, token: info.token };
    },
    drive: driveSingleton,
    scopeDrive: (assertCurrent) => driveSingleton.forSession(assertCurrent),
    settings: () => getAudioSyncForSession(api.token),
    cloudToken: () => api.token,
    fetchFn: (input, init) => tauriFetch(input as string | URL | Request, init),
    now: () => Date.now(),
    openEpisodes: openEpisodeIds,
    beforeReclaim: async (episode, manifest, daemon, current) => {
      if (baseLang(episode.lang) !== "ja") return true;
      const response = await tauriFetch(
        `${daemon.url.replace(/\/+$/, "")}/v2/episodes/` +
          `${encodeURIComponent(manifest.episodeId)}/sidecar`,
        {
          headers: { authorization: `Bearer ${daemon.token}` },
        },
      );
      if (!response.ok)
        throw new Error("Transcript unavailable for preparation");
      const sidecar = (await response.json()) as Sidecar;
      if (!current()) return false;
      return prepareEpisodeVocabulary(
        {
          ...episode,
          title: episode.title ?? manifest.episodeId,
          captureId: manifest.captureId,
        },
        sidecar,
      );
    },
  };
}

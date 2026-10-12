import { daemonApi, drive } from "./instances";
import type { LibraryEpisode } from "./driveLibrary";
import type { ResolvedAudio } from "./audioSource";

export type RecapSegment =
  | { startMs: number; endMs: number }
  | { silenceMs: number };
type RecapHost = {
  existing(episode: LibraryEpisode): Promise<ResolvedAudio | null>;
  build(
    episode: LibraryEpisode,
    segments: RecapSegment[],
  ): Promise<ResolvedAudio>;
};
let host: RecapHost | null = null;
export function configureRecapHost(value: RecapHost | null) {
  host = value;
}
export function canBuildLocalRecap() {
  return host !== null;
}
export async function existingRecap(
  episode: LibraryEpisode,
): Promise<ResolvedAudio | null> {
  if (host) return host.existing(episode);
  if (episode.source === "daemon") {
    const url = daemonApi.recapAudioUrl(episode.id);
    const r = await daemonApi.fetchRaw(url, { method: "HEAD" });
    return r.ok ? { url } : null;
  }
  if (!episode.drive?.recapFileId) return null;
  const r = await drive.getMedia(episode.drive.recapFileId);
  if (!r.ok) throw Error("Saved recap could not be downloaded");
  const url = URL.createObjectURL(
    new Blob([await r.arrayBuffer()], { type: "audio/mp4" }),
  );
  return { url, revoke: () => URL.revokeObjectURL(url) };
}
export async function buildLocalRecap(
  episode: LibraryEpisode,
  segments: RecapSegment[],
) {
  if (!host) throw Error("Local recap export is unavailable on this device");
  return host.build(episode, segments);
}

// Assemble the re-listen library from the user's Drive: one flat file listing
// (DriveClient.listSaviFiles) → per-episode records keyed on the durable
// capture id. Machine identity lives in appProperties, so this never walks
// folders. Playback + listing consume DriveEpisode the same way they consume a
// daemon EpisodeSummary.

import type { DriveClient, DriveFile } from "./drive";
import type { EpisodeSummary, SyncFileKind } from "./types";

/** One re-listen episode sourced from Drive. Mirrors EpisodeSummary plus the
 *  Drive file ids needed for playback. */
export interface DriveEpisode {
  /** Durable identity (capture id, or `ingest:<id>`). */
  captureId: string;
  /** Display path id (`Show/Ep`), as it was at upload time. */
  episodeId: string;
  lang: string | null;
  title: string;
  lineCount: number;
  durationMs: number;
  audioFileId: string;
  sidecarFileId: string;
  subtitlesFileId: string | null;
  recapFileId: string | null;
}

/** Oldest-`createdTime` wins per (captureId, kind) — a concurrent-create race
 *  resolves deterministically; a later sync cycle trashes the younger dupes. */
function pickOldest(a: DriveFile, b: DriveFile): DriveFile {
  return (a.createdTime ?? "") <= (b.createdTime ?? "") ? a : b;
}

/**
 * Build the episode list from a flat Drive file listing. An episode is
 * included only when BOTH its audio and sidecar files exist (the mid-upload
 * window stays invisible). Pure — takes the already-fetched files.
 */
export function assembleDriveEpisodes(files: DriveFile[]): DriveEpisode[] {
  // captureId → kind → winning file.
  const byCapture = new Map<string, Map<SyncFileKind, DriveFile>>();
  for (const file of files) {
    const captureId = file.appProperties?.saviCaptureId;
    const kind = file.appProperties?.saviType as SyncFileKind | undefined;
    if (!captureId || !kind) continue;
    let kinds = byCapture.get(captureId);
    if (!kinds) {
      kinds = new Map();
      byCapture.set(captureId, kinds);
    }
    const prev = kinds.get(kind);
    kinds.set(kind, prev ? pickOldest(prev, file) : file);
  }

  const episodes: DriveEpisode[] = [];
  for (const [captureId, kinds] of byCapture) {
    const audio = kinds.get("audio");
    const sidecar = kinds.get("sidecar");
    if (!audio || !sidecar) continue; // not renderable yet

    const props = audio.appProperties ?? {};
    episodes.push({
      captureId,
      episodeId: props.saviEpisodeId ?? captureId,
      lang: props.saviLang ?? null,
      title: props.saviTitle ?? props.saviEpisodeId ?? captureId,
      lineCount: props.saviLineCount ? Number(props.saviLineCount) : 0,
      durationMs: props.saviDurationMs ? Number(props.saviDurationMs) : 0,
      audioFileId: audio.id,
      sidecarFileId: sidecar.id,
      subtitlesFileId: kinds.get("subtitles")?.id ?? null,
      recapFileId: kinds.get("recap")?.id ?? null,
    });
  }
  episodes.sort((a, b) => a.episodeId.localeCompare(b.episodeId));
  return episodes;
}

/** Fetch + assemble in one call. */
export async function loadDriveLibrary(drive: Pick<DriveClient, "listSaviFiles">): Promise<DriveEpisode[]> {
  return assembleDriveEpisodes(await drive.listSaviFiles());
}

/** A library item — an EpisodeSummary tagged with where its audio lives. The
 *  `drive` payload (file ids) is present exactly when `source === "drive"`. */
export interface LibraryEpisode extends EpisodeSummary {
  source: "daemon" | "drive";
  drive?: DriveEpisode;
}

/** A DriveEpisode as a LibraryEpisode. takeCount is always 1 — a synced
 *  episode has no local take dashboard. */
export function driveLibraryEpisode(ep: DriveEpisode): LibraryEpisode {
  return {
    id: ep.episodeId,
    title: ep.title,
    lang: ep.lang,
    lineCount: ep.lineCount,
    durationMs: ep.durationMs,
    takeCount: 1,
    source: "drive",
    drive: ep,
  };
}

/**
 * Merge local (daemon) episodes with Drive episodes into one list. Local wins
 * on a display-id collision — a re-captured episode showing locally hides its
 * still-present Drive copy (which the next sync cycle will update in place).
 */
export function mergeLibrary(local: EpisodeSummary[], drive: DriveEpisode[]): LibraryEpisode[] {
  const localIds = new Set(local.map((e) => e.id));
  const merged: LibraryEpisode[] = local.map((e) => ({ ...e, source: "daemon" }));
  for (const ep of drive) {
    if (!localIds.has(ep.episodeId)) merged.push(driveLibraryEpisode(ep));
  }
  merged.sort((a, b) => a.id.localeCompare(b.id));
  return merged;
}

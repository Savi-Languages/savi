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
  /** Show identity from the audio file's appProperties — lets Drive rows
   *  group (and be labeled) with their show even after a display-language
   *  rename split the folder names. Null on pre-stamp uploads until the sync
   *  loop backfills them. */
  show: string | null;
  showId: string | null;
  /** Drive's `createdTime` for the audio file, as epoch ms — the upload
   *  moment, which is the closest thing a synced episode has to a capture
   *  date. `null` when Drive omitted it. Lets the shows grid sort synced
   *  episodes alongside local ones (SV-22). Optional, matching
   *  EpisodeSummary: pre-SV-22 cached rows simply don't carry it. */
  createdAtMs?: number | null;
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
      show: props.saviShow ?? null,
      showId: props.saviShowId ?? null,
      createdAtMs: audio.createdTime ? Date.parse(audio.createdTime) || null : null,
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
    show: ep.show,
    showId: ep.showId,
    createdAtMs: ep.createdAtMs,
    source: "drive",
    drive: ep,
  };
}

/** The durable identity shared by a local summary and its Drive copy. A stored
 *  episode keys on its capture id; a legacy/ingested one (no store, no capture
 *  id) keys on `ingest:<path>` — the SAME convention the daemon's sync-manifest
 *  and the upload loop use, so the two sides line up. */
function localIdentity(id: string, captureId?: string | null): string {
  return captureId ?? `ingest:${id}`;
}

/**
 * Merge local (daemon) episodes with Drive episodes into one list. A Drive
 * episode is hidden only when the SAME episode is present locally — matched on
 * the durable identity above, NOT the display path. This is what stops a new
 * local episode that reclaimed a freed library path from covering up a distinct
 * synced episode that happens to share that path.
 */
export function mergeLibrary(local: EpisodeSummary[], drive: DriveEpisode[]): LibraryEpisode[] {
  const localKeys = new Set(local.map((e) => localIdentity(e.id, e.captureId)));
  const merged: LibraryEpisode[] = local.map((e) => ({ ...e, source: "daemon" }));
  for (const ep of drive) {
    if (!localKeys.has(localIdentity(ep.episodeId, ep.captureId))) merged.push(driveLibraryEpisode(ep));
  }
  merged.sort((a, b) => a.id.localeCompare(b.id));
  return merged;
}

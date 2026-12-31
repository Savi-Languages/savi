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
  /**
   * Content revisions, not creation time: Drive updates existing IDs in place.
   */
  audioRevision?: string;
  sidecarRevision?: string;
  recapRevision?: string;
}

/** Oldest-`createdTime` wins per (captureId, kind) — a concurrent-create race
 *  resolves deterministically; a later sync cycle trashes the younger dupes. */
function pickOldest(a: DriveFile, b: DriveFile): DriveFile {
  return (a.createdTime ?? "") <= (b.createdTime ?? "") ? a : b;
}

interface FullIdentity {
  saviCaptureId?: string;
  saviEpisodeId?: string;
}

/** Full identities live in Drive's larger description field because custom
 * appProperties cap each key+value at 124 UTF-8 bytes. Older uploads simply
 * fall back to their fitted properties. */
export function fullIdentity(file: DriveFile): FullIdentity {
  try {
    const parsed = JSON.parse(file.description ?? "") as FullIdentity;
    if (!parsed || typeof parsed !== "object") return {};
    return {
      saviCaptureId:
        typeof parsed.saviCaptureId === "string"
          ? parsed.saviCaptureId
          : undefined,
      saviEpisodeId:
        typeof parsed.saviEpisodeId === "string"
          ? parsed.saviEpisodeId
          : undefined,
    };
  } catch {
    return {};
  }
}

function artifactStem(file: DriveFile): string | null {
  const kind = file.appProperties?.saviType;
  const suffix =
    kind === "sidecar"
      ? ".sidecar.json"
      : kind === "recap"
        ? ".recap.m4a"
        : kind === "audio"
          ? ".m4a"
          : kind === "subtitles"
            ? file.name.match(/\.[^.]+$/)?.[0]
            : null;
  return suffix && file.name.endsWith(suffix)
    ? file.name.slice(0, -suffix.length)
    : null;
}

/** Recover the full display-path identity written by the original uploader.
 * Only fitted ids need this fallback. The file name is the episode component;
 * a slash in the fitted property proves that its direct parent is the show. */
export function legacyEpisodeId(file: DriveFile): string | null {
  const fitted = file.appProperties?.saviEpisodeId;
  if (!fitted?.includes("~")) return null;
  const episode = artifactStem(file);
  if (!episode) return null;
  return fitted.includes("/") && file.parentName
    ? `${file.parentName}/${episode}`
    : episode;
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
    const identity = fullIdentity(audio);
    const fullCaptureId = identity.saviCaptureId ?? captureId;
    const fullEpisodeId =
      identity.saviEpisodeId ??
      legacyEpisodeId(audio) ??
      props.saviEpisodeId ??
      captureId;
    episodes.push({
      captureId: fullCaptureId,
      episodeId: fullEpisodeId,
      lang: props.saviLang ?? null,
      title: props.saviTitle ?? fullEpisodeId,
      lineCount: props.saviLineCount ? Number(props.saviLineCount) : 0,
      durationMs: props.saviDurationMs ? Number(props.saviDurationMs) : 0,
      show: props.saviShow ?? null,
      showId: props.saviShowId ?? null,
      createdAtMs: audio.createdTime
        ? Date.parse(audio.createdTime) || null
        : null,
      audioFileId: audio.id,
      sidecarFileId: sidecar.id,
      subtitlesFileId: kinds.get("subtitles")?.id ?? null,
      recapFileId: kinds.get("recap")?.id ?? null,
      audioRevision: audio.md5Checksum ?? audio.modifiedTime,
      sidecarRevision: sidecar.md5Checksum ?? sidecar.modifiedTime,
      recapRevision:
        kinds.get("recap")?.md5Checksum ?? kinds.get("recap")?.modifiedTime,
    });
  }
  episodes.sort((a, b) => a.episodeId.localeCompare(b.episodeId));
  return episodes;
}

let hostCache: {
  scope(): string;
  read(scope: string): Promise<DriveEpisode[]>;
  write(episodes: DriveEpisode[], scope: string): Promise<void>;
} | null = null;
export function configureLibraryCache(cache: typeof hostCache): void {
  hostCache = cache;
}
/** Fetch + assemble in one call. */
export async function loadDriveLibrary(
  drive: Pick<DriveClient, "listSaviFiles">,
): Promise<DriveEpisode[]> {
  return (await loadDriveCatalog(drive)).episodes;
}

/** Saved metadata keeps the shelf usable even when playback is offline. */
export async function loadDriveCatalog(
  drive: Pick<DriveClient, "listSaviFiles">,
) {
  const cache = hostCache;
  const scope = cache?.scope();
  const checkOwner = () => {
    if (cache && cache.scope() !== scope)
      throw new Error("Account changed while loading the library");
  };
  let files: DriveFile[];
  try {
    files = await drive.listSaviFiles();
  } catch (error) {
    // Auth and permission failures must never reveal a previous account's
    // cache.
    if (
      cache &&
      scope &&
      cache.scope() === scope &&
      !(
        error &&
        typeof error === "object" &&
        "status" in error &&
        [401, 403].includes(Number(error.status))
      )
    ) {
      const cached = await cache.read(scope);
      checkOwner();
      if (cached.length) return { episodes: cached, cached: true };
    }
    throw error;
  }
  checkOwner();
  const episodes = assembleDriveEpisodes(files);
  if (cache && scope) {
    try {
      await cache.write(episodes, scope);
    } catch {
      // A full cache must not replace a fresh listing with stale metadata.
    }
    checkOwner();
  }
  return { episodes, cached: false };
}

/** A library item — an EpisodeSummary tagged with where its audio lives. The
 *  `drive` payload (file ids) is present exactly when `source === "drive"`. */
export interface LibraryEpisode extends EpisodeSummary {
  playback?: "saved" | "original" | "drive";
  source: "daemon" | "drive";
  drive?: DriveEpisode;
}

/** A DriveEpisode as a LibraryEpisode. takeCount is always 1 — a synced
 *  episode has no local take dashboard. */
export function driveLibraryEpisode(ep: DriveEpisode): LibraryEpisode {
  return {
    // Carried through deliberately: without it a Drive-sourced row has an
    // UNDEFINED capture id, and every caller that keys on durable identity
    // silently no-ops. (That is exactly how the delete button failed to drop
    // the row from the list — `d.captureId !== undefined` matches everything.)
    captureId: ep.captureId,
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

/** An episode's durable identity — what its resume point is keyed on, so a
 *  daemon episode and its Drive copy (and the phone and the desktop) share one.
 */
export function episodeKey(episode: {
  id: string;
  captureId?: string | null;
}): string {
  return localIdentity(episode.id, episode.captureId);
}

/** Match the recording and the source that owns its playback. */
export function playerIdentity(
  episode: Pick<LibraryEpisode, "id" | "source" | "captureId" | "playback">,
): string {
  return JSON.stringify([
    episode.source,
    episode.id,
    episodeKey(episode),
    episode.playback,
  ]);
}

/**
 * Merge local (daemon) episodes with Drive episodes into one list. A Drive
 * episode is hidden only when the SAME episode is present locally — matched on
 * the durable identity above, NOT the display path. This is what stops a new
 * local episode that reclaimed a freed library path from covering up a distinct
 * synced episode that happens to share that path.
 */
export function mergeLibrary(
  local: EpisodeSummary[],
  drive: DriveEpisode[],
): LibraryEpisode[] {
  const localKeys = new Set(local.map((e) => localIdentity(e.id, e.captureId)));
  const merged: LibraryEpisode[] = local.map((e) => ({
    ...e,
    source: "daemon",
  }));
  for (const ep of drive) {
    if (!localKeys.has(localIdentity(ep.episodeId, ep.captureId)))
      merged.push(driveLibraryEpisode(ep));
  }
  merged.sort((a, b) => a.id.localeCompare(b.id));
  return merged;
}

/** The Drive copy of a local episode, if one has been synced.
 *
 *  `mergeLibrary` keeps the daemon row and hides the Drive twin, so a
 *  daemon-sourced `LibraryEpisode` never carries its own `.drive` — the twin
 *  has to be found again to delete it. Matched on `captureId`, the durable
 *  identity, NOT the display path: the path is recyclable and a rename would
 *  otherwise orphan the cloud files (or, worse, match the wrong episode).
 */
export function driveCopyOf(
  episode: LibraryEpisode,
  driveEpisodes: readonly DriveEpisode[],
): DriveEpisode | undefined {
  // A native download may intentionally hold an older revision. Use the
  // currently listed remote twin for cloud actions and its own payload for
  // local playback/removal. Durable identity, never the recyclable display
  // path.
  const captureId = episode.captureId ?? episode.drive?.captureId;
  return (
    (captureId
      ? driveEpisodes.find((d) => d.captureId === captureId)
      : undefined) ?? episode.drive
  );
}

/** Every Drive file that makes up one synced episode. */
export function driveFileIdsOf(ep: DriveEpisode): string[] {
  return [
    ep.audioFileId,
    ep.sidecarFileId,
    ep.subtitlesFileId,
    ep.recapFileId,
  ].filter((id): id is string => typeof id === "string" && id.length > 0);
}

/**
 * Move an episode's Drive files to the TRASH (not a permanent delete).
 *
 * Trash because this is a user-facing destructive action on their own Drive:
 * a permanent delete would make a mis-click unrecoverable, while trash is
 * undoable from Drive's own UI for 30 days and still makes the episode vanish
 * from Savi immediately (the listing filters trashed files).
 *
 * Best-effort per file: a partially-uploaded episode may be missing its recap
 * or subtitles, and one already-gone file must not strand the other three.
 * Returns the ids that failed so the caller can be honest about it.
 */
export async function trashDriveEpisode(
  drive: { trashFile(fileId: string): Promise<void> },
  ep: DriveEpisode,
): Promise<{ trashed: number; failed: string[] }> {
  const ids = driveFileIdsOf(ep);
  const failed: string[] = [];
  for (const id of ids) {
    try {
      await drive.trashFile(id);
    } catch {
      failed.push(id);
    }
  }
  return { trashed: ids.length - failed.length, failed };
}

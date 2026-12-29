import {
  fitId,
  fitProp,
  type SyncFileKind,
  type SyncManifest,
  type AudioSyncSettings,
  type DriveClient,
  type DriveFile,
  type SaviAppProperties,
} from "@savi/ui";

export const POLL_MS = 60_000;
/** Upload order — audio LAST so half-synced episodes stay invisible. */
export const UPLOAD_ORDER: SyncFileKind[] = [
  "subtitles",
  "recap",
  "sidecar",
  "audio",
];

/** New source-timeline coverage the cloud copy must hold before it is worth
 *  importing as a take. Small enough that a genuine extra line counts, large
 *  enough to absorb the rounding a re-encode can shift a span boundary by. */
export const MERGE_MIN_NEW_MS = 1_000;

/** One covered stretch of the ORIGINAL episode timeline, as a sidecar records
 *  it. (`SidecarSpan` in the daemon — only these two fields matter here.) */
export interface SourceSpan {
  sourceStartMs: number;
  sourceEndMs: number;
}

const mergeSpans = (spans: SourceSpan[]): SourceSpan[] => {
  const sorted = [...spans]
    .filter(
      (s) =>
        Number.isFinite(s.sourceStartMs) && s.sourceEndMs > s.sourceStartMs,
    )
    .sort((a, b) => a.sourceStartMs - b.sourceStartMs);
  const out: SourceSpan[] = [];
  for (const s of sorted) {
    const last = out[out.length - 1];
    if (last && s.sourceStartMs <= last.sourceEndMs) {
      last.sourceEndMs = Math.max(last.sourceEndMs, s.sourceEndMs);
    } else {
      out.push({ ...s });
    }
  }
  return out;
};

/**
 * Milliseconds of the episode that `incoming` covers and `have` does not.
 *
 * The merge-back exists to EXPAND coverage. Audio checksums cannot answer that:
 * "the cloud holds minutes I lack" and "the cloud is my own last upload, and I
 * have captured more since" both make the md5s differ — and the second is the
 * COMMON case, because every new local take rebuilds the deliverable. Acting on
 * md5 alone re-imported our own previous upload as a fresh take on every cycle,
 * and it compounds: one redundant take per capture, each one then changing the
 * deliverable again. Episodes reached eight and ten takes that way.
 */
export function coverageAddedMs(
  incoming: SourceSpan[],
  have: SourceSpan[],
): number {
  const covered = mergeSpans(have);
  let added = 0;
  for (const span of mergeSpans(incoming)) {
    let cursor = span.sourceStartMs;
    for (const c of covered) {
      if (c.sourceEndMs <= cursor) continue;
      if (c.sourceStartMs >= span.sourceEndMs) break;
      if (c.sourceStartMs > cursor) added += c.sourceStartMs - cursor;
      cursor = Math.max(cursor, c.sourceEndMs);
      if (cursor >= span.sourceEndMs) break;
    }
    if (cursor < span.sourceEndMs) added += span.sourceEndMs - cursor;
  }
  return added;
}

/** Spans out of a sidecar's JSON text, or `null` when it can't be read — the
 *  caller then imports rather than guessing, so a parse failure can never lose
 *  cloud coverage. */
export function sidecarSpans(json: string): SourceSpan[] | null {
  try {
    const spans = (JSON.parse(json) as { spans?: unknown }).spans;
    if (!Array.isArray(spans)) return null;
    return spans.map((s) => ({
      sourceStartMs: Number((s as SourceSpan).sourceStartMs),
      sourceEndMs: Number((s as SourceSpan).sourceEndMs),
    }));
  } catch {
    return null;
  }
}

export interface EpisodeSummary {
  id: string;
  captureId?: string | null;
  title: string | null;
  lang: string | null;
  lineCount: number;
  durationMs: number;
  show?: string | null;
  showId?: string | null;
}

export interface DriveSyncResult {
  uploaded: number;
  deleted: number;
  failed: number;
  /** Episodes skipped because a capture session is open right now — they'll
   *  sync on a later cycle. */
  waiting: number;
  /** Episodes fully uploaded and VERIFIED in Drive whose local copies the
   *  daemon declined to delete (409) — a multi-take store, whose takes are not
   *  in the cloud. Counted separately from `failed`: nothing went wrong, the
   *  space simply cannot be reclaimed without discarding data. Without it the
   *  cycle reports "0 deleted, 0 failed" and retries forever in silence. */
  keptLocal: number;
  /** A Google rate limit was hit — the caller should back off. */
  rateLimited: boolean;
  /** Human-readable stop reason (vault trashed, revoked, unreachable…). */
  note?: string;
  /** The FIRST error a cycle swallowed (per-episode failures and the
   *  rate-limit break are otherwise invisible — "failed: 33" with no message
   *  is how a never-worked sync hides). Error class + HTTP status only, no
   *  episode names. */
  firstError?: string;
}

/** Injected so the loop is unit-testable without Tauri or a real Drive. */
export interface DriveSyncDeps {
  /** Local daemon base URL + bearer (from `get_server_info` / trust). */
  getDaemon: () => Promise<{ url: string; token: string }>;
  /** The user's Drive client (upload/list/download/trash). */
  drive: Pick<
    DriveClient,
    | "listSaviFiles"
    | "ensureFolderPath"
    | "resumableCreate"
    | "resumableUpdate"
    | "updateMetadata"
    | "getMedia"
    | "trashFile"
    | "folderExists"
  >;
  scopeDrive?: (assertCurrent: () => void) => DriveSyncDeps["drive"];
  /** The roaming audioSync setting. */
  settings: () => AudioSyncSettings;
  /** Supabase access token, or null when signed out. */
  cloudToken: () => string | null;
  /** Transport for daemon byte fetches (Tauri fetch in production). */
  fetchFn: typeof fetch;
  /** Injectable clock (rate-limit backoff scheduling). */
  now: () => number;
  /** Episode ids the player currently has on screen (packages/ui
   *  `openEpisodeIds`). The verified-delete is deferred for these: reclaiming
   *  the local files under an open player leaves it staring at 404s ("0 lines
   *  · 0:00", play errors) even though the bytes are safe in Drive. Optional —
   *  a host that doesn't track this just keeps the old delete-eagerly shape. */
  openEpisodes?: () => string[];
  /** Acknowledge review preparation before reclaiming its only local
   * transcript.
   * Uploads have already succeeded. False/throw retains files for the next
   * cycle.
   */
  beforeReclaim?: (
    episode: EpisodeSummary,
    manifest: SyncManifest,
    daemon: { url: string; token: string },
    current: () => boolean,
  ) => Promise<boolean>;
}

export const MIME: Record<SyncFileKind, string> = {
  audio: "audio/mp4",
  sidecar: "application/json",
  subtitles: "text/plain",
  recap: "audio/mp4",
};

/** Base language subtag ("ja-CC" → "ja"); "und" when unknown. */
export function baseLang(lang: string | null): string {
  const base = (lang ?? "").split(/[-_]/)[0]?.trim().toLowerCase();
  return base || "und";
}

/** Split a library id into [show, episode]. Flat ids (no "/") have no show. */
export function splitLibraryId(id: string): {
  show: string | null;
  ep: string;
} {
  const slash = id.indexOf("/");
  if (slash < 0) return { show: null, ep: id };
  return { show: id.slice(0, slash), ep: id.slice(slash + 1) };
}

/** Drive filename for one artifact kind. */
export function fileName(
  ep: string,
  kind: SyncFileKind,
  subtitlesFormat: string | null,
): string {
  switch (kind) {
    case "audio":
      return `${ep}.m4a`;
    case "sidecar":
      return `${ep}.sidecar.json`;
    case "recap":
      return `${ep}.recap.m4a`;
    case "subtitles":
      return `${ep}.${subtitlesFormat ?? "srt"}`;
  }
}

/**
 * The daemon endpoint serving one kind's raw bytes (md5 matches the manifest).
 */
export function bytesPath(id: string, kind: SyncFileKind): string {
  const e = encodeURIComponent(id);
  switch (kind) {
    case "audio":
      return `/v2/episodes/${e}/audio`;
    case "sidecar":
      return `/v2/episodes/${e}/sidecar`;
    case "subtitles":
      return `/v2/episodes/${e}/subtitles`;
    case "recap":
      return `/v2/episodes/${e}/recap/audio`;
  }
}

/** Lossless identity metadata. Drive descriptions allow far more than the
 * 124-byte appProperties budget while remaining available in the flat list. */
export function identityDescription(
  captureId: string,
  episodeId: string,
): string {
  return JSON.stringify({ saviCaptureId: captureId, saviEpisodeId: episodeId });
}

/** One index key per (episode identity, artifact kind). `captureKey` must be
 *  the FITTED capture id (`fitId("saviCaptureId", …)`) — the same form that
 *  gets stamped into appProperties — or remote lookups miss and every cycle
 *  re-uploads what is already there. */
export function indexKey(captureKey: string, kind: SyncFileKind): string {
  return `${captureKey}::${kind}`;
}

/** Oldest-createdTime wins per (captureId, kind); dedupe collisions arbitrarily
 *  (a later cycle trashes younger duplicates it re-encounters). */
export function buildIndex(files: DriveFile[]): Map<string, DriveFile> {
  const index = new Map<string, DriveFile>();
  for (const f of files) {
    const captureId = f.appProperties?.saviCaptureId;
    const kind = f.appProperties?.saviType;
    if (!captureId || !kind || kind === "reading-audio") continue;
    const key = indexKey(captureId, kind);
    const prev = index.get(key);
    if (!prev || (f.createdTime ?? "") < (prev.createdTime ?? ""))
      index.set(key, f);
  }
  return index;
}

export function appProps(
  kind: SyncFileKind,
  /** Already fitted via `fitId("saviCaptureId", …)` — the caller's index key
   *  and this stamp must be the same string, so it is fitted exactly once. */
  captureKey: string,
  manifest: SyncManifest,
  episode: EpisodeSummary,
  lang: string,
): SaviAppProperties {
  const props: SaviAppProperties = {
    saviV: "1",
    saviType: kind,
    saviCaptureId: captureKey,
    saviEpisodeId: fitId("saviEpisodeId", manifest.episodeId),
    saviLang: lang,
  };
  const title = manifest.title ?? episode.title;
  if (title) props.saviTitle = fitProp("saviTitle", title);
  if (kind === "subtitles" && manifest.subtitlesFormat)
    props.saviFmt = manifest.subtitlesFormat;
  if (kind === "audio") {
    props.saviDurationMs = String(episode.durationMs);
    props.saviLineCount = String(episode.lineCount);
    // Show identity (audio is the file the library listing reads): keeps
    // Drive rows grouped with their show across display-language renames.
    if (episode.show) props.saviShow = fitProp("saviShow", episode.show);
    if (episode.showId) props.saviShowId = fitId("saviShowId", episode.showId);
  }
  return props;
}

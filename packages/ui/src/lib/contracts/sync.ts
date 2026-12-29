// ── Settings (cloud, LWW: GET /v2/settings, PUT /v2/settings/{key}) ──────

export interface SettingRow {
  value: unknown;
  version: number;
  updatedAtMs: number;
}

export interface SettingsResponse {
  /** Native offline fallback. Never grants permission to upload text. */
  offline?: boolean;
  settings: Record<string, SettingRow>;
}

/** One re-listen episode's resume point (cloud, LWW). `positionMs: 0` is the
 *  "finished — start fresh" tombstone. Mirrors savi-cloud
 *  `PlaybackPositionRow`.
 */
export interface PlaybackPositionRow {
  positionMs: number;
  durationMs: number | null;
  updatedAtMs: number;
}

/**
 * The `audioSync` setting value — roams the Drive-sync config across devices.
 */
export interface AudioSyncSettings {
  enabled: boolean;
  /** User-chosen vault path (nested allowed, e.g. "Learning/Savi"). */
  vaultPath: string;
  /**
   * Drive folder id of the vault leaf, once created (stable across renames).
   */
  vaultFolderId: string | null;
  /** When the one-off fragmented-MP4 migration finished for this connection
   *  (0.30.0), or absent/null if it has not run.
   *
   *  Carried on the Drive connection rather than in a separate key because
   *  that is exactly its scope: connecting a DIFFERENT Drive brings a
   *  different set of files, which have not been migrated. Resetting the
   *  connection therefore resets this, which is the correct behaviour and is
   *  free. */
  fragmentMigratedAtMs?: number | null;
}

// ── Google Drive token broker (GET /v2/drive/status) ────────────────────

export interface DriveStatus {
  connected: boolean;
  /** Present when a completed dance awaits in-app confirmation. */
  pendingConfirmation?: boolean;
  /** The linked Google account (shown at confirm time; null if unknown). */
  googleEmail?: string | null;
  updatedAtMs?: number;
}

// ── Audio sync manifest (daemon: GET /v2/episodes/{id}/sync-manifest) ────

export type SyncFileKind = "audio" | "sidecar" | "subtitles" | "recap";

export interface SyncFileEntry {
  kind: SyncFileKind;
  size: number;
  /** Lowercase hex MD5 — matches Drive's md5Checksum for verification. */
  md5: string;
  sha256?: string;
}

export interface SyncManifest {
  driveSyncEligible?: boolean;
  syncVersion?: string | null;
  episodeId: string;
  /** Durable identity Drive files key on; null for legacy flat ingests. */
  captureId: string | null;
  lang: string | null;
  title: string | null;
  /** A capture session is open right now — don't sync. */
  capturing: boolean;
  /** Newest take's wall-clock time — the quiescence signal. */
  lastTakeAtMs: number | null;
  subtitlesFormat: string | null;
  restoreRevision?: string;
  files: SyncFileEntry[];
}

// ── Engaged learning time (SV-21) ────────────────────────────────────────

/** One session as pushed to the cloud in an `EventBatch`. Mirrors savi-core's
 *  `EngagementSession`; `ActivityKind` lives in `engagementClock.ts` so the
 *  clock file stays a standalone twin of the extension's copy. */
export interface EngagementSessionPayload {
  id: string;
  kind: import("../engagementClock").ActivityKind;
  lang: string;
  source?: string;
  engagedMs: number;
  startedAtMs: number;
  endedAtMs: number;
  tzOffsetMin: number;
  /** SV-30 measured WPM: speech ms + raw tokens of the lines that played in
   *  this block, and the session's gloss environment. Both speech halves or
   *  neither — the server drops a lone half. */
  speakingMs?: number;
  spokenTokenCount?: number;
  glossMode?: "bare" | "glossed";
  createdAtMs: number;
}

/** The `POST /v2/events` batch. Only `sessions` is used from the UI — the
 *  other two streams reach the cloud via the daemon outbox. */
export interface EventBatchPayload {
  encounters?: unknown[];
  actions?: unknown[];
  sessions?: EngagementSessionPayload[];
}

export interface PushResponse {
  stored: number;
  maxSeq: number;
}

/** `GET /v2/posters`. A CDN URL, never image bytes — the browser fetches
 *  straight from TMDB and Savi stays out of the media path. */
export interface PosterResponse {
  posterUrl: string | null;
  backdropUrl: string | null;
  title: string | null;
  year: number | null;
  /** TMDB's id for the match — the join key between a library show and the
   *  show-selector's simulations (the dynamic speech-speed threshold). */
  tmdbId: number | null;
}

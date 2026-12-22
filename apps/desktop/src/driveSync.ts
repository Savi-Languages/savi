// The desktop Drive upload loop: enumerate local episodes, upload each to the
// user's own Google Drive, and — only after every file's checksum is verified
// in Drive — ask the daemon to delete the local copies. Modeled on sync.ts
// (the outbox drain): the daemon holds no cloud credential; this signed-in
// client does all the cloud/Drive I/O.
//
// Invariants:
// - Toggle-off / signed-out / not-connected all take the SAME early return
//   (0 uploaded), so "sync off" is the same code path as offline.
// - A file is uploaded then VERIFIED (Drive's md5Checksum vs the daemon's
//   sync-manifest md5) before the episode is deleted. A mismatch never
//   deletes anything.
// - audio is uploaded LAST, so a half-synced episode (missing audio) stays
//   invisible to readers, which require audio+sidecar.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import {
  api,
  prepareEpisodeVocabulary,
  type Sidecar,
  bytesToBase64,
  drive as driveSingleton,
  DriveError,
  getAudioSyncForSession,
  isAudioSyncLoaded,
  isAudioSyncLoadFailed,
  openEpisodeIds,
  setDriveSyncStatus,
  type SyncFileKind,
  type SyncManifest,
} from "@savi/ui";
import type { AudioSyncSettings } from "@savi/ui";
import type { DriveClient, DriveFile, SaviAppProperties } from "@savi/ui";

const POLL_MS = 60_000;
/** Upload order — audio LAST so half-synced episodes stay invisible. */
const UPLOAD_ORDER: SyncFileKind[] = ["subtitles", "recap", "sidecar", "audio"];

/** New source-timeline coverage the cloud copy must hold before it is worth
 *  importing as a take. Small enough that a genuine extra line counts, large
 *  enough to absorb the rounding a re-encode can shift a span boundary by. */
const MERGE_MIN_NEW_MS = 1_000;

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

interface EpisodeSummary {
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

const MIME: Record<SyncFileKind, string> = {
  audio: "audio/mp4",
  sidecar: "application/json",
  subtitles: "text/plain",
  recap: "audio/mp4",
};

/** Base language subtag ("ja-CC" → "ja"); "und" when unknown. */
function baseLang(lang: string | null): string {
  const base = (lang ?? "").split(/[-_]/)[0]?.trim().toLowerCase();
  return base || "und";
}

/** Split a library id into [show, episode]. Flat ids (no "/") have no show. */
function splitLibraryId(id: string): { show: string | null; ep: string } {
  const slash = id.indexOf("/");
  if (slash < 0) return { show: null, ep: id };
  return { show: id.slice(0, slash), ep: id.slice(slash + 1) };
}

/** Drive filename for one artifact kind. */
function fileName(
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
function bytesPath(id: string, kind: SyncFileKind): string {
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

// ── appProperties fitting ───────────────────────────────────────────────────
//
// Drive rejects any custom property whose KEY + VALUE exceed 124 bytes of
// UTF-8 — as a 403 `propertyLengthLimitExceeded` at upload finalize, which the
// rate-limit backoff then retried forever. The old truncation counted CHARS
// ("chars ≈ bytes for the Latin metadata we stamp"), so every Japanese-named
// episode blew the cap threefold and Drive sync never uploaded a single file
// (Aug 8 → 27: one empty show folder was the entire vault).

const PROP_BYTE_CAP = 124;
const utf8 = new TextEncoder();

function byteLen(s: string): number {
  return utf8.encode(s).length;
}

/** Longest prefix of `s` that fits `maxBytes` of UTF-8, cut on a code-point
 *  boundary (never mid-character). */
function utf8Prefix(s: string, maxBytes: number): string {
  let bytes = 0;
  let out = "";
  for (const ch of s) {
    const b = byteLen(ch);
    if (bytes + b > maxBytes) break;
    out += ch;
    bytes += b;
  }
  return out;
}

/** Fit a DISPLAY value (title, show name) into the property budget. */
export function fitProp(key: string, value: string): string {
  const budget = PROP_BYTE_CAP - byteLen(key);
  return byteLen(value) <= budget ? value : utf8Prefix(value, budget);
}

/** FNV-1a over UTF-16 units — 8 hex chars, deterministic across devices. */
function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** Fit an IDENTITY value (captureId, episodeId, showId). Unlike display text,
 *  a plain prefix is dangerous here: these values are JOIN KEYS (the remote
 *  index matches stamped `saviCaptureId` against the local manifest), and two
 *  long ids sharing a prefix would collide. A hash of the FULL id rides in the
 *  last 9 bytes, so distinct ids stay distinct. Values that already fit pass
 *  through untouched — every pre-existing Latin-named upload keeps its stamp.
 */
export function fitId(key: string, value: string): string {
  const budget = PROP_BYTE_CAP - byteLen(key);
  if (byteLen(value) <= budget) return value;
  return `${utf8Prefix(value, budget - 9)}~${fnv1a(value)}`;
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
function indexKey(captureKey: string, kind: SyncFileKind): string {
  return `${captureKey}::${kind}`;
}

/**
 * One sync cycle. Returns counts + a rate-limit flag. Never throws for the
 * expected "not ready" cases (signed out, sync off, not connected, unreachable
 * daemon) — those return `{ uploaded: 0, … }` so the caller idles quietly.
 */
export async function driveSyncCycle(
  deps: DriveSyncDeps,
  stopped = () => false,
): Promise<DriveSyncResult> {
  const empty: DriveSyncResult = {
    uploaded: 0,
    deleted: 0,
    failed: 0,
    waiting: 0,
    keptLocal: 0,
    rateLimited: false,
  };

  // ── Gates (all share the offline/opted-out early return) ──────────────────
  const token = deps.cloudToken();
  if (!token || stopped()) return empty;
  const cfg = deps.settings();
  if (!cfg.enabled || !cfg.vaultFolderId) return empty;
  // A detached loop must never continue as the next user. Recheck before
  // every new request, especially after a successful last upload.
  const current = () => {
    const next = deps.settings();
    return (
      !stopped() &&
      deps.cloudToken() === token &&
      next.enabled &&
      next.vaultFolderId === cfg.vaultFolderId
    );
  };
  const assertCurrent = () => {
    if (!current()) throw new Error("Drive sync session changed");
  };
  const drive = deps.scopeDrive?.(assertCurrent) ?? deps.drive;

  let daemon: { url: string; token: string };
  try {
    daemon = await deps.getDaemon();
  } catch {
    return { ...empty, note: "daemon unreachable" };
  }
  const daemonBase = daemon.url.replace(/\/+$/, "");
  const daemonAuth = { authorization: `Bearer ${daemon.token}` };
  const manifestAuth = { ...daemonAuth, "x-savi-account": token };

  // The vault being trashed hides the whole library on other devices — surface
  // it instead of silently re-creating folders next to the trashed ones.
  try {
    if (!current()) return empty;
    if (!(await drive.folderExists(cfg.vaultFolderId))) {
      return {
        ...empty,
        note:
          "vault folder is in the Trash — restore it or choose a new " +
          "folder",
      };
    }
  } catch (e) {
    if (isRateLimit(e)) return { ...empty, rateLimited: true };
    return { ...empty, note: "couldn't reach Google Drive" };
  }

  // ── Enumerate local episodes + index the remote library once ──────────────
  let episodes: EpisodeSummary[];
  try {
    if (!current()) return empty;
    const res = await deps.fetchFn(`${daemonBase}/v2/episodes`, {
      headers: daemonAuth,
    });
    if (!res.ok) return { ...empty, note: `daemon episodes ${res.status}` };
    episodes = ((await res.json()) as { episodes: EpisodeSummary[] }).episodes;
  } catch {
    return { ...empty, note: "daemon unreachable" };
  }
  if (episodes.length === 0) return empty;

  let remote: DriveFile[];
  try {
    if (!current()) return empty;
    remote = await drive.listSaviFiles();
  } catch (e) {
    if (isRateLimit(e)) return { ...empty, rateLimited: true };
    return { ...empty, note: "couldn't list Google Drive" };
  }
  const index = buildIndex(remote);

  // ── Per-episode upload → verify → delete ──────────────────────────────────
  const folderCache = new Map<string, Promise<string>>();
  const result: DriveSyncResult = {
    uploaded: 0,
    deleted: 0,
    failed: 0,
    waiting: 0,
    keptLocal: 0,
    rateLimited: false,
  };

  for (let episode of episodes) {
    if (!current()) break;
    let manifest: SyncManifest;
    const id = encodeURIComponent(episode.id);
    try {
      if (!current()) return result;
      const res = await deps.fetchFn(
        `${daemonBase}/v2/episodes/${id}/sync-manifest`,
        {
          headers: manifestAuth,
        },
      );
      if (!res.ok) continue;
      manifest = (await res.json()) as SyncManifest;
    } catch {
      continue;
    }

    if (manifest.driveSyncEligible !== true) {
      result.keptLocal += 1;
      result.note ??=
        "Some recordings are kept on this device because " +
        "their sync account could not be verified.";
      continue;
    }

    // Skip rules: mid-capture (waiting — it'll sync on a later cycle) or
    // incomplete. No time-based quiescence: a re-captured episode MERGES the
    // cloud copy back in below before uploading, so syncing early never
    // costs coverage.
    if (manifest.capturing) {
      result.waiting += 1;
      continue;
    }
    if (!manifest.syncVersion) continue;
    const kinds = new Set(manifest.files.map((f) => f.kind));
    if (!kinds.has("audio") || !kinds.has("sidecar")) continue;

    const captureId = manifest.captureId ?? `ingest:${manifest.episodeId}`;
    const listedId = episode.captureId ?? `ingest:${episode.id}`;
    if (manifest.episodeId !== episode.id || captureId !== listedId) {
      result.waiting += 1;
      continue;
    }
    const epId = encodeURIComponent(manifest.episodeId);
    // The FITTED id — what actually gets stamped remotely, so it is also what
    // every remote-index lookup must use.
    const captureKey = fitId("saviCaptureId", captureId);
    const lang = baseLang(manifest.lang);
    const { show, ep } = splitLibraryId(manifest.episodeId);
    const folderPath = show ? `${lang}/${show}` : lang;
    const folderKey = folderPath;

    try {
      // ── Merge-back: the cloud holds audio this local build doesn't ────────
      // An earlier session may have been uploaded and its local takes deleted
      // (or another device synced) while a NEW capture of the same episode
      // exists here. Import the cloud copy as a take FIRST (idempotent on its
      // md5), so the upload below EXPANDS coverage instead of replacing it —
      // watching half an episode per day converges on the whole thing. On any
      // merge failure, never upload past it: that would clobber cloud audio
      // this device doesn't have.
      const localAudio = manifest.files.find((f) => f.kind === "audio");
      const cloudAudio = index.get(indexKey(captureKey, "audio"));
      const cloudSidecar = index.get(indexKey(captureKey, "sidecar"));
      const checksumsDiffer =
        localAudio !== undefined &&
        cloudAudio?.md5Checksum !== undefined &&
        cloudAudio.md5Checksum !== localAudio.md5 &&
        cloudSidecar !== undefined;
      // Flat ingests cannot import a competing version as a take.
      // Keep both copies. Empty or malformed spans can look redundant.
      if (
        manifest.captureId == null &&
        cloudAudio &&
        cloudAudio.md5Checksum !== localAudio?.md5
      ) {
        result.keptLocal += 1;
        continue;
      }
      if (checksumsDiffer) {
        // Sidecar FIRST. A differing checksum only says cloud ≠ local, and the
        // usual reason is our own last upload going stale the moment we
        // captured another take. The sidecar says what the cloud copy actually
        // COVERS — the question the merge-back is really asking — and reading
        // it costs kilobytes instead of downloading the whole episode.
        if (!current()) return result;
        const sidecarRes = await drive.getMedia(cloudSidecar!.id);
        if (!sidecarRes.ok)
          throw new Error(
            `cloud sidecar download failed (Drive ${sidecarRes.status})`,
          );
        const sidecarJson = await sidecarRes.text();

        const cloudSpans = sidecarSpans(sidecarJson);
        // unreadable → import; never lose coverage
        let addedMs = Number.POSITIVE_INFINITY;
        if (cloudSpans !== null) {
          // Deliberately swallowed: this read only makes the merge SMARTER. If
          // the local sidecar can't be fetched or parsed we fall back to
          // importing, which is the old behaviour. Letting it throw would turn
          // "couldn't optimise" into "episode failed to sync".
          try {
            if (!current()) return result;
            const localSidecarRes = await deps.fetchFn(
              `${daemonBase}/v2/episodes/${epId}/sidecar`,
              { headers: daemonAuth },
            );
            if (localSidecarRes.ok) {
              const localSpans = sidecarSpans(await localSidecarRes.text());
              if (localSpans !== null)
                addedMs = coverageAddedMs(cloudSpans, localSpans);
            }
          } catch {
            /* keep addedMs = Infinity → import */
          }
        }

        // Below the threshold the cloud copy is our own stale upload: skip the
        // import (it would only add a duplicate take) and let the richer local
        // deliverable be uploaded over it below.
        if (addedMs >= MERGE_MIN_NEW_MS) {
          if (!current()) return result;
          const audioRes = await drive.getMedia(cloudAudio!.id);
          if (!audioRes.ok)
            throw new Error(
              `cloud audio download failed (Drive ${audioRes.status})`,
            );
          const audioBase64 = bytesToBase64(
            new Uint8Array(await audioRes.arrayBuffer()),
          );

          if (!current()) return result;
          const imp = await deps.fetchFn(
            `${daemonBase}/v2/episodes/${epId}/takes/import`,
            {
              method: "POST",
              headers: { ...manifestAuth, "content-type": "application/json" },
              body: JSON.stringify({
                syncVersion: manifest.syncVersion,
                sidecarJson,
                audioBase64,
                sourceMd5: cloudAudio!.md5Checksum,
                createdAtMs: cloudAudio!.createdTime
                  ? Date.parse(cloudAudio!.createdTime)
                  : undefined,
              }),
            },
          );
          if (!imp.ok) {
            result.failed += 1;
            continue;
          }
          // The merge rebuilt local files — re-read the manifest for fresh
          // md5s.
          if (!current()) return result;
          const again = await deps.fetchFn(
            `${daemonBase}/v2/episodes/${epId}/sync-manifest`,
            { headers: manifestAuth },
          );
          if (!again.ok) {
            result.failed += 1;
            continue;
          }
          manifest = (await again.json()) as SyncManifest;
          if (manifest.capturing) {
            result.waiting += 1;
            continue;
          }
          if (
            manifest.episodeId !== episode.id ||
            (manifest.captureId ?? `ingest:${episode.id}`) !== captureId
          ) {
            throw new Error("Episode identity changed during merge");
          }

          if (manifest.driveSyncEligible !== true || !manifest.syncVersion) {
            result.keptLocal += 1;
            continue;
          }
          const available = new Set(manifest.files.map((f) => f.kind));
          if (!available.has("audio") || !available.has("sidecar")) {
            result.waiting += 1;
            continue;
          }
        }
      }

      if (!current()) return result;
      // The initial listing and Drive can agree on stale counts, even when
      // both remote checksums are current. Bracket the fresh summary with
      // manifests before writing metadata or acknowledging the files.
      const refreshed = await deps.fetchFn(`${daemonBase}/v2/episodes`, {
        headers: manifestAuth,
      });
      if (!refreshed.ok) {
        throw new Error(`episode summary ${refreshed.status}`);
      }
      const { episodes: summaries } = (await refreshed.json()) as {
        episodes: EpisodeSummary[];
      };
      const merged = summaries.find(
        (e) =>
          e.id === manifest.episodeId &&
          (e.captureId ?? `ingest:${e.id}`) === captureId,
      );
      if (
        !merged ||
        !Number.isFinite(merged.durationMs) ||
        merged.durationMs < 0 ||
        !Number.isInteger(merged.lineCount) ||
        merged.lineCount < 0
      ) {
        throw new Error("Episode summary missing or invalid");
      }
      // The listing and manifest are separate reads. A rebuild can
      // finish between them even when the capture ID is unchanged.
      assertCurrent();
      const check = await deps.fetchFn(
        `${daemonBase}/v2/episodes/${epId}/sync-manifest`,
        { headers: manifestAuth },
      );
      if (!check.ok) throw new Error("Manifest recheck failed");
      const checked = (await check.json()) as SyncManifest;
      if (
        checked.capturing ||
        checked.episodeId !== manifest.episodeId ||
        checked.captureId !== manifest.captureId ||
        checked.restoreRevision !== manifest.restoreRevision ||
        checked.driveSyncEligible !== true ||
        checked.syncVersion !== manifest.syncVersion ||
        JSON.stringify(checked.files) !== JSON.stringify(manifest.files)
      ) {
        result.waiting += 1;
        continue;
      }
      episode = merged;

      assertCurrent();
      if (!folderCache.has(folderKey)) {
        folderCache.set(
          folderKey,
          drive.ensureFolderPath(folderPath, cfg.vaultFolderId),
        );
      }
      const parentId = await folderCache.get(folderKey)!;

      let allVerified = true;
      const description = identityDescription(captureId, manifest.episodeId);
      if (!current()) return result;
      for (const kind of UPLOAD_ORDER) {
        assertCurrent();
        const entry = manifest.files.find((f) => f.kind === kind);
        if (!entry) continue;
        const existing = index.get(indexKey(captureKey, kind));
        if (existing && existing.md5Checksum === entry.md5) {
          // Matching bytes can still have stale summary metadata from an
          // older sync. Repair it without uploading the media again.
          const desired = appProps(kind, captureKey, manifest, episode, lang);
          const have = existing.appProperties;
          const patch: Partial<SaviAppProperties> = {};
          const keys = [
            "saviShowId",
            "saviShow",
            "saviDurationMs",
            "saviLineCount",
          ] as const;
          for (const key of keys) {
            if (desired[key] && desired[key] !== have?.[key]) {
              patch[key] = desired[key];
            }
          }
          const rename = existing.description !== description;
          if (rename || Object.keys(patch).length) {
            if (!current()) return result;
            await drive.updateMetadata(existing.id, {
              ...(rename ? { description } : {}),
              ...(Object.keys(patch).length ? { appProperties: patch } : {}),
            });
          }
          continue;
        }

        if (!current()) return result;
        const bytes = await fetchBytes(
          deps,
          daemonBase,
          daemonAuth,
          manifest.episodeId,
          kind,
          entry.size,
          entry.sha256,
        );
        assertCurrent();
        const props = appProps(kind, captureKey, manifest, episode, lang);
        const name = fileName(ep, kind, manifest.subtitlesFormat);

        let stored: DriveFile;
        if (existing) {
          if (!current()) return result;
          stored = await drive.resumableUpdate(
            existing.id,
            bytes,
            MIME[kind],
            {
              appProperties: props,
              description,
            },
          );
        } else {
          if (!current()) return result;
          stored = await drive.resumableCreate(bytes, MIME[kind], {
            name,
            parents: [parentId],
            appProperties: props,
            description,
          });
          index.set(indexKey(captureKey, kind), stored);
        }

        if (
          stored.md5Checksum !== entry.md5 ||
          (stored.size != null && stored.size !== entry.size)
        ) {
          // Corrupt transfer: never delete local. Trash a freshly-created bad
          // file (an update-mismatch is retried in place next cycle).
          allVerified = false;
          if (!existing) {
            try {
              if (!current()) return result;
              await drive.trashFile(stored.id);
            } catch {
              /* best-effort */
            }
            index.delete(indexKey(captureKey, kind));
          }
          break;
        }
        result.uploaded += 1;
      }

      if (allVerified) {
        if (deps.openEpisodes?.().includes(manifest.episodeId)) {
          // The player is sitting on this very episode — deleting now yanks
          // the files under it. The upload already succeeded, so nothing is
          // at risk; the cycle after the user navigates away reclaims it.
          result.keptLocal += 1;
          continue;
        }
        if (!current()) return result;
        let prepared = true;
        try {
          if (deps.beforeReclaim)
            prepared = await deps.beforeReclaim(
              episode,
              manifest,
              daemon,
              current,
            );
        } catch {
          prepared = false;
        }
        // Preparation may outlive this account or a return to the player.
        if (!current()) {
          result.keptLocal += 1;
          return result;
        }
        if (!prepared) {
          result.keptLocal += 1;
          result.note =
            "Upload complete. Keeping local files until vocabulary " +
            "preparation syncs.";
          continue;
        }
        if (deps.openEpisodes?.().includes(manifest.episodeId)) {
          result.keptLocal += 1;
          continue;
        }
        // Acknowledgment covers both the account-bound version and its files.
        const del = await deps.fetchFn(
          `${daemonBase}/v2/episodes/${epId}/sync-manifest`,
          {
            method: "DELETE",
            headers: { ...manifestAuth, "content-type": "application/json" },
            body: JSON.stringify({
              syncVersion: manifest.syncVersion,
              captureId: manifest.captureId ?? null,
              restoreRevision: manifest.restoreRevision,
              files: manifest.files,
            }),
          },
        );
        if (del.ok) {
          result.deleted += 1;
        } else if (del.status === 409) {
          // The daemon declined: a multi-take store (its takes are not in the
          // cloud), or a capture that started during this cycle. Neither is a
          // failure — the upload succeeded and the bytes are safe — but the
          // space cannot be reclaimed, and this repeats every cycle. Count it
          // so "why isn't my disk shrinking?" is answerable from the status
          // instead of from the source.
          result.keptLocal += 1;
        } else {
          result.failed += 1;
        }
      } else {
        result.failed += 1;
        result.note ??=
          "Drive verification failed for a recording. Its local files " +
          "were kept.";
      }
    } catch (e) {
      if (!current()) break;
      // Keep diagnostics while distinguishing permanent failures from backoff.
      if (!result.firstError) result.firstError = String(e);
      if (isRateLimit(e)) {
        result.rateLimited = true;
        break; // abort the cycle; resume next tick after backoff
      }
      result.failed += 1;
      result.note ??=
        e instanceof DriveError
          ? `A recording could not sync (Drive ` +
            `${e.status}${e.reason ? `: ${e.reason}` : ""}). Its local ` +
            `files were kept.`
          : "A recording could not sync. Its local files were kept.";
    }
  }

  return result;
}

/** Oldest-createdTime wins per (captureId, kind); dedupe collisions arbitrarily
 *  (a later cycle trashes younger duplicates it re-encounters). */
function buildIndex(files: DriveFile[]): Map<string, DriveFile> {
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

function appProps(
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

async function fetchBytes(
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

function isRateLimit(e: unknown): boolean {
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

function tauriDeps(): DriveSyncDeps {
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

/**
 * Start the background upload loop while signed in. Interval + focus/visibility
 * (a hidden webview throttles timers). Backs off exponentially on a Google rate
 * limit. Returns a cleanup fn (call on sign-out / unmount).
 */
export function startDriveSyncLoop(
  deps: DriveSyncDeps = tauriDeps(),
): () => void {
  let stopped = false;
  let running = false;
  let backoffMs = 0;
  let nextAllowedAt = 0;
  let lastLogged = "";

  // One line per CHANGE in what the cycle is doing (including which early
  // gate is holding it shut) — a loop early-returning on a disabled toggle
  // for weeks is otherwise indistinguishable from one uploading happily.
  function logCycle(line: string): void {
    if (line === lastLogged) return;
    lastLogged = line;
    void invoke("log_drive_cycle", { line }).catch(() => {});
  }

  function gateReason(): string {
    if (!deps.cloudToken()) return "idle: signed out";
    // The DEFAULT settings are indistinguishable from a real "sync off" —
    // and the default is what a failed or still-pending cloud load leaves in
    // place. Say which it is: "toggle is OFF" pointed a night's debugging at
    // a checkbox when the row simply hadn't loaded yet.
    if (isAudioSyncLoadFailed())
      return (
        "idle: settings load FAILED — cloud unreachable, sync defaults " + "off"
      );
    if (!isAudioSyncLoaded())
      return "idle: settings still loading from the cloud";
    const cfg = deps.settings();
    if (!cfg.enabled) return "idle: sync toggle is OFF";
    if (!cfg.vaultFolderId) return "idle: no vault folder chosen";
    return "idle: nothing to do";
  }

  async function tick(): Promise<void> {
    if (running || stopped) return;
    if (backoffMs > 0 && deps.now() < nextAllowedAt) return;
    running = true;
    setDriveSyncStatus({ active: true });
    try {
      const result = await driveSyncCycle(deps, () => stopped);
      if (stopped) return;
      // Surface non-idle cycles on the shell's stderr (savi's terminal). The
      // drawer shows notes and waiting/kept counts but NOT failures — a cycle
      // that fails every upload otherwise reports nothing anywhere.
      if (
        result.uploaded ||
        result.deleted ||
        result.failed ||
        result.rateLimited ||
        result.note ||
        result.firstError
      ) {
        logCycle(
          `uploaded ${result.uploaded}, deleted ${result.deleted}, failed ` +
            `${result.failed}` +
            (result.rateLimited ? ", rate-limited" : "") +
            (result.note ? ` — ${result.note}` : "") +
            (result.firstError ? ` — first error: ${result.firstError}` : ""),
        );
      } else {
        logCycle(gateReason());
      }
      if (result.rateLimited) {
        backoffMs = backoffMs === 0 ? 1000 : Math.min(backoffMs * 2, 64_000);
        nextAllowedAt = deps.now() + backoffMs;
      } else {
        backoffMs = 0;
      }
      // Publish a snapshot the settings drawer can show.
      const now = deps.now();
      setDriveSyncStatus({
        active: false,
        lastCycleAtMs: now,
        waiting: result.waiting,
        keptLocal: result.keptLocal,
        note:
          [
            result.note,
            result.rateLimited && "Google rate limit. Retrying shortly.",
          ]
            .filter(Boolean)
            .join(" ") || null,
        ...(result.uploaded > 0 || result.deleted > 0
          ? { lastUploadedAtMs: now }
          : {}),
      });
    } catch {
      // Unexpected error — idle until the next tick.
      if (!stopped) setDriveSyncStatus({ active: false });
    } finally {
      running = false;
    }
  }

  const timer = window.setInterval(() => void tick(), POLL_MS);
  // The SHELL's clock too (savi#40): this interval suspends with the hidden
  // window — a tray app's resting state — but the shell's sync loop emits a
  // wake on its own tokio timer, and event delivery still runs in a hidden
  // webview. The interval stays as a fallback for hosts without the emitter;
  // `running` + the backoff gate dedupe any overlap.
  const shellWake: Promise<() => void> = listen(
    "savi://drive-tick",
    () => void tick(),
  ).catch(
    () => () => {}, // non-Tauri host (tests) — no shell to listen to
  );
  const onWake = (): void => {
    if (!document.hidden) void tick();
  };
  window.addEventListener("focus", onWake);
  document.addEventListener("visibilitychange", onWake);
  void tick();

  return () => {
    stopped = true;
    // The next account must not inherit this loop's diagnostics.
    setDriveSyncStatus({
      active: false,
      note: null,
      lastCycleAtMs: null,
      lastUploadedAtMs: null,
      waiting: 0,
      keptLocal: 0,
    });
    window.clearInterval(timer);
    void shellWake.then((un) => un());
    window.removeEventListener("focus", onWake);
    document.removeEventListener("visibilitychange", onWake);
  };
}

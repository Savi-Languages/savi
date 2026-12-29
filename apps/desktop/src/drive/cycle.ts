import {
  bytesToBase64,
  DriveError,
  fitId,
  type SyncManifest,
  type DriveFile,
  type SaviAppProperties,
} from "@savi/ui";
import {
  type DriveSyncDeps,
  type DriveSyncResult,
  type EpisodeSummary,
  buildIndex,
  baseLang,
  splitLibraryId,
  indexKey,
  sidecarSpans,
  coverageAddedMs,
  MERGE_MIN_NEW_MS,
  identityDescription,
  UPLOAD_ORDER,
  appProps,
  fileName,
  MIME,
} from "./metadata";
import { isRateLimit, fetchBytes } from "./transport";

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
          stored = await drive.resumableUpdate(existing.id, bytes, MIME[kind], {
            appProperties: props,
            description,
          });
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

import { useCallback, useEffect, useRef, useState, useMemo } from "react";
import { useAppLang } from "../lib/appLang";
import { retireEpisodeVocabulary } from "../lib/reviewPreparation";
import { trackAnalyticsEvent } from "../lib/analytics";
import { useAudioSync } from "../lib/audioSyncSettings";
import {
  driveCopyOf,
  driveLibraryEpisode,
  loadDriveLibrary,
  mergeLibrary,
  type DriveEpisode,
  type LibraryEpisode,
} from "../lib/driveLibrary";
import { bumpLibrary, useLibraryRevision } from "../lib/libraryRevision";
import {
  compareEpisodesLatestFirst,
  displayTitle,
  episodeLabel,
  showGroups,
} from "../lib/episodeDisplay";
import { singleEpisodeId } from "../lib/showLibrary";
import { buildContinuousPlaybackQueue } from "../lib/continuousPlaybackQueue";
import { useSavedEpisodeLibrary } from "../lib/savedEpisodeLibrary";
import { accountSubject } from "../lib/accountSubject";
import { deleteLibraryEpisode } from "../lib/deleteLibraryEpisode";
import {
  nativeEpisodeDownloads,
  withSavedEpisodes,
} from "../lib/episodeDownloads";
import PageHeader from "./PageHeader";
import Icon from "./Icon";
import { formatDuration } from "../lib/format";
import { toSaviError } from "../lib/saviError";
import type { SaviError } from "../lib/saviError";
import { describeError } from "../lib/api";
import {
  api as cloudApi,
  daemonApi as api,
  drive,
  episodeCache,
} from "../lib/instances";
import type { EpisodeSummary } from "../lib/types";
import FaultNotice from "./FaultNotice";
import { faultHeadline } from "./faultPresentation";

interface Props {
  onOpen(episode: LibraryEpisode, episodeQueue: LibraryEpisode[]): void;
  onOpenTakes(episode: LibraryEpisode): void;
  /** Restrict to one show (a `showGroups` key). Empty string = every episode,
   *  which is how the Re-listen page's "browse all" entry point works. */
  showKey?: string;
  onBack?(): void;
}

type DownloadState = "downloading" | "downloaded";

export default function EpisodeList({
  onOpen,
  onOpenTakes,
  showKey,
  onBack,
}: Props) {
  const [episodes, setEpisodes] = useState<EpisodeSummary[] | null>(null);
  // `null` until the Drive half answers — see showLibrary.ts: a Drive-synced
  // library has no local episodes, so gating the empty state on the daemon
  // fetch alone flashed "No episodes" before Drive arrived.
  const [driveEps, setDriveEps] = useState<DriveEpisode[] | null>(null);
  const [error, setError] = useState<SaviError | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const nativeDownloads = nativeEpisodeDownloads();
  const saved = useSavedEpisodeLibrary();
  const availableDrive = useMemo(
    () => withSavedEpisodes(driveEps ?? [], saved ?? []),
    [driveEps, saved],
  );
  const [offline, setOffline] = useState(false);
  const [downloads, setDownloads] = useState<
    ReadonlyMap<string, DownloadState>
  >(new Map());
  const aliveRef = useRef(true);
  const audioSync = useAudioSync();

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const setDownload = useCallback((id: string, state: DownloadState | null) => {
    if (!aliveRef.current) return;
    setDownloads((prev) => {
      const next = new Map(prev);
      if (state === null) next.delete(id);
      else next.set(id, state);
      return next;
    });
  }, []);

  // No daemon configured on this host (web today) — that's an expected state,
  // not an error: don't fire a doomed request, say what's missing. Drive
  // episodes can still fill the library on such a host.
  const unwired = !api.hasBaseUrl;

  // App-wide language mode (set in Settings) filters the library like it
  // filters words. The full list stays cached; switching is instant.
  // An episode with NO language (a capture whose subtitle language was
  // unknown, e.g. sideloaded subs) shows under every mode — a null lang must
  // never make an episode unreachable.
  const lang = useAppLang();
  // Merge local (daemon) + Drive episodes; local wins on a display-id
  // collision (a re-captured episode hides its still-present Drive copy).
  const merged = mergeLibrary(episodes ?? [], availableDrive);
  const settled = episodes !== null && driveEps !== null && saved !== null;
  const langEpisodes = merged.filter(
    (ep) => ep.lang == null || ep.lang === lang,
  );

  // Scope comes from the route: a show key (the shows grid is the navigation
  // now — the old in-page dropdown duplicated it and is gone), an
  // `episode:<id>` key for a single-episode card (a film or a flat legacy
  // capture — the grid draws those as cards of their own), "" for the legacy
  // loose-episodes view, or undefined for everything. Grouping keys on the
  // STABLE platform show id where known (display names drift with the
  // streaming profile's UI language), with sanitized-folder fallback +
  // aliasing so pre-showId and Drive copies land together.
  const groups = showGroups(langEpisodes);
  const singleId = singleEpisodeId(showKey);
  const single =
    singleId !== undefined
      ? langEpisodes.find((ep) => ep.id === singleId)
      : undefined;
  const inShow =
    showKey !== undefined && showKey !== "" && singleId === undefined;
  const headerTitle =
    singleId !== undefined
      ? single !== undefined
        ? displayTitle(single)
        : "Episodes"
      : inShow
        ? (groups.options.find(([key]) => key === showKey)?.[1] ?? "Episodes")
        : showKey === ""
          ? "Loose episodes"
          : "Episodes";
  const visibleEpisodes = (
    singleId !== undefined
      ? langEpisodes.filter((ep) => ep.id === singleId)
      : inShow
        ? langEpisodes.filter((ep) => groups.keyFor(ep) === showKey)
        : showKey === ""
          ? langEpisodes.filter((ep) => groups.keyFor(ep) === null)
          : langEpisodes
  )
    // "Latest episodes first" (the spec): newest episode number first — see
    // compareEpisodesLatestFirst for why file dates can't be trusted to lead.
    .slice()
    .sort(compareEpisodesLatestFirst);
  // Browsing stays newest-first, while playback moves forward within a show,
  // continues into the next Re-listen show, and wraps after the whole library.
  // Build it here as well as at App scope so playback can start with the full
  // queue immediately, before a background transition is possible.
  const playbackQueue = useMemo(
    () => buildContinuousPlaybackQueue(langEpisodes),
    [langEpisodes],
  );

  // Load the Drive library when audio sync is on. Best-effort: a mint failure
  // (not connected on this device, revoked) just leaves the Drive list empty.
  useEffect(() => {
    if (!audioSync.enabled) {
      setDriveEps([]); // nothing to wait for
      return;
    }
    let alive = true;
    setDriveEps(null);
    const refreshDrive = () =>
      void loadDriveLibrary(drive)
        .then((eps) => {
          if (alive) setDriveEps(eps);
        })
        .catch(() => {
          if (alive) setDriveEps((prev) => prev ?? []);
        });
    refreshDrive();
    const wake = () => {
      if (!document.hidden) refreshDrive();
    };
    const timer = window.setInterval(wake, 20000);
    window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", wake);
    return () => {
      alive = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [audioSync.enabled]);

  useEffect(() => {
    if (!nativeDownloads) return;
    let active = true;
    void Promise.all(
      availableDrive.map(
        async (ep) =>
          [
            ep.episodeId,
            await nativeDownloads.has(driveLibraryEpisode(ep)),
          ] as const,
      ),
    ).then((states) => {
      if (active)
        setDownloads((prev) => {
          const next = new Map(prev);
          for (const [id, saved] of states)
            if (next.get(id) !== "downloading") {
              if (saved) next.set(id, "downloaded");
              else next.delete(id);
            }
          return next;
        });
    });
    return () => {
      active = false;
    };
  }, [availableDrive, nativeDownloads]);

  // Auto-tag null-lang episodes with the CURRENT language mode (founder call:
  // you're normally in the language you're capturing). Durable on the daemon
  // (sidecar + capture metadata), optimistic in local state; mislabels are
  // correctable — tagging again just rewrites the metadata. Runs before any
  // playback, so heard events carry the tagged language.
  useEffect(() => {
    if (episodes === null) return;
    for (const ep of episodes) {
      if (ep.lang != null) continue;
      api
        .setEpisodeLang(ep.id, lang)
        .then(({ lang: tagged }) => {
          if (!aliveRef.current) return;
          setEpisodes(
            (prev) =>
              prev?.map((e) => (e.id === ep.id ? { ...e, lang: tagged } : e)) ??
              prev,
          );
        })
        .catch(() => {
          // Offline / cached list — stays null (still visible everywhere).
        });
    }
  }, [episodes, lang]);

  const load = useCallback(() => {
    if (unwired) {
      setEpisodes([]);
      return;
    }
    setError(null);
    setEpisodes(null);
    setOffline(false);

    const markDownloaded = () =>
      episodeCache
        .listDownloaded()
        .then((ids) => {
          if (!aliveRef.current) return;
          setDownloads((prev) => {
            const next = new Map(prev);
            for (const id of ids)
              if (next.get(id) !== "downloading") next.set(id, "downloaded");
            return next;
          });
        })
        .catch(() => {});

    api
      .getEpisodes()
      .then((r) => {
        if (!aliveRef.current) return;
        setEpisodes(r.episodes);
        void markDownloaded();
      })
      .catch(async (e: unknown) => {
        // Daemon unreachable — fall back to episodes downloaded for offline.
        const cached = await episodeCache
          .listDownloadedSummaries()
          .catch(() => []);
        if (!aliveRef.current) return;
        if (cached.length > 0) {
          setOffline(true);
          setEpisodes(cached);
          setDownloads(new Map(cached.map((ep) => [ep.id, "downloaded"])));
        } else {
          setError(
            toSaviError(e, {
              component: "ui.episodeList",
              code: "save_failed",
            }),
          );
        }
      });
  }, [unwired]);

  // Reload on mount, and whenever the library changes elsewhere (e.g. episodes
  // restored to disk on Drive disconnect, so they show up without an app
  // reload).
  const libraryRevision = useLibraryRevision();
  useEffect(() => {
    load();
  }, [load, libraryRevision]);

  // SILENT refresh: a capture finished in the browser must appear here without
  // navigating away and back. Unlike load(), never resets state (no "Loading…"
  // flash) and failures keep the last good list. Focus/visibility catches the
  // switch back from the browser instantly; the interval covers same-screen
  // waiting.
  const refresh = useCallback(() => {
    if (unwired) return;
    api
      .getEpisodes()
      .then((r) => {
        if (!aliveRef.current) return;
        setEpisodes(r.episodes);
        setOffline(false);
      })
      .catch(() => {});
  }, [unwired]);

  useEffect(() => {
    const onWake = () => {
      if (!document.hidden) refresh();
    };
    window.addEventListener("focus", onWake);
    document.addEventListener("visibilitychange", onWake);
    const timer = window.setInterval(refresh, 20_000);
    return () => {
      window.removeEventListener("focus", onWake);
      document.removeEventListener("visibilitychange", onWake);
      window.clearInterval(timer);
    };
  }, [refresh]);

  const download = (ep: LibraryEpisode) => {
    setDownload(ep.id, "downloading");
    setDownloadError(null);
    (nativeDownloads && ep.source === "drive"
      ? nativeDownloads.download(ep)
      : episodeCache.downloadEpisode(ep.id)
    )
      .then(() => {
        setDownload(ep.id, "downloaded");
        bumpLibrary();
      })
      .catch((e: unknown) => {
        setDownloadError(`Download failed: ${describeError(e)}`);
        setDownload(ep.id, null);
      });
  };

  const remove = (ep: LibraryEpisode) => {
    if (
      !window.confirm(`Remove the offline download of “${displayTitle(ep)}”?`)
    )
      return;
    setDownloadError(null);
    void (
      nativeDownloads && ep.source === "drive"
        ? nativeDownloads.remove(ep)
        : episodeCache.removeDownload(ep.id)
    )
      .then(() => {
        setDownload(ep.id, null);
        bumpLibrary();
      })
      .catch((e: unknown) =>
        setDownloadError(`Download could not be removed: ${describeError(e)}`),
      );
  };

  const downloadButton = (ep: LibraryEpisode) => {
    const state = downloads.get(ep.id);
    if (state === "downloading") {
      return (
        <button
          className="dl-btn downloading"
          aria-label="Downloading…"
          aria-busy="true"
          disabled
        >
          <Icon name="download" />
        </button>
      );
    }
    if (state === "downloaded") {
      return (
        <button
          className="dl-btn downloaded"
          aria-label="Downloaded — tap to remove"
          onClick={() => remove(ep)}
        >
          <Icon name="check" />
        </button>
      );
    }
    return (
      <button
        className="dl-btn"
        aria-label="Download for offline"
        onClick={() => download(ep)}
      >
        <Icon name="download" />
      </button>
    );
  };

  return (
    <div className="screen">
      {downloadError && (
        <p className="state-detail" role="alert">
          {downloadError}
        </p>
      )}
      {/* The shell owns the app chrome now (SV-22); this header is just the
          drill-down's own title + back. */}
      <div className="p-4 pb-2">
        <PageHeader
          title={headerTitle}
          subtitle={
            visibleEpisodes.length > 0
              ? `${visibleEpisodes.length} ` +
                `episode${visibleEpisodes.length === 1 ? "" : "s"}`
              : undefined
          }
          onBack={onBack}
        />
      </div>

      {error !== null && (
        <div className="center-state">
          <div>
            <FaultNotice fault={error} />
            <p className="state-detail">
              Re-listen episodes come from the local daemon. Check it's running,
              or the server URL/token in settings.
            </p>
            <button className="primary-btn" onClick={load}>
              Retry
            </button>
          </div>
        </div>
      )}

      {error === null && !settled && visibleEpisodes.length === 0 && (
        <div className="center-state">Loading…</div>
      )}

      {error === null && settled && visibleEpisodes.length === 0 && (
        <div className="center-state">
          {unwired && !audioSync.enabled
            ? "Re-listen isn't available on this device yet — episodes live " +
              "on the desktop's local daemon, or turn on Google Drive audio " +
              "sync in settings to play your synced library here."
            : merged.length > 0
              ? `No “${lang}” episodes — the library has ${merged.length} ` +
                `in other languages. Switch language in settings.`
              : "No episodes in your library yet — capture one with the " +
                "browser extension while you watch (or ingest a subtitle + " +
                "audio pair) and it will show up here."}
        </div>
      )}

      {error === null && visibleEpisodes.length > 0 && (
        <main className="episode-list">
          {offline && (
            <p className="offline-hint">
              Offline — showing downloaded episodes.{" "}
              <button className="linklike inline" onClick={load}>
                Retry
              </button>
            </p>
          )}
          {visibleEpisodes.map((ep) => (
            <div key={`${ep.source}:${ep.id}`} className="episode-card">
              <button
                className="episode-open"
                onClick={() => {
                  trackAnalyticsEvent({
                    event: "episode_opened",
                    properties: { source: ep.source },
                  });
                  onOpen(ep, playbackQueue);
                }}
              >
                <span className="episode-title">
                  {inShow
                    ? episodeLabel(ep)
                    : displayTitle(ep, groups.labelFor(ep))}
                </span>
                <span className="episode-meta">
                  <span className="lang-chip">{ep.lang ?? "?"}</span>
                  <span>{ep.lineCount} lines</span>
                  <span>{formatDuration(ep.durationMs)}</span>
                  {ep.source === "drive" && (
                    <span
                      className="cloud-chip"
                      title="Synced to your Google Drive"
                    >
                      <Icon name="cloud" size={14} />
                    </span>
                  )}
                </span>
              </button>
              {/* Takes + offline download are daemon-only (a Drive episode has
                  no local take store and streams from Drive). */}
              {ep.source === "daemon" && ep.takeCount > 1 && (
                <button
                  className="takes-btn"
                  aria-label={`${ep.takeCount} captures — choose which to keep`}
                  onClick={() => onOpenTakes(ep)}
                >
                  <span className="takes-ico" aria-hidden="true">
                    <Icon name="copies" size={16} />
                  </span>
                  <span className="takes-n">{ep.takeCount}</span>
                </button>
              )}
              {((ep.source === "daemon" && episodeCache.available) ||
                (ep.source === "drive" && nativeDownloads)) &&
                downloadButton(ep)}
              <DeleteEpisodeButton
                episode={ep}
                driveCopy={driveCopyOf(ep, driveEps ?? [])}
                onDeleted={(removedCaptureId) => {
                  // Drop it locally AND bump the revision, so the shows grid
                  // (a separate loader) re-counts instead of showing a stale
                  // episode count for the show.
                  // Drop BOTH halves optimistically. The Drive list is not
                  // refetched by `load()` (it reloads only when audio-sync
                  // toggles), so without this the row survives until the
                  // view is remounted — which is what the founder saw.
                  setEpisodes(
                    (prev) => prev?.filter((e) => e.id !== ep.id) ?? prev,
                  );
                  if (removedCaptureId !== undefined) {
                    setDriveEps((prev) =>
                      prev
                        ? prev.filter((d) => d.captureId !== removedCaptureId)
                        : prev,
                    );
                  }
                  bumpLibrary();
                }}
              />
            </div>
          ))}
        </main>
      )}
    </div>
  );
}

/** Delete an episode's local files.
 *
 *  Deliberately understated — an icon that only commits on a second, explicit
 *  click. Destructive and irreversible (deliverable, sidecar, recap and the
 *  whole take store), so it must not sit one stray tap away from a list people
 *  scroll; but it also must exist, because a mis-captured or duplicated
 *  episode is otherwise stuck in the library forever.
 *
 *  Inline confirm rather than a modal: a modal for a per-row action steals
 *  focus and hides the row you are deleting, and the second click is already
 *  the deliberate act.
 */
function DeleteEpisodeButton({
  episode,
  driveCopy,
  onDeleted,
}: {
  episode: LibraryEpisode;
  /** The synced twin, if this episode has one — deleted alongside the local
   *  copy, since leaving it would make the row reappear from the cloud. */
  driveCopy?: DriveEpisode;
  /** Passes back the capture id actually removed, so the caller can drop the
   *  Drive row too — a Drive-sourced `LibraryEpisode` and its `DriveEpisode`
   *  are two different objects, and only the latter is in `driveEps`. */
  onDeleted(removedCaptureId?: string): void;
}) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<SaviError | null>(null);

  // Disarm on a beat of inactivity, so a half-pressed delete never lingers
  // waiting for an accidental second click.
  useEffect(() => {
    if (!armed) return;
    const t = window.setTimeout(() => setArmed(false), 4000);
    return () => window.clearTimeout(t);
  }, [armed]);

  if (error !== null) {
    return (
      <button
        className="episode-delete error"
        title={error.toText()}
        onClick={() => setError(null)}
        aria-label={`Delete failed: ${faultHeadline(error)}`}
      >
        !
      </button>
    );
  }

  if (!armed) {
    return (
      <button
        className="episode-delete"
        aria-label={
          driveCopy
            ? `Delete ${episode.title} from this device and Google Drive`
            : `Delete ${episode.title} from this device`
        }
        title={
          driveCopy
            ? "Delete here and from Google Drive"
            : "Delete from this device"
        }
        onClick={() => setArmed(true)}
      >
        <Icon name="trash" />
      </button>
    );
  }

  return (
    <button
      className="episode-delete confirm"
      disabled={busy}
      aria-label={`Confirm deleting ${episode.title}`}
      title={
        driveCopy
          ? "Removes the audio, transcript and every take — here AND from " +
            "your Google Drive (to its trash). Click again to confirm."
          : "Removes the audio, transcript and every take. Click again to " +
            "confirm."
      }
      onClick={() => {
        setBusy(true);
        void (async () => {
          try {
            await retireEpisodeVocabulary(episode);
            // Local first. If the Drive half then fails, the episode is still
            // listed (from the cloud) and can be retried — whereas trashing
            // the cloud copy first and failing locally would let the sync loop
            // re-upload it, and the delete would silently undo itself.
            if (episode.source === "daemon") {
              await api.deleteEpisode(episode.id);
            }
            if (driveCopy) {
              const { failed } = await trashDriveEpisode(drive, driveCopy);
              if (failed.length > 0) {
                throw new Error(
                  `local copy deleted, but ${failed.length} Drive file${
                    failed.length === 1 ? "" : "s"
                  } could not be trashed`,
                );
              }
            }
            onDeleted(driveCopy?.captureId ?? episode.captureId ?? undefined);
          } catch (e: unknown) {
            setBusy(false);
            setArmed(false);
            // 409 = a capture is still running for this episode; the daemon's
            // message says so, and retrying after it finishes is the fix.
            setError(
              toSaviError(e, {
                component: "ui.episodeList",
                code: "save_failed",
              }),
            );
          }
        })();
      }}
    >
      {busy ? "…" : "delete?"}
    </button>
  );
}

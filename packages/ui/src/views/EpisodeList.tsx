import { EpisodeCover } from "./ShowArtwork";
import PlaybackSource from "./PlaybackSource";
import { cachedShow, loadShow, savedShowFilter } from "../lib/relistenCatalog";
import { computerLibrary } from "../lib/libraryReads";
import { goBack, navigate } from "../lib/navigation";
import {
  orderedReadingEpisodes,
  readingEpisodeKey,
} from "../lib/episodeReading";
import { readingProgress, useEpisodeReading } from "./useEpisodeReading";
import "./library.css";
import LoadingLabel from "./LoadingLabel";
import { useCallback, useEffect, useRef, useState, useMemo } from "react";
import { useAppLang, langName } from "../lib/appLang";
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
  cleanTitle,
  compareEpisodesLatestFirst,
  displayTitle,
  episodeLabel,
  showGroups,
} from "../lib/episodeDisplay";
import { singleEpisodeId } from "../lib/showLibrary";
import { useSavedEpisodeLibrary } from "../lib/savedEpisodeLibrary";
import { accountSubject } from "../lib/accountSubject";
import { deleteLibraryEpisode } from "../lib/deleteLibraryEpisode";
import { retireEpisodeVocabulary } from "../lib/reviewRetirement";
import {
  nativeEpisodeDownloads,
  withSavedEpisodes,
} from "../lib/episodeDownloads";
import { ShowHeading } from "./ShowHeading";
import ReadingDialog from "./ReadingDialog";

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

interface Props {
  onOpen?(episode: LibraryEpisode, episodeQueue: LibraryEpisode[]): void;
  onOpenTakes?(episode: LibraryEpisode): void;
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
  onBack = goBack,
}: Props) {
  const [episodes, setEpisodes] = useState<EpisodeSummary[] | null>(null);
  // `null` until the Drive half answers — see showLibrary.ts: a Drive-synced
  // library has no local episodes, so gating the empty state on the daemon
  // fetch alone flashed "No episodes" before Drive arrived.
  const lang = useAppLang();
  const audioSync = useAudioSync();
  const libraryRevision = useLibraryRevision();
  const [driveEps, setDriveEps] = useState<DriveEpisode[] | null>(() =>
    audioSync.enabled && showKey ? (cachedShow(showKey, lang) ?? null) : null,
  );
  const savedFilter = useMemo(
    () => savedShowFilter(showKey, lang),
    [showKey, lang, libraryRevision],
  );
  const [error, setError] = useState<SaviError | null>(null);

  const saved = useSavedEpisodeLibrary(savedFilter);
  const availableDrive = useMemo(
    () => withSavedEpisodes(driveEps ?? [], saved ?? []),
    [driveEps, saved],
  );
  const [offline, setOffline] = useState(false);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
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
          ? "Unsorted recordings"
          : "Episodes";
  const filteredEpisodes =
    singleId !== undefined
      ? langEpisodes.filter((ep) => ep.id === singleId)
      : inShow
        ? langEpisodes.filter((ep) => groups.keyFor(ep) === showKey)
        : showKey === ""
          ? langEpisodes.filter((ep) => groups.keyFor(ep) === null)
          : langEpisodes;
  // Within a numbered series, follow the same sequence as the reader.
  const visibleEpisodes =
    inShow &&
    filteredEpisodes.some((ep) => /^S\d+E\d+$/i.test(episodeLabel(ep)))
      ? orderedReadingEpisodes(filteredEpisodes)
      : filteredEpisodes.slice().sort(compareEpisodesLatestFirst);
  // Load the Drive library when audio sync is on. Best-effort: a mint failure
  // (not connected on this device, revoked) just leaves the Drive list empty.
  useEffect(() => {
    if (!audioSync.enabled) {
      setDriveEps([]); // nothing to wait for
      return;
    }
    let alive = true;
    setDriveEps(showKey ? (cachedShow(showKey, lang) ?? null) : null);
    const refreshDrive = () =>
      void (showKey ? loadShow(showKey, lang) : loadDriveLibrary(drive))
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
  }, [audioSync.enabled, showKey, lang, libraryRevision]);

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

    computerLibrary()
      .then((r) => {
        if (!aliveRef.current) return;
        setEpisodes(r.episodes);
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
        } else {
          setError(
            toSaviError(e, {
              component: "ui.episodeList",
              code: "episodes_unloadable",
            }),
          );
        }
      });
  }, [unwired]);

  // Reload on mount, and whenever the library changes elsewhere (e.g. episodes
  // restored to disk on Drive disconnect, so they show up without an app
  // reload).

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
    computerLibrary()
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

  return (
    <div className="library-episodes">
      <ShowHeading
        showKey={showKey}
        captureId={visibleEpisodes[0]?.captureId}
        title={headerTitle}
        count={visibleEpisodes.length}
        language={langName(lang)}
        back={onBack}
      />
      {error !== null && (
        <div className="center-state">
          <div>
            <FaultNotice fault={error} />
            <button className="primary-btn" onClick={load}>
              Retry
            </button>
          </div>
        </div>
      )}

      {error === null && !settled && visibleEpisodes.length === 0 && (
        <div className="center-state">
          <LoadingLabel>Loading…</LoadingLabel>
        </div>
      )}

      {error === null && settled && visibleEpisodes.length === 0 && (
        <div className="center-state">
          {unwired && !audioSync.enabled
            ? "Turn on Google Drive audio sync in Settings to listen to " +
              "episodes from your computer."
            : showKey === ""
              ? "No unsorted recordings."
              : merged.length > 0
                ? `No “${lang}” episodes — the library has ${merged.length} ` +
                  `in other languages. Switch language in settings.`
                : "No episodes in your library yet — capture one with the " +
                  "browser extension while you watch (or ingest a subtitle + " +
                  "audio pair) and it will show up here."}
        </div>
      )}

      {(visibleEpisodes.length > 0 || (!settled && !error)) && (
        <>
          {offline && visibleEpisodes.length > 0 && (
            <p className="offline-hint">
              Offline — showing downloaded episodes.{" "}
              <button className="linklike inline" onClick={load}>
                Retry
              </button>
            </p>
          )}
          <EpisodeRows
            key={JSON.stringify([
              showKey,
              lang,
              accountSubject(cloudApi.token),
            ])}
            showKey={showKey}
            rows={visibleEpisodes}
            label={(ep) =>
              inShow ? episodeLabel(ep) : displayTitle(ep, groups.labelFor(ep))
            }
            remote={driveEps ?? []}
            available={availableDrive}
            onOpen={onOpen}
            onOpenTakes={onOpenTakes}
            onDeleted={(ep, removedCaptureId) => {
              setEpisodes(
                (prev) => prev?.filter((e) => e.id !== ep.id) ?? prev,
              );
              if (removedCaptureId !== undefined) {
                setDriveEps(
                  (prev) =>
                    prev?.filter((d) => d.captureId !== removedCaptureId) ??
                    prev,
                );
              }
            }}
          />
        </>
      )}
    </div>
  );
}

/** One set of actions for paged shows, multilingual results and old links. */
export function EpisodeRows({
  rows,
  showKey,
  label,
  available,
  remote,
  onDeleted,
  onOpen,
  onOpenTakes,
}: Props & {
  rows: LibraryEpisode[];
  label(ep: LibraryEpisode): string;
  available: DriveEpisode[];
  remote: DriveEpisode[];
  onDeleted(ep: LibraryEpisode, captureId?: string): void;
}) {
  const [detail, setDetail] = useState<string>();
  const reading = useEpisodeReading(showKey);
  const nativeDownloads = nativeEpisodeDownloads();
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [downloads, setDownloads] = useState<
    ReadonlyMap<string, DownloadState>
  >(new Map());
  const aliveRef = useRef(true);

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

  const revision = useLibraryRevision();
  useEffect(() => {
    if (!episodeCache.available) return;
    void episodeCache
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
  }, [revision]);
  useEffect(() => {
    if (!nativeDownloads) return;
    let active = true;
    const visible = new Set(rows.map((row) => row.captureId));
    void Promise.all(
      available
        .filter((ep) => visible.has(ep.captureId))
        .map(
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
  }, [available, nativeDownloads, revision]);

  const download = (ep: LibraryEpisode) => {
    const refreshing = downloads.get(ep.id) === "downloaded";
    setDownload(ep.id, "downloading");
    setDownloadError(null);
    (nativeDownloads && ep.source === "drive"
      ? nativeDownloads.download(ep)
      : episodeCache.downloadEpisode(ep.id, ep.captureId, ep.createdAtMs)
    )
      .then(() => {
        setDownload(ep.id, "downloaded");
        bumpLibrary();
      })
      .catch((e: unknown) => {
        setDownloadError(`Download failed: ${describeError(e)}`);
        setDownload(ep.id, refreshing ? "downloaded" : null);
      });
  };

  const removeOffline = async (ep: LibraryEpisode) => {
    setDownloadError(null);
    if (nativeDownloads && ep.source === "drive")
      await nativeDownloads.remove(ep);
    else await episodeCache.removeDownload(ep.id);
    setDownload(ep.id, null);
    bumpLibrary();
  };

  const remove = (ep: LibraryEpisode) => {
    if (
      !window.confirm(`Remove the offline download of “${displayTitle(ep)}”?`)
    )
      return;
    void removeOffline(ep).catch((e: unknown) =>
      setDownloadError(`Download could not be removed: ${describeError(e)}`),
    );
  };

  const downloadButton = (ep: LibraryEpisode, inSource = false) => {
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
          Downloading…
        </button>
      );
    }
    if (state === "downloaded") {
      if (inSource) {
        return (
          <button
            className="coast-sheet-row"
            aria-label="Downloaded — Remove download"
            onClick={() => remove(ep)}
          >
            <Icon name="download" />
            <span>
              Remove download<small>Keep the library copy</small>
            </span>
          </button>
        );
      }
      return (
        <button
          className="dl-btn downloaded"
          aria-label="Downloaded — tap to remove"
          onClick={() => remove(ep)}
        >
          <Icon name="check" />
          Remove download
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
        Download for offline
      </button>
    );
  };

  function listen(ep: LibraryEpisode) {
    trackAnalyticsEvent({
      event: "episode_opened",
      properties: { source: ep.source },
    });
    // Browsing order never reverses autoplay or mixes dubbed versions.
    const queue = rows
      .filter((row) => !row.lang || row.lang === (ep.lang ?? currentLanguage))
      .sort((a, b) => compareEpisodesLatestFirst(b, a));
    if (onOpen) return onOpen(ep, queue);
    navigate({
      page: "relisten",
      episode: ep,
      view: "player",
      showKey,
      episodeQueue: queue,
    });
  }
  function openTakes(ep: LibraryEpisode) {
    if (onOpenTakes) return onOpenTakes(ep);
    navigate({ page: "relisten", episode: ep, view: "takes", showKey });
  }
  const currentLanguage = useAppLang();
  const showLanguage =
    !showKey || rows.some((row) => row.lang !== rows[0]?.lang);
  return (
    <section className="episode-list" aria-label="Episodes">
      {downloadError && (
        <p className="state-detail" role="alert">
          {downloadError}
        </p>
      )}
      {reading.failed && (
        <p role="alert" className="offline-hint">
          Reading progress unavailable.{" "}
          <button className="linklike inline" onClick={reading.retry}>
            Retry
          </button>
        </p>
      )}
      {rows.map((ep) => {
        const key = readingEpisodeKey(ep);
        const title = label(ep);
        // Only expand a bare season code when the capture has a named episode.
        const clean = cleanTitle(ep.title);
        const subtitle =
          /^S\d+E\d+$/i.test(title) &&
          clean.toLowerCase().startsWith(title.toLowerCase())
            ? clean.slice(title.length).match(/^\s*[-–—:·]\s*(.+)$/)?.[1]
            : undefined;
        const language = ep.lang && langName(ep.lang);
        const fullTitle = subtitle ? title + " · " + subtitle : title;
        const name = language ? fullTitle + " · " + language : fullTitle;
        const opening = reading.busy === key;
        const book = reading.books.get(key);
        const progress = readingProgress(book);
        const elapsed = book?.progress.audioMs ?? 0;
        const remaining =
          progress &&
          !book?.progress.finished &&
          elapsed > 0 &&
          elapsed < ep.durationMs
            ? ep.durationMs - elapsed
            : 0;
        const episodeNumber = subtitle && /^S0*1E(\d+)$/i.exec(title)?.[1];
        const readEpisode = () =>
          void reading.open({
            ...ep,
            drive: driveCopyOf(ep, available),
          });
        return (
          <article key={key} className="episode-card coast-episode">
            <button
              type="button"
              className="episode-summary episode-read"
              onClick={readEpisode}
              aria-label={`Open ${name}${progress ? " · " + progress : ""}`}
              disabled={opening}
              aria-busy={opening}
            >
              <span className="coast-landscape" data-coast-art="">
                <EpisodeCover episode={ep} />
              </span>
              <span>
                <span className="episode-title">
                  {subtitle || title}
                  {subtitle && <span className="sr-only"> {title}</span>}
                </span>
                <span className="episode-meta">
                  {episodeNumber
                    ? "Episode " + Number(episodeNumber) + " · "
                    : subtitle
                      ? title + " · "
                      : ""}
                  {remaining
                    ? formatDuration(remaining) + " left"
                    : formatDuration(ep.durationMs)}
                  {language && showLanguage && (
                    <span lang={ep.lang ?? undefined}> {language}</span>
                  )}
                  {ep.source === "drive" && " · Drive"}
                </span>
                {opening ? (
                  <LoadingLabel>Opening…</LoadingLabel>
                ) : remaining ? (
                  <progress
                    className="coast-episode-progress"
                    aria-label="Listening progress"
                    value={elapsed}
                    max={ep.durationMs}
                  />
                ) : (
                  progress && <small>{progress}</small>
                )}
              </span>
            </button>
            <button
              type="button"
              className="coast-overflow"
              aria-label={`Recording details for ${name}`}
              onClick={() => {
                setDownloadError(null);
                setDetail(key);
              }}
            >
              ⋯
            </button>
            {detail === key && (
              <ReadingDialog
                title="Recording details"
                heading=""
                page
                onClose={() => setDetail(undefined)}
              >
                <div data-coast-art="" className="coast-recording">
                  <EpisodeCover episode={ep} />
                  <h3>{subtitle || title}</h3>
                  <p>
                    {[ep.show, subtitle ? title : language]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                  <button
                    className="coast-sheet-done"
                    onClick={() => {
                      setDetail(undefined);
                      readEpisode();
                    }}
                  >
                    <Icon name="forward" size={16} />
                    {progress ? "Continue" : "Open episode"}
                  </button>
                  <PlaybackSource
                    remote={remote.find(
                      (d) =>
                        d.captureId === (ep.captureId ?? "ingest:" + ep.id),
                    )}
                    downloaded={downloads.get(ep.id) === "downloaded"}
                    episode={{ ...ep, drive: driveCopyOf(ep, available) }}
                    title={subtitle || title}
                    play={(source) => {
                      setDetail(undefined);
                      navigate({
                        page: "relisten",
                        episode: source,
                        showKey,
                        view: "player",
                      });
                    }}
                    read={() => {
                      setDetail(undefined);
                      readEpisode();
                    }}
                    download={
                      downloads.has(ep.id) ? downloadButton(ep, true) : null
                    }
                  />
                  {((ep.source === "daemon" && episodeCache.available) ||
                    (ep.source === "drive" && nativeDownloads)) &&
                    downloadButton(ep, true)}
                  {ep.source === "daemon" &&
                    downloads.get(ep.id) === "downloaded" && (
                      <button
                        type="button"
                        className="coast-sheet-row"
                        onClick={() => download(ep)}
                      >
                        <Icon name="refresh" />
                        <span>Refresh local copy</span>
                      </button>
                    )}
                  <button
                    type="button"
                    className="coast-sheet-row"
                    aria-label={`Play queue from ${name}`}
                    title="Play this and following episodes"
                    onClick={() => {
                      setDetail(undefined);
                      listen(ep);
                    }}
                  >
                    <Icon name="headphones" size={18} />
                    <span>
                      Play queue from here
                      <small>
                        {ep.lineCount} lines · {formatDuration(ep.durationMs)}
                      </small>
                    </span>
                  </button>
                  {ep.source === "daemon" && ep.takeCount > 1 && (
                    <button
                      className="takes-btn"
                      aria-label={`${ep.takeCount} captures — manage`}
                      onClick={() => openTakes(ep)}
                    >
                      <span className="takes-ico" aria-hidden="true">
                        <Icon name="copies" size={16} />
                      </span>
                      <span>Manage captures ({ep.takeCount})</span>
                    </button>
                  )}
                  {downloadError && <p role="alert">{downloadError}</p>}
                  <button
                    className="coast-sheet-row"
                    onClick={() => {
                      setDetail(undefined);
                      navigate({
                        page: "relisten",
                        episode: ep,
                        view: "synthesis",
                        showKey,
                      });
                    }}
                  >
                    <Icon name="book" />
                    <span>Study report</span>
                  </button>
                  <DeleteEpisodeButton
                    recordingTitle={subtitle || title}
                    removeOffline={
                      downloads.get(ep.id) === "downloaded" &&
                      (ep.source === "daemon" || ep.source === "drive")
                        ? () => removeOffline(ep)
                        : undefined
                    }
                    episode={ep}
                    driveCopy={driveCopyOf(ep, remote)}
                    onDeleted={(removed) => {
                      setDetail(undefined);
                      onDeleted(ep, removed);
                      bumpLibrary();
                    }}
                  />
                </div>
              </ReadingDialog>
            )}
            {reading.openFailure?.key === key && (
              <div className="reading-episode-failure">
                <FaultNotice fault={reading.openFailure.fault} />
                <button onClick={readEpisode}>Retry</button>
              </div>
            )}
          </article>
        );
      })}
    </section>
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
 */
function DeleteEpisodeButton({
  recordingTitle,
  removeOffline,
  episode,
  driveCopy,
  onDeleted,
}: {
  recordingTitle: string;
  removeOffline?: () => Promise<void>;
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
        {driveCopy ? "Remove here and from Google Drive" : "Remove recording"}
      </button>
    );
  }

  const close = () => {
    if (busy) return;
    setError(null);
    setArmed(false);
  };
  return (
    <ReadingDialog
      title="Remove recording"
      onClose={close}
      footer={
        <div className="coast-removal">
          <button
            className="episode-delete confirm"
            disabled={busy}
            aria-label={`Confirm deleting ${episode.title}`}
            onClick={() => {
              if (busy) return;
              setError(null);
              setBusy(true);
              void (async () => {
                try {
                  const owner = accountSubject(cloudApi.token);
                  await retireEpisodeVocabulary(episode);
                  await deleteLibraryEpisode(episode, driveCopy, {
                    daemon: api,
                    drive,
                    downloads: nativeEpisodeDownloads(),
                    check: () => {
                      if (accountSubject(cloudApi.token) !== owner)
                        throw Error("Account changed during deletion");
                    },
                  });
                  onDeleted(
                    driveCopy?.captureId ?? episode.captureId ?? undefined,
                  );
                } catch (e: unknown) {
                  setBusy(false);
                  // Retry after the current capture finishes on 409.
                  setError(
                    toSaviError(e, {
                      component: "ui.episodeList",
                      code: "delete_failed",
                    }),
                  );
                }
              })();
            }}
          >
            {busy
              ? "Removing…"
              : driveCopy
                ? "Remove here and from Google Drive"
                : "Remove from this device"}
          </button>
          <button disabled={busy} onClick={close}>
            Cancel
          </button>
        </div>
      }
    >
      <div className="coast-removal-label" data-coast-art="">
        <EpisodeCover episode={episode} />
        <div>
          <strong>{recordingTitle}</strong>
          {recordingTitle !== displayTitle(episode) && (
            <small>{displayTitle(episode)}</small>
          )}
        </div>
      </div>
      <p className="coast-removal-warning">
        <Icon name="warning" size={18} />
        {driveCopy
          ? "This removes local audio, transcripts and captures " +
            "and moves the Google Drive copy to trash."
          : "The audio, transcript and every capture will be " +
            "deleted from this device."}
      </p>
      {removeOffline && (
        <button
          className="coast-sheet-row"
          disabled={busy}
          onClick={async () => {
            if (busy) return;
            setError(null);
            setBusy(true);
            try {
              await removeOffline();
              setArmed(false);
            } catch (e) {
              setError(
                toSaviError(e, {
                  component: "ui.episodeList",
                  code: "download_remove_failed",
                }),
              );
            } finally {
              setBusy(false);
            }
          }}
        >
          <Icon name="download" />
          <span>
            Only remove the download
            <small>Keep this recording in the library.</small>
          </span>
        </button>
      )}
      {error && (
        <div role="alert">
          <FaultNotice fault={error} />
        </div>
      )}
    </ReadingDialog>
  );
}

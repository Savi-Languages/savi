import { EpisodeCover } from "../ShowArtwork";
import PlaybackSource from "../PlaybackSource";
import { navigate } from "../../lib/navigation";
import { readingEpisodeKey } from "../../lib/episodeReading";
import { readingProgress, useEpisodeReading } from "../useEpisodeReading";
import LoadingLabel from "../LoadingLabel";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAppLang, langName } from "../../lib/appLang";
import { trackAnalyticsEvent } from "../../lib/analytics";
import {
  driveCopyOf,
  driveLibraryEpisode,
  type DriveEpisode,
  type LibraryEpisode,
} from "../../lib/driveLibrary";
import { bumpLibrary, useLibraryRevision } from "../../lib/libraryRevision";
import {
  cleanTitle,
  compareEpisodesLatestFirst,
  displayTitle,
} from "../../lib/episodeDisplay";
import { nativeEpisodeDownloads } from "../../lib/episodeDownloads";
import ReadingDialog from "../ReadingDialog";
import Icon from "../Icon";
import { formatDuration } from "../../lib/format";
import { describeError } from "../../lib/api";
import { episodeCache } from "../../lib/instances";
import FaultNotice from "../FaultNotice";
import type { Props, DownloadState } from "./types";
import { DeleteEpisodeButton } from "./DeleteEpisodeButton";
// Browser copies belong to a path and its current capture. Native copies
// follow the durable Drive identity even if the display path changes.
function downloadKey(ep: LibraryEpisode) {
  return ep.source === "drive"
    ? "drive:" + ep.captureId
    : "local:" + JSON.stringify([ep.id, ep.captureId]);
}

/** One set of actions for paged shows, multilingual results and old links. */
export function EpisodeRows({
  rows,
  showKey,
  label,
  available,
  remote,
  unavailable,
  onDeleted,
  onOpen,
  onOpenTakes,
}: Props & {
  rows: LibraryEpisode[];
  label(ep: LibraryEpisode): string;
  available: DriveEpisode[];
  remote: DriveEpisode[];
  unavailable?: { computer: boolean; drive: boolean };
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
  const [savedRevisions, setSavedRevisions] = useState(
    new Map<string, number | null>(),
  );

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
    let active = true;
    void episodeCache
      .listDownloadedSummaries()
      .then((saved) => {
        if (!active) return;
        const copies = new Map(saved.map((ep) => [ep.id, ep.captureId]));
        setSavedRevisions(
          new Map(saved.map((ep) => [ep.id, ep.createdAtMs || null])),
        );
        setDownloads((prev) => {
          const next = new Map(prev);
          for (const ep of rows) {
            if (ep.source !== "daemon") continue;
            const key = downloadKey(ep);
            if (next.get(key) === "downloading") continue;
            const id = copies.get(ep.id);
            if (copies.has(ep.id) && (!id || id === ep.captureId))
              next.set(key, "downloaded");
            else next.delete(key);
          }
          return next;
        });
      })
      .catch(() => {
        // Keep the current download badges until the next refresh.
      });
    return () => {
      active = false;
    };
  }, [revision, rows]);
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
              downloadKey(driveLibraryEpisode(ep)),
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
  }, [available, nativeDownloads, revision, rows]);

  const download = (ep: LibraryEpisode) => {
    const key = downloadKey(ep);
    const refreshing = downloads.get(key) === "downloaded";
    setDownload(key, "downloading");
    setDownloadError(null);
    (nativeDownloads && ep.source === "drive"
      ? nativeDownloads.download(ep)
      : episodeCache.downloadEpisode(ep.id, ep.captureId, ep.createdAtMs)
    )
      .then(() => {
        if (ep.source === "daemon")
          setSavedRevisions((prev) =>
            new Map(prev).set(ep.id, ep.createdAtMs || null),
          );
        setDownload(key, "downloaded");
        bumpLibrary();
      })
      .catch((e: unknown) => {
        setDownloadError(`Download failed: ${describeError(e)}`);
        setDownload(key, refreshing ? "downloaded" : null);
      });
  };

  const removeOffline = async (ep: LibraryEpisode) => {
    setDownloadError(null);
    if (nativeDownloads && ep.source === "drive")
      await nativeDownloads.remove(ep);
    else
      await episodeCache.removeDownload(
        ep.id,
        ep.captureId,
        savedRevisions.get(ep.id) ?? null,
      );
    setDownload(downloadKey(ep), null);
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
    const state = downloads.get(downloadKey(ep));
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
        const state = downloads.get(downloadKey(ep));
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
                    unavailable={unavailable}
                    remote={remote.find(
                      (d) =>
                        d.captureId === (ep.captureId ?? "ingest:" + ep.id),
                    )}
                    downloaded={state === "downloaded"}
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
                    download={state ? downloadButton(ep, true) : null}
                  />
                  {((ep.source === "daemon" && episodeCache.available) ||
                    (ep.source === "drive" && nativeDownloads)) &&
                    downloadButton(ep, true)}
                  {ep.source === "daemon" && state === "downloaded" && (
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
                    key={JSON.stringify([
                      downloadKey(ep),
                      savedRevisions.get(ep.id),
                      ep.drive?.audioFileId,
                      ep.drive?.audioRevision,
                      ep.drive?.sidecarFileId,
                      ep.drive?.sidecarRevision,
                      ep.drive?.recapFileId,
                      ep.drive?.recapRevision,
                      state,
                    ])}
                    recordingTitle={subtitle || title}
                    removeOffline={
                      state === "downloaded" &&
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

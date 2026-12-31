import { cachedShow, loadShow, savedShowFilter } from "../lib/relistenCatalog";
import { computerLibrary } from "../lib/libraryReads";
import { goBack } from "../lib/navigation";
import { orderedReadingEpisodes } from "../lib/episodeReading";
import LoadingLabel from "./LoadingLabel";
import { useCallback, useEffect, useRef, useState, useMemo } from "react";
import { useAppLang, langName } from "../lib/appLang";
import { useAudioSync } from "../lib/audioSyncSettings";
import {
  loadDriveCatalog,
  mergeLibrary,
  type DriveEpisode,
} from "../lib/driveLibrary";
import { useLibraryRevision } from "../lib/libraryRevision";
import {
  compareEpisodesLatestFirst,
  displayTitle,
  episodeLabel,
  showGroups,
} from "../lib/episodeDisplay";
import { singleEpisodeId } from "../lib/showLibrary";
import { useSavedEpisodeLibrary } from "../lib/savedEpisodeLibrary";
import { accountSubject } from "../lib/accountSubject";
import { withSavedEpisodes } from "../lib/episodeDownloads";
import { ShowHeading } from "./ShowHeading";
import { toSaviError, type SaviError } from "../lib/saviError";
import {
  api as cloudApi,
  daemonApi as api,
  drive,
  episodeCache,
} from "../lib/instances";
import type { EpisodeSummary } from "../lib/types";
import FaultNotice from "./FaultNotice";
import type { Props } from "./episodes/types";
import { EpisodeRows } from "./episodes/EpisodeRows";
import "./library.css";
export { EpisodeRows } from "./episodes/EpisodeRows";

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
  const [driveOffline, setDriveOffline] = useState(false);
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
      setDriveOffline(false);
      setDriveEps([]); // nothing to wait for
      return;
    }
    let alive = true;
    setDriveEps(showKey ? (cachedShow(showKey, lang) ?? null) : null);
    let latest = 0;
    const refreshDrive = () => {
      const request = ++latest;
      void (
        showKey
          ? loadShow(showKey, lang).then((episodes) => ({
              episodes,
              cached: false,
            }))
          : loadDriveCatalog(drive)
      )
        .then(({ episodes, cached }) => {
          if (!alive || request !== latest) return;
          setDriveEps(episodes);
          setDriveOffline(cached);
        })
        .catch(() => {
          if (!alive || request !== latest) return;
          setDriveOffline(true);
          setDriveEps((prev) => prev ?? []);
        });
    };
    refreshDrive();
    const wake = () => {
      if (!document.hidden) refreshDrive();
    };
    const timer = window.setInterval(wake, 20000);
    window.addEventListener("online", wake);
    window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", wake);
    return () => {
      alive = false;
      window.clearInterval(timer);
      window.removeEventListener("online", wake);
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

  // An offline read can still be in flight when the computer reconnects.
  const generation = useRef(0);
  const load = useCallback(() => {
    const request = ++generation.current;
    if (unwired) {
      setEpisodes([]);
      return;
    }
    setError(null);
    setEpisodes(null);
    setOffline(false);

    computerLibrary()
      .then((r) => {
        if (!aliveRef.current || request !== generation.current) return;
        setEpisodes(r.episodes);
      })
      .catch(async (e: unknown) => {
        // Daemon unreachable — fall back to episodes downloaded for offline.
        const cached = await episodeCache
          .listDownloadedSummaries()
          .catch(() => []);
        if (!aliveRef.current || request !== generation.current) return;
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
    const request = generation.current;
    computerLibrary()
      .then((r) => {
        if (!aliveRef.current || request !== generation.current) return;
        generation.current++;
        setError(null);
        setEpisodes(r.episodes);
        setOffline(false);
      })
      .catch(() => {
        if (aliveRef.current && request === generation.current)
          setOffline(true);
      });
  }, [unwired]);

  useEffect(() => {
    const onWake = () => {
      if (!document.hidden) refresh();
    };
    window.addEventListener("focus", onWake);
    window.addEventListener("online", onWake);
    document.addEventListener("visibilitychange", onWake);
    const timer = window.setInterval(refresh, 20_000);
    return () => {
      window.removeEventListener("focus", onWake);
      window.removeEventListener("online", onWake);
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
              Computer unavailable. Saved downloads can still play.{" "}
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
            unavailable={{ computer: offline, drive: driveOffline }}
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

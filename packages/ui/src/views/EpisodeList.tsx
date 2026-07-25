import { useCallback, useEffect, useRef, useState } from "react";
import { useAppLang } from "../lib/appLang";
import { useAudioSync } from "../lib/audioSyncSettings";
import { loadDriveLibrary, mergeLibrary, type DriveEpisode, type LibraryEpisode } from "../lib/driveLibrary";
import { useLibraryRevision } from "../lib/libraryRevision";
import { displayTitle, showGroups } from "../lib/episodeDisplay";
import PageHeader from "./PageHeader";
import { formatDuration } from "../lib/format";
import { describeError } from "../lib/api";
import { daemonApi as api, drive, episodeCache } from "../lib/instances";
import type { EpisodeSummary } from "../lib/types";

interface Props {
  onOpen(episode: LibraryEpisode): void;
  onOpenTakes(episode: LibraryEpisode): void;
  /** Restrict to one show (a `showGroups` key). Empty string = every episode,
   *  which is how the Re-listen page's "browse all" entry point works. */
  showKey?: string;
  onBack?(): void;
}

type DownloadState = "downloading" | "downloaded";

export default function EpisodeList({ onOpen, onOpenTakes, showKey, onBack }: Props) {
  const [episodes, setEpisodes] = useState<EpisodeSummary[] | null>(null);
  const [driveEps, setDriveEps] = useState<DriveEpisode[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const [downloads, setDownloads] = useState<ReadonlyMap<string, DownloadState>>(new Map());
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
  const merged = mergeLibrary(episodes ?? [], driveEps);
  const langEpisodes = merged.filter((ep) => ep.lang == null || ep.lang === lang);

  // Show filter: keyed by the STABLE platform show id where known (display
  // names drift with the streaming profile's UI language), with sanitized-
  // folder fallback + aliasing so pre-showId and Drive episodes of the same
  // show land in the same group. "" = all shows; a stale selection (show gone
  // after a language switch/delete) shows all rather than an inexplicably
  // empty list.
  // Seeded from the route when the user drilled into a show; the in-page
  // <select> below still works for the "browse all" entry point.
  const [showFilter, setShowFilter] = useState(showKey ?? "");
  const groups = showGroups(langEpisodes);
  const headerTitle =
    (showKey !== undefined && showKey !== ""
      ? groups.options.find(([key]) => key === showKey)?.[1]
      : undefined) ?? "Episodes";
  const filterActive = showFilter !== "" && groups.options.some(([key]) => key === showFilter);
  const visibleEpisodes = filterActive
    ? langEpisodes.filter((ep) => groups.keyFor(ep) === showFilter)
    : langEpisodes;

  // Load the Drive library when audio sync is on. Best-effort: a mint failure
  // (not connected on this device, revoked) just leaves the Drive list empty.
  useEffect(() => {
    if (!audioSync.enabled) {
      setDriveEps([]);
      return;
    }
    let alive = true;
    loadDriveLibrary(drive)
      .then((eps) => {
        if (alive) setDriveEps(eps);
      })
      .catch(() => {
        if (alive) setDriveEps([]);
      });
    return () => {
      alive = false;
    };
  }, [audioSync.enabled]);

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
          setEpisodes((prev) => prev?.map((e) => (e.id === ep.id ? { ...e, lang: tagged } : e)) ?? prev);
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
            for (const id of ids) if (next.get(id) !== "downloading") next.set(id, "downloaded");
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
        const cached = await episodeCache.listDownloadedSummaries().catch(() => []);
        if (!aliveRef.current) return;
        if (cached.length > 0) {
          setOffline(true);
          setEpisodes(cached);
          setDownloads(new Map(cached.map((ep) => [ep.id, "downloaded"])));
        } else {
          setError(describeError(e));
        }
      });
  }, [unwired]);

  // Reload on mount, and whenever the library changes elsewhere (e.g. episodes
  // restored to disk on Drive disconnect, so they show up without an app reload).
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

  const download = (ep: EpisodeSummary) => {
    setDownload(ep.id, "downloading");
    episodeCache
      .downloadEpisode(ep.id)
      .then(() => setDownload(ep.id, "downloaded"))
      .catch((e: unknown) => {
        console.warn("[savi] episode download failed", e);
        setDownload(ep.id, null);
      });
  };

  const remove = (ep: EpisodeSummary) => {
    if (!window.confirm(`Remove the offline download of “${displayTitle(ep)}”?`)) return;
    void episodeCache
      .removeDownload(ep.id)
      .then(() => setDownload(ep.id, null))
      .catch(() => {});
  };

  const downloadButton = (ep: EpisodeSummary) => {
    const state = downloads.get(ep.id);
    if (state === "downloading") {
      return (
        <button className="dl-btn downloading" aria-label="Downloading…" aria-busy="true" disabled>
          ↓
        </button>
      );
    }
    if (state === "downloaded") {
      return (
        <button className="dl-btn downloaded" aria-label="Downloaded — tap to remove" onClick={() => remove(ep)}>
          ✓
        </button>
      );
    }
    return (
      <button className="dl-btn" aria-label="Download for offline" onClick={() => download(ep)}>
        ↓
      </button>
    );
  };

  return (
    <div className="screen">
      {/* The shell owns the app chrome now (SV-22); this header is just the
          drill-down's own title + back. */}
      <div className="p-4 pb-2">
        <PageHeader title={headerTitle} onBack={onBack} />
      </div>

      {error !== null && (
        <div className="center-state">
          <div>
            <p>Couldn't load episodes — {error}</p>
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

      {error === null && episodes === null && visibleEpisodes.length === 0 && (
        <div className="center-state">Loading…</div>
      )}

      {error === null && episodes !== null && visibleEpisodes.length === 0 && (
        <div className="center-state">
          {unwired && !audioSync.enabled
            ? "Re-listen isn't available on this device yet — episodes live on the desktop's local daemon, or turn on Google Drive audio sync in settings to play your synced library here."
            : merged.length > 0
              ? `No “${lang}” episodes — the library has ${merged.length} in other languages. Switch language in settings.`
              : "No episodes in your library yet — capture one with the browser extension while you watch (or ingest a subtitle + audio pair) and it will show up here."}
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
          {groups.options.length > 1 && (
            <select
              className="show-filter"
              aria-label="Filter by show"
              value={filterActive ? showFilter : ""}
              onChange={(e) => setShowFilter(e.target.value)}
            >
              <option value="">
                All shows — {langEpisodes.length} {langEpisodes.length === 1 ? "episode" : "episodes"}
              </option>
              {groups.options.map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          )}
          {visibleEpisodes.map((ep) => (
            <div key={`${ep.source}:${ep.id}`} className="episode-card">
              <button className="episode-open" onClick={() => onOpen(ep)}>
                <span className="episode-title">{displayTitle(ep, groups.labelFor(ep))}</span>
                <span className="episode-meta">
                  <span className="lang-chip">{ep.lang ?? "?"}</span>
                  <span>{ep.lineCount} lines</span>
                  <span>{formatDuration(ep.durationMs)}</span>
                  {ep.source === "drive" && (
                    <span className="cloud-chip" title="Synced to your Google Drive">
                      ☁︎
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
                    ⧉
                  </span>
                  <span className="takes-n">{ep.takeCount}</span>
                </button>
              )}
              {ep.source === "daemon" && episodeCache.available && downloadButton(ep)}
            </div>
          ))}
        </main>
      )}
    </div>
  );
}

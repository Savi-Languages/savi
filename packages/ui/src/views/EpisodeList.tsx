import { useCallback, useEffect, useRef, useState } from "react";
import { useAppLang } from "../lib/appLang";
import { formatDuration } from "../lib/format";
import { describeError } from "../lib/api";
import { daemonApi as api, episodeCache } from "../lib/instances";
import type { EpisodeSummary } from "../lib/types";

interface Props {
  onOpen(episode: EpisodeSummary): void;
  onOpenTakes(episode: EpisodeSummary): void;
  onOpenWords(): void;
  onOpenSettings(): void;
}

type DownloadState = "downloading" | "downloaded";

export default function EpisodeList({ onOpen, onOpenTakes, onOpenWords, onOpenSettings }: Props) {
  const [episodes, setEpisodes] = useState<EpisodeSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const [downloads, setDownloads] = useState<ReadonlyMap<string, DownloadState>>(new Map());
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

  // No daemon configured on this host (web today) — that's an expected state,
  // not an error: don't fire a doomed request, say what's missing.
  const unwired = !api.hasBaseUrl;

  // App-wide language mode (set in Settings) filters the library like it
  // filters words. The full list stays cached; switching is instant.
  // An episode with NO language (a capture whose subtitle language was
  // unknown, e.g. sideloaded subs) shows under every mode — a null lang must
  // never make an episode unreachable.
  const lang = useAppLang();
  const visibleEpisodes = episodes?.filter((ep) => ep.lang == null || ep.lang === lang) ?? null;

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

  useEffect(load, [load]);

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
    if (!window.confirm(`Remove the offline download of “${ep.title}”?`)) return;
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
      <header className="topbar">
        <h1 className="topbar-title">savi</h1>
        <button className="icon-btn words-btn" aria-label="Word box" onClick={onOpenWords}>
          📦
        </button>
        <button className="icon-btn" aria-label="Settings" onClick={onOpenSettings}>
          ⚙︎
        </button>
      </header>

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

      {error === null && episodes === null && <div className="center-state">Loading…</div>}

      {error === null && visibleEpisodes !== null && visibleEpisodes.length === 0 && (
        <div className="center-state">
          {unwired
            ? "Re-listen isn't available on this device yet — episodes live on the desktop's local daemon. (Cloud audio is on the roadmap.)"
            : episodes !== null && episodes.length > 0
              ? `No “${lang}” episodes — the library has ${episodes.length} in other languages. Switch language in settings.`
              : "No episodes in your library yet — capture one with the browser extension while you watch (or ingest a subtitle + audio pair) and it will show up here."}
        </div>
      )}

      {error === null && visibleEpisodes !== null && visibleEpisodes.length > 0 && (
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
            <div key={ep.id} className="episode-card">
              <button className="episode-open" onClick={() => onOpen(ep)}>
                <span className="episode-title">{ep.title}</span>
                <span className="episode-meta">
                  <span className="lang-chip">{ep.lang ?? "?"}</span>
                  <span>{ep.lineCount} lines</span>
                  <span>{formatDuration(ep.durationMs)}</span>
                </span>
              </button>
              {ep.takeCount > 1 && (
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
              {episodeCache.available && downloadButton(ep)}
            </div>
          ))}
        </main>
      )}
    </div>
  );
}

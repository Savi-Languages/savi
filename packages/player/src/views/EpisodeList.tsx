import { useCallback, useEffect, useState } from "react";
import { formatDuration } from "../lib/format";
import { api } from "../lib/instances";
import type { EpisodeSummary } from "../lib/types";

interface Props {
  onOpen(episode: EpisodeSummary): void;
  onOpenSettings(): void;
}

export default function EpisodeList({ onOpen, onOpenSettings }: Props) {
  const [episodes, setEpisodes] = useState<EpisodeSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    setEpisodes(null);
    api
      .getEpisodes()
      .then((r) => setEpisodes(r.episodes))
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  useEffect(load, [load]);

  return (
    <div className="screen">
      <header className="topbar">
        <h1 className="topbar-title">savi</h1>
        <button className="icon-btn" aria-label="Settings" onClick={onOpenSettings}>
          ⚙︎
        </button>
      </header>

      {error !== null && (
        <div className="center-state">
          <div>
            <p>Couldn't reach the savi daemon.</p>
            <p className="state-detail">{error}</p>
            <p className="state-detail">Check the server URL and token in settings.</p>
            <button className="primary-btn" onClick={load}>
              Retry
            </button>
          </div>
        </div>
      )}

      {error === null && episodes === null && <div className="center-state">Loading…</div>}

      {error === null && episodes !== null && episodes.length === 0 && (
        <div className="center-state">
          No episodes yet — send one from the desktop app and it will show up here.
        </div>
      )}

      {error === null && episodes !== null && episodes.length > 0 && (
        <main className="episode-list">
          {episodes.map((ep) => (
            <button key={ep.id} className="episode-card" onClick={() => onOpen(ep)}>
              <span className="episode-title">{ep.title}</span>
              <span className="episode-meta">
                <span className="lang-chip">{ep.lang}</span>
                <span>{ep.lineCount} lines</span>
                <span>{formatDuration(ep.durationMs)}</span>
              </span>
            </button>
          ))}
        </main>
      )}
    </div>
  );
}

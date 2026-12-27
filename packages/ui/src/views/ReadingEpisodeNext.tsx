import { EpisodeCover } from "./ShowArtwork";
import { cleanTitle, episodeLabel } from "../lib/episodeDisplay";
import LoadingLabel from "./LoadingLabel";
import { useEffect, useRef, useState } from "react";
import type { ReadingDocument } from "../lib/reading";
import type { ReadingRepository } from "../lib/readingRepository";
import { nextReadingEpisode } from "../lib/episodeReading";
import {
  loadReadingCatalog,
  prepareEpisodeReading,
} from "../lib/episodeReadingLibrary";
import { navigate } from "../lib/navigation";
export default function ReadingEpisodeNext({
  document,
  repository,
  beforeOpen,
  autoplay = false,
  compact = false,
}: {
  document: ReadingDocument;
  repository: ReadingRepository;
  beforeOpen: () => Promise<unknown>;
  autoplay?: boolean;
  compact?: boolean;
}) {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [next, setNext] = useState<ReturnType<typeof nextReadingEpisode>>(null),
    [loading, setLoading] = useState(true),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    const s = document.source!;
    void loadReadingCatalog(repository)
      .then((r) => {
        if (alive) {
          setNext(
            nextReadingEpisode(
              r.episodes,
              s.episodeKey,
              s.showKey,
              document.lang,
            ),
          );
          setError(r.warnings.join(" "));
        }
      })
      .catch((e) => {
        if (alive) setError(String(e));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [document.id, repository]);
  const openNext = () => {
    if (!next || busy) return;
    setBusy(true);
    setError("");
    void beforeOpen()
      .then(() => prepareEpisodeReading(repository, next.episode))
      .then((r) => {
        if (r.document.lang !== document.lang)
          throw Error(
            "The next recording is in another language. Choose an episode " +
              "from your shows.",
          );
        if (mounted.current)
          navigate({
            page: "reading",
            bookId: r.document.id,
            showKey: document.source!.showKey,
          });
      })
      .catch((e) => setError(String(e)))
      .finally(() => setBusy(false));
  };
  useEffect(() => {
    if (autoplay && next && !loading && !busy && !error) openNext();
  }, [autoplay, next, loading]);
  if (compact) {
    if (!next) return error ? <p role="alert">{error}</p> : null;
    const label = episodeLabel(next.episode);
    const title = cleanTitle(next.episode.title);
    const name = title.startsWith(label)
      ? title.slice(label.length).replace(/^[\s·:—–-]+/, "")
      : title;
    return (
      <section className="finish-next">
        <h3>Next in {document.source?.showTitle}</h3>
        <button className="coast-sheet-row" disabled={busy} onClick={openNext}>
          <span className="finish-cover" data-coast-art="">
            <EpisodeCover episode={next.episode} />
          </span>
          <span>
            {busy ? "Opening…" : name || label}
            {name && name !== label && <small>{label}</small>}
          </span>
        </button>
        {error && <p role="alert">{error}</p>}
      </section>
    );
  }
  return (
    <div className="reading-next-episode">
      {loading ? (
        <p role="status">
          <LoadingLabel>Finding the next episode…</LoadingLabel>
        </p>
      ) : next ? (
        <button className="reading-primary" disabled={busy} onClick={openNext}>
          {busy ? <LoadingLabel>Opening…</LoadingLabel> : `${next.label} →`}
        </button>
      ) : (
        <p>You’ve reached the last available episode in this view.</p>
      )}
      {error && <p role="alert">{error}</p>}
      <button
        onClick={() =>
          void beforeOpen()
            .then(() => {
              if (mounted.current)
                navigate({
                  page: "reading",
                  shows: true,
                  showKey: document.source!.showKey,
                });
            })
            .catch((e) => setError(String(e)))
        }
      >
        All episodes
      </button>
    </div>
  );
}

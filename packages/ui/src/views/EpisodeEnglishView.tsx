import { useEffect, useMemo, useRef, useState } from "react";
import type { LibraryEpisode } from "../lib/driveLibrary";
import { displayTitle } from "../lib/episodeDisplay";
import { loadEpisodeEnglishSource, surroundingDialogue, type EpisodeEnglishSource } from "../lib/episodeEnglish";
import { translateSentenceInContext } from "../lib/todaySentenceMeaning";
import { todayScope } from "../lib/todayReviewClient";
import { navigate } from "../lib/navigation";
import Icon from "./Icon";

const size = 20;
export default function EpisodeEnglishView({ episode, onBack }: { episode: LibraryEpisode; onBack: () => void }) {
  const scope = todayScope();
  const scroller = useRef<HTMLElement>(null);
  const [source, setSource] = useState<EpisodeEnglishSource>();
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [page, setPage] = useState(0);
  const [meanings, setMeanings] = useState<Record<number, string>>({});
  const [failed, setFailed] = useState<Set<number>>(new Set());
  useEffect(() => {
    let active = true;
    setError("");
    void loadEpisodeEnglishSource(scope, episode, true).then(
      (value) => {
        if (active && todayScope() === scope) setSource(value);
      },
      () => {
        if (active)
          setError(
            "This episode’s transcript is unavailable. Try again when the recording or its Drive copy is accessible.",
          );
      },
    );
    return () => {
      active = false;
    };
  }, [scope, episode, revision]);
  const cues = source?.english?.cues ?? source?.cues ?? [];
  const visible = useMemo(() => cues.slice(page * size, (page + 1) * size), [cues, page]);
  useEffect(() => {
    if (!source || source.english || /^en(?:-|$)/i.test(episode.lang ?? "")) return;
    let active = true,
      next = 0;
    setFailed(new Set());
    const worker = async () => {
      while (active && next < visible.length) {
        const local = next++,
          index = page * size + local,
          cue = visible[local];
        try {
          const value = await translateSentenceInContext(
            scope,
            episode.lang ?? "ja",
            cue.text,
            surroundingDialogue(source.cues, cue),
          );
          if (active && todayScope() === scope) setMeanings((old) => ({ ...old, [index]: value }));
        } catch {
          if (active) setFailed((old) => new Set([...old, index]));
        }
      }
    };
    void worker();
    void worker();
    return () => {
      active = false;
    };
  }, [source, visible, page, revision, scope, episode.lang]);
  const pages = Math.max(1, Math.ceil(cues.length / size));
  return (
    <main ref={scroller} className="english-transcript" aria-label="English transcript">
      <header className="english-transcript-header">
        <button className="icon-btn" aria-label="Back" onClick={onBack}>
          <Icon name="chevron-left" size={20} />
        </button>
        <div>
          <p className="text-sm text-muted">{episode.show ?? "Your library"}</p>
          <h1>{displayTitle(episode)}</h1>
        </div>
        <button className="btn" onClick={() => navigate({ page: "relisten", episode, view: "player", autoPlay: true })}>
          <Icon name="headphones" size={18} />
          Listen
        </button>
      </header>
      <div className="english-transcript-body">
        <p className="english-transcript-eyebrow">English transcript</p>
        <p className="text-sm text-muted">
          {!source
            ? "Preparing your reading"
            : source.english
              ? "Platform English subtitles"
              : /^en(?:-|$)/i.test(episode.lang ?? "")
                ? "Original English subtitles"
                : "Machine translation · uses available surrounding dialogue"}
          {source?.scope === "captured" ? " · Captured dialogue only" : ""}
        </p>
        {error ? (
          <div role="alert">
            <p>{error}</p>
            <button className="btn" onClick={() => setRevision((n) => n + 1)}>
              Retry transcript
            </button>
          </div>
        ) : !source ? (
          <p role="status">Loading transcript…</p>
        ) : (
          <>
            <div className="english-transcript-text" lang="en">
              {visible.map((cue, i) => {
                const index = page * size + i;
                const text = source.english || /^en(?:-|$)/i.test(episode.lang ?? "") ? cue.text : meanings[index];
                return (
                  <p key={index}>
                    {text ?? (
                      <span className="text-sm text-muted">
                        {failed.has(index) ? "Translation unavailable. You can retry this page." : "Translating…"}
                      </span>
                    )}
                  </p>
                );
              })}
            </div>
            {failed.size > 0 && (
              <button className="btn" onClick={() => setRevision((n) => n + 1)}>
                Retry page translations
              </button>
            )}
            <nav className="english-transcript-pages" aria-label="Transcript pages">
              <button
                className="btn"
                disabled={page === 0}
                onClick={() => {
                  setPage((n) => n - 1);
                  scroller.current?.scrollTo(0, 0);
                }}
              >
                Previous
              </button>
              <span>
                {page + 1} / {pages}
              </span>
              <button
                className="btn"
                disabled={page + 1 >= pages}
                onClick={() => {
                  setPage((n) => n + 1);
                  scroller.current?.scrollTo(0, 0);
                }}
              >
                Next
              </button>
            </nav>
          </>
        )}
      </div>
    </main>
  );
}

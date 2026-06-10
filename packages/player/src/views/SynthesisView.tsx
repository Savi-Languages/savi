import { useCallback, useEffect, useState } from "react";
import { api, drainSoon, queue } from "../lib/instances";
import type { EpisodeSummary, SynthesisEntry, SynthesisReport } from "../lib/types";

interface Props {
  episode: EpisodeSummary;
  onBack(): void;
}

export default function SynthesisView({ episode, onBack }: Props) {
  const [report, setReport] = useState<SynthesisReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set<string>());

  const load = useCallback(() => {
    setError(null);
    setReport(null);
    api
      .getSynthesis(episode.id)
      .then(setReport)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  }, [episode.id]);

  useEffect(load, [load]);

  const markKnown = (entry: SynthesisEntry) => {
    if (!report) return;
    // Optimistic removal — the daemon write rides the offline queue.
    setRemoved((prev) => new Set(prev).add(entry.lemma));
    void queue.enqueue("markKnown", { lang: report.lang, lemma: entry.lemma }).then(drainSoon);
  };

  const visible = (entries: SynthesisEntry[]) => entries.filter((e) => !removed.has(e.lemma));

  const coverage =
    report && report.reportableTokens > 0
      ? Math.round((report.knownTokens / report.reportableTokens) * 100)
      : null;

  return (
    <div className="overlay">
      <header className="topbar">
        <button className="icon-btn" aria-label="Back to player" onClick={onBack}>
          ‹
        </button>
        <h1 className="topbar-title">Synthesis — {episode.title}</h1>
      </header>

      {error !== null && (
        <div className="center-state">
          <div>
            <p>Couldn't load the report.</p>
            <p className="state-detail">{error}</p>
            <button className="primary-btn" onClick={load}>
              Retry
            </button>
          </div>
        </div>
      )}

      {error === null && report === null && <div className="center-state">Crunching the episode…</div>}

      {error === null && report !== null && (
        <main className="overlay-body">
          {coverage !== null && (
            <p className="coverage">
              You knew <strong>{coverage}%</strong> of this episode ({report.knownTokens} of{" "}
              {report.reportableTokens} tokens).
            </p>
          )}

          <WordSection
            title="New words"
            hint="first encounter"
            entries={visible(report.new)}
            onKnown={markKnown}
          />
          <WordSection
            title="Word box"
            hint="seen before, not known yet"
            entries={visible(report.wordBox)}
            onKnown={markKnown}
          />

          {visible(report.new).length === 0 && visible(report.wordBox).length === 0 && (
            <div className="center-state">Nothing unknown left in this episode. 🎉</div>
          )}
        </main>
      )}
    </div>
  );
}

function WordSection({
  title,
  hint,
  entries,
  onKnown,
}: {
  title: string;
  hint: string;
  entries: SynthesisEntry[];
  onKnown(entry: SynthesisEntry): void;
}) {
  if (entries.length === 0) return null;
  return (
    <section>
      <h2 className="syn-h">
        {title} <span className="syn-hint">· {hint} · {entries.length}</span>
      </h2>
      <ul className="syn-list">
        {entries.map((entry) => (
          <li key={entry.lemma} className="syn-row">
            <div className="syn-word">
              <span className="syn-lemma">{entry.lemma}</span>
              {entry.reading && entry.reading !== entry.lemma && (
                <span className="syn-reading">{entry.reading}</span>
              )}
            </div>
            <div className="syn-meta">
              {entry.pos && <span className="syn-pos">{entry.pos}</span>}
              <span>×{entry.occurrences}</span>
            </div>
            <button
              className="know-btn"
              onClick={() => onKnown(entry)}
              aria-label={`Mark ${entry.lemma} as known`}
            >
              知ってる
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

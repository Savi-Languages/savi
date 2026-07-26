import { useEffect, useState } from "react";
import { useAppLang } from "../lib/appLang";
import { api, drainSoon, queue } from "../lib/instances";
import type { LemmaSummary, WordsReport } from "../lib/types";
import { orderLemmas } from "../lib/wordsReport";

interface Props {
  onBack?(): void;
  /** Rendered inside the Stats page rather than as its own screen: the page
   *  already supplies a heading and the shell supplies the chrome. */
  embedded?: boolean;
}

export default function WordsView({ onBack, embedded }: Props) {
  // App-wide language mode (set in Settings) — filters this report like
  // everything else.
  const lang = useAppLang();
  const [report, setReport] = useState<WordsReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set<string>());
  // Per-lemma reviewer proficiency (SV-20). The issue called this out as a
  // by-product that should "even dominate" the glossing decision — so it's the
  // one number explaining why a word does or doesn't get a label on screen,
  // and it belongs next to the word rather than only inside the algorithm.
  const [proficiency, setProficiency] = useState<Record<string, number>>({});

  useEffect(() => {
    let cancelled = false;
    setError(null);
    setReport(null);
    setRemoved(new Set<string>());
    api
      .wordsReport(lang)
      .then((r) => {
        if (!cancelled) setReport(r);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      });
    // Best-effort: an older cloud (or a language with no review data yet)
    // leaves every word unscored, which renders as no badge at all.
    api
      .wordsProficiency(lang)
      .then((r) => {
        if (!cancelled) setProficiency(r.proficiency);
      })
      .catch(() => {
        if (!cancelled) setProficiency({});
      });
    return () => {
      cancelled = true;
    };
  }, [lang, reloadNonce]);

  const markKnown = (entry: LemmaSummary) => {
    // Optimistic removal — the daemon write rides the offline queue.
    setRemoved((prev) => new Set(prev).add(entry.lemma));
    void queue.enqueue("markKnown", { lang, lemma: entry.lemma }).then(drainSoon);
  };

  const visible = (entries: LemmaSummary[]) =>
    orderLemmas(entries.filter((e) => !removed.has(e.lemma)));

  return (
    <div className="screen">
      {!embedded && (
        <header className="topbar">
          {onBack && (
            <button className="icon-btn" aria-label="Back to episodes" onClick={onBack}>
              ‹
            </button>
          )}
          <h1 className="topbar-title">Words</h1>
          <button
            className="icon-btn"
            aria-label="Refresh"
            onClick={() => setReloadNonce((n) => n + 1)}
          >
            ↻
          </button>
        </header>
      )}

      {error !== null && (
        <div className="center-state">
          <div>
            <p>Couldn't load your words.</p>
            <p className="state-detail">{error}</p>
            <button className="primary-btn" onClick={() => setReloadNonce((n) => n + 1)}>
              Retry
            </button>
          </div>
        </div>
      )}

      {error === null && report === null && <div className="center-state">Loading…</div>}

      {error === null && report !== null && (
        <main className="words-body">
          <LemmaSection
            title="Word box"
            hint="seen before, not known yet"
            entries={visible(report.wordBox)}
            onKnown={markKnown}
            proficiency={proficiency}
          />
          <LemmaSection
            title="New words"
            hint="first encounter"
            entries={visible(report.new)}
            onKnown={markKnown}
            proficiency={proficiency}
          />

          {visible(report.wordBox).length === 0 && visible(report.new).length === 0 && (
            <div className="center-state">
              No words tracked for “{lang}” yet — listen to an episode and they'll pile up
              here.
            </div>
          )}
        </main>
      )}
    </div>
  );
}

function LemmaSection({
  title,
  hint,
  entries,
  onKnown,
  proficiency,
}: {
  title: string;
  hint: string;
  entries: LemmaSummary[];
  onKnown(entry: LemmaSummary): void;
  proficiency: Record<string, number>;
}) {
  if (entries.length === 0) return null;
  return (
    <section>
      <h2 className="syn-h">
        {title} <span className="syn-hint">· {hint} · {entries.length}</span>
      </h2>
      <ul className="syn-list">
        {entries.map((entry) => (
          <li
            key={entry.lemma}
            className={entry.graduationCandidate ? "syn-row grad" : "syn-row"}
          >
            <div className="syn-word">
              <span className="syn-lemma">{entry.lemma}</span>
              {entry.graduationCandidate && (
                <span className="grad-badge">卒業? {entry.exposureDays}d</span>
              )}
            </div>
            <div className="syn-meta">
              <span>×{entry.exposures}</span>
              {!entry.graduationCandidate && <span>{entry.exposureDays}d</span>}
              <ProficiencyDot value={proficiency[entry.lemma]} />
            </div>
            {entry.graduationCandidate ? (
              <button
                className="grad-btn"
                onClick={() => onKnown(entry)}
                aria-label={`Graduate ${entry.lemma} to known`}
              >
                卒業
              </button>
            ) : (
              <button
                className="know-btn"
                onClick={() => onKnown(entry)}
                aria-label={`Mark ${entry.lemma} as known`}
              >
                知ってる
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Reviewer proficiency as a small filled ring: how likely you are to recall
 *  this word right now, per the FSRS replay.
 *
 *  Absent for a word never reviewed — genuinely different from 0%, and it
 *  shouldn't render as an empty ring, which would read as "you failed this". */
function ProficiencyDot({ value }: { value: number | undefined }) {
  if (value === undefined) return null;
  const pct = Math.round(value * 100);
  // The same ladder the gloss threshold uses: green solid, amber slipping.
  const color =
    pct >= 80 ? "var(--color-success)" : pct >= 50 ? "var(--color-flag)" : "var(--color-danger)";
  return (
    <span
      className="inline-flex items-center gap-1 tabular-nums"
      title={`Reviewer estimate: ${pct}% recall right now`}
    >
      <span
        className="inline-block h-2.5 w-2.5 rounded-full"
        style={{ background: `conic-gradient(${color} ${pct}%, var(--color-surface-2) ${pct}%)` }}
        aria-hidden
      />
      {pct}%
    </span>
  );
}

import { useEffect, useState } from "react";
import { api, drainSoon, queue } from "../lib/instances";
import type { LemmaSummary, WordsReport } from "../lib/types";
import { orderLemmas } from "../lib/wordsReport";

const LANG_KEY = "savi.lang";
/** Daemon ships a ja analyzer today; the report route is store-only, so any
 * language with recorded word events works. */
const LANGS = ["ja", "en", "es", "fr", "de", "ko", "zh"];

function storedLang(): string {
  try {
    return localStorage.getItem(LANG_KEY)?.trim() || "ja";
  } catch {
    return "ja";
  }
}

interface Props {
  onBack(): void;
}

export default function WordsView({ onBack }: Props) {
  const [lang, setLang] = useState(storedLang);
  const [report, setReport] = useState<WordsReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [removed, setRemoved] = useState<ReadonlySet<string>>(new Set<string>());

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
    return () => {
      cancelled = true;
    };
  }, [lang, reloadNonce]);

  const changeLang = (next: string) => {
    try {
      localStorage.setItem(LANG_KEY, next);
    } catch {
      // private-mode storage failure is fine — the choice just won't persist
    }
    setLang(next);
  };

  const markKnown = (entry: LemmaSummary) => {
    // Optimistic removal — the daemon write rides the offline queue.
    setRemoved((prev) => new Set(prev).add(entry.lemma));
    void queue.enqueue("markKnown", { lang, lemma: entry.lemma }).then(drainSoon);
  };

  const visible = (entries: LemmaSummary[]) =>
    orderLemmas(entries.filter((e) => !removed.has(e.lemma)));

  // The stored value may predate the fixed list (or be hand-edited) — keep
  // it selectable instead of silently snapping to another language.
  const langOptions = LANGS.includes(lang) ? LANGS : [lang, ...LANGS];

  return (
    <div className="screen">
      <header className="topbar">
        <button className="icon-btn" aria-label="Back to episodes" onClick={onBack}>
          ‹
        </button>
        <h1 className="topbar-title">Words</h1>
        <button
          className="icon-btn"
          aria-label="Refresh"
          onClick={() => setReloadNonce((n) => n + 1)}
        >
          ↻
        </button>
      </header>

      <div className="words-toolbar">
        <label htmlFor="savi-lang">Language</label>
        <select
          id="savi-lang"
          className="lang-select"
          value={lang}
          onChange={(e) => changeLang(e.target.value)}
        >
          {langOptions.map((code) => (
            <option key={code} value={code}>
              {code}
            </option>
          ))}
        </select>
      </div>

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
          />
          <LemmaSection
            title="New words"
            hint="first encounter"
            entries={visible(report.new)}
            onKnown={markKnown}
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
}: {
  title: string;
  hint: string;
  entries: LemmaSummary[];
  onKnown(entry: LemmaSummary): void;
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

import { useCallback, useEffect, useState } from "react";
import { trackAnalyticsEvent } from "../lib/analytics";
import { ApiError } from "../lib/api";
import { toSaviError } from "../lib/saviError";
import type { SaviError } from "../lib/saviError";
import { useFakeProgress } from "../lib/fakeProgress";
import { FakeProgressBar } from "./FakeProgressBar";
import { daemonApi as api, drainSoon, queue } from "../lib/instances";
import type {
  EpisodeSummary,
  SynthesisEntry,
  SynthesisReport,
} from "../lib/types";
import Icon from "./Icon";
import FaultNotice from "./FaultNotice";

interface Props {
  episode: EpisodeSummary;
  onBack(): void;
}

interface RecapState {
  src: string;
  /** Only known right after a build — the probe can't recover the word list. */
  words: string[] | null;
}

export default function SynthesisView({ episode, onBack }: Props) {
  const [report, setReport] = useState<SynthesisReport | null>(null);
  const [error, setError] = useState<SaviError | null>(null);
  const [removed, setRemoved] = useState<ReadonlySet<string>>(
    new Set<string>(),
  );
  const [recap, setRecap] = useState<RecapState | null>(null);
  const [recapBusy, setRecapBusy] = useState(false);
  const [recapNotice, setRecapNotice] = useState<string | null>(null);
  const recapProgress = useFakeProgress(recapBusy, 12000);

  const load = useCallback(() => {
    setError(null);
    setReport(null);
    api
      .getSynthesis(episode.id)
      .then(setReport)
      .catch((e: unknown) =>
        setError(
          toSaviError(e, {
            component: "ui.synthesisView",
            code: "save_failed",
          }),
        ),
      );
  }, [episode.id]);

  useEffect(load, [load]);

  // A reel may already exist from a previous visit — probe and show it
  // immediately. The token rides the URL, so a plain HEAD works; 404 just
  // means "not built yet" and any failure leaves the build button up.
  useEffect(() => {
    let cancelled = false;
    fetch(api.recapAudioUrl(episode.id), { method: "HEAD" })
      .then((res) => {
        if (!cancelled && res.ok) {
          // prev ?? — a build finishing before a slow probe wins (keeps its
          // fresh word list instead of clobbering it with the bare probe).
          setRecap(
            (prev) =>
              prev ?? { src: api.recapAudioUrl(episode.id), words: null },
          );
        }
      })
      .catch(() => {
        // Daemon unreachable — same as "no reel yet".
      });
    return () => {
      cancelled = true;
    };
  }, [episode.id]);

  const buildRecap = () => {
    setRecapBusy(true);
    setRecapNotice(null);
    api
      .buildRecap(episode.id)
      .then((res) => {
        // Cache-bust so a rebuilt reel isn't masked by the old cached m4a.
        const base = api.recapAudioUrl(episode.id);
        const src = `${base}${base.includes("?") ? "&" : "?"}b=${Date.now()}`;
        setRecap({ src, words: res.words });
        trackAnalyticsEvent({
          event: "recap_built",
          properties: { word_count: res.words.length },
        });
      })
      .catch((e: unknown) => {
        if (e instanceof ApiError && e.status === 400) {
          setRecapNotice("No words to recap yet — listen a bit more first.");
        } else {
          setRecapNotice(e instanceof Error ? e.message : String(e));
        }
      })
      .finally(() => setRecapBusy(false));
  };

  const markKnown = (entry: SynthesisEntry) => {
    if (!report) return;
    // Optimistic removal — the daemon write rides the offline queue.
    setRemoved((prev) => new Set(prev).add(entry.lemma));
    trackAnalyticsEvent({ event: "word_marked_known" });
    void queue
      .enqueue("markKnown", { lang: report.lang, lemma: entry.lemma })
      .then(drainSoon);
  };

  const visible = (entries: SynthesisEntry[]) =>
    entries.filter((e) => !removed.has(e.lemma));

  const coverage =
    report && report.reportableTokens > 0
      ? Math.round((report.knownTokens / report.reportableTokens) * 100)
      : null;

  return (
    <div className="overlay">
      <header className="topbar">
        <button
          className="icon-btn"
          aria-label="Back to player"
          onClick={onBack}
        >
          ‹
        </button>
        <h1 className="topbar-title">Synthesis — {episode.title}</h1>
      </header>

      {error !== null && (
        <div className="center-state">
          <div>
            <p>Couldn't load the report.</p>
            <FaultNotice fault={error} />
            <button className="primary-btn" onClick={load}>
              Retry
            </button>
          </div>
        </div>
      )}

      {error === null && report === null && (
        <div className="center-state">Crunching the episode…</div>
      )}

      {error === null && report !== null && (
        <main className="overlay-body">
          {coverage !== null && (
            <p className="coverage">
              You knew <strong>{coverage}%</strong> of this episode (
              {report.knownTokens} of {report.reportableTokens} tokens).
            </p>
          )}

          <section>
            <h2 className="syn-h">
              Recap reel{" "}
              <span className="syn-hint">· tricky words, one line each</span>
            </h2>
            <div className="recap-card">
              {recap !== null && (
                <audio
                  className="recap-audio"
                  controls
                  preload="metadata"
                  src={recap.src}
                />
              )}
              {recap !== null &&
                recap.words !== null &&
                recap.words.length > 0 && (
                  <p className="recap-words">{recap.words.join(" · ")}</p>
                )}
              {recapNotice !== null && (
                <p className="recap-notice">{recapNotice}</p>
              )}
              {recapBusy && <FakeProgressBar value={recapProgress} />}
              {recap === null ? (
                <button
                  className="primary-btn recap-build"
                  onClick={buildRecap}
                  disabled={recapBusy}
                  aria-busy={recapBusy}
                >
                  {recapBusy ? "Building…" : "Build recap"}
                </button>
              ) : (
                <button
                  className="linklike recap-rebuild"
                  onClick={buildRecap}
                  disabled={recapBusy}
                  aria-busy={recapBusy}
                >
                  {recapBusy ? "Rebuilding…" : "Rebuild"}
                </button>
              )}
            </div>
          </section>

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

          {visible(report.new).length === 0 &&
            visible(report.wordBox).length === 0 && (
              <div className="center-state">
                <span className="inline-flex items-center gap-2">
                  <Icon name="sparkles" size={18} className="text-accent" />
                  Nothing unknown left in this episode.
                </span>
              </div>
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
        {title}{" "}
        <span className="syn-hint">
          · {hint} · {entries.length}
        </span>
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
              I know it
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

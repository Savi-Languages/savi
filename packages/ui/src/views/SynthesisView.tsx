import LoadingLabel from "./LoadingLabel";
import type { LibraryEpisode } from "../lib/driveLibrary";
import {
  episodeStudyFault,
  hasTranscriptFallback,
  studyEpisode,
} from "../lib/episodeStudy";
import {
  existingRecap,
  canBuildLocalRecap,
  buildLocalRecap,
} from "../lib/recapSource";
import { api as cloudApi } from "../lib/instances";
import { resolveSidecar } from "../lib/audioSource";
import { recapPlan } from "../lib/recapPlan";
import { displayTitle } from "../lib/episodeDisplay";
import { formatDuration } from "../lib/format";
import { PlaybackElement } from "../lib/playbackElement";
import { useCallback, useEffect, useRef, useState } from "react";
import { trackAnalyticsEvent } from "../lib/analytics";
import { ApiError, describeError } from "../lib/api";
import type { SaviError } from "../lib/saviError";
import FaultNotice from "./FaultNotice";
import { transcriptReport } from "../lib/transcriptReport";
import { daemonApi as api, drainSoon, queue } from "../lib/instances";
import type { Sidecar, SynthesisEntry, SynthesisReport } from "../lib/types";
import Icon from "./Icon";

interface Props {
  episode: LibraryEpisode;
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
  const [transcript, setTranscript] = useState<ReturnType<
    typeof transcriptReport
  > | null>(null);

  const loadGeneration = useRef(0);
  const [retrying, setRetrying] = useState(false);
  const load = useCallback(
    (keepTranscript = false) => {
      const generation = ++loadGeneration.current;
      setError(null);
      setReport(null);
      if (!keepTranscript) setTranscript(null);
      setRetrying(keepTranscript);
      void (async () => {
        let sidecar: Sidecar | undefined;
        try {
          if (episode.source === "drive")
            sidecar = await resolveSidecar(episode);
          if (generation !== loadGeneration.current) return;
          const result = await studyEpisode(episode, sidecar);
          if (generation === loadGeneration.current) {
            setTranscript(null);
            setReport(result.synthesis);
          }
        } catch (error) {
          if (generation !== loadGeneration.current) return;
          const fault = episodeStudyFault(error, "ui.synthesisView");
          if (
            !sidecar &&
            episode.source === "daemon" &&
            hasTranscriptFallback(error)
          ) {
            sidecar = await resolveSidecar(episode).catch(() => undefined);
            if (generation !== loadGeneration.current) return;
          }
          if (!sidecar || !hasTranscriptFallback(error)) {
            setTranscript(null);
            setError(fault);
            return;
          }
          // Transcript totals are local. A slow word-box request must not
          // block the report or a previously saved recap.
          if (fault.code !== "episode_study_unavailable") setError(fault);
          if (!keepTranscript) setTranscript(transcriptReport(sidecar));
          setRetrying(false);
          if (navigator.onLine === false) return;
          const knowledge = await cloudApi
            .wordsReport(episode.lang ?? sidecar.lang)
            .catch(() => undefined);
          if (knowledge && generation === loadGeneration.current)
            setTranscript(transcriptReport(sidecar, knowledge));
        } finally {
          if (generation === loadGeneration.current) setRetrying(false);
        }
      })();
    },
    [episode],
  );

  useEffect(() => {
    load();
    return () => {
      loadGeneration.current++;
    };
  }, [load]);

  useEffect(() => {
    let cancelled = false;
    let revoke: (() => void) | undefined;
    existingRecap(episode)
      .then((r) => {
        if (cancelled) {
          r?.revoke?.();
          return;
        }
        revoke = r?.revoke;
        if (r) setRecap((prev) => prev ?? { src: r.url, words: null });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      revoke?.();
    };
  }, [episode]);

  const buildRecap = async () => {
    if (recapBusy) return;
    setRecapBusy(true);
    setRecapNotice(null);
    try {
      let wordCount = 0;
      if (episode.source === "daemon") {
        const result = await api.buildRecap(episode.id);
        wordCount = result.words.length;
        const base = api.recapAudioUrl(episode.id);
        setRecap({
          src: `${base}${base.includes("?") ? "&" : "?"}b=${Date.now()}`,
          words: result.words,
        });
      } else {
        if (!canBuildLocalRecap())
          throw Error(
            "Open this recording in the native Savi app to build a recap.",
          );
        const sidecar = await resolveSidecar(episode);
        const analysis = await studyEpisode(episode, sidecar);
        const knowledge = await cloudApi.wordsReport(analysis.synthesis.lang);
        const plan = recapPlan(analysis.synthesis, knowledge, sidecar);
        wordCount = plan.words.length;
        const result = await buildLocalRecap(episode, plan.segments);
        setRecap({ src: result.url, words: plan.words });
      }
      trackAnalyticsEvent({
        event: "recap_built",
        properties: { word_count: wordCount },
      });
    } catch (e) {
      setRecapNotice(
        e instanceof ApiError && e.status === 400
          ? "No words to recap yet — listen a bit more first."
          : describeError(e),
      );
    } finally {
      setRecapBusy(false);
    }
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
  const lines = episode.lineCount === 1 ? "subtitle line" : "subtitle lines";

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
          <Icon name="back" size={22} />
        </button>
        <h1 className="topbar-title">Study report</h1>
      </header>

      <main className="overlay-body">
        <div className="study-episode-summary">
          <h2>{displayTitle(episode)}</h2>
          <p>
            {formatDuration(episode.durationMs)} · {episode.lineCount} {lines}
          </p>
        </div>
        {error && !transcript && (
          <section className="study-report-state" aria-label="Vocabulary">
            <FaultNotice fault={error} tone="muted" />
            <button className="linklike" onClick={() => load()}>
              Retry vocabulary analysis
            </button>
          </section>
        )}
        {!error && !report && !transcript && (
          <p className="study-report-state" role="status">
            <LoadingLabel>Analyzing vocabulary…</LoadingLabel>
          </p>
        )}
        {transcript && (
          <section
            className="transcript-report"
            aria-label="Transcript study report"
          >
            <h2 className="syn-h">Transcript</h2>
            <dl>
              <div>
                <dt>Time with subtitles</dt>
                <dd>{formatDuration(transcript.captionedMs)}</dd>
              </div>
              <div>
                <dt>Lines with text</dt>
                <dd>{transcript.lines}</dd>
              </div>
            </dl>
            {(error || retrying) && (
              <button
                className="linklike"
                disabled={retrying}
                onClick={() => load(true)}
              >
                {retrying ? (
                  <LoadingLabel>Retrying vocabulary…</LoadingLabel>
                ) : (
                  "Retry vocabulary analysis"
                )}
              </button>
            )}
            {transcript.words.length > 0 && (
              <>
                <h2 className="syn-h">From your word box</h2>
                <ul className="syn-list">
                  {transcript.words.slice(0, 12).map((word) => (
                    <li key={word.term}>
                      <strong>{word.term}</strong>
                      <span className="syn-pos"> ×{word.count}</span>
                      <p lang={episode.lang ?? undefined}>{word.example}</p>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </section>
        )}
        {report && coverage !== null && (
          <p className="coverage">
            You knew <strong>{coverage}%</strong> of this episode (
            {report.knownTokens} of {report.reportableTokens} tokens).
          </p>
        )}

        {(report || recap) && (
          <section>
            <h2 className="syn-h">
              Recap reel{" "}
              <span className="syn-hint">· tricky words, one line each</span>
            </h2>
            <div className="recap-card">
              {recap !== null && (
                <PlaybackElement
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
              {report &&
                (recap === null ? (
                  <button
                    className="primary-btn recap-build"
                    onClick={buildRecap}
                    disabled={recapBusy}
                    aria-busy={recapBusy}
                  >
                    {recapBusy ? (
                      <LoadingLabel>Building…</LoadingLabel>
                    ) : (
                      "Build recap"
                    )}
                  </button>
                ) : (
                  <button
                    className="linklike recap-rebuild"
                    onClick={buildRecap}
                    disabled={recapBusy}
                    aria-busy={recapBusy}
                  >
                    {recapBusy ? (
                      <LoadingLabel>Rebuilding…</LoadingLabel>
                    ) : (
                      "Rebuild"
                    )}
                  </button>
                ))}
            </div>
          </section>
        )}

        {report && (
          <>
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
          </>
        )}
      </main>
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

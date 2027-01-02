import { DefinitionList } from "./DefinitionRow";
import type { PlaybackHandoff } from "../lib/playbackHandoff";
import RecapReel, { ReportGloss } from "./RecapReel";
import BookCover from "./BookCover";
import { useEpisodeArtwork } from "./player/playerTranscript";
import "../coast/studio/screen/jacket.css";
import "../coast/report.css";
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
import { episodeLabel } from "../lib/episodeDisplay";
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
  handoff?: PlaybackHandoff;
  playerMinimized?: boolean;
}

interface RecapState {
  src: string;
  /** Only known right after a build — the probe can't recover the word list. */
  words: string[] | null;
}

export default function SynthesisView({
  episode,
  onBack,
  handoff,
  playerMinimized,
}: Props) {
  const { artworkUrl } = useEpisodeArtwork({ episode, showKey: undefined });
  const [reel, openReel] = useState(false);
  const [tab, choose] = useState<"new" | "wordBox" | null>(null);
  const [source, setSource] = useState<Sidecar | null>(null);
  const [report, setReport] = useState<SynthesisReport | null>(null);
  const [error, setError] = useState<SaviError | null>(null);
  const [saveError, setSaveError] = useState("");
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
          const result = sidecar
            ? await studyEpisode(episode, sidecar)
            : await studyEpisode(episode);
          if (generation === loadGeneration.current) {
            setTranscript(null);
            setReport(result.synthesis);
            if (sidecar) setSource(sidecar);
            else if (episode.source === "daemon") {
              void resolveSidecar(episode)
                .then((r) => {
                  if (generation === loadGeneration.current) setSource(r);
                })
                .catch(() => {});
            }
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
            "Open this recording in the native Soak app to build a recap.",
          );
        const sidecar = await resolveSidecar(episode);
        const analysis = await studyEpisode(episode, sidecar);
        const knowledge = await cloudApi.wordsReport(analysis.synthesis.lang);
        const plan = recapPlan(analysis.synthesis, knowledge, sidecar);
        wordCount = plan.words.length;
        const result = await buildLocalRecap(episode, plan.segments);
        setRecap({ src: result.url, words: plan.words });
      }
      openReel(true);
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
    setSaveError("");
    void queue
      .enqueue("markKnown", { lang: report.lang, lemma: entry.lemma })
      .then(
        () => {
          trackAnalyticsEvent({ event: "word_marked_known" });
          drainSoon();
        },
        () => {
          setRemoved((prev) => {
            const next = new Set(prev);
            next.delete(entry.lemma);
            return next;
          });
          setSaveError("Could not save " + entry.lemma + ". Please try again.");
        },
      );
  };

  const visible = (entries: SynthesisEntry[]) =>
    entries.filter((e) => !removed.has(e.lemma));
  const lines = episode.lineCount === 1 ? "subtitle line" : "subtitle lines";

  const coverage =
    report && report.reportableTokens > 0
      ? Math.round((report.knownTokens / report.reportableTokens) * 100)
      : null;

  const metrics = source ? transcriptReport(source) : null;
  const activeTab = tab ?? (report?.wordBox.length ? "wordBox" : "new");
  if (reel && recap?.words?.length)
    return (
      <RecapReel
        key={recap.src}
        src={recap.src}
        words={recap.words}
        report={report}
        sidecar={source}
        close={() => openReel(false)}
        rebuild={buildRecap}
        busy={recapBusy}
        notice={recapNotice}
        handoff={handoff}
        playerMinimized={playerMinimized}
      />
    );
  return (
    <div
      className={
        playerMinimized
          ? "overlay report-page above-player"
          : "overlay report-page"
      }
    >
      <main>
        <button aria-label="Back to player" onClick={onBack}>
          <Icon name="back" size={20} />
        </button>
        <div className="report-title">
          <h1>Study report</h1>
          <button aria-label="Return to listening" onClick={onBack}>
            <Icon name="headphones" size={20} />
          </button>
        </div>
        <div className="report-source">
          <span className="report-art" aria-hidden="true" data-coast-studio="">
            <BookCover url={artworkUrl} title={episode.title ?? ""} jacket />
          </span>
          <h2>{episodeLabel(episode)}</h2>
        </div>
        {!report && !transcript && (
          <p>
            {formatDuration(episode.durationMs)} · {episode.lineCount} {lines}
          </p>
        )}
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
            <DefinitionList
              items={{
                "Time with subtitles": formatDuration(transcript.captionedMs),
                "Lines with text": transcript.lines,
              }}
            />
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
          <section className="report-coverage">
            <span>Words you knew</span>
            <strong>{coverage}%</strong>
            <div>
              <i style={{ width: coverage + "%" }} />
            </div>
            {report.knownTokens} of {report.reportableTokens} word occurrences
          </section>
        )}
        {report && (
          <div className="report-durations">
            <p>
              {metrics ? "Time with subtitles" : "Episode length"}
              <strong>
                {formatDuration(
                  metrics?.captionedMs ?? episode.durationMs,
                ).padStart(5, "0")}
              </strong>
            </p>
            <p>
              {metrics ? "Lines with text" : "Subtitle lines"}
              <strong>{metrics?.lines ?? episode.lineCount}</strong>
            </p>
          </div>
        )}
        {recapNotice && <p role="status">{recapNotice}</p>}
        {recap && !recap.words?.length && (
          <section>
            <h2>Recap reel</h2>
            <PlaybackElement
              controls
              className="recap-audio"
              ref={(audio) => {
                if (handoff) handoff.recap = audio;
              }}
              onPlay={() => handoff?.playRecap()}
              preload="metadata"
              src={recap.src}
            />
          </section>
        )}
        {report && (
          <>
            {recap?.words?.length ? (
              <button className="build-recap" onClick={() => openReel(true)}>
                <Icon name="play" size={17} />
                Play recap
              </button>
            ) : (
              <button
                className="build-recap"
                disabled={recapBusy}
                aria-busy={recapBusy}
                onClick={buildRecap}
              >
                <Icon name="waveform" size={18} />
                {recapBusy ? (
                  <LoadingLabel>Building…</LoadingLabel>
                ) : recap ? (
                  "Rebuild"
                ) : (
                  "Build recap"
                )}
              </button>
            )}
            <div className="report-switch">
              <button
                aria-pressed={activeTab === "wordBox"}
                onClick={() => choose("wordBox")}
              >
                Word box
              </button>
              <button
                aria-pressed={activeTab === "new"}
                onClick={() => choose("new")}
              >
                New words
              </button>
            </div>
            {saveError && <p role="alert">{saveError}</p>}
            <WordSection
              lang={report.lang}
              title={activeTab === "wordBox" ? "Word box" : "New words"}
              entries={visible(report[activeTab])}
              onKnown={markKnown}
            />
            {visible(report[activeTab]).length === 0 &&
              visible(report[activeTab === "new" ? "wordBox" : "new"]).length >
                0 && <p>No words left in this list.</p>}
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
  lang,
  title,
  entries,
  onKnown,
}: {
  lang: string;
  title: string;
  entries: SynthesisEntry[];
  onKnown(entry: SynthesisEntry): void;
}) {
  if (entries.length === 0) return null;
  return (
    <section>
      <ul className="report-list" aria-label={title}>
        {entries.map((entry) => (
          <li key={entry.lemma} className="report-word">
            <div className="syn-word">
              <span className="syn-lemma">{entry.lemma}</span>
              {entry.reading && entry.reading !== entry.lemma && (
                <span className="syn-reading">
                  {entry.reading}
                  <ReportGloss inline word={entry.lemma} lang={lang} />
                </span>
              )}
            </div>
            {entry.occurrences > 1 && (
              <div className="syn-meta">
                {entry.pos && <span className="syn-pos">{entry.pos}</span>}
                <span>×{entry.occurrences}</span>
              </div>
            )}
            <button
              className="report-know"
              onClick={() => onKnown(entry)}
              aria-label={`Mark ${entry.lemma} as known`}
            >
              I know it <Icon name="check" size={15} />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

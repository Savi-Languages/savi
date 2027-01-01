import { useReviewKeyboard } from "./review/useReviewKeyboard";
import { useReviewAudio, useReviewAudioState } from "./review/useReviewAudio";
import { useReviewSetup } from "./review/useReviewSetup";
import { ReadyReviewSet } from "./review/OfflineReviewSet";
import { useReviewRatings } from "./review/useReviewRatings";
import PreferenceSwitch from "./PreferenceSwitch";
import RatingRecovery from "./RatingRecovery";

import ReviewHome from "./ReviewHome";

import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import CardPreferences, { playAfterReveal } from "./CardPreferences";

import {
  type CardDisplay,
  readCardDisplay,
  saveCardDisplay,
} from "../lib/reviewCard";
import LoadingLabel from "./LoadingLabel";
import { useAppLang } from "../lib/appLang";
import { useEngagementClock } from "../lib/useEngagementClock";
import {
  onVoicesChanged,
  primeVoices,
  speechAvailable,
  stopSpeaking,
  voiceStatus,
  type VoiceStatus,
} from "../lib/speech";
import MissingVoiceNotice from "./MissingVoiceNotice";
import PageHeader from "./PageHeader";
import {
  contextForView,
  contextsOf,
  currentCard,
  DEFAULT_SESSION_SIZE,
  flip,
  isDone,
  MAX_SESSION_SIZE,
  MIN_SESSION_SIZE,
  viewOrdinal,
  type SessionState,
} from "../lib/reviewSession";

import {
  parseLineRef,
  resolveEncounterLine,
  SidecarCache,
  type ResolvedLine,
} from "../lib/encounterLine";
import { newId, type Presented } from "./review/reviewSession";
import {
  emptyLines,
  MAX_CONTEXT_ATTEMPTS,
  CardStage,
} from "./review/CardStage";
import { Summary } from "./review/Summary";
import "./episodeReview.css";
import "../coast/grades.css";
export { clipFailureReason } from "./review/CardStage";

interface Props {
  chooseShow?: (show: string) => void;
  episodeChoice?: ReactNode;
  downloadReviews?: () => void;
  belowSetup?: ReactNode | ((onSaved: () => void) => ReactNode);
  /** Optional: the shell has no global back button, and Review is a top-level
   *  destination rather than a drill-down. */
  onBack?(): void;
  /** Rendered inside the shell (SV-22) rather than as its own full screen. */
  embedded?: boolean;
}

export default function ReviewView({
  onBack,
  embedded,
  chooseShow,
  episodeChoice,
  downloadReviews,
  belowSetup,
}: Props) {
  const [display, setDisplay] = useState(readCardDisplay);
  const updateDisplay = (next: CardDisplay) => {
    setDisplay(next);
    saveCardDisplay(next);
  };
  const lang = useAppLang();
  // Review time counts toward Stats like everything else (SV-21). `playing` is
  // false and `backgroundKind` null: a card session has no media, and a hidden
  // tab is nobody reviewing — interaction recency IS the definition of
  // reviewing, which is exactly the clock's paused-but-active rule.
  const sessionIdRef = useRef<string>(newId());
  // Whether this machine can pronounce the target language at all. Re-checked
  // when the platform's voice list arrives, since it is empty on first paint.
  const [dismissedVoice, dismissVoice] = useState<string>();
  const [voices, setVoices] = useState<VoiceStatus>(() => voiceStatus(lang));
  useEffect(() => {
    setVoices(voiceStatus(lang));
    return onVoicesChanged(() => setVoices(voiceStatus(lang)));
  }, [lang]);
  // Voices load asynchronously; priming at mount keeps the FIRST card of a
  // session from being the one that goes silent. Stop on the way out so audio
  // doesn't trail the user to another page.
  useEffect(() => {
    primeVoices();
    return () => {
      stopSpeaking();
      // Audio must not outlive the view. Speech was already stopped here; the
      // clip was not, which is how a finished session stayed reachable from
      // the keyboard's play/pause key.
      clipState.clipRequest.current?.abort();
      clipState.playingClip.current?.stop();
      clipState.playingClip.current = null;
    };
  }, []);
  useEngagementClock({
    kind: "flashcard",
    backgroundKind: null,
    lang,
    source: `flashcard:${sessionIdRef.current}`,
    playing: () => false,
  });
  const {
    online,
    phase,
    setPhase,
    mode,
    setMode,
    size,
    setSessionSize,
    start,
    estimates,
    estimateSaving,
    estimateError,
    saveEstimates,
    forecast,
  } = useReviewSetup(lang);

  const session = phase.name === "review" ? phase.session : null;
  const cards = session?.cards;
  const sidecars = useMemo(() => new SidecarCache(lang), [lang, cards]);
  const [located, setLocated] = useState<{
    cache: SidecarCache;
    lines: ReadonlyMap<string, ResolvedLine>;
  }>();
  const lines = located?.cache === sidecars ? located.lines : emptyLines;
  const clipState = useReviewAudioState(sidecars);
  const { clipSupported, loadingLine, failedLine } = clipState;
  const current = session ? currentCard(session) : null;
  const nextEntry = session?.queue[session.pos + 1];
  const next = nextEntry ? cards?.[nextEntry.cardIndex] : null;
  const [resolved, setResolved] = useState<{
    card: typeof current;
    view: number;
  }>();
  const currentView = session ? viewOrdinal(session) : 0;
  const nextView =
    session && nextEntry
      ? viewOrdinal({ ...session, pos: session.pos + 1 })
      : 0;
  useEffect(() => {
    let active = true;
    const prepare = async (card: typeof current, view: number) => {
      const sources = contextsOf(card)
        .map((context) => context.source)
        .filter(
          (source): source is string => !!source && !!parseLineRef(source),
        );
      // Try another recorded example if this one was removed. Ambient
      // encounters have no caption and require no library request.
      for (let i = 0; i < Math.min(sources.length, MAX_CONTEXT_ATTEMPTS); i++) {
        const source = sources[(view + i) % sources.length];
        const line = await resolveEncounterLine(source, sidecars);
        if (!active) return;
        if (!line) continue;
        setLocated((previous) => {
          const rows =
            previous?.cache === sidecars ? previous.lines : emptyLines;
          if (rows.has(source)) return previous;
          return { cache: sidecars, lines: new Map(rows).set(source, line) };
        });
        return;
      }
    };
    void prepare(current, currentView).then(() => {
      if (active) setResolved({ card: current, view: currentView });
    });
    if (next) void prepare(next, nextView);
    return () => {
      active = false;
    };
  }, [current, currentView, next, nextView, sidecars]);

  /** Source strings that resolved to a real line — what `contextForView` uses
   *  to prefer a candidate that has a sentence behind it. */
  const resolvedSources = useMemo(() => new Set(lines.keys()), [lines]);

  /** What this session's current card is showing: the rotation entry for how
   *  many times it has already been seen, plus that entry's line. */
  const presentedFor = useCallback(
    (session: SessionState): Presented => {
      const context = contextForView(
        currentCard(session),
        viewOrdinal(session),
        resolvedSources,
      );
      return {
        context,
        line: (context?.source && lines.get(context.source)) || null,
      };
    },
    [lines, resolvedSources],
  );

  // Prepare the visible example while the learner reads the card.
  const resolving =
    resolved?.card !== current || resolved?.view !== currentView;
  const shownLine =
    phase.name === "review" ? presentedFor(phase.session).line : null;
  const { cancelAudio, playWord, playLine, checkOwner } = useReviewAudio(
    lang,
    sidecars,
    shownLine,
    clipState,
  );

  const { flushPending, applyRate, applyUndo } = useReviewRatings({
    lang,
    setPhase,
    forecast,
    cancelAudio,
    checkOwner,
  });

  const reveal = useCallback(
    (session: SessionState) => {
      setPhase({ name: "review", session: flip(session) });
      if (!playAfterReveal() || session.flipped) return;
      const { line, context } = presentedFor(session);
      if (line) playLine(line, context?.surface);
    },
    [presentedFor, playLine],
  );

  const canSpeak =
    !session?.offline && voices !== "missing" && speechAvailable();
  useReviewKeyboard({
    phase,
    reveal,
    applyUndo,
    presentedFor,
    playLine,
    canSpeak,
    resolving,
    playWord,
    applyRate,
  });

  const exitSession = () => {
    cancelAudio();
    flushPending();
    setPhase({ name: "setup" });
  };
  const Container = embedded ? "div" : "main";
  const savedSet = (
    <ReadyReviewSet
      key={lang}
      lang={lang}
      start={(session) => {
        forecast.current = undefined;
        setPhase({ name: "review", session });
      }}
    />
  );
  return (
    <Container className={embedded ? "flashcard-view" : "screen"}>
      <RatingRecovery end={exitSession} />
      {phase.name === "setup" || phase.name === "review" ? null : embedded ? (
        <div className="p-4 pb-0 md:p-6 md:pb-0">
          <PageHeader title="Review" onBack={onBack} />
        </div>
      ) : (
        <header className="topbar">
          {onBack && (
            <button className="icon-btn" aria-label="Back" onClick={onBack}>
              ‹
            </button>
          )}
          <h1 className="topbar-title">Review</h1>
        </header>
      )}

      {phase.name === "setup" &&
        online &&
        voices === "missing" &&
        speechAvailable() &&
        dismissedVoice !== lang && (
          <MissingVoiceNotice lang={lang} close={() => dismissVoice(lang)} />
        )}
      {phase.name === "setup" && !online && (
        <section className="review-home">
          <PageHeader title="Offline review" onBack={onBack} />
          {savedSet}
          <p className="review-mode-hint">
            To prepare another set, start a review while connected. Open Card
            display before your first rating and save the set here.
          </p>
        </section>
      )}
      {phase.name === "setup" && online && (
        <ReviewHome
          savedSet={savedSet}
          cardPreferences={(close) => (
            <CardPreferences
              close={close}
              value={display}
              onChange={updateDisplay}
            />
          )}
          mode={mode}
          lang={lang}
          start={start}
          disabled={size === undefined}
          episodes={episodeChoice}
          downloadReviews={downloadReviews}
          chooseShow={chooseShow}
          below={belowSetup}
          back={onBack}
        >
          <section className="review-setup">
            <h2 className="review-question">Question</h2>
            {voices === "missing" && speechAvailable() && (
              <button
                type="button"
                className="coast-sheet-row"
                onClick={() => dismissVoice(undefined)}
              >
                How to install a pronunciation voice
              </button>
            )}
            <div
              className="review-modes"
              role="radiogroup"
              aria-label="Review mode"
            >
              <button
                className={mode === "comprehension" ? "chip on" : "chip"}
                role="radio"
                aria-checked={mode === "comprehension"}
                onClick={() => setMode("comprehension")}
              >
                Comprehension
              </button>
              <button
                className={mode === "production" ? "chip on" : "chip"}
                role="radio"
                aria-checked={mode === "production"}
                onClick={() => setMode("production")}
              >
                Production
              </button>
            </div>
            <p className="review-mode-hint">
              {mode === "comprehension"
                ? "See the word and recall its meaning."
                : "See the meaning and recall the word."}
            </p>

            <label className="review-size">
              <span>
                Cards per session <strong>{size ?? "…"}</strong>
              </span>
              <input
                type="range"
                min={MIN_SESSION_SIZE}
                max={MAX_SESSION_SIZE}
                value={size ?? DEFAULT_SESSION_SIZE}
                disabled={size === undefined}
                style={{
                  visibility: size === undefined ? "hidden" : undefined,
                }}
                onChange={(e) => setSessionSize(Number(e.target.value))}
                aria-label="Session size"
              />
            </label>

            <PreferenceSwitch
              className="subtitle-pref"
              label="Show estimated recall on answers"
              checked={estimates}
              ariaDisabled={estimateSaving}
              onChange={saveEstimates}
            >
              <span>
                <strong>Show estimated recall</strong>
                <small>Visible once you reveal the answer.</small>
              </span>
            </PreferenceSwitch>
            {estimateError && (
              <p role="alert">Couldn’t save recall settings. Try again.</p>
            )}
          </section>
        </ReviewHome>
      )}

      {phase.name === "loading" && (
        <div className="center-state">
          <p role="status">
            <LoadingLabel>Building your session…</LoadingLabel>
          </p>
        </div>
      )}

      {(phase.name === "empty" || phase.name === "error") && (
        <div className="center-state">
          <div>
            <p>
              {phase.name === "empty"
                ? `No words to review for “${lang}” yet.`
                : "Couldn't build the session."}
            </p>
            <p className="state-detail">
              {phase.name === "empty"
                ? "Watch or listen with Soak first — " +
                  "encountered words show up here."
                : phase.message}
            </p>
            <button
              className="primary-btn"
              onClick={() => setPhase({ name: "setup" })}
            >
              Back
            </button>
          </div>
        </div>
      )}

      {phase.name === "review" && !isDone(phase.session) && (
        <CardStage
          checkOwner={checkOwner}
          display={display}
          updateDisplay={updateDisplay}
          onExit={exitSession}
          session={phase.session}
          lang={lang}
          key={phase.session.pos}
          resolving={resolving}
          presented={presentedFor(phase.session)}
          onPlayWord={playWord}
          onPlayLine={playLine}
          loadingLine={loadingLine}
          failedLine={failedLine}
          estimates={estimates}
          forecasts={forecast.current}
          recordedAudio={clipSupported}
          canSpeak={canSpeak}
          onFlip={() => reveal(phase.session)}
          onRate={(rating) => applyRate(phase.session, rating)}
          onUndo={() => applyUndo(phase.session)}
        />
      )}

      {phase.name === "review" && isDone(phase.session) && (
        <Summary
          session={phase.session}
          onAgain={exitSession}
          onUndo={() => applyUndo(phase.session)}
          onBack={
            onBack
              ? () => {
                  flushPending();
                  onBack();
                }
              : undefined
          }
        />
      )}
    </Container>
  );
}

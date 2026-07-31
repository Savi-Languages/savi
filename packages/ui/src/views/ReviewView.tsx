// SV-20: the Anki-style word reviewer, re-parented into SV-22's sidebar shell.
//
// The shell supplies the page chrome, so `embedded` drops the view's own
// topbar. Everything else is unchanged from SV-20 — the flow, the hotkeys, and
// the offline-queued ratings were already self-contained.
//
// Flow: setup (mode + size slider) → cards (flip → rate each sense with
// visible focus progression; hotkeys Space/Enter + 1-4) → summary. Every
// rating rides the offline queue to the cloud as a ReviewEvent + paired
// review-context encounter (client UUIDs → idempotent retries).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAppLang } from "../lib/appLang";
import { api, drainSoon, queue } from "../lib/instances";
import { useEngagementClock } from "../lib/useEngagementClock";
import { primeVoices, speak, speechAvailable, stopSpeaking } from "../lib/speech";
import { EpisodeAudioCache, isSupported, playLineClip } from "../lib/clipPlayback";
import { episodeRangeFetcher } from "../lib/audioSource";
import PageHeader from "./PageHeader";
import {
  buildRatePayload,
  clampSessionSize,
  currentCard,
  DEFAULT_SESSION_SIZE,
  flip,
  GRADES,
  currentSenses,
  focusedSenseIndex,
  isDone,
  undo,
  keyAction,
  MAX_SESSION_SIZE,
  MIN_SESSION_SIZE,
  rate,
  startSession,
  summarize,
  type SessionState,
} from "../lib/reviewSession";
import type {
  EncounterContext,
  ReviewCard,
  ReviewDirection,
  ReviewRatePayload,
} from "../lib/types";
import { useShowLibrary } from "../lib/showLibrary";
import {
  resolveEncounterLine,
  SidecarCache,
  splitAroundSurface,
  type ResolvedLine,
} from "../lib/encounterLine";

interface Props {
  /** Optional: the shell has no global back button, and Review is a top-level
   *  destination rather than a drill-down. */
  onBack?(): void;
  /** Rendered inside the shell (SV-22) rather than as its own full screen. */
  embedded?: boolean;
}

type Phase =
  | { name: "setup" }
  | { name: "loading" }
  | { name: "review"; session: SessionState }
  | { name: "empty" }
  | { name: "error"; message: string };

const SIZE_SETTING_KEY = "review.sessionSize";

function newId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `r-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function isTypingTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}

export default function ReviewView({ onBack, embedded }: Props) {
  const lang = useAppLang();
  // Review time counts toward Stats like everything else (SV-21). `playing` is
  // false and `backgroundKind` null: a card session has no media, and a hidden
  // tab is nobody reviewing — interaction recency IS the definition of
  // reviewing, which is exactly the clock's paused-but-active rule.
  const sessionIdRef = useRef<string>(newId());
  // Voices load asynchronously; priming at mount keeps the FIRST card of a
  // session from being the one that goes silent. Stop on the way out so audio
  // doesn't trail the user to another page.
  useEffect(() => {
    primeVoices();
    return stopSpeaking;
  }, []);
  useEngagementClock({
    kind: "flashcard",
    backgroundKind: null,
    lang,
    source: `flashcard:${sessionIdRef.current}`,
    playing: () => false,
  });
  const [phase, setPhase] = useState<Phase>({ name: "setup" });
  const [mode, setMode] = useState<ReviewDirection>("comprehension");
  const [size, setSize] = useState(DEFAULT_SESSION_SIZE);
  // Last-choice default: the roaming setting arrives async; only adopt it if
  // the user hasn't already touched the slider this visit.
  const sizeTouched = useRef(false);

  useEffect(() => {
    let cancelled = false;
    api
      .getSettings()
      .then((res) => {
        if (cancelled || sizeTouched.current) return;
        const value = res.settings?.["review"]?.value as
          | { sessionSize?: unknown }
          | undefined;
        if (value && value.sessionSize !== undefined) {
          setSize(clampSessionSize(value.sessionSize));
        }
      })
      .catch(() => {
        // Roaming default unavailable — keep 20.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const start = useCallback(() => {
    setPhase({ name: "loading" });
    // Persist the last choice (roaming, LWW) — fire and forget.
    void api.putSetting(SIZE_SETTING_KEY, size, Date.now()).catch(() => {});
    api
      .getReviewSession(lang, size, mode)
      .then((res) => {
        if (res.cards.length === 0) {
          setPhase({ name: "empty" });
        } else {
          setPhase({ name: "review", session: startSession(res.cards) });
        }
      })
      .catch((e: unknown) => {
        setPhase({ name: "error", message: e instanceof Error ? e.message : String(e) });
      });
  }, [lang, size, mode]);

  // ── Example lines, resolved ONCE for the whole session ────────────────
  //
  // Originally each card resolved its own line on mount. That put
  // `useShowLibrary` inside the card component, so every card kicked off a
  // fresh library load — daemon + Drive + a 20s refresh loop — and the line
  // arrived about a second after the word. Resolving the session up front
  // makes it present the moment a card appears, which for a flashcard is the
  // difference between context and interruption.
  //
  // Keyed by the source string: two cards from the same line share an entry,
  // and the key is exactly what a card carries.
  const { episodes } = useShowLibrary();
  const [lines, setLines] = useState<ReadonlyMap<string, ResolvedLine>>(new Map());
  const sidecars = useMemo(() => new SidecarCache(episodes), [episodes]);
  // One index probe per episode per session; see clipPlayback.ts.
  const clipCache = useMemo(() => new EpisodeAudioCache(), []);
  const clipSupported = useMemo(() => isSupported(), []);
  const cards = phase.name === "review" ? phase.session.cards : null;
  useEffect(() => {
    if (!cards) return;
    let cancelled = false;
    const sources = [
      ...new Set(cards.map((c) => c.context?.source).filter((s): s is string => !!s)),
    ];
    void Promise.all(
      sources.map(async (source) => [source, await resolveEncounterLine(source, sidecars)] as const),
    ).then((pairs) => {
      if (cancelled) return;
      const resolved = pairs.filter((p): p is [string, ResolvedLine] => p[1] !== null);
      setLines(new Map(resolved));

      // Warm the per-episode index while the user is reading the first card.
      // Two of the three round trips a clip needs (init segment + fragment
      // index) are per-EPISODE, so paying them on the first `o` press is what
      // made the first play feel slow. They are ~68 KB per episode and a
      // session spans only a handful.
      if (clipSupported) {
        const seen = new Set<string>();
        for (const [, line] of resolved) {
          if (seen.has(line.episode.id)) continue;
          seen.add(line.episode.id);
          void clipCache.get(line.episode.id, episodeRangeFetcher(line.episode));
        }
      }
    });
    return () => {
      cancelled = true;
    };
  }, [cards, sidecars, clipCache, clipSupported]);

  /** The example line for a card, once resolved. */
  const lineFor = useCallback(
    (card: ReviewCard | null): ResolvedLine | null =>
      (card?.context?.source && lines.get(card.context.source)) || null,
    [lines],
  );

  // ── Playing a word or a line IS an encounter ──────────────────────────
  //
  // Hearing counts. The review encounter written on rating records that the
  // word was SHOWN; these record that it was HEARD, which for a listening-first
  // product is a different event. One per play, never deduplicated: massed
  // repetition is discounted by the scheduler (retrievability is ~1 straight
  // after the first play, so the stability gain nearly vanishes), and folding
  // it away here would destroy information the append-only log can never get
  // back.
  //
  // `source` distinguishes synthesised speech from real episode audio. The
  // events are immutable, so recording which one it was is the only way to
  // keep the option of weighting them differently later.
  const recordPlay = useCallback(
    (
      text: string,
      context: EncounterContext,
      focusSurface?: string,
      delivery: "tts" | "clip" = "tts",
    ) => {
      void queue
        .enqueue("heardText", {
          lang,
          text,
          source: `review:${delivery}`,
          occurredAtMs: Date.now(),
          encounterContext: context,
          ...(focusSurface ? { focusSurface, focusContext: "review_audio" as const } : {}),
        })
        .then(drainSoon);
    },
    [lang],
  );

  const playWord = useCallback(
    (text: string) => {
      speak(text, lang);
      recordPlay(text, "review_audio");
    },
    [lang, recordPlay],
  );

  /** Playing a LINE exposes every word in it — but only the card's own word
   *  was being attended to, so the rest are recorded as incidental.
   *
   *  Prefers the REAL audio: the actual voice, at natural speed, in the
   *  delivery the memory was formed from — which is the whole premise of the
   *  re-listen pillar, and something synthesised speech only approximates.
   *  Since 0.29.0 that costs ~67 KB rather than the whole episode.
   *
   *  Falls back to TTS rather than silence. An ambient encounter has no
   *  episode, a deleted one has no audio, an un-migrated Drive file has no
   *  index, and a runtime without MSE cannot play fragments at all — in every
   *  one of those the learner should still hear the sentence. */
  const playLine = useCallback(
    (line: ResolvedLine, focusSurface?: string) => {
      // Record the encounter FIRST and unconditionally: which codepath made
      // the sound is a delivery detail, and the exposure happened either way.
      recordPlay(line.text, "line_incidental", focusSurface, clipSupported ? "clip" : "tts");
      if (!clipSupported) {
        speak(line.text, lang);
        return;
      }
      void (async () => {
        try {
          const fetchRange = episodeRangeFetcher(line.episode);
          const meta = await clipCache.get(line.episode.id, fetchRange);
          if (!meta) throw new Error("not fragmented");
          stopSpeaking();
          await playLineClip(meta, fetchRange, line.startMs, line.endMs);
        } catch (e) {
          // Every clip failure is audible as speech AND visible in the console.
          // Swallowing it left a dead key with nothing to diagnose from, which
          // cost several rounds of guessing at symptoms.
          console.warn("savi: clip playback failed, speaking instead", {
            episode: line.episode.id,
            source: line.episode.source,
            startMs: line.startMs,
            endMs: line.endMs,
            error: e,
          });
          speak(line.text, lang);
        }
      })();
    },
    [lang, recordPlay, clipCache, clipSupported],
  );

  // The rating you just gave, held back until you move on.
  //
  // Ratings are append-only and immutable once written (hard constraint #3),
  // so the only honest undo is one where the wrong rating was never appended.
  // Holding exactly one back costs nothing — the flush happens on the very
  // next rating, on finishing, and on teardown — and buys a real correction
  // without a retraction event or a replay that skips records.
  const pendingRef = useRef<ReviewRatePayload | null>(null);

  const flushPending = useCallback(() => {
    const payload = pendingRef.current;
    if (!payload) return;
    pendingRef.current = null;
    void queue.enqueue("review", payload).then(drainSoon);
  }, []);

  // A closed tab must not eat the last rating of the session.
  useEffect(() => {
    const onHide = () => flushPending();
    window.addEventListener("pagehide", onHide);
    return () => {
      window.removeEventListener("pagehide", onHide);
      flushPending();
    };
  }, [flushPending]);

  const applyRate = useCallback(
    (session: SessionState, rating: number) => {
      const { state, rated } = rate(session, rating);
      if (rated) {
        // Write the PREVIOUS one now that it can no longer be undone, and
        // take its place in the holding slot.
        flushPending();
        pendingRef.current = buildRatePayload(rated, lang, Date.now(), newId(), newId());
        // Finishing the session makes the last rating final too.
        if (isDone(state)) flushPending();
      }
      setPhase({ name: "review", session: state });
    },
    [lang, flushPending],
  );

  const applyUndo = useCallback((session: SessionState) => {
    const { state, undone } = undo(session);
    if (!undone) return;
    // Only the held-back rating is undoable. Anything older has already been
    // written, and rewriting history is exactly what the event log forbids.
    pendingRef.current = null;
    setPhase({ name: "review", session: state });
  }, []);

  // Hotkeys: Space/Enter flip, 1-4 rate (Space = Good when flipped).
  useEffect(() => {
    if (phase.name !== "review") return;
    const session = phase.session;
    const onKey = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return;
      const action = keyAction(session, e.key);
      if (!action) return;
      e.preventDefault();
      if (action.type === "flip") {
        setPhase({ name: "review", session: flip(session) });
      } else if (action.type === "undo") {
        applyUndo(session);
      } else if (action.type === "replay") {
        // Only speak what is actually on screen: in production mode the
        // target word is hidden until the flip, and saying it aloud would
        // hand over the answer the card is asking for.
        const card = currentCard(session);
        if (card && (card.direction === "comprehension" || session.flipped)) {
          playWord(card.lemma);
        }
      } else if (action.type === "replay-line") {
        // Same visibility rule as the word: in production the line contains
        // the answer, so it stays silent until the flip.
        const card = currentCard(session);
        const line = lineFor(card);
        if (line && card && (card.direction === "comprehension" || session.flipped)) {
          playLine(line, card.context?.surface);
        }
      } else {
        applyRate(session, action.rating);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phase, applyRate, applyUndo, lineFor, playWord, playLine]);

  return (
    <div className={embedded ? "flex flex-col" : "screen"}>
      {embedded ? (
        <div className="p-4 pb-0 md:p-6 md:pb-0">
          <PageHeader title="Flashcards" subtitle="Spaced retrieval practice" onBack={onBack} />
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

      {phase.name === "setup" && (
        <main className="review-setup">
          <div className="review-modes" role="radiogroup" aria-label="Review mode">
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
              ? "See the word, recall the meaning."
              : "See the meaning, recall the word."}
          </p>

          <label className="review-size">
            <span>
              Cards this session: <strong>{size}</strong>
            </span>
            <input
              type="range"
              min={MIN_SESSION_SIZE}
              max={MAX_SESSION_SIZE}
              value={size}
              onChange={(e) => {
                sizeTouched.current = true;
                setSize(clampSessionSize(Number(e.target.value)));
              }}
              aria-label="Session size"
            />
          </label>

          <button className="primary-btn" onClick={start}>
            Start
          </button>
        </main>
      )}

      {phase.name === "loading" && <div className="center-state">Building your session…</div>}

      {phase.name === "empty" && (
        <div className="center-state">
          <div>
            <p>No words to review for “{lang}” yet.</p>
            <p className="state-detail">
              Watch or listen with savi first — encountered words show up here.
            </p>
            <button className="primary-btn" onClick={() => setPhase({ name: "setup" })}>
              Back
            </button>
          </div>
        </div>
      )}

      {phase.name === "error" && (
        <div className="center-state">
          <div>
            <p>Couldn't build the session.</p>
            <p className="state-detail">{phase.message}</p>
            <button className="primary-btn" onClick={() => setPhase({ name: "setup" })}>
              Back
            </button>
          </div>
        </div>
      )}

      {phase.name === "review" && !isDone(phase.session) && (
        <CardStage
          session={phase.session}
          line={lineFor(currentCard(phase.session))}
          onPlayWord={playWord}
          onPlayLine={playLine}
          onFlip={() => setPhase({ name: "review", session: flip(phase.session) })}
          onRate={(rating) => applyRate(phase.session, rating)}
          onUndo={() => applyUndo(phase.session)}
        />
      )}

      {phase.name === "review" && isDone(phase.session) && (
        <Summary
          session={phase.session}
          onAgain={() => setPhase({ name: "setup" })}
          onBack={onBack}
        />
      )}
    </div>
  );
}

function CardStage({
  session,
  line,
  onPlayWord,
  onPlayLine,
  onFlip,
  onRate,
  onUndo,
}: {
  session: SessionState;
  /** The current card's example line, pre-resolved by the session. */
  line: ResolvedLine | null;
  /** Speak + record. Playing is an encounter, so it must not be done locally. */
  onPlayWord(text: string): void;
  onPlayLine(line: ResolvedLine, focusSurface?: string): void;
  onFlip(): void;
  onRate(rating: number): void;
  onUndo(): void;
}) {
  const card = currentCard(session);
  // The TARGET-language side: visible immediately in comprehension, only after
  // the flip in production (speaking it early would give the answer away).
  const targetVisible = card !== null && (card.direction === "comprehension" || session.flipped);
  // Keyed by card + side so per-sense rating re-renders don't re-speak, but a
  // genuine flip or advance does.
  const spokenKey = card === null ? "" : `${session.pos}:${targetVisible ? "target" : "front"}`;
  const spokenRef = useRef<string>("");
  useEffect(() => {
    if (card === null || !targetVisible || spokenRef.current === spokenKey) return;
    spokenRef.current = spokenKey;
    onPlayWord(card.lemma);
  }, [card, targetVisible, spokenKey, onPlayWord]);

  if (!card) return null;
  const comprehension = card.direction === "comprehension";
  const replay = <ReplayButton onPlay={() => onPlayWord(card.lemma)} label={`Play ${card.lemma} again`} />;
  // Production hides it until the flip: the line CONTAINS the word, so showing
  // it on a "what's the Spanish for X?" front hands over the answer.
  const context =
    line && (comprehension || session.flipped) ? (
      <EncounterLine
        line={line.text}
        surface={card.context?.surface ?? ""}
        onPlay={() => onPlayLine(line, card.context?.surface)}
      />
    ) : null;

  // Front: comprehension shows the word; production shows the meaning(s).
  // Back adds the other side as the sense-card row, rated one by one.
  return (
    <main className="review-stage">
      <div className="review-progress">
        {/* Presentations, not unique words: a lapsed sense comes back, so the
            denominator grows mid-session. Showing the original card count
            would tick past its own total. */}
        {session.pos + 1} / {session.queue.length}
        {/* A hotkey alone would be undiscoverable, and mis-rating is common
            enough that the founder asked for this by name. Hidden rather than
            disabled at zero ratings: there is nothing to go back TO on the
            first card, and a permanently-greyed control is just noise. */}
        {session.ratings.length > 0 && (
          <button
            type="button"
            className="review-undo"
            onClick={onUndo}
            title="Go back and rate that one again (←)"
          >
            ← previous card
          </button>
        )}
      </div>

      <div className="review-card" onClick={session.flipped ? undefined : onFlip}>
        {comprehension ? (
          <>
            <div className="review-front-word">
              {card.lemma}
              {replay}
            </div>
            {context}
          </>
        ) : (
          <div className="review-front-glosses">
            {card.senses.map((s) => (
              <span key={s.senseKey} className="review-gloss-text">
                {s.gloss}
              </span>
            ))}
          </div>
        )}

        {session.flipped ? (
          comprehension ? (
            <div className="review-senses">
              {card.senses.map((s, i) => (
                <div
                  key={s.senseKey}
                  className={
                    i === focusedSenseIndex(session) ? "review-sense focused" : "review-sense"
                  }
                >
                  <span className="review-gloss-text">{s.gloss}</span>
                  {/* "AI" described where the text came from; what matters to
                      the reader is that it is NOT the sense they heard. This
                      gloss was written from the lemma alone, with no line of
                      context, so for a polysemous word it can be the wrong
                      meaning entirely. */}
                  {s.generated && (
                    <span
                      className="review-generic-badge"
                      title="Generic definition — this word has no gloss from your own subtitles yet, so it may not be the sense you heard."
                    >
                      generic
                    </span>
                  )}
                  {/* The scheduler's recall estimate BEFORE this review —
                      shown only after the flip, so it can't short-circuit the
                      retrieval attempt. Dotted underline because a bare number
                      with a silent tooltip reads as unexplained. */}
                  <span
                    className="ml-auto shrink-0 cursor-help text-xs tabular-nums text-muted decoration-dotted underline-offset-2 hover:underline"
                    title="Your chance of recalling this, before this review."
                  >
                    {Math.round(s.retrievability * 100)}%
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <>
              <div className="review-answer-word">
                {card.lemma}
                {replay}
              </div>
              {context}
            </>
          )
        ) : (
          <div className="review-flip-hint">tap or press Space to reveal</div>
        )}
      </div>

      {session.flipped ? (
        <div className="review-actions">
          {currentSenses(session).length > 1 && comprehension && (
            <p className="review-focus-hint">
              rate “{card.senses[focusedSenseIndex(session)]?.gloss}” (
              {session.slot + 1}/{currentSenses(session).length})
            </p>
          )}
          {!comprehension && currentSenses(session).length > 1 && (
            <p className="review-focus-hint">
              rate “{card.senses[focusedSenseIndex(session)]?.gloss}” → {card.lemma} (
              {session.slot + 1}/{currentSenses(session).length})
            </p>
          )}
          <div className="review-grades">
            {GRADES.map((g) => (
              <button
                key={g.rating}
                className={`grade-btn grade-${g.rating}`}
                onClick={() => onRate(g.rating)}
              >
                <span className="grade-key">{g.key}</span>
                {g.label}
              </button>
            ))}
          </div>
        </div>
      ) : (
        <div className="review-actions">
          <button className="primary-btn" onClick={onFlip}>
            Show answer
          </button>
        </div>
      )}
    </main>
  );
}

function Summary({
  session,
  onAgain,
  onBack,
}: {
  session: SessionState;
  onAgain(): void;
  /** Absent in the shell: Review is a top-level destination, so "back to
   *  episodes" isn't where finishing a session should send you — the sidebar
   *  is right there. */
  onBack?(): void;
}) {
  const s = summarize(session.ratings);
  return (
    <main className="review-summary">
      <h2>Session done</h2>
      <p className="review-summary-total">{s.total} ratings</p>
      <ul className="review-summary-grades">
        {GRADES.map((g) => (
          <li key={g.rating}>
            <span className={`grade-dot grade-${g.rating}`} />
            {g.label}: {s.byRating[g.rating] ?? 0}
          </li>
        ))}
      </ul>
      <div className="review-summary-actions">
        <button className="primary-btn" onClick={onAgain}>
          Review more
        </button>
        {onBack && (
          <button className="linklike" onClick={onBack}>
            Done
          </button>
        )}
      </div>
    </main>
  );
}

/** Replay the card's target-language audio.
 *
 *  `stopPropagation` matters: the whole card is a click target for flipping,
 *  and hearing a word again must not also reveal the answer. Renders nothing
 *  where Web Speech is unavailable rather than offering a dead control. */
/**
 * The sentence this word was last met in, with the form the learner actually
 * heard emphasised.
 *
 * A card is keyed by LEMMA, and `mío` may be a word the learner has never seen
 * written — they heard `mía`, inside a sentence, in an episode. Showing that
 * restores the episodic context the memory is anchored to, and (because the
 * server rotates which form it sends between sessions) teaches that the forms
 * are one word rather than teaching one surface.
 *
 * Renders nothing at all when the line cannot be resolved — an ambient
 * encounter has no line, a deleted episode has no sidecar, and on web an
 * episode has one only if the user synced it to Drive. A silent absence is
 * correct here: the card works perfectly without it, and an error or a
 * "couldn't load" placeholder on a flashcard is pure noise.
 */
/**
 * The sentence this word was last met in, with the form the learner actually
 * heard emphasised.
 *
 * A card is keyed by LEMMA, and `mío` may be a word the learner has never seen
 * written — they heard `mía`, inside a sentence, in an episode. Showing that
 * restores the episodic context the memory is anchored to, and (because the
 * server rotates which form it sends between sessions) teaches that the forms
 * are one word rather than teaching one surface.
 *
 * Purely presentational: the caller resolves the line for the whole session up
 * front, so a card never waits on a fetch. It renders only when there IS a
 * line — an ambient encounter has none, a deleted episode has no sidecar, and
 * on web an episode has one only if synced. That absence is silent by design:
 * the card is complete without it, so an error or a "couldn't load" placeholder
 * would be pure noise on a flashcard.
 */
function EncounterLine({
  line,
  surface,
  onPlay,
}: {
  line: string;
  surface: string;
  onPlay(): void;
}) {
  const split = splitAroundSurface(line, surface);
  return (
    <p className="review-context-line">
      {split ? (
        <>
          {split[0]}
          <strong className="review-context-surface">{split[1]}</strong>
          {split[2]}
        </>
      ) : (
        line
      )}{" "}
      <ReplayButton onPlay={onPlay} label="Play this line (o)" />
    </p>
  );
}

function ReplayButton({
  onPlay,
  label,
}: {
  /** Speaking is the caller's job — every play is also an ENCOUNTER, and this
   *  button must not be able to make a sound without recording one. */
  onPlay(): void;
  /** Tooltip; the line's button names its own hotkey, since `o` is otherwise
   *  undiscoverable next to the word's `p`. */
  label: string;
}) {
  if (!speechAvailable()) return null;
  return (
    <button
      type="button"
      className="review-replay"
      aria-label={label}
      title={label}
      onClick={(e) => {
        e.stopPropagation();
        onPlay();
      }}
    >
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <path d="M11 5 6 9H3v6h3l5 4z" />
        <path d="M15.5 8.5a5 5 0 0 1 0 7" />
        <path d="M18.5 5.5a9 9 0 0 1 0 13" />
      </svg>
    </button>
  );
}

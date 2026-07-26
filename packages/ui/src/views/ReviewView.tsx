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

import { useCallback, useEffect, useRef, useState } from "react";
import { useAppLang } from "../lib/appLang";
import { api, drainSoon, queue } from "../lib/instances";
import { useEngagementClock } from "../lib/useEngagementClock";
import PageHeader from "./PageHeader";
import {
  buildRatePayload,
  clampSessionSize,
  currentCard,
  DEFAULT_SESSION_SIZE,
  flip,
  GRADES,
  isDone,
  keyAction,
  MAX_SESSION_SIZE,
  MIN_SESSION_SIZE,
  rate,
  startSession,
  summarize,
  type SessionState,
} from "../lib/reviewSession";
import type { ReviewDirection, ReviewOverviewResponse } from "../lib/types";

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
  const [overview, setOverview] = useState<ReviewOverviewResponse | null>(null);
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

  useEffect(() => {
    let cancelled = false;
    setOverview(null);
    api
      .getReviewOverview(lang, mode)
      .then((o) => {
        if (!cancelled) setOverview(o);
      })
      .catch(() => {
        // The setup screen works without the backlog glance.
      });
    return () => {
      cancelled = true;
    };
  }, [lang, mode]);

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

  const applyRate = useCallback(
    (session: SessionState, rating: number) => {
      const { state, rated } = rate(session, rating);
      if (rated) {
        const payload = buildRatePayload(rated, lang, Date.now(), newId(), newId());
        void queue.enqueue("review", payload).then(drainSoon);
      }
      setPhase({ name: "review", session: state });
    },
    [lang],
  );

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
      } else {
        applyRate(session, action.rating);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phase, applyRate]);

  return (
    <div className={embedded ? "flex flex-col" : "screen"}>
      {embedded ? (
        <div className="p-4 pb-0 md:p-6 md:pb-0">
          <PageHeader title="Word review" subtitle="Spaced retrieval practice" onBack={onBack} />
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

          {overview !== null && (
            <p className="review-backlog">
              {overview.backlogSize === 0
                ? "Nothing urgently due — a session still refreshes what you know."
                : `${overview.backlogSize} words could use review right now.`}
            </p>
          )}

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
          onFlip={() => setPhase({ name: "review", session: flip(phase.session) })}
          onRate={(rating) => applyRate(phase.session, rating)}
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
  onFlip,
  onRate,
}: {
  session: SessionState;
  onFlip(): void;
  onRate(rating: number): void;
}) {
  const card = currentCard(session);
  if (!card) return null;
  const comprehension = card.direction === "comprehension";

  // Front: comprehension shows the word; production shows the meaning(s).
  // Back adds the other side as the sense-card row, rated one by one.
  return (
    <main className="review-stage">
      <div className="review-progress">
        {session.index + 1} / {session.cards.length}
      </div>

      <div className="review-card" onClick={session.flipped ? undefined : onFlip}>
        {comprehension ? (
          <div className="review-front-word">{card.lemma}</div>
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
                    i === session.senseIndex ? "review-sense focused" : "review-sense"
                  }
                >
                  <span className="review-gloss-text">{s.gloss}</span>
                  {s.generated && <span className="review-ai-badge">AI</span>}
                  {/* The scheduler's recall estimate BEFORE this review —
                      shown only after the flip, so it can't short-circuit the
                      retrieval attempt. This is where per-word proficiency
                      surfaces now that the word list is gone. */}
                  <span
                    className="ml-auto shrink-0 text-xs tabular-nums text-muted"
                    title="Estimated chance you'd recall this before reviewing"
                  >
                    {Math.round(s.retrievability * 100)}%
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <div className="review-answer-word">{card.lemma}</div>
          )
        ) : (
          <div className="review-flip-hint">tap or press Space to reveal</div>
        )}
      </div>

      {session.flipped ? (
        <div className="review-actions">
          {card.senses.length > 1 && comprehension && (
            <p className="review-focus-hint">
              rate “{card.senses[session.senseIndex]?.gloss}” (
              {session.senseIndex + 1}/{card.senses.length})
            </p>
          )}
          {!comprehension && card.senses.length > 1 && (
            <p className="review-focus-hint">
              rate “{card.senses[session.senseIndex]?.gloss}” → {card.lemma} (
              {session.senseIndex + 1}/{card.senses.length})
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
            Back to episodes
          </button>
        )}
      </div>
    </main>
  );
}

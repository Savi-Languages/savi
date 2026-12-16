import type { ReactNode } from "react";
import ReviewCardDetails, { CardDisplayOptions } from "./ReviewCardDetails";
import ReviewLineMeaning from "./ReviewLineMeaning";
import {
  frontAudioEnabled,
  readCardDisplay,
  saveCardDisplay,
} from "../lib/reviewCard";
import LoadingLabel from "./LoadingLabel";
import { hasNativePlayback } from "../lib/playbackElement";
import { playNativeEpisodeClip } from "../lib/nativeEpisodeClip";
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
import { trackAnalyticsEvent } from "../lib/analytics";
import { api, drainSoon, queue } from "../lib/instances";
import { guardAccount, optionalAccountSubject } from "../lib/accountSubject";
import { useEngagementClock } from "../lib/useEngagementClock";
import {
  onVoicesChanged,
  primeVoices,
  speak,
  speechAvailable,
  stopSpeaking,
  voiceStatus,
  type VoiceStatus,
} from "../lib/speech";
import {
  CLIP_MIME,
  ClipBytesCache,
  EpisodeAudioCache,
  loadClip,
  isSupported,
  playLineClip,
  type PlayingClip,
} from "../lib/clipPlayback";
import { episodeRangeFetcher } from "../lib/audioSource";
import MissingVoiceNotice from "./MissingVoiceNotice";
import PageHeader from "./PageHeader";
import { learnerKey, observe, evidenceReader } from "../lib/localEvidence";
import { personalPractice } from "../lib/personalPractice";
import {
  onPlacementSaved,
  placementKey,
  readPlacement,
  type Placement,
} from "../lib/placement";
import { reviewForecast } from "../lib/reviewForecast";
import {
  buildRatePayload,
  clampSessionSize,
  contextForView,
  contextsOf,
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
  viewOrdinal,
  type SessionState,
} from "../lib/reviewSession";
import type {
  EncounterContext,
  ReviewCardContext,
  ReviewDirection,
  ReviewRatePayload,
} from "../lib/types";
import {
  parseLineRef,
  resolveEncounterLine,
  SidecarCache,
  splitAroundSurface,
  type ResolvedLine,
} from "../lib/encounterLine";

/**
 * A clip failure as a stable CODE, never its message.
 *
 * The message can carry an episode id, a URL, or a vendor's wording — none of
 * which may leave the device, and none of which aggregates. These four cover
 * every way the path has actually failed, and the split is the diagnosis:
 * `transport` is a wiring bug (the daemon serves no CORS headers, so the
 * webview's own fetch is rejected), `no_index` is a property of the file,
 * `decode` is MSE dropping frames, `timeout` is a stall. Told apart, the CORS
 * bug would have been one query on day one instead of four rounds of guessing.
 */
export function clipFailureReason(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  if (/not fragmented|not placeable/i.test(text)) return "no_index";
  if (/empty buffer/i.test(text)) return "decode";
  if (/changed since it was indexed/i.test(text)) return "stale_index";
  if (/timed out/i.test(text)) return "timeout";
  // A CORS rejection surfaces as a bare TypeError ("Load failed" in WebKit,
  // "Failed to fetch" in Chromium) — no status, no detail.
  if (/load failed|failed to fetch|access control|networkerror/i.test(text))
    return "transport";
  if (/episode audio \d+/i.test(text)) return "http_error";
  return "other";
}

function audioCacheKey({ episode }: ResolvedLine): string {
  return JSON.stringify([
    episode.source,
    episode.id,
    episode.captureId,
    episode.drive?.audioFileId,
    episode.drive?.audioRevision,
  ]);
}

const MAX_CONTEXT_ATTEMPTS = 3;
const emptyLines: ReadonlyMap<string, ResolvedLine> = new Map();

/** The context and line a card is currently showing, as ONE value.
 *
 *  A pair rather than two lookups so the highlighted surface can never come
 *  from a different candidate than the sentence printed beside it. */
interface Presented {
  context: ReviewCardContext | null;
  line: ResolvedLine | null;
}

interface Props {
  episodeChoice?: ReactNode;
  belowSetup?: ReactNode;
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

// Reuse the last size on a warm visit. Keep the account check in memory
// only, including when a desktop session uses an opaque credential.
let recentSize: { owner: () => void; size: number } | undefined;
function previousSize() {
  try {
    recentSize?.owner();
    return recentSize?.size;
  } catch {
    recentSize = undefined;
    return undefined;
  }
}

function newId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  const rand = Math.random().toString(36).slice(2, 10);
  return `r-${Date.now().toString(36)}-${rand}`;
}

function isTypingTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement ||
    (target instanceof HTMLElement && target.isContentEditable)
  );
}

export default function ReviewView({
  onBack,
  embedded,
  episodeChoice,
  belowSetup,
}: Props) {
  const [display, setDisplay] = useState(readCardDisplay);
  const lang = useAppLang();
  // Review time counts toward Stats like everything else (SV-21). `playing` is
  // false and `backgroundKind` null: a card session has no media, and a hidden
  // tab is nobody reviewing — interaction recency IS the definition of
  // reviewing, which is exactly the clock's paused-but-active rule.
  const sessionIdRef = useRef<string>(newId());
  // Whether this machine can pronounce the target language at all. Re-checked
  // when the platform's voice list arrives, since it is empty on first paint.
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
      clipRequest.current?.abort();
      playingClip.current?.stop();
      playingClip.current = null;
    };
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
  const [size, setSize] = useState(previousSize);
  // Last-choice default: the roaming setting arrives async; only adopt it if
  // the user hasn't already touched the slider this visit.
  const sizeTouched = useRef(false);
  const [estimates, setEstimates] = useState(false);
  const estimatesTouched = useRef(false);
  const placement = useRef<Placement | undefined>(undefined);
  const ranks = useRef<Promise<Map<string, number> | undefined> | undefined>(
    undefined,
  );
  const forecast = useRef<ReturnType<typeof reviewForecast> | undefined>(
    undefined,
  );

  useEffect(() => {
    let cancelled = false;
    const check = guardAccount(api);
    // Keep the space reserved while roaming preferences arrive. A stalled
    // server must never prevent starting a session or move a live slider.
    const useDefault = () => {
      if (!cancelled) setSize((old) => old ?? DEFAULT_SESSION_SIZE);
    };
    const timer = window.setTimeout(useDefault, 1800);
    function adopt(result?: Placement) {
      if (!result || (placement.current?.at ?? 0) >= result.at) return;
      placement.current = result;
      ranks.current = import("../lib/studyFrequency")
        .then((index) => index.ranks)
        .catch(() => undefined);
    }
    const unsubscribe = onPlacementSaved((result) => {
      try {
        check();
      } catch {
        return;
      }
      adopt(result);
    });
    api
      .getSettings("flashcards")
      .then((res) => {
        if (cancelled) return;
        const value = res.settings?.["review"]?.value as
          { sessionSize?: unknown; showRecallEstimates?: unknown } | undefined;
        check();
        adopt(readPlacement(res.settings?.[placementKey]?.value));
        if (!sizeTouched.current && value?.sessionSize !== undefined) {
          const current = clampSessionSize(value.sessionSize);
          recentSize = { owner: check, size: current };
          setSize((old) => old ?? current);
        }
        if (
          !estimatesTouched.current &&
          typeof value?.showRecallEstimates === "boolean"
        )
          setEstimates(value.showRecallEstimates);
      })
      .catch(() => {})
      .finally(() => {
        clearTimeout(timer);
        useDefault();
      });
    return () => {
      cancelled = true;
      unsubscribe();
      clearTimeout(timer);
    };
  }, []);

  const start = useCallback(() => {
    if (size === undefined) return;
    setPhase({ name: "loading" });
    const assertSameAccount = guardAccount(api);
    if (sizeTouched.current) {
      recentSize = { owner: assertSameAccount, size };
      void api.putSetting(SIZE_SETTING_KEY, size, Date.now()).catch(() => {});
    }
    api
      .getReviewSession(lang, size, mode)
      .then(async (res) => {
        // A cold start can return cards before the frequency index loads.
        // Resolve both before freezing the predictions for this session.
        const index = lang === "ja" ? await ranks.current : undefined;
        assertSameAccount();
        if (res.cards.length === 0) {
          setPhase({ name: "empty" });
        } else {
          trackAnalyticsEvent({
            event: "flashcard_session_started",
            properties: { card_count: res.cards.length },
          });
          const cards =
            lang === "ja"
              ? personalPractice(res.cards, evidenceReader(), Date.now())
              : res.cards;
          forecast.current =
            lang === "ja"
              ? reviewForecast(cards, placement.current, index)
              : undefined;
          setPhase({ name: "review", session: startSession(cards) });
        }
      })
      .catch((e: unknown) => {
        setPhase({
          name: "error",
          message: e instanceof Error ? e.message : String(e),
        });
      });
  }, [lang, size, mode]);

  const session = phase.name === "review" ? phase.session : null;
  const cards = session?.cards;
  const sidecars = useMemo(() => new SidecarCache(lang), [lang, cards]);
  const [located, setLocated] = useState<{
    cache: SidecarCache;
    lines: ReadonlyMap<string, ResolvedLine>;
  }>();
  const lines = located?.cache === sidecars ? located.lines : emptyLines;
  const clipCache = useMemo(() => new EpisodeAudioCache(), [sidecars]);
  const clipBytes = useMemo(() => new ClipBytesCache(), [sidecars]);
  const nativeClips = hasNativePlayback();
  const clipSupported = useMemo(
    () => nativeClips || isSupported(),
    [nativeClips],
  );
  const clipRequest = useRef<AbortController | null>(null);
  /** The line text whose real audio is being fetched, so its play button can
   *  say so. Keyed by text rather than by card: the same line can back two
   *  cards, and both buttons should show it. */
  const [loadingLine, setLoadingLine] = useState<string | null>(null);
  /** So the "no MediaSource" warning is said once, not once per keypress. */
  const warnedNoMse = useRef(false);
  /** The clip currently sounding, so it can be stopped on the way out.
   *
   *  Without this nothing owned it: `playLine` started a clip and dropped the
   *  handle, so leaving the session left an element the OS still considered
   *  the current media target. */
  const playingClip = useRef<PlayingClip | null>(null);
  const [failedLine, setFailedLine] = useState<string | null>(null);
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
  const shownClipKey = shownLine
    ? ClipBytesCache.key(
        audioCacheKey(shownLine),
        shownLine.startMs,
        shownLine.endMs,
      )
    : null;
  useEffect(() => {
    if (nativeClips || !clipSupported || !shownLine || !shownClipKey) return;
    void (async () => {
      const fetchRange = episodeRangeFetcher(shownLine.episode);
      const probe = await clipCache.get(audioCacheKey(shownLine), fetchRange);
      if (!probe.meta) return; // no index: playback will fall back to speech
      // Failures are swallowed: this is speculative, and the keypress path
      // reports its own errors. Warming must never surface as one. (The cache
      // rejects with the real cause so a keypress sharing this request can
      // name it; only this caller discards it.)
      clipBytes
        .get(shownClipKey, () =>
          loadClip(
            clipCache,
            audioCacheKey(shownLine),
            fetchRange,
            shownLine.startMs,
            shownLine.endMs,
          ),
        )
        .catch(() => {});
    })();
    // `shownClipKey` identifies the clip; `shownLine` is a fresh object each
    // render and would re-fire this on every keystroke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownClipKey, clipSupported, clipCache, clipBytes, nativeClips]);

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
  const checkOwner = useMemo(() => guardAccount(api), [sidecars]);
  const recordPlay = useCallback(
    (
      text: string,
      context: EncounterContext,
      focusSurface?: string,
      delivery: "tts" | "clip" = "tts",
    ) => {
      try {
        checkOwner();
      } catch {
        return;
      }
      void queue
        .enqueue("heardText", {
          lang,
          text,
          source: `review:${delivery}`,
          occurredAtMs: Date.now(),
          encounterContext: context,
          ...(focusSurface
            ? { focusSurface, focusContext: "review_audio" as const }
            : {}),
        })
        .then(drainSoon);
    },
    [checkOwner, lang],
  );

  const cancelAudio = useCallback(() => {
    clipRequest.current?.abort();
    clipRequest.current = null;
    playingClip.current?.stop();
    playingClip.current = null;
    stopSpeaking();
    setLoadingLine(null);
    setFailedLine(null);
  }, []);

  const playWord = useCallback(
    (text: string) => {
      cancelAudio();
      speak(text, lang, {
        onStart: () => recordPlay(text, "review_audio"),
      });
    },
    [cancelAudio, lang, recordPlay],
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
      cancelAudio();
      const request = new AbortController();
      clipRequest.current = request;
      const credit = (delivery: "tts" | "clip") => {
        if (request.signal.aborted) return;
        recordPlay(line.text, "line_incidental", focusSurface, delivery);
      };
      const speakLine = () => {
        let started = false;
        speak(line.text, lang, {
          onStart: () => {
            started = true;
            credit("tts");
          },
          onDone: () => {
            if (!started && !request.signal.aborted) setFailedLine(line.text);
          },
        });
      };
      const accept = (clip: PlayingClip) => {
        if (request.signal.aborted) {
          clip.stop();
          return;
        }
        playingClip.current = clip;
        credit("clip");
      };
      if (!clipSupported) {
        // Say so ONCE per session. This was the only silent route to instant
        // synthetic speech, and silence made it indistinguishable from a clip
        // that failed — which is a different bug with a different fix.
        if (!warnedNoMse.current) {
          warnedNoMse.current = true;
          console.warn(
            "savi: no MediaSource for AAC — every line will be spoken",
            {
              mime: CLIP_MIME,
            },
          );
        }
        speakLine();
        return;
      }
      void (async () => {
        const began = Date.now();
        let indexed = began;
        setLoadingLine(line.text);
        try {
          if (nativeClips) {
            const clip = await playNativeEpisodeClip(
              line.episode,
              line.startMs,
              line.endMs,
              () => !request.signal.aborted,
            );
            accept(clip);
            return;
          }
          const fetchRange = episodeRangeFetcher(line.episode);
          const key = audioCacheKey(line);
          const probe = await clipCache.get(key, fetchRange);
          indexed = Date.now();
          if (request.signal.aborted) return;
          // Say which of the two happened. "not fragmented" is a claim about
          // the FILE and must not be made about a request that never arrived.
          if (probe.error) throw probe.error;
          const meta = probe.meta;
          if (!meta) throw new Error("not fragmented");
          const clip = await playLineClip(
            meta,
            fetchRange,
            line.startMs,
            line.endMs,
            // Share the prefetch rather than racing it: if the warm-up for
            // this exact clip is still in flight, await THAT request instead
            // of opening a second one on the same slow link.
            // Through the index cache, so audio the migration replaced since
            // the index was read is re-probed rather than mis-sliced.
            clipBytes.get(
              ClipBytesCache.key(key, line.startMs, line.endMs),
              () =>
                loadClip(clipCache, key, fetchRange, line.startMs, line.endMs),
            ),
            request.signal,
          );
          accept(clip);
          if (request.signal.aborted) return;
          // Timing, because "it takes about five seconds" is not something the
          // code can answer from the outside: the index probe and the clip
          // fetch are separate round trips, and MediaSource setup is a third
          // cost that no network tab attributes to anything. Splitting them is
          // the difference between fixing it and guessing at it.
          const done = Date.now();
          if (done - began > 750) {
            // warn, not info: WebKit's Web Inspector hides Info by default, so
            // the one line that says WHERE the seconds went was invisible in
            // the console of the only runtime that shows the problem.
            trackAnalyticsEvent({
              event: "clip_playback_slow",
              properties: {
                source: line.episode.source,
                index_ms: indexed - began,
                play_ms: done - indexed,
                warmed: indexed - began < 50,
              },
            });
            console.warn("savi: slow clip", {
              episode: line.episode.id,
              indexMs: indexed - began,
              playMs: done - indexed,
              totalMs: done - began,
              warmed: indexed - began < 50,
            });
          }
        } catch (e) {
          if (request.signal.aborted) return;
          trackAnalyticsEvent({
            event: "clip_playback_failed",
            properties: {
              reason: clipFailureReason(e),
              // WHICH library the episode came from, not which episode: the
              // daemon/Drive split is exactly what the transport bug turned on.
              source: line.episode.source,
              index_ms: indexed - began,
            },
          });
          console.warn("savi: clip playback failed, speaking instead", {
            episode: line.episode.id,
            source: line.episode.source,
            startMs: line.startMs,
            endMs: line.endMs,
            indexMs: indexed - began,
            totalMs: Date.now() - began,
            error: e,
          });
          speakLine();
        } finally {
          if (!request.signal.aborted) setLoadingLine(null);
        }
      })();
    },
    [
      cancelAudio,
      lang,
      recordPlay,
      clipCache,
      clipBytes,
      clipSupported,
      nativeClips,
    ],
  );

  // The rating you just gave, held back until you move on.
  //
  // Ratings are append-only and immutable once written (hard constraint #3),
  // so the only honest undo is one where the wrong rating was never appended.
  // Holding exactly one back costs nothing — the flush happens on the very
  // next rating, on finishing, and on teardown — and buys a real correction
  // without a retraction event or a replay that skips records.
  const pendingRef = useRef<{
    payload: ReviewRatePayload;
    owner: string;
    score?: () => void;
  } | null>(null);

  const flushPending = useCallback(() => {
    const pending = pendingRef.current;
    if (!pending) return;
    pendingRef.current = null;
    const review = pending.payload.review;
    if (
      review.lang === "ja" &&
      pending.owner === optionalAccountSubject(api.token)
    ) {
      pending.score?.();
      observe(
        learnerKey(),
        [review.lemma],
        review.direction === "production" ? "production" : "reading",
        (["again", "hard", "good", "easy"] as const)[review.rating - 1],
        review.occurredAtMs,
        review.id,
      );
    }
    void queue
      .enqueue("review", pending.payload, { owner: pending.owner })
      .then(drainSoon);
  }, []);

  // A closed tab must not eat the last rating of the session.
  useEffect(() => {
    const onHide = () => {
      flushPending();
      // A page restored from the back/forward cache still has its React state.
      setPhase((previous) =>
        previous.name === "review" && previous.session.past.length
          ? { name: "review", session: { ...previous.session, past: [] } }
          : previous,
      );
    };
    window.addEventListener("pagehide", onHide);
    return () => {
      window.removeEventListener("pagehide", onHide);
      flushPending();
    };
  }, [flushPending]);

  const applyRate = useCallback(
    (session: SessionState, rating: number) => {
      try {
        checkOwner();
      } catch {
        setPhase({
          name: "error",
          message: "Reopen Flashcards for this account.",
        });
        return;
      }
      // Only this new rating can still be undone after the previous write.
      const { state, rated } = rate({ ...session, past: [] }, rating);
      if (!rated) return;
      flushPending();
      const owner = optionalAccountSubject(api.token);
      if (!owner) {
        setPhase({ name: "error", message: "Sign in to save your rating." });
        return;
      }
      const payload = buildRatePayload(
        rated,
        lang,
        Date.now(),
        newId(),
        newId(),
      );
      const card = currentCard(session);
      const record = forecast.current;
      const score =
        card && record && session.slot === 0 && viewOrdinal(session) === 0
          ? () => record.commit(card, rating)
          : undefined;
      pendingRef.current = { owner, payload, score };
      const done = isDone(state);
      if (done) flushPending();
      if (state.pos !== session.pos) cancelAudio();
      setPhase({
        name: "review",
        session: done ? { ...state, past: [] } : state,
      });
    },
    [cancelAudio, checkOwner, lang, flushPending],
  );

  const applyUndo = useCallback(
    (session: SessionState) => {
      if (!pendingRef.current) return;
      const { state, undone } = undo(session);
      if (!undone) return;
      // Only the held-back rating is undoable. Anything older has already been
      // written, and rewriting history is exactly what the event log forbids.
      pendingRef.current = null;
      if (state.pos !== session.pos) cancelAudio();
      setPhase({ name: "review", session: state });
    },
    [cancelAudio],
  );

  // Hotkeys: Space/Enter flip, 1-4 rate (Space = Good when flipped).
  useEffect(() => {
    if (phase.name !== "review") return;
    const session = phase.session;
    const onKey = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.repeat ||
        e.altKey ||
        e.ctrlKey ||
        e.metaKey ||
        isTypingTarget(e.target)
      )
        return;
      if (
        (e.key === " " || e.key === "Enter") &&
        e.target instanceof Element &&
        e.target.closest("button, a[href], [role=button]")
      )
        return;
      const action = keyAction(session, e.key);
      if (!action) return;
      e.preventDefault();
      if (action.type === "flip") {
        setPhase({ name: "review", session: flip(session) });
      } else if (action.type === "undo") {
        applyUndo(session);
      } else if (action.type === "replay" || action.type === "replay-line") {
        const card = currentCard(session);
        const { context, line } = presentedFor(session);
        if (
          card &&
          (card.direction === "comprehension" || session.flipped) &&
          (session.flipped || frontAudioEnabled())
        ) {
          if (line) playLine(line, context?.surface);
          else if (!resolving && action.type === "replay") playWord(card.lemma);
        }
      } else {
        applyRate(session, action.rating);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    phase,
    applyRate,
    applyUndo,
    presentedFor,
    playWord,
    playLine,
    resolving,
  ]);

  const exitSession = () => {
    cancelAudio();
    flushPending();
    setPhase({ name: "setup" });
  };
  const Container = embedded ? "div" : "main";
  return (
    <Container className={embedded ? "flashcard-view" : "screen"}>
      {embedded ? (
        <div className="p-4 pb-0 md:p-6 md:pb-0">
          <PageHeader
            title="Review"
            onBack={phase.name === "review" ? exitSession : onBack}
          />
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
        <section className="review-setup">
          <h2 className="text-lg font-semibold">Mixed practice</h2>
          {/* Before the session, not during it: the learner should know the
              cards will be silent while they can still act on it, rather than
              wondering mid-review why nothing is being read aloud. */}
          {voices === "missing" && speechAvailable() && (
            <MissingVoiceNotice lang={lang} />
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
              ? "See the word, recall the meaning."
              : "See the meaning, recall the word."}
          </p>

          <label className="review-size">
            <span>
              Cards this session: <strong>{size ?? "…"}</strong>
            </span>
            <input
              type="range"
              min={MIN_SESSION_SIZE}
              max={MAX_SESSION_SIZE}
              value={size ?? DEFAULT_SESSION_SIZE}
              disabled={size === undefined}
              style={{ visibility: size === undefined ? "hidden" : undefined }}
              onChange={(e) => {
                sizeTouched.current = true;
                setSize(clampSessionSize(Number(e.target.value)));
              }}
              aria-label="Session size"
            />
          </label>

          <button
            className="primary-btn"
            onClick={start}
            disabled={size === undefined}
          >
            Start
          </button>
          {episodeChoice}
          <CardDisplayOptions
            value={display}
            onChange={(value) => {
              setDisplay(value);
              saveCardDisplay(value);
            }}
          >
            <label className="review-estimates-setting">
              <input
                type="checkbox"
                checked={estimates}
                onChange={(event) => {
                  const enabled = event.currentTarget.checked;
                  estimatesTouched.current = true;
                  setEstimates(enabled);
                  void api
                    .putSetting(
                      "review.showRecallEstimates",
                      enabled,
                      Date.now(),
                    )
                    .catch(() => {});
                }}
              />
              Show estimated recall on answers
            </label>
          </CardDisplayOptions>
          {belowSetup}
        </section>
      )}

      {phase.name === "loading" && (
        <div className="center-state">
          <p role="status">
            <LoadingLabel>Building your session…</LoadingLabel>
          </p>
        </div>
      )}

      {phase.name === "empty" && (
        <div className="center-state">
          <div>
            <p>No words to review for “{lang}” yet.</p>
            <p className="state-detail">
              Watch or listen with savi first — encountered words show up here.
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

      {phase.name === "error" && (
        <div className="center-state">
          <div>
            <p>Couldn't build the session.</p>
            <p className="state-detail">{phase.message}</p>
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
          voices={voices}
          onFlip={() =>
            setPhase({ name: "review", session: flip(phase.session) })
          }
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
    </Container>
  );
}

function CardStage({
  resolving,
  session,
  lang,
  presented,
  onPlayWord,
  onPlayLine,
  loadingLine,
  failedLine,
  estimates,
  forecasts,
  recordedAudio,
  voices,
  onFlip,
  onRate,
  onUndo,
}: {
  resolving: boolean;
  session: SessionState;
  lang: string;
  /** The rotation entry this view of the card shows, and its pre-resolved
   *  line — as one value, so the highlighted surface always belongs to the
   *  sentence printed beside it. */
  presented: Presented;
  /**
   * Speak + record. Playing is an encounter, so it must not be done locally.
   */
  onPlayWord(text: string): void;
  onPlayLine(line: ResolvedLine, focusSurface?: string): void;
  /** Which line's real audio is currently being fetched, if any. */
  loadingLine: string | null;
  failedLine: string | null;
  estimates: boolean;
  forecasts?: ReturnType<typeof reviewForecast>;
  recordedAudio: boolean;
  voices: VoiceStatus;
  onFlip(): void;
  onRate(rating: number): void;
  onUndo(): void;
}) {
  const card = currentCard(session);
  // The TARGET-language side: visible immediately in comprehension, only after
  // the flip in production (speaking it early would give the answer away).
  const targetVisible =
    card !== null && (card.direction === "comprehension" || session.flipped);
  const stage = useRef<HTMLElement>(null);
  useEffect(() => {
    const main = stage.current?.closest("main");
    if (main) main.scrollTop = 0;
  }, [session.pos]);
  if (!card) return null;
  const comprehension = card.direction === "comprehension";
  const canSpeak = voices !== "missing" && speechAvailable();
  const canPlay = session.flipped || frontAudioEnabled();
  const replay = canPlay && canSpeak && !resolving && !presented.line && (
    <ReplayButton
      onPlay={() => onPlayWord(card.lemma)}
      label={`Play ${card.lemma} again`}
    />
  );
  // Production hides it until the flip: the line CONTAINS the word, so showing
  // it on a "what's the Spanish for X?" front hands over the answer.
  const { context: shown, line } = presented;
  const context =
    line && (comprehension || session.flipped) ? (
      <EncounterLine
        lang={lang}
        line={line.text}
        surface={shown?.surface ?? ""}
        playable={canPlay && (recordedAudio || canSpeak)}
        onPlay={() => onPlayLine(line, shown?.surface)}
        loading={loadingLine === line.text}
        failed={failedLine === line.text}
      />
    ) : null;

  // Front: comprehension shows the word; production shows the meaning(s).
  // Back adds the other side as the sense-card row, rated one by one.
  return (
    <section className="review-stage" ref={stage}>
      <div className="review-progress">
        <span>
          Card {session.pos + 1} of {session.queue.length}
        </span>
        <progress
          aria-label="Session progress"
          value={session.pos}
          max={session.queue.length}
        />
        {session.past.length > 0 && (
          <button
            type="button"
            className="review-undo"
            onClick={onUndo}
            aria-label="Undo last rating"
            title="Undo last rating (Left arrow)"
          >
            Undo
          </button>
        )}
      </div>

      <div
        className="review-card"
        onClick={session.flipped ? undefined : onFlip}
      >
        {targetVisible && (
          <>
            <div className="review-front-word">
              <h2 lang={lang}>{card.lemma}</h2>
              {replay}
            </div>
            {context}
          </>
        )}
        {(session.flipped || !comprehension) && (
          <ul aria-label="Meanings" className="review-senses">
            {card.senses.map((sense, index) => {
              const active =
                session.flipped && index === focusedSenseIndex(session);
              return (
                <li
                  key={sense.senseKey}
                  className="review-sense"
                  aria-current={active ? "step" : undefined}
                >
                  <span>{sense.gloss}</span>
                  {session.flipped && sense.generated && (
                    <small className="review-generic-badge">
                      General definition
                    </small>
                  )}
                  {session.flipped && estimates && (
                    <small className="review-estimate">
                      Estimated recall{" "}
                      {Math.round(
                        ((index === 0
                          ? forecasts?.prediction(card)
                          : undefined) ?? sense.retrievability) * 100,
                      )}
                      %
                    </small>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {session.flipped && line && (
          <ReviewLineMeaning
            key={line.text}
            line={line.text}
            lang={lang}
            context={line.context}
          />
        )}
        {session.flipped && lang === "ja" && (
          <div className="w-full min-w-0 text-left">
            <ReviewCardDetails
              display={{ ...readCardDisplay(), screenshot: false }}
              item={{
                id: "mixed:" + card.lemma,
                lang,
                focus: card.lemma,
                meaning: card.senses[0]?.gloss ?? "",
                episodeId: line?.episode.id ?? "",
                episodeTitle: line?.episode.title ?? "",
                show: line?.episode.show ?? "",
                lineText: line?.text ?? "",
                lineStartMs: line?.startMs ?? 0,
                lineEndMs: line?.endMs ?? 0,
                context: line?.context,
                kind: "refresh",
                reason: "",
                createdAtMs: 0,
                dueAtMs: 0,
                dismissed: false,
              }}
            />
          </div>
        )}
      </div>

      {session.flipped ? (
        <div className="review-actions">
          {currentSenses(session).length > 1 && (
            <p className="review-focus-hint" role="status">
              Rate meaning {session.slot + 1} of {currentSenses(session).length}
              <span className="sr-only">
                {" "}
                — {card.senses[focusedSenseIndex(session)].gloss}
              </span>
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
          <button
            className="primary-btn"
            onClick={onFlip}
            title="Show answer (Space)"
          >
            Show answer
          </button>
        </div>
      )}
    </section>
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
  useEffect(() => {
    trackAnalyticsEvent({
      event: "flashcard_session_completed",
      properties: { rating_count: s.total },
    });
  }, [s.total]);
  return (
    <section className="review-summary">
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
    </section>
  );
}

function EncounterLine({
  lang,
  playable,
  line,
  surface,
  onPlay,
  loading,
  failed,
}: {
  playable: boolean;
  lang: string;
  line: string;
  surface: string;
  onPlay(): void;
  loading?: boolean;
  failed: boolean;
}) {
  const split = splitAroundSurface(line, surface);
  return (
    <p className="review-context-line">
      <span lang={lang}>
        {split ? (
          <>
            {split[0]}
            <strong className="review-context-surface">{split[1]}</strong>
            {split[2]}
          </>
        ) : (
          line
        )}
      </span>
      {playable && (
        <ReplayButton
          onPlay={onPlay}
          label={failed ? "Retry line audio" : "Play this line (o)"}
          loading={loading}
        />
      )}
      {failed && (
        <span className="review-audio-status" role="status">
          Audio unavailable. Tap play to retry.
        </span>
      )}
    </p>
  );
}

function ReplayButton({
  onPlay,
  label,
  loading,
}: {
  /** Speaking is the caller's job — every play is also an ENCOUNTER, and this
   *  button must not be able to make a sound without recording one. */
  onPlay(): void;
  /** Tooltip; the line's button names its own hotkey, since `o` is otherwise
   *  undiscoverable next to the word's `p`. */
  label: string;
  /** Fetching the real clip. Real audio costs three range requests on a cold
   *  episode, which is long enough that a button doing nothing visible reads as
   *  broken — and the learner presses it again, which records a second
   *  encounter for a sentence they have not heard yet. */
  loading?: boolean;
}) {
  return (
    <button
      type="button"
      className={loading ? "review-replay is-loading" : "review-replay"}
      aria-label={loading ? `${label} — loading` : label}
      aria-busy={loading || undefined}
      aria-disabled={loading || undefined}
      title={label}
      onClick={(e) => {
        e.stopPropagation();
        if (!loading) onPlay();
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

import {
  playbackResumeCheckpoint,
  setNextPlayback,
  setPlaybackMediaInfo,
} from "../lib/playbackElement";
import { hasNativePlayback, PlaybackElement } from "../lib/playbackElement";
import type { TargetWord } from "../lib/targets";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { resolveAudioUrl, resolveSidecar } from "../lib/audioSource";
import { prepareSuccessor } from "../lib/prepareSuccessor";
import { trackAnalyticsEvent } from "../lib/analytics";
import type { LibraryEpisode } from "../lib/driveLibrary";
import { formatDuration } from "../lib/format";
import { describeError } from "../lib/api";
import { api, drainSoon, positions, queue } from "../lib/instances";
import { useAppLang } from "../lib/appLang";
import { useEngagementClock } from "../lib/useEngagementClock";
import { PlaybackTracker } from "../lib/playbackTracker";
import { SpeechAccumulator } from "../lib/speechStats";
import { holdSelfAudio } from "../lib/selfAudio";
import { markEpisodeOpen } from "../lib/openEpisodes";
import { setCondensedPlayback, skipTarget, useCondensedPlayback } from "../lib/condensedPlayback";
import {
  nativeCheckpointMayStart,
  playbackCheckpointDue,
  playbackDisplayDurationMs,
  resolveResumePositionMs,
} from "../lib/playbackPosition";
import { SubtitlePlaybackBoundary } from "../lib/subtitlePlaybackBoundary";
import { usePoster } from "../lib/usePoster";
import { youtubeThumbnail } from "../lib/showTile";
import { wordClass } from "../lib/annotation";
import { offlineReadingDictionary } from "../lib/offlineReadingDictionary";
import { findActiveLineIndex, nextLineStart, prevLineStart } from "../lib/sidecarSync";
import { SentencePreview } from "../lib/sentencePreview";
import {
  groupTranscriptLines,
  transcriptGroupText,
  transcriptJoiner,
  type TranscriptGroup,
} from "../lib/transcriptGrouping";
import { ReadingRepository } from "../lib/readingRepository";
import { ReadingStudyCache } from "../lib/readingStudyCache";
import { SubtitleTranslationLoader } from "../lib/subtitleTranslation";
import type {
  AnnotatedToken,
  DictEntry,
  DictResponse,
  Sidecar,
  SidecarLine,
} from "../lib/types";

import { studyEpisode } from "../lib/episodeStudy";
import { studyApi } from "../lib/studyApi";
import { useWordToolsPreference } from "../lib/wordToolsPreference";

import TargetWordsPanel from "./TargetWordsPanel";
import Icon from "./Icon";
import SleepTimerControl from "./SleepTimerControl";

const SPEED_KEY = "savi.speed";
const FURIGANA_KEY = "savi.furigana";
const WORD_COLOR_KEY = "savi.wordColor";
const TRANSLATIONS_KEY = "savi.player.translations";
const SPEEDS = [0.8, 0.9, 1.0, 1.1, 1.25, 1.5];
/** Pause auto-scroll for this long after the user scrubs the transcript. */
const USER_SCROLL_HOLD_MS = 3000;

type TranslationState =
  | { status: "loading" }
  | { status: "ready"; text: string }
  | { status: "error" };

export function blocksPlayerShortcut(target: EventTarget | null) {
  return target instanceof Element && Boolean(target.closest(
    '.sleep-timer, input, select, textarea, [contenteditable]:not([contenteditable="false"])',
  ));
}

function storedSpeed(): number {
  try {
    const v = parseFloat(localStorage.getItem(SPEED_KEY) ?? "1");
    return SPEEDS.includes(v) ? v : 1;
  } catch {
    return 1;
  }
}

function storedBool(key: string, fallback: boolean): boolean {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : v === "1";
  } catch {
    return fallback;
  }
}

interface Props {
  episode: LibraryEpisode;
  /** Stable account namespace for resume checkpoints across auth startup. */
  accountId?: string;
  /** Start immediately when this screen was reached by episode completion. */
  autoPlay?: boolean;
  /** Keep the real player mounted but render its compact control above the app shell. */
  minimized?: boolean;
  /** Keep retained audio mounted, but let another full-screen player own the bottom chrome. */
  hideCompactControls?: boolean;
  /** Render the compact control in the app shell's reserved dock. */
  withSidebar?: boolean;
  onBack(): void;
  onExpand?(): void;
  onDismiss?(): void;
  onSynthesis(): void;
  onTakes?(): void;
  /** Loop this recording when it is the only item in continuous playback. */
  repeatOnEnded?: boolean;
  /** Successor staged in Android's native service for lock-screen playback. */
  nextEpisode?: LibraryEpisode;
  onEnded?(): void;
  episodeNavigation?: {
    position: number;
    total: number;
    previous?: { label: string; open(): void };
    next?: { label: string; open(): void };
  };
}

export default function PlayerView({
  episode,
  accountId,
  autoPlay = false,
  minimized = false,
  hideCompactControls = false,
  withSidebar = false,
  onBack,
  onExpand,
  onDismiss,
  onSynthesis,
  onTakes,
  repeatOnEnded = false,
  nextEpisode,
  onEnded,
  episodeNavigation,
}: Props) {
  const [targetWords, setTargetWords] = useState<TargetWord[]>([]);
  const targetLemmas = new Set(targetWords.map(word => word.lemma));
  const [sidecar, setSidecar] = useState<Sidecar | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [playing, setPlaying] = useState(false);
  const [playerSettingsOpen, setPlayerSettingsOpen] = useState(false);
  const [speed, setSpeed] = useState(storedSpeed);
  const [currentMs, setCurrentMs] = useState(0);
  const [durationMs, setDurationMs] = useState(episode.durationMs);
  const transcriptDurationMs = useMemo(
    () => sidecar?.lines.reduce((maximum, line) => Math.max(maximum, line.endMs), 0) ?? 0,
    [sidecar],
  );
  const knownDurationMs = playbackDisplayDurationMs(
    durationMs,
    episode.durationMs,
    transcriptDurationMs,
  );
  const displayedDurationMs = playbackDisplayDurationMs(knownDurationMs, currentMs);
  // Lock-screen artwork. Same key the grid memoises on (`showGroups.keyFor`
  // prefers the stable showId), so opening an episode reuses the lookup the
  // grid already made rather than asking the cloud again. Artwork is
  // decoration: every failure path here is `undefined`, and Now Playing simply
  // shows none.
  const episodeThumb = youtubeThumbnail(episode.captureId);
  // showId where the platform gave one, else the show name — the same
  // precedence `showGroups.keyFor` uses. Keying on showId alone left Drive
  // episodes without one asking for artwork under an empty key, which
  // `usePoster` skips entirely.
  const showKey = episode.showId?.trim() || episode.show?.trim() || "";
  const showArt = usePoster(showKey, episode.show ?? "", episodeThumb === null);
  // Now Playing draws a square-ish tile, so the portrait poster reads better
  // here than the 16:9 backdrop the grid prefers.
  const artworkUrl =
    showArt?.posterUrl ?? showArt?.backdropUrl ?? episodeThumb ?? undefined;
  // Furigana + word-status coloring (Japanese episodes with an analyzer).
  const wordTools = useWordToolsPreference();
  const [studyError, setStudyError] = useState<string | null>(null);
  const [studyRevision, setStudyRevision] = useState(0);
  const [annotated, setAnnotated] = useState<ReadonlyMap<number, AnnotatedToken[]>>(new Map());
  const [furigana, setFurigana] = useState(() => storedBool(FURIGANA_KEY, true));
  const [wordColor, setWordColor] = useState(() => storedBool(WORD_COLOR_KEY, true));
  const [showTranslations, setShowTranslations] = useState(() =>
    storedBool(TRANSLATIONS_KEY, false),
  );
  const [translations, setTranslations] = useState<ReadonlyMap<string, TranslationState>>(
    new Map(),
  );
  // Tap-to-define popup: the looked-up term + its dictionary entries.
  const [definition, setDefinition] = useState<{
    term: string;
    line: SidecarLine;
    sentence: SidecarLine;
    loading: boolean;
    entries: DictEntry[];
    metadata?: DictResponse["metadata"];
    offline?: boolean;
    error?:boolean;
  } | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  useEffect(() => {
    if (hideCompactControls) audioRef.current?.pause();
  }, [hideCompactControls]);
  const appLang = useAppLang();
  const reportedLang = episode.lang ?? sidecar?.lang;
  const sourceLang = reportedLang && reportedLang !== "und" ? reportedLang : appLang;
  const translationTarget = sourceLang.toLowerCase().startsWith("en") ? null : "en";
  // This player IS Savi making noise, so ambient capture must not transcribe
  // it back in as ambient exposure — it is already counted as `relisten`.
  // Bracketed by the element's own play/pause/ended, and released on unmount
  // for the navigate-away-mid-playback case.
  const audibleRef = useRef<(() => void) | null>(null);
  const holdAudible = (): void => {
    audibleRef.current ??= holdSelfAudio();
  };
  const releaseAudible = (): void => {
    audibleRef.current?.();
    audibleRef.current = null;
  };
  useEffect(() => releaseAudible, []);
  // Hold the audio-sync reclaim off while this episode is on screen: the
  // upload loop's verified-delete otherwise removes the local files UNDER the
  // open player (sidecar refetch 404s, "0 lines · 0:00", play errors). The
  // next sync cycle after navigating away reclaims the space as usual.
  useEffect(() => markEpisodeOpen(episode.id), [episode.id]);
  // Speech played since the last engagement flush (SV-30 measured WPM). Fed
  // by the same tracker callback that emits heard-encounters, so "speech the
  // user heard" means the same thing in both streams.
  const speechRef = useRef(new SpeechAccumulator());
  // Backgrounding audio is still relistening — unlike video, nothing is
  // lost by not looking at it — so foreground and background agree.
  const engagement = useEngagementClock({
    kind: "relisten",
    backgroundKind: "relisten",
    lang: episode.lang ?? appLang,
    source: `relisten:${episode.id}`,
    speechStats: () => speechRef.current.drain(),
    // Condensed audio has no translation aid — the transcript annotations are
    // readings/colors, not glosses — so the environment is honestly "bare".
    glossMode: "bare",
    playing: () => {
      const a = audioRef.current;
      return a !== null && !a.paused && !a.ended && a.readyState >= 2;
    },
    // Sitting on a loaded-but-unstarted episode, or on one that has finished,
    // is not relistening — even with the tab focused and the mouse moving.
    everPlayed: () => (audioRef.current?.played.length ?? 0) > 0,
    ended: () => audioRef.current?.ended ?? false,
  });
  const trackerRef = useRef<PlaybackTracker | null>(null);
  const linesRef = useRef<SidecarLine[]>([]);
  // Play-time condensation toggle; read through a ref so the sample loop
  // stays a stable callback (same idiom as the engagement clock's optsRef).
  const condensed = useCondensedPlayback();
  const condensedRef = useRef(condensed.enabled);
  condensedRef.current = condensed.enabled;
  const lineElsRef = useRef(new Map<number, HTMLElement>());
  const groupElsRef = useRef(new Map<number, HTMLElement>());
  const transcriptRef = useRef<HTMLElement | null>(null);
  const userScrollAtRef = useRef(0);
  // Resume-at-position bookkeeping: whether we've already restored this mount,
  // and the wall-clock of the last throttled position save.
  const restoredRef = useRef(false);
  const checkpointReadyRef = useRef(false);
  const restoredTargetRef = useRef<number | null>(null);
  const lastSaveRef = useRef(0);
  // Set only on the view that owned a track when Android advanced it. That
  // retiring view must never checkpoint the successor under the old episode;
  // the freshly keyed successor view starts with this flag clear and can own
  // native time updates immediately, even though no second metadata event is
  // required from the already-ready foreground service.
  const nativeAdvancedAwayRef = useRef(false);
  // Playback clock + seek-readiness machine.
  const rafRef = useRef<number | null>(null);
  const sampleAtRef = useRef(0); // wall-clock of the last throttled currentMs update
  const pendingSeekRef = useRef<number | null>(null); // a seek requested before metadata loaded
  const autoStartedRef = useRef(false);
  const subtitleBoundaryRef = useRef(new SubtitlePlaybackBoundary());
  const sentencePreviewRef = useRef<SentencePreview | null>(null);
  const translationsRef = useRef<ReadonlyMap<string, TranslationState>>(translations);
  translationsRef.current = translations;
  const translationRevisionRef = useRef(0);
  const translationCache = useMemo(
    () => new ReadingStudyCache(new ReadingRepository()),
    [],
  );
  const translationLoader = useMemo(
    () =>
      new SubtitleTranslationLoader(
        translationCache,
        (text, target, source) => api.translate(text, target, source),
      ),
    [translationCache],
  );

  useEffect(() => () => {
    const audio = audioRef.current;
    if (audio) subtitleBoundaryRef.current.clear(audio);
    sentencePreviewRef.current?.cancel();
  }, [episode.id]);

  // The <audio> src resolves per source: a daemon URL, the SW-proxied Drive
  // URL, or (no SW) a blob URL that must be revoked on unmount.
  const [audioSrc, setAudioSrc] = useState<string | null>(null);
  useEffect(() => {
    let revoke: (() => void) | undefined;
    let cancelled = false;
    resolveAudioUrl(episode)
      .then((resolved) => {
        if (cancelled) {
          resolved.revoke?.();
          return;
        }
        revoke = resolved.revoke;
        setAudioSrc(resolved.url);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(describeError(e));
      });
    return () => {
      cancelled = true;
      revoke?.();
    };
  }, [episode]);

  // ── Sidecar + playback tracker ─────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    setError(null);
    resolveSidecar(episode)
      .then((s) => {
        if (cancelled) return;
        linesRef.current = s.lines;
        trackerRef.current = new PlaybackTracker(s.lines, (lineIndex, atMs) => {
          const line = s.lines[lineIndex];
          speechRef.current.addLine(line);
          // Local episode → daemon tokenizes from its sidecar. Drive episode →
          // no daemon here, so send the line TEXT to the cloud to tokenize.
          const enqueued =
            episode.source === "daemon"
              ? queue.enqueue("heard", {
                  episodeId: episode.id,
                  lineId: line.index,
                  mediaTimeMs: Math.round(atMs),
                })
              : queue.enqueue("heardText", {
                  lang: episode.lang ?? "und",
                  text: line.text,
                  source: `episode:${episode.id}:line:${line.index}`,
                  // WALL CLOCK, not `atMs`. `atMs` is the playback position —
                  // correct for `mediaTimeMs` above, catastrophic here: an
                  // encounter stamped 1.7 s after the epoch makes the next real
                  // one look 56 years later, which drives retrievability to 0,
                  // the FSRS stability increase to enormous, and marks the word
                  // permanently Known. That is what put `usar` and `pañuelo` in
                  // the known list having been met a handful of times.
                  occurredAtMs: Date.now(),
                });
          void enqueued.then(drainSoon);
        });
        setSidecar(s);
      })
      .catch((e: unknown) => {
        if (!cancelled) setError(describeError(e));
      });
    return () => {
      cancelled = true;
      // Credit the in-progress line before leaving the player.
      trackerRef.current?.flush();
      trackerRef.current = null;
    };
  }, [episode.id, reloadNonce]);

  // ── Playback clock (rAF-driven) + MediaSession position ────────────────
  const updatePositionState = useCallback(() => {
    if (!("mediaSession" in navigator) || typeof navigator.mediaSession.setPositionState !== "function") {
      return;
    }
    const audio = audioRef.current;
    if (!audio || !Number.isFinite(audio.duration) || audio.duration <= 0) return;
    try {
      navigator.mediaSession.setPositionState({
        duration: audio.duration,
        position: Math.min(Math.max(0, audio.currentTime), audio.duration),
        playbackRate: audio.playbackRate || 1,
      });
    } catch {
      // Browsers throw on inconsistent state mid-load — safe to skip a frame.
    }
  }, []);

  // One clock sample: drive the tracker + active line every call, but throttle
  // the seek-bar/time re-render (and resume save) to ~10 Hz since re-rendering
  // the large transcript every frame is wasteful. Called by both the rAF loop
  // (smooth, foreground) and the native timeupdate (coarse, survives a
  // backgrounded tab where rAF is paused).
  const sample = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    sentencePreviewRef.current?.tick();
    // Engaged time (SV-21). Sampled here as well as on the clock's own
    // interval: backgrounded audio is the whole point of `relisten`, and iOS
    // Safari can freeze a hidden tab's timers while the media pipeline keeps
    // firing. Extra ticks are free — credit comes from the delta, not the count.
    engagement.sample();
    const tMs = audio.currentTime * 1000;
    const restoredTarget = restoredTargetRef.current;
    if (restoredTarget !== null && Math.abs(tMs - restoredTarget) >= 1000) {
      // Some Chromium/WebKit media pipelines accept a seek at metadata time
      // and then reset it to zero while the remaining headers settle. Keep the
      // saved target visible and reapply it once the element is seekable.
      setCurrentMs(restoredTarget);
      if (audio.readyState >= 1) audio.currentTime = restoredTarget / 1000;
      return;
    }
    const subtitleEnd = subtitleBoundaryRef.current.stopIfReached(audio);
    if (subtitleEnd !== null) {
      setCurrentMs(subtitleEnd);
      updatePositionState();
      return;
    }
    // Play-time condensation: jump long non-dialogue stretches when the
    // toggle is on. Runs off the same sample loop as everything else, so it
    // also works in a backgrounded tab (timeupdate keeps firing while audio
    // plays). Guarded on `playing` so scrubbing a paused episode never
    // fights the user's finger.
    if (
      condensedRef.current &&
      !sentencePreviewRef.current?.isActive() &&
      !audio.paused &&
      !audio.ended
    ) {
      const target = skipTarget(linesRef.current, tMs);
      if (target !== null) {
        audio.currentTime = target / 1000;
        return; // next timeupdate re-samples from the landing point
      }
    }
    trackerRef.current?.tick(tMs);
    setActiveIndex((prev) => {
      const idx = findActiveLineIndex(linesRef.current, tMs);
      return prev === idx ? prev : idx;
    });
    const now = Date.now();
    if (now - sampleAtRef.current >= 100) {
      sampleAtRef.current = now;
      setCurrentMs(tMs);
      updatePositionState();
      if (
        checkpointReadyRef.current &&
        playbackCheckpointDue(tMs, now, lastSaveRef.current)
      ) {
        lastSaveRef.current = now;
        positions.save(episode.id, tMs, accountId);
      }
    }
  }, [accountId, episode.id, updatePositionState]);

  const handleTimeUpdate = useCallback(() => {
    sentencePreviewRef.current?.tick(true);
    sample();
  }, [sample]);

  const stopClock = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
  }, []);

  const startClock = useCallback(() => {
    if (rafRef.current !== null) return;
    const loop = () => {
      sample();
      rafRef.current = requestAnimationFrame(loop);
    };
    rafRef.current = requestAnimationFrame(loop);
  }, [sample]);

  // Cancel the rAF clock on unmount.
  useEffect(() => () => stopClock(), [stopClock]);
  useEffect(() => () => sentencePreviewRef.current?.cancel(), []);
  useEffect(() => {
    sentencePreviewRef.current?.cancel();
    sentencePreviewRef.current = null;
  }, [episode.id, sourceLang]);

  useEffect(() => {
    const audio = audioRef.current;
    if (audio) audio.playbackRate = speed;
    try {
      localStorage.setItem(SPEED_KEY, String(speed));
    } catch {
      // private-mode storage failure is fine — speed just won't persist
    }
  }, [speed]);

  // Synced and local episodes use the same analyzer and learning buckets.
  const daemonBacked = episode.source === "daemon";
  useEffect(() => {
    if (!sidecar || !wordTools.enabled) {
      setAnnotated(new Map());
      setStudyError(null);
      return;
    }
    let cancelled = false;
    setStudyError(null);
    studyEpisode(episode, sidecar)
      .then(({annotated:r}) => {
        if (!cancelled) {
          setAnnotated(new Map(r.lines.map(l=>[l.index,l.tokens])));
        }
      })
      .catch(() => { if (!cancelled) {
        setAnnotated(new Map());
        setStudyError("Word tools could not load. You can still listen to the recording.");
      }});
    return ()=>{cancelled=true;};
  }, [episode, sidecar, studyRevision, wordTools.enabled]);

  useEffect(() => {
    try {
      localStorage.setItem(FURIGANA_KEY, furigana ? "1" : "0");
    } catch {
      // private-mode storage failure — toggle just won't persist
    }
  }, [furigana]);

  useEffect(() => {
    try {
      localStorage.setItem(WORD_COLOR_KEY, wordColor ? "1" : "0");
    } catch {
      // private-mode storage failure — toggle just won't persist
    }
  }, [wordColor]);

  useEffect(() => {
    try {
      localStorage.setItem(TRANSLATIONS_KEY, showTranslations ? "1" : "0");
    } catch {
      // private-mode storage failure — toggle just won't persist
    }
  }, [showTranslations]);

  useEffect(() => {
    translationRevisionRef.current += 1;
    translationsRef.current = new Map();
    setTranslations(new Map());
  }, [episode.id, sourceLang]);

  const setTranslationState = useCallback(
    (text: string, state: TranslationState) => {
      const next = new Map(translationsRef.current);
      next.set(text, state);
      translationsRef.current = next;
      setTranslations(next);
    },
    [],
  );

  const ensureTranslation = useCallback(
    (rawText: string, retry = false) => {
      const text = rawText.trim();
      if (!text || !translationTarget) return;
      const current = translationsRef.current.get(text);
      if (!retry && current && current.status !== "error") return;
      const revision = translationRevisionRef.current;
      setTranslationState(text, { status: "loading" });
      void translationLoader
        .load(sourceLang, translationTarget, text)
        .then((translated) => {
          if (translationRevisionRef.current === revision) {
            setTranslationState(text, { status: "ready", text: translated });
          }
        })
        .catch(() => {
          if (translationRevisionRef.current === revision) {
            setTranslationState(text, { status: "error" });
          }
        });
    },
    [setTranslationState, sourceLang, translationLoader, translationTarget],
  );

  // ── Resume-at-position persistence ─────────────────────────────────────
  // Save the current offset when the page is hidden/closed/refreshed or the
  // player unmounts, so a reload resumes here. React unmount cleanup does NOT
  // run on a hard browser refresh — exactly the case to cover — hence the
  // pagehide + visibilitychange listeners.
  useEffect(() => {
    const persist = () => {
      const audio = audioRef.current;
      if (checkpointReadyRef.current && audio && !audio.ended) {
        positions.save(episode.id, audio.currentTime * 1000, accountId);
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") persist();
    };
    window.addEventListener("pagehide", persist);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      persist();
      window.removeEventListener("pagehide", persist);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [accountId, episode.id]);

  // ── Controls ───────────────────────────────────────────────────────────
  const scrollToLine = useCallback((index: number, behavior: ScrollBehavior = "smooth") => {
    if (index < 0) return;
    lineElsRef.current.get(index)?.scrollIntoView({ block: "center", behavior });
  }, []);

  const seekToMs = useCallback(
    (ms: number) => {
      const audio = audioRef.current;
      if (!audio) return;
      subtitleBoundaryRef.current.clear(audio);
      sentencePreviewRef.current?.cancel();
      // Optimistic UI update regardless of readiness.
      setCurrentMs(ms);
      const index = findActiveLineIndex(linesRef.current, ms);
      setActiveIndex(index);
      // A direct seek is an explicit request to move through the episode, so
      // reveal its subtitle immediately. Do this independently of the normal
      // active-line effect: React may see the same index (or be inside the
      // short manual-scroll hold) and otherwise leave the target off-screen.
      requestAnimationFrame(() => scrollToLine(index));
      // Setting currentTime before metadata is loaded silently no-ops / clamps
      // in most browsers; defer the seek to onLoadedMetadata when not ready.
      if (audio.readyState >= 1 /* HAVE_METADATA */) {
        audio.currentTime = ms / 1000;
        updatePositionState();
      } else {
        pendingSeekRef.current = ms;
      }
    },
    [scrollToLine, updatePositionState]
  );

  const goPrev = useCallback(() => {
    const t = prevLineStart(linesRef.current, (audioRef.current?.currentTime ?? 0) * 1000);
    if (t !== null) seekToMs(t);
  }, [seekToMs]);

  const goNext = useCallback(() => {
    const t = nextLineStart(linesRef.current, (audioRef.current?.currentTime ?? 0) * 1000);
    if (t !== null) seekToMs(t);
  }, [seekToMs]);

  const togglePlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    sentencePreviewRef.current?.cancel();
    if (audio.paused)
      void audio.play().catch((e: unknown) => {
        // Surface the REAL failure — a DOMException name like
        // NotSupportedError (source failed to load / codec) or
        // NotAllowedError (autoplay policy) points straight at the cause.
        const detail = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
        setError(`Playback failed — ${detail}`);
      });
    else audio.pause();
  }, []);

  const playFromLine = useCallback(
    (line: SidecarLine) => {
      seekToMs(line.startMs);
      const audio = audioRef.current;
      if (!audio) return;
      void audio.play().catch((e: unknown) => {
        const detail = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
        setError(`Playback failed — ${detail}`);
      });
    },
    [seekToMs],
  );

  const playSentencePreview = useCallback(
    (line: SidecarLine) => {
      const audio = audioRef.current;
      if (!audio) return;
      let preview = sentencePreviewRef.current;
      if (!preview || preview.audio !== audio) {
        preview?.cancel();
        preview = new SentencePreview(audio);
        sentencePreviewRef.current = preview;
      }
      const position = linesRef.current.findIndex((candidate) => candidate.index === line.index);
      setCurrentMs(line.startMs);
      setActiveIndex(position);
      requestAnimationFrame(() => scrollToLine(position));
      void preview.play(line.startMs, line.endMs).catch((e: unknown) => {
        const detail = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
        setError(`Playback failed — ${detail}`);
      });
    },
    [scrollToLine],
  );

  const cycleSpeed = () =>
    setSpeed((s) => SPEEDS[(SPEEDS.indexOf(s) + 1) % SPEEDS.length]);

  // ── Keyboard navigation (desktop dev convenience) ──────────────────────
  useEffect(() => {
    if (minimized) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || blocksPlayerShortcut(e.target)) return;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        goPrev();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        goNext();
      } else if (e.key === " ") {
        e.preventDefault();
        togglePlay();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [goPrev, goNext, togglePlay, minimized]);

  useEffect(()=>{
    setPlaybackMediaInfo(audioRef.current,{title:sidecar?.title??episode.title,artist:episode.show||undefined,artworkUrl,durationMs:knownDurationMs,lineStartsMs:(sidecar?.lines??[]).map(l=>l.startMs),episodeId:episode.id});
  },[audioSrc,sidecar,episode.title,episode.show,episode.id,knownDurationMs,artworkUrl]);

  useEffect(() => {
    if (!audioSrc || !nextEpisode || !hasNativePlayback()) return;
    return prepareSuccessor(
      () => resolveAudioUrl(nextEpisode),
      async (url) => {
        await setNextPlayback(audioRef.current, url, {
          title: nextEpisode.title,
          artist: nextEpisode.show || undefined,
          durationMs: nextEpisode.durationMs,
          lineStartsMs: [],
          episodeId: nextEpisode.id,
        });
      },
      (error: unknown) => {
        const detail = error instanceof Error ? error.message : String(error);
        setError(`Couldn't prepare continuous playback — ${detail}`);
      },
    );
  }, [audioSrc, nextEpisode?.id, nextEpisode?.source, nextEpisode?.drive?.audioRevision]);

  // ── Lock-screen / earbud controls ──────────────────────────────────────
  useEffect(() => {
    if (!("mediaSession" in navigator)) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: sidecar?.title ?? episode.title,
      artist: episode.show || "Savi",
      artwork: artworkUrl ? [{ src: artworkUrl }] : undefined,
    });
    navigator.mediaSession.setActionHandler("play", () => {
      sentencePreviewRef.current?.cancel();
      void audioRef.current?.play().catch(() => {});
    });
    navigator.mediaSession.setActionHandler("pause", () => audioRef.current?.pause());
    // NOTE: M3 plans to repurpose nexttrack as the earbud-tap "flag" gesture.
    navigator.mediaSession.setActionHandler("previoustrack", goPrev);
    navigator.mediaSession.setActionHandler("nexttrack", goNext);
    // Lock-screen scrubber: a position the OS can render, and seek gestures.
    navigator.mediaSession.setActionHandler("seekbackward", (d) => {
      const audio = audioRef.current;
      if (audio) seekToMs(Math.max(0, (audio.currentTime - (d.seekOffset ?? 10)) * 1000));
    });
    navigator.mediaSession.setActionHandler("seekforward", (d) => {
      const audio = audioRef.current;
      if (audio) seekToMs((audio.currentTime + (d.seekOffset ?? 10)) * 1000);
    });
    navigator.mediaSession.setActionHandler("seekto", (d) => {
      if (typeof d.seekTime === "number") seekToMs(d.seekTime * 1000);
    });
    updatePositionState();
    return () => {
      navigator.mediaSession.setActionHandler("play", null);
      navigator.mediaSession.setActionHandler("pause", null);
      navigator.mediaSession.setActionHandler("previoustrack", null);
      navigator.mediaSession.setActionHandler("nexttrack", null);
      navigator.mediaSession.setActionHandler("seekbackward", null);
      navigator.mediaSession.setActionHandler("seekforward", null);
      navigator.mediaSession.setActionHandler("seekto", null);
    };
  }, [sidecar, episode.title, goPrev, goNext, seekToMs, updatePositionState]);

  // ── Auto-scroll to the active line ─────────────────────────────────────
  useEffect(() => {
    if (minimized) return;
    if (activeIndex < 0) return;
    if (Date.now() - userScrollAtRef.current < USER_SCROLL_HOLD_MS) return;
    scrollToLine(activeIndex);
  }, [activeIndex, minimized, scrollToLine]);

  // Re-expanding from the compact player recreates the transcript rows. Jump
  // straight to the active thought after that paint rather than back to line 1.
  useEffect(() => {
    if (minimized || activeIndex < 0) return;
    const frame = requestAnimationFrame(() => scrollToLine(activeIndex, "auto"));
    return () => cancelAnimationFrame(frame);
  }, [minimized]);

  const markUserScroll = () => {
    userScrollAtRef.current = Date.now();
  };

  const closeDefinition = () => {
    const audio = audioRef.current;
    if (audio) subtitleBoundaryRef.current.clear(audio);
    sentencePreviewRef.current?.cancel();
    setDefinition(null);
  };

  // Tap a content word → look up its definition (the lemma, or the surface for
  // function words) and open the popup.
  const define = (
    token: AnnotatedToken,
    line: SidecarLine,
    group: TranscriptGroup,
  ) => {
    if (!(episode.lang ?? sidecar?.lang)) {
      return;
    }
    const term = token.lemma ?? token.text;
    const lang = episode.lang ?? sidecar!.lang;
    const audio = audioRef.current;
    if (audio) subtitleBoundaryRef.current.arm(audio, line.endMs);
    const sentence = {
      ...line,
      text: transcriptGroupText(group.lines),
      startMs: group.startMs,
      endMs: group.endMs,
    };
    setDefinition({ term, line, sentence, loading: true, entries: [] });
    ensureTranslation(sentence.text);
    void (async () => {
      // Match Reading's useful offline-first behavior. The local JMdict pack
      // makes familiar Japanese definitions work on a train or weak network;
      // the cloud response then refreshes it when available.
      const offline = await offlineReadingDictionary.lookup(lang, term).catch(() => null);
      if (offline?.entries.length) {
        setDefinition((current) => current?.term === term && current.line.index === line.index
          ? { ...current, loading: false, entries: offline.entries, metadata: offline.metadata, offline: true }
          : current);
      }
      const response = await studyApi().getDict(lang, term);
      setDefinition((current) => current?.term === term && current.line.index === line.index
        ? { ...current, loading: false, entries: response.entries, metadata: response.metadata, offline: false }
        : current);
    })().catch(() =>
      setDefinition((current) => current?.term === term && current.line.index === line.index
        ? { ...current, loading: false, error: current.entries.length === 0 }
        : current),
    );
  };

  // Render a line as plain text, or — when the daemon annotated it — as
  // per-token spans with optional furigana (ruby) and word-status color.
  // Content words (with a lemma) are tappable for their definition.
  const renderLineText = (line: SidecarLine, group: TranscriptGroup) => {
    const tokens = annotated.get(line.index);
    if (!tokens) return line.text;
    return tokens.map((t, i) => {
      const cls = wordColor ? wordClass(t) : undefined;
      const surface = t.parts?.length ? t.parts.map((part, index) =>
        <span key={index} className={part.lemma && targetLemmas.has(part.lemma) ? "tok target" : undefined}>{part.text}</span>
      ) : t.text;
      const body =
        furigana && t.reading ? (
          <ruby>
            {surface}
            <rt>{t.reading}</rt>
          </ruby>
        ) : (
          surface
        );
      if (t.lemma) {
        return (
          <button
            key={i}
            type="button"
            className={["tok", cls, targetLemmas.has(t.lemma) ? "target" : undefined].filter(Boolean).join(" ")}
            onClick={() => define(t, line, group)}
          >
            {body}
          </button>
        );
      }
      return (
        <span key={i} className={cls}>
          {body}
        </span>
      );
    });
  };

  const transcriptGroups = useMemo(() => groupTranscriptLines(sidecar?.lines ?? []), [sidecar]);

  useEffect(() => {
    if (!showTranslations || !translationTarget || activeIndex < 0) return;
    const activeGroup = transcriptGroups.find((group) =>
      group.positions.includes(activeIndex),
    );
    if (activeGroup) ensureTranslation(transcriptGroupText(activeGroup.lines));
  }, [activeIndex, ensureTranslation, showTranslations, transcriptGroups, translationTarget]);

  useEffect(() => {
    if (!showTranslations || !translationTarget || transcriptGroups.length === 0) return;
    if (typeof IntersectionObserver === "undefined") {
      for (const group of transcriptGroups.slice(0, 6)) {
        ensureTranslation(transcriptGroupText(group.lines));
      }
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const firstPosition = Number(
            (entry.target as HTMLElement).dataset.groupPosition,
          );
          const group = transcriptGroups.find(
            (candidate) => candidate.positions[0] === firstPosition,
          );
          if (group) ensureTranslation(transcriptGroupText(group.lines));
        }
      },
      {
        root: transcriptRef.current,
        rootMargin: "240px 0px",
        threshold: 0.01,
      },
    );
    for (const element of groupElsRef.current.values()) observer.observe(element);
    return () => observer.disconnect();
  }, [ensureTranslation, showTranslations, transcriptGroups, translationTarget]);

  // One playback element for both the full transcript and compact player.
  // Keeping it at the same child position prevents React (and Android's
  // foreground service bridge) from restarting audio when navigation changes.
  const playbackElement = (
    <PlaybackElement
      ref={audioRef}
      src={audioSrc ?? undefined}
      keepAlive={hasNativePlayback()}
      resumeOwner={accountId}
      resumeEpisodeId={episode.id}
      preload="metadata"
      onError={() => {
        const me = audioRef.current?.error;
        const names = ["", "aborted", "network error", "decode error", "source not supported"];
        setError(
          `Audio failed to load — ${me ? (names[me.code] ?? `code ${me.code}`) : "unknown"}${
            me?.message ? ` (${me.message})` : ""
          }`,
        );
      }}
      onTimeUpdate={(event) => {
        const audio = event.currentTarget;
        if (
          hasNativePlayback() &&
          !checkpointReadyRef.current &&
          nativeCheckpointMayStart(
            restoredRef.current,
            nativeAdvancedAwayRef.current,
            restoredTargetRef.current,
            audio.readyState,
          )
        ) {
          checkpointReadyRef.current = true;
        }
        const restoredTarget = restoredTargetRef.current;
        if (
          restoredTarget !== null &&
          Math.abs(audio.currentTime * 1000 - restoredTarget) < 1000
        ) {
          restoredTargetRef.current = null;
          checkpointReadyRef.current = true;
        }
        const actuallyPlaying = !audio.paused && !audio.ended;
        setPlaying((wasPlaying) =>
          wasPlaying === actuallyPlaying ? wasPlaying : actuallyPlaying,
        );
        if (actuallyPlaying) {
          startClock();
          holdAudible();
          if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "playing";
        }
        handleTimeUpdate();
      }}
      onPlay={() => {
        sentencePreviewRef.current?.observePlay();
        subtitleBoundaryRef.current.observePlay();
        setPlaying(true);
        startClock();
        holdAudible();
        if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "playing";
      }}
      onPause={() => {
        setPlaying(false);
        stopClock();
        releaseAudible();
        sample();
        if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "paused";
        const audio = audioRef.current;
        if (
          hasNativePlayback() &&
          !checkpointReadyRef.current &&
          nativeCheckpointMayStart(
            restoredRef.current,
            nativeAdvancedAwayRef.current,
            restoredTargetRef.current,
            audio?.readyState ?? 0,
          )
        ) {
          checkpointReadyRef.current = true;
        }
        if (checkpointReadyRef.current && audio && !audio.ended) {
          positions.save(episode.id, audio.currentTime * 1000, accountId);
        }
      }}
      onEnded={() => {
        setPlaying(false);
        stopClock();
        releaseAudible();
        if (sentencePreviewRef.current?.consumeEnded()) {
          if ("mediaSession" in navigator) {
            navigator.mediaSession.playbackState = "paused";
          }
          sample();
          return;
        }
        const audio = audioRef.current;
        const subtitleEnd = audio
          ? subtitleBoundaryRef.current.finishEnded(audio)
          : null;
        if (subtitleEnd !== null) {
          setCurrentMs(subtitleEnd);
          updatePositionState();
          if (checkpointReadyRef.current) positions.save(episode.id, subtitleEnd, accountId);
          if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "paused";
          return;
        }
        if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "none";
        trackerRef.current?.flush();
        trackAnalyticsEvent({
          event: "episode_playback_completed",
          properties: { source: episode.source },
        });
        positions.clear(episode.id, accountId);
        if (repeatOnEnded && audio) {
          audio.currentTime = 0;
          void audio.play().catch((error: unknown) => {
            const detail = error instanceof Error
              ? `${error.name}: ${error.message}`
              : String(error);
            setError(`Couldn't replay this recording — ${detail}`);
          });
          return;
        }
        onEnded?.();
      }}
      onTrackChange={() => {
        // Native Android can advance while the WebView is frozen. Finish the
        // same bookkeeping the ordinary ended event would have done, and
        // disarm this old view's unmount checkpoint so it cannot save the new
        // track's position under the completed episode id.
        nativeAdvancedAwayRef.current = true;
        checkpointReadyRef.current = false;
        trackerRef.current?.flush();
        trackAnalyticsEvent({
          event: "episode_playback_completed",
          properties: { source: episode.source },
        });
        positions.clear(episode.id, accountId);
        onEnded?.();
      }}
      onLoadedMetadata={(event) => {
        const audio = event.currentTarget;
        const reported = audio.duration * 1000;
        const durMs = playbackDisplayDurationMs(
          reported,
          episode.durationMs,
          transcriptDurationMs,
        );
        setDurationMs(durMs);
        audio.playbackRate = speed;
        if (pendingSeekRef.current !== null) {
          restoredRef.current = true;
          restoredTargetRef.current = pendingSeekRef.current;
          audio.currentTime = pendingSeekRef.current / 1000;
          pendingSeekRef.current = null;
        } else if (autoPlay && !autoStartedRef.current) {
          restoredRef.current = true;
          checkpointReadyRef.current = true;
          autoStartedRef.current = true;
          sentencePreviewRef.current?.cancel();
          subtitleBoundaryRef.current.clear(audio);
          audio.currentTime = 0;
          void audio.play().catch((error: unknown) => {
            const detail = error instanceof Error
              ? `${error.name}: ${error.message}`
              : String(error);
            setError(`Couldn't start the next episode — ${detail}`);
          });
        } else if (!restoredRef.current) {
          restoredRef.current = true;
          const nativeCheckpoint = playbackResumeCheckpoint(audio);
          const target = resolveResumePositionMs(
            nativeCheckpoint,
            positions.load(episode.id, accountId),
            durMs,
          );
          if (nativeCheckpoint !== null) {
            positions.save(episode.id, target, accountId);
          }
          if (target > 0) {
            restoredTargetRef.current = target;
            audio.currentTime = target / 1000;
            setCurrentMs(target);
          } else {
            checkpointReadyRef.current = true;
          }
        }
        updatePositionState();
      }}
      onDurationChange={(event) => {
        const seconds = event.currentTarget.duration;
        if (Number.isFinite(seconds) && seconds > 0) {
          setDurationMs(seconds * 1000);
          updatePositionState();
        }
      }}
      onNativeAdopt={(audio) => {
        // Native already crossed the episode boundary (or retained this
        // recording while its view was away). Never restart a playing track,
        // or override a sleep/user pause that happened before React caught up.
        restoredRef.current = true;
        restoredTargetRef.current = null;
        checkpointReadyRef.current = true;
        autoStartedRef.current = true;
        setDurationMs(playbackDisplayDurationMs(audio.duration * 1000, episode.durationMs, transcriptDurationMs));
        setCurrentMs(audio.currentTime * 1000);
        updatePositionState();
      }}
    />
  );

  if (minimized && hideCompactControls) return playbackElement;

  if (minimized) {
    return (
      <>
        {playbackElement}
        <div
          className={
            withSidebar
              ? "relative z-20 w-full"
              : "fixed inset-x-2 bottom-[calc(8px+env(safe-area-inset-bottom))] z-40 md:bottom-3 md:left-2 md:right-3"
          }
        >
          <div
            className={
              "relative flex items-center overflow-hidden bg-surface/95 backdrop-blur " +
              (withSidebar
                ? "min-h-14 gap-3 border-t border-border px-4 py-2 md:px-5"
                : "gap-2 rounded-card border border-border px-3 py-2 shadow-lg")
            }
          >
            <button
              type="button"
              onClick={onExpand}
              className="flex min-w-0 flex-1 flex-col text-left"
              aria-label="Open the player"
            >
              <span className="truncate text-sm font-medium">
                {sidecar?.title ?? episode.title}
              </span>
              <span className="text-xs tabular-nums text-muted">
                {formatDuration(currentMs)} / {formatDuration(durationMs)}
              </span>
            </button>
            <button
              type="button"
              onClick={togglePlay}
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent text-accent-ink"
              aria-label={playing ? "Pause" : "Play"}
            >
              <Icon name={playing ? "pause" : "play"} size={18} />
            </button>
            <button
              type="button"
              onClick={() => {
                audioRef.current?.pause();
                onDismiss?.();
              }}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted hover:bg-surface-2"
              aria-label="Close the player"
            >
              <Icon name="x" size={18} />
            </button>
            <span
              aria-hidden
              className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-accent"
              style={{
                width: durationMs > 0
                  ? `${Math.min(100, (currentMs / durationMs) * 100)}%`
                  : 0,
              }}
            />
          </div>
        </div>
      </>
    );
  }

  // ── Render ─────────────────────────────────────────────────────────────
  return (
    <>
      {playbackElement}
      <div className="screen">
      <header className="topbar">
        <button className="icon-btn" aria-label="Back" onClick={onBack}>
          ‹
        </button>
        {episodeNavigation && (
          <button
            type="button"
            className="icon-btn episode-step"
            aria-label={episodeNavigation.previous
              ? `Previous episode: ${episodeNavigation.previous.label}`
              : "No previous episode"}
            title={episodeNavigation.previous
              ? `Previous: ${episodeNavigation.previous.label}`
              : "First episode"}
            disabled={!episodeNavigation.previous}
            onClick={episodeNavigation.previous?.open}
          >
            <Icon name="chevron-left" size={24} />
          </button>
        )}
        <div className="topbar-heading">
          <h1 className="topbar-title">{sidecar?.title ?? episode.title}</h1>
          {episodeNavigation && (
            <span className="episode-position">
              Episode {episodeNavigation.position} of {episodeNavigation.total}
            </span>
          )}
        </div>
        {episodeNavigation && (
          <button
            type="button"
            className="icon-btn episode-step"
            aria-label={episodeNavigation.next
              ? `Next episode: ${episodeNavigation.next.label}`
              : "No next episode"}
            title={episodeNavigation.next
              ? `Next: ${episodeNavigation.next.label}`
              : "Latest episode"}
            disabled={!episodeNavigation.next}
            onClick={episodeNavigation.next?.open}
          >
            <Icon name="chevron-right" size={24} />
          </button>
        )}
        <button
          type="button"
          className="icon-btn synthesis-btn"
          aria-label="Player settings"
          aria-expanded={playerSettingsOpen}
          onClick={() => setPlayerSettingsOpen(true)}
        >
          <Icon name="settings" />
        </button>
      </header>

      {error !== null && (
        <div className="center-state">
          <div>
            <p>Couldn't load the episode.</p>
            <p className="state-detail">{error}</p>
            <button className="primary-btn" onClick={() => setReloadNonce((n) => n + 1)}>
              Retry
            </button>
          </div>
        </div>
      )}

      {error === null && sidecar === null && <div className="center-state">Loading transcript…</div>}

      {error === null && sidecar !== null && (
        <main
          ref={transcriptRef}
          className="transcript"
          onTouchMove={markUserScroll}
          onWheel={markUserScroll}
        >
          <p className="transcript-hint">Tap a word for its meaning · tap a time to play from that line.</p>
          {transcriptGroups.map((group) => (
            <div
              key={group.positions[0]}
              ref={(el) => {
                if (el) groupElsRef.current.set(group.positions[0], el);
                else groupElsRef.current.delete(group.positions[0]);
                for (const position of group.positions) {
                  if (el) lineElsRef.current.set(position, el);
                  else lineElsRef.current.delete(position);
                }
              }}
              className={[
                "line",
                group.positions.includes(activeIndex) ? "active" : "",
              ]
                .filter(Boolean)
                .join(" ")}
              data-group-position={group.positions[0]}
            >
              <button
                className="line-time"
                onClick={() => playFromLine(group.lines[0])}
                aria-label={`Play from ${formatDuration(group.startMs)}`}
              >
                {formatDuration(group.startMs)}
              </button>
              <span className="line-content">
                <span className="line-text" lang={sourceLang}>
                  {group.lines.map((line, index) => (
                    <Fragment key={line.index}>
                      {index > 0
                        ? transcriptJoiner(group.lines[index - 1].text, line.text)
                        : null}
                      {renderLineText(line, group)}
                    </Fragment>
                  ))}
                </span>
                {showTranslations && translationTarget && (() => {
                  const text = transcriptGroupText(group.lines);
                  const translation = translations.get(text);
                  if (!translation) return null;
                  if (translation.status === "ready") {
                    return (
                      <span className="line-translation" lang="en">
                        {translation.text}
                      </span>
                    );
                  }
                  if (translation.status === "loading") {
                    return (
                      <span className="line-translation loading" role="status">
                        Translating…
                      </span>
                    );
                  }
                  return (
                    <button
                      type="button"
                      className="line-translation retry"
                      onClick={() => ensureTranslation(text, true)}
                    >
                      Translation unavailable · Retry
                    </button>
                  );
                })()}
              </span>
            </div>
          ))}
        </main>
      )}

      {playerSettingsOpen && (
        <>
          <div
            className="drawer-backdrop"
            aria-hidden="true"
            onClick={() => setPlayerSettingsOpen(false)}
          />
          <section className="drawer player-settings" role="dialog" aria-modal="true" aria-label="Player settings">
            <div className="player-settings-head">
              <h2 className="drawer-title">Player settings</h2>
              <button
                type="button"
                className="icon-btn"
                aria-label="Close player settings"
                onClick={() => setPlayerSettingsOpen(false)}
              >
                <Icon name="x" />
              </button>
            </div>
            <div className="player-settings-body">
              <section className="player-settings-section" aria-label="Playback mode">
                <h3>Audio</h3>
                <div className="playback-mode" role="group" aria-label="Episode audio mode">
                  <button
                    type="button"
                    className={!condensed.enabled ? "on" : ""}
                    aria-pressed={!condensed.enabled}
                    onClick={() => setCondensedPlayback(api, false)}
                  >
                    Full episode
                  </button>
                  <button
                    type="button"
                    className={condensed.enabled ? "on" : ""}
                    aria-pressed={condensed.enabled}
                    onClick={() => setCondensedPlayback(api, true)}
                  >
                    Dialogue only
                  </button>
                </div>
                <p className="playback-mode-hint">
                  {condensed.enabled
                    ? "Skips long stretches without subtitles."
                    : "Includes music, ambience, and other non-subtitled audio."}
                </p>
              </section>

              <section className="player-settings-section" aria-label="Transcript display">
                <h3>Transcript</h3>
                {translationTarget ? (
                  <label className="player-setting-toggle">
                    <span>
                      <strong>Show translations</strong>
                      <small>Display an English translation below each subtitle thought.</small>
                    </span>
                    <input
                      aria-label="Show translations"
                      role="switch"
                      type="checkbox"
                      checked={showTranslations}
                      onChange={(event) => setShowTranslations(event.target.checked)}
                    />
                  </label>
                ) : (
                  <p className="player-settings-note">
                    Translations are hidden for English audio.
                  </p>
                )}
                {annotated.size > 0 && (
                  <div className="transcript-tools">
                    <button
                      type="button"
                      className={["chip", furigana ? "on" : ""].filter(Boolean).join(" ")}
                      aria-pressed={furigana}
                      onClick={() => setFurigana((v) => !v)}
                    >
                      Furigana
                    </button>
                    <button
                      type="button"
                      className={["chip", wordColor ? "on" : ""].filter(Boolean).join(" ")}
                      aria-pressed={wordColor}
                      onClick={() => setWordColor((v) => !v)}
                    >
                      Colors
                    </button>
                  </div>
                )}
                {studyError && <p className="player-settings-note" role="status">{studyError} <button className="linklike" onClick={() => setStudyRevision((n) => n + 1)}>Retry word tools</button></p>}
              </section>

              <TargetWordsPanel source={`capture:${episode.captureId ?? episode.id}`} title={episode.show ? `${episode.show}/${episode.title}` : episode.id} lang={episode.lang ?? appLang} playing={playing} onTargets={setTargetWords}/>

              <section className="player-settings-section player-settings-actions" aria-label="Episode actions">
                <button type="button" onClick={() => { setPlayerSettingsOpen(false); onSynthesis(); }}>
                  <Icon name="book" size={18} /> Study report
                </button>
                {daemonBacked && episode.takeCount > 1 && onTakes && (
                  <button type="button" onClick={() => { setPlayerSettingsOpen(false); onTakes(); }}>
                    <Icon name="copies" size={18} /> Choose capture
                  </button>
                )}
              </section>
            </div>
          </section>
        </>
      )}

      {definition && (
        <div className="def-backdrop" onClick={closeDefinition}>
          <div className="def-sheet" role="dialog" aria-modal="true" aria-label={`Definition of ${definition.term}`} onClick={(e) => e.stopPropagation()}>
            <div className="def-head">
              <span className="def-term">{definition.term}</span>
              <button autoFocus className="icon-btn" aria-label="Close" onClick={closeDefinition}>
                <Icon name="x" />
              </button>
            </div>
            <div className="def-quote-card">
              <div className="def-quote-copy">
                <p lang={sourceLang}>{definition.sentence.text}</p>
                {translationTarget && (() => {
                  const translation = translations.get(definition.sentence.text);
                  if (translation?.status === "ready") {
                    return <p className="def-translation" lang="en">{translation.text}</p>;
                  }
                  if (translation?.status === "error") {
                    return (
                      <button
                        type="button"
                        className="def-translation-retry"
                        onClick={() => ensureTranslation(definition.sentence.text, true)}
                      >
                        Translation unavailable · Retry
                      </button>
                    );
                  }
                  return (
                    <p className="def-translation loading" role="status">
                      Translating sentence…
                    </p>
                  );
                })()}
              </div>
              <button
                type="button"
                className="def-quote-play"
                aria-label="Play this subtitle"
                onClick={() => playSentencePreview(definition.line)}
              >
                <Icon name="play" size={20} />
              </button>
            </div>
            {definition.loading && <p className="def-status">Looking up…</p>}
            {definition.error && <p role="alert">Dictionary unavailable. Close this sheet and tap the word to retry.</p>}
            {!definition.loading && !definition.error && definition.entries.length === 0 && (
              <p className="def-status">No dictionary entry.</p>
            )}
            {definition.entries.map((entry, ei) => (
              <div key={ei} className="def-entry">
                <div className="def-forms">
                  {entry.kanji.length > 0 && <span className="def-kanji">{entry.kanji.join("、")}</span>}
                  {entry.readings.length > 0 && (
                    <span className="def-reading">{entry.readings.join("、")}</span>
                  )}
                </div>
                <ol className="def-senses">
                  {entry.senses.map((sense, si) => (
                    <li key={si}>
                      {sense.pos.length > 0 && <span className="def-pos">{sense.pos.join(", ")}</span>}
                      {sense.glosses.join("; ")}
                    </li>
                  ))}
                </ol>
              </div>
            ))}
            {definition.offline && (
              <p className="def-source" role="status">From your offline Japanese dictionary · JMdict / EDRDG</p>
            )}
            {definition.metadata && (
              <div className="def-metadata">
                {definition.metadata.common && <p>Common word · JMdict</p>}
                {definition.metadata.frequencyBand && (
                  <p>Newspaper frequency band: {definition.metadata.frequencyBand.min.toLocaleString()}–{definition.metadata.frequencyBand.max.toLocaleString()}</p>
                )}
                {definition.metadata.kanjiLevels.length > 0 && (
                  <p>Unofficial kanji JLPT: {definition.metadata.kanjiLevels.map((level) => `${level.kanji} N${level.level}`).join(" · ")}</p>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      <footer className="controls">
        <div className="seek-row">
          <span>{formatDuration(currentMs)}</span>
          <input
            type="range"
            min={0}
            max={Math.max(1, Math.round(displayedDurationMs))}
            value={Math.min(Math.round(currentMs), Math.round(displayedDurationMs))}
            onChange={(e) => seekToMs(Number(e.currentTarget.value))}
            aria-label="Seek"
          />
          <span>{formatDuration(displayedDurationMs)}</span>
        </div>
        <div className="buttons-row">
          <button className="speed-btn" onClick={cycleSpeed} aria-label="Playback speed">
            {speed.toFixed(2).replace(/0$/, "")}×
          </button>
          <button className="ctl-btn" onClick={goPrev} aria-label="Previous line">
            <Icon name="skip-back" size={22} />
          </button>
          <button className="ctl-btn play-btn" onClick={togglePlay} aria-label={playing ? "Pause" : "Play"}>
            <Icon name={playing ? "pause" : "play"} size={28} />
          </button>
          <button className="ctl-btn" onClick={goNext} aria-label="Next line">
            <Icon name="skip-forward" size={22} />
          </button>
          <SleepTimerControl audioRef={audioRef} />
        </div>
      </footer>

      </div>
    </>
  );
}

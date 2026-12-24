import { flushSync } from "react-dom";
import { PlaybackHandoff, playbackFailure } from "../lib/playbackHandoff";
import type { TargetWord } from "../lib/targets";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { resolveAudioUrl, resolveSidecar } from "../lib/audioSource";
import { trackAnalyticsEvent } from "../lib/analytics";
import type { LibraryEpisode } from "../lib/driveLibrary";
import { formatDuration } from "../lib/format";
import { describeError } from "../lib/api";
import { daemonApi as api, drainSoon, positions, queue } from "../lib/instances";
import { useAppLang } from "../lib/appLang";
import { useEngagementClock } from "../lib/useEngagementClock";
import { PlaybackTracker } from "../lib/playbackTracker";
import { SpeechAccumulator } from "../lib/speechStats";
import { holdSelfAudio } from "../lib/selfAudio";
import { markEpisodeOpen } from "../lib/openEpisodes";
import { skipTarget, useCondensedPlayback } from "../lib/condensedPlayback";
import { resumePositionMs } from "../lib/playbackPosition";
import { wordClass } from "../lib/annotation";
import { showOf } from "../lib/episodeDisplay";
import { nowPlayingMeta } from "../lib/nowPlayingMeta";
import { youtubeThumbnail } from "../lib/showTile";
import { usePoster } from "../lib/usePoster";
import { findActiveLineIndex, nextLineStart, prevLineStart } from "../lib/sidecarSync";
import type {
  AnnotatedToken,
  DictEntry,
  Sidecar,
  SidecarLine,
} from "../lib/types";

import TargetWordsPanel from "./TargetWordsPanel";
import Icon from "./Icon";

const SPEED_KEY = "savi.speed";
const FURIGANA_KEY = "savi.furigana";
const WORD_COLOR_KEY = "savi.wordColor";
const SPEEDS = [0.8, 0.9, 1.0, 1.1, 1.25, 1.5];
/** Pause auto-scroll for this long after the user scrubs the transcript. */
const USER_SCROLL_HOLD_MS = 3000;

export function relistenClockEnabled(reviewActive: boolean, visibilityState: DocumentVisibilityState) {
  return !reviewActive || visibilityState !== "visible";
}

export function pauseForCompetingReview(
  audio: Pick<HTMLAudioElement, "paused" | "pause"> | null,
  reviewActive: boolean,
): boolean {
  if (!reviewActive || audio === null || audio.paused) return false;
  audio.pause();
  return true;
}

export function previewStartPositionMs(savedMs: number | null, durationMs: number): number {
  return resumePositionMs(savedMs, durationMs);
}

export function dismissPlayer(
  audio: Pick<
    HTMLAudioElement,
    "currentTime" | "ended" | "pause" | "readyState"
  > | null,
  episodeId: string,
  save: (episodeId: string, positionMs: number) => void,
  dismiss?: () => void,
) {
  if (audio && audio.readyState >= 1 && !audio.ended) {
    save(episodeId, audio.currentTime * 1000);
  }
  audio?.pause();
  dismiss?.();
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
  /** Render as the fixed bottom MINI BAR instead of the full screen. The
   *  <audio> element and every tracking hook (playback tracker, engagement
   *  clock, heard-event stream, drive-reclaim guard, media session) stay
   *  mounted either way — that persistence is the whole feature: leaving the
   *  player no longer stops the audio, it shrinks it. */
  minimized?: boolean;
  /** Review owns foreground audio and engagement while its page is visible. */
  reviewActive?: boolean;
  /** The show-grid key this episode was opened under (`nowPlaying.showKey`) —
   *  lets the lock screen reuse the SAME poster cache the grid populated. */
  showKey?: string;
  /** Opening a preview alone must never download audio or stop the owner. */
  preview?: boolean;
  onPlayRequest?(startMs: number): void;
  handoff?: PlaybackHandoff;
  covered?: boolean;
  /** Leave room under the controls for another episode's mini bar (a preview
   *  rendered while the owner plays). */
  footerInset?: boolean;
  /** The mini bar sits beside the shell's sidebar on wide viewports; on the
   *  sidebar-less episode views it spans the width instead. */
  withSidebar?: boolean;
  onBack(): void;
  /** Mini bar tap → reopen the full player view. */
  onExpand?(): void;
  /** Mini bar ✕ → unload the player entirely (pauses via unmount cleanup). */
  onDismiss?(): void;
  onSynthesis(): void;
  onTakes?(): void;
}

export default function PlayerView({
  episode,
  minimized = false,
  reviewActive = false,
  showKey,
  preview = false,
  onPlayRequest,
  handoff: sharedHandoff,
  covered = false,
  footerInset = false,
  withSidebar = false,
  onBack,
  onExpand,
  onDismiss,
  onSynthesis,
  onTakes,
}: Props) {
  const [targetWords, setTargetWords] = useState<TargetWord[]>([]);
  const targetLemmas = new Set(targetWords.map(word => word.lemma));
  const [sidecar, setSidecar] = useState<Sidecar | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(storedSpeed);
  const [currentMs, setCurrentMs] = useState(() =>
    preview ? previewStartPositionMs(positions.load(episode.id), episode.durationMs) : 0,
  );
  const [durationMs, setDurationMs] = useState(episode.durationMs);
  const [flagged, setFlagged] = useState<ReadonlySet<number>>(new Set<number>());
  // Furigana + word-status coloring (Japanese episodes with an analyzer).
  const [annotated, setAnnotated] = useState<ReadonlyMap<number, AnnotatedToken[]>>(new Map());
  const [furigana, setFurigana] = useState(() => storedBool(FURIGANA_KEY, true));
  const [wordColor, setWordColor] = useState(() => storedBool(WORD_COLOR_KEY, true));
  // Tap-to-define popup: the looked-up term + its dictionary entries.
  const [definition, setDefinition] = useState<{
    term: string;
    loading: boolean;
    entries: DictEntry[];
  } | null>(null);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [localHandoff] = useState(() => new PlaybackHandoff());
  const handoff = sharedHandoff ?? localHandoff;
  const [notice, setNotice] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [sourceAttempt, retrySource] = useState(0);
  const playAttempt = useRef(0);
  const sourceFailed = useRef(false);
  const reviewing = useRef(reviewActive);
  useLayoutEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (!preview) handoff.owner = audio;
    return () => {
      if (handoff.owner === audio) {
        handoff.cancel();
        handoff.owner = null;
      } else {
        handoff.cancel(audio);
      }
    };
  }, [handoff, preview]);
  useLayoutEffect(() => {
    const audio = audioRef.current;
    return () => {
      if (audio && !audio.paused) audio.pause();
    };
  }, []);
  useLayoutEffect(() => {
    reviewing.current = reviewActive;
    if (reviewActive || covered) {
      playAttempt.current++;
      handoff.cancel();
    }
    pauseForCompetingReview(audioRef.current, reviewActive);
  }, [handoff, reviewActive, covered]);
  const appLang = useAppLang();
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
    // Visible Review owns the foreground engagement clock. A mini player on
    // any other page remains relistening, and hidden playback remains
    // relistening if the user started it before opening Review.
    enabled: () =>
      !preview && relistenClockEnabled(reviewActive, document.visibilityState),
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
  const userScrollAtRef = useRef(0);
  // Resume-at-position bookkeeping: whether we've already restored this mount,
  // and the wall-clock of the last throttled position save.
  const restoredRef = useRef(false);
  const lastSaveRef = useRef(0);
  // Playback clock + seek-readiness machine.
  const rafRef = useRef<number | null>(null);
  const sampleAtRef = useRef(0); // wall-clock of the last throttled currentMs update
  const pendingSeekRef = useRef<number | null>(null); // a seek requested before metadata loaded

  // The <audio> src resolves per source: a daemon URL, the SW-proxied Drive
  // URL, or (no SW) a blob URL that must be revoked on unmount.
  const [audioSrc, setAudioSrc] = useState<string | null>(null);
  const needsSource = !preview || preparing;
  const direct = preparing && episode.source === "daemon";
  useEffect(() => {
    if (!needsSource || direct) return;
    let revoke: (() => void) | undefined;
    sourceFailed.current = false;
    const controller = new AbortController();
    const audio = audioRef.current;
    const loading = audio && preparing ? {
      audio,
      cancel() {
        controller.abort();
        setPreparing(false);
      },
    } : undefined;
    if (loading) handoff.preparing = loading;
    const finish = () => {
      if (handoff.preparing === loading) handoff.preparing = undefined;
    };
    resolveAudioUrl(episode, controller.signal)
      .then((resolved) => {
        finish();
        if (controller.signal.aborted) {
          resolved.revoke?.();
          return;
        }
        revoke = resolved.revoke;
        setAudioSrc(resolved.url);
      })
      .catch((e: unknown) => {
        finish();
        if (controller.signal.aborted) return;
        setPreparing(false);
        sourceFailed.current = true;
        setNotice(describeError(e));
      });
    return () => {
      finish();
      controller.abort();
      revoke?.();
    };
  }, [episode, needsSource, direct, handoff, preparing, sourceAttempt]);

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
    // Engaged time (SV-21). Sampled here as well as on the clock's own
    // interval: backgrounded audio is the whole point of `relisten`, and iOS
    // Safari can freeze a hidden tab's timers while the media pipeline keeps
    // firing. Extra ticks are free — credit comes from the delta, not the count.
    engagement.sample();
    const tMs = audio.currentTime * 1000;
    // Play-time condensation: jump long non-dialogue stretches when the
    // toggle is on. Runs off the same sample loop as everything else, so it
    // also works in a backgrounded tab (timeupdate keeps firing while audio
    // plays). Guarded on `playing` so scrubbing a paused episode never
    // fights the user's finger.
    if (condensedRef.current && !audio.paused && !audio.ended) {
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
      if (now - lastSaveRef.current > 5000) {
        lastSaveRef.current = now;
        positions.save(episode.id, tMs);
      }
    }
  }, [episode.id, updatePositionState]);

  const handleTimeUpdate = useCallback(() => sample(), [sample]);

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

  useEffect(() => {
    const audio = audioRef.current;
    if (audio) audio.playbackRate = speed;
    try {
      localStorage.setItem(SPEED_KEY, String(speed));
    } catch {
      // private-mode storage failure is fine — speed just won't persist
    }
  }, [speed]);

  // ── Annotated lines (furigana + bucket coloring) ───────────────────────
  // Enhances the transcript when the episode language has an analyzer; any
  // failure (no analyzer for the language, offline) falls back to plain text.
  // Daemon-only: a Drive-sourced episode has no daemon to annotate against, so
  // it falls back to plain text (dict tap-to-define is likewise disabled).
  const daemonBacked = episode.source === "daemon";
  useEffect(() => {
    if (!daemonBacked) {
      setAnnotated(new Map());
      return;
    }
    let cancelled = false;
    api
      .getAnnotated(episode.id)
      .then((r) => {
        if (!cancelled) setAnnotated(new Map(r.lines.map((l) => [l.index, l.tokens])));
      })
      .catch(() => {
        if (!cancelled) setAnnotated(new Map());
      });
    return () => {
      cancelled = true;
    };
  }, [episode.id, daemonBacked]);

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

  // ── Resume-at-position persistence ─────────────────────────────────────
  // Save the current offset when the page is hidden/closed/refreshed or the
  // player unmounts, so a reload resumes here. React unmount cleanup does NOT
  // run on a hard browser refresh — exactly the case to cover — hence the
  // pagehide + visibilitychange listeners.
  useEffect(() => {
    if (preview) return; // nothing played, nothing to remember
    // React detaches the ref before passive cleanup on owner replacement.
    const audio = audioRef.current;
    const persist = () => {
      if (audio && audio.readyState >= 1 && !audio.ended) {
        positions.save(episode.id, audio.currentTime * 1000);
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
  }, [episode.id, preview]);

  // ── Controls ───────────────────────────────────────────────────────────
  const seekToMs = useCallback(
    (ms: number) => {
      // Optimistic UI update regardless of readiness.
      setCurrentMs(ms);
      setActiveIndex(findActiveLineIndex(linesRef.current, ms));
      const audio = audioRef.current;
      // After Play, a later seek must also reach the pending audio.
      if (!audio || (preview && !handoff.isSwitching(audio))) return;
      // Setting currentTime before metadata is loaded silently no-ops / clamps
      // in most browsers; defer the seek to onLoadedMetadata when not ready.
      if (audio.readyState >= 1 /* HAVE_METADATA */) {
        pendingSeekRef.current = null;
        restoredRef.current = true;
        audio.currentTime = ms / 1000;
        if (!preview) updatePositionState();
      } else {
        pendingSeekRef.current = ms;
      }
    },
    [preview, handoff, updatePositionState]
  );

  const previewMs = preview ? currentMs : null;
  const linePosition = useCallback(
    () => previewMs ?? (audioRef.current?.currentTime ?? 0) * 1000,
    [previewMs],
  );

  const goPrev = useCallback(() => {
    const t = prevLineStart(linesRef.current, linePosition());
    if (t !== null) seekToMs(t);
  }, [seekToMs, linePosition]);

  const goNext = useCallback(() => {
    const t = nextLineStart(linesRef.current, linePosition());
    if (t !== null) seekToMs(t);
  }, [seekToMs, linePosition]);

  const playAudio = useCallback((audio: HTMLAudioElement) => {
    if (reviewing.current) return;
    handoff.playEpisode();
    const attempt = ++playAttempt.current;
    setNotice(null);
    if (sourceFailed.current) {
      retrySource(n => n + 1);
      return;
    }
    if (audio.error) audio.load();
    void audio.play().catch((reason: unknown) => {
      if (attempt !== playAttempt.current || audio !== audioRef.current)
        return;
      const message = playbackFailure(reason);
      if (message) setNotice(old => old ?? message);
    });
  }, [handoff]);

  const togglePlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio || reviewing.current || covered) return;
    if (!preview) {
      if (audio.paused) playAudio(audio);
      else audio.pause();
      return;
    }
    if (switching) {
      handoff.cancel(audio);
      return;
    }
    setNotice(null);
    if (!audioSrc) {
      if (episode.source !== "daemon") {
        // Token minting or a full Drive download can outlive activation.
        // Keep the owner playing until a second, explicit press.
        setPreparing(true);
        return;
      }
      // A local URL is synchronous. Mount its source in this gesture.
      flushSync(() => {
        setPreparing(true);
        setAudioSrc(api.audioUrl(episode.id));
      });
    }
    if (audio.error) audio.load();
    if (audio.readyState >= 1) {
      pendingSeekRef.current = null;
      restoredRef.current = true;
      audio.currentTime = currentMs / 1000;
    } else {
      pendingSeekRef.current = currentMs;
    }
    setSwitching(true);
    handoff.start(
      audio,
      () => {
        setSwitching(false);
        setPlaying(true);
        startClock();
        holdAudible();
        onPlayRequest?.(currentMs);
      },
      (reason) => {
        setSwitching(false);
        const message = playbackFailure(reason);
        if (message) setNotice(old => old ?? message);
      },
    );
  }, [
    audioSrc, covered, currentMs, episode, handoff, onPlayRequest, playAudio,
    preview, startClock, switching,
  ]);

  const cycleSpeed = () =>
    setSpeed((s) => SPEEDS[(SPEEDS.indexOf(s) + 1) % SPEEDS.length]);

  const flagLine = (line: SidecarLine) => {
    // Flagging fans out per-lemma actions on the daemon (it needs the sidecar +
    // Known projection). A Drive-sourced episode has no daemon here, so a
    // daemon-bound flag would sit un-postable and block the ordered queue
    // drain — skip it. (Flag-from-Drive can revisit with a cloud flag route.)
    if (!daemonBacked) return;
    setFlagged((prev) => {
      const next = new Set(prev);
      next.add(line.index);
      return next;
    });
    void queue.enqueue("flag", { episodeId: episode.id, lineId: line.index }).then(drainSoon);
  };

  // ── Keyboard navigation (desktop dev convenience) ──────────────────────
  // Full view only: a minimized player quietly seeking under someone's arrow
  // keys while they browse Stats would be a haunting, not a convenience.
  useEffect(() => {
    if (minimized || covered) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (
        e.target instanceof Element &&
        e.target.closest(
          "input, textarea, select, button, a[href], [contenteditable], " +
            "[role='button'], [role='slider']",
        )
      ) return;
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
  }, [goPrev, goNext, togglePlay, minimized, covered]);

  // Artwork for the lock screen: the episode's own YouTube thumbnail where
  // the capture id carries one, else the show's TMDB art through the grid's
  // poster cache — a network request only when that cache is cold AND we know
  // both what to ask for (the label) and where to file it (the key).
  const artThumb = youtubeThumbnail(episode.captureId);
  // Use the same canonical fallback as the library: older/Drive episodes may
  // have no explicit `show` but still carry the show in their library path.
  const showLabel = showOf(episode);
  const showArt = usePoster(
    showKey ?? "",
    showLabel ?? "",
    artThumb === null && !!showKey && !!showLabel,
  );

  // ── Lock-screen / earbud controls ──────────────────────────────────────
  useEffect(() => {
    if (preview || !("mediaSession" in navigator)) return;
    const metadata = new MediaMetadata(
      nowPlayingMeta({
        episodeTitle: episode.title,
        sidecarTitle: sidecar?.title,
        show: showLabel,
        thumbUrl: artThumb,
        posterUrl: showArt?.posterUrl,
        backdropUrl: showArt?.backdropUrl,
      }),
    );
    const session = navigator.mediaSession;
    session.metadata = metadata;
    if (audioRef.current && !audioRef.current.paused)
      session.playbackState = "playing";
    // The OS can deliver a queued action after another player takes over.
    const actions: MediaSessionAction[] = [];
    const bind = (
      action: MediaSessionAction,
      handle: MediaSessionActionHandler,
    ) => {
      session.setActionHandler(action, (details) => {
        if (session.metadata === metadata) handle(details);
      });
      actions.push(action);
    };
    bind("play", () => {
      const audio = audioRef.current;
      if (audio) playAudio(audio);
    });
    bind("pause", () => {
      playAttempt.current++;
      handoff.cancel();
      audioRef.current?.pause();
    });
    // NOTE: M3 plans to repurpose nexttrack as the earbud-tap "flag" gesture.
    bind("previoustrack", goPrev);
    bind("nexttrack", goNext);
    // Lock-screen scrubber: a position the OS can render, and seek gestures.
    bind("seekbackward", (d) => {
      const audio = audioRef.current;
      if (audio) seekToMs(Math.max(0, (audio.currentTime - (d.seekOffset ?? 10)) * 1000));
    });
    bind("seekforward", (d) => {
      const audio = audioRef.current;
      if (audio) seekToMs((audio.currentTime + (d.seekOffset ?? 10)) * 1000);
    });
    bind("seekto", (d) => {
      if (typeof d.seekTime === "number") seekToMs(d.seekTime * 1000);
    });
    updatePositionState();
    return () => {
      if (session.metadata !== metadata) return;
      // On unmount React detaches the ref first. A poster update keeps it.
      if (!audioRef.current) session.playbackState = "none";
      session.metadata = null;
      for (const action of actions) session.setActionHandler(action, null);
    };
  }, [
    preview,
    sidecar,
    episode.title,
    showLabel,
    artThumb,
    showArt,
    goPrev,
    goNext,
    seekToMs,
    updatePositionState,
    playAudio,
    handoff,
  ]);

  // ── Auto-scroll to the active line ─────────────────────────────────────
  useEffect(() => {
    if (activeIndex < 0) return;
    if (Date.now() - userScrollAtRef.current < USER_SCROLL_HOLD_MS) return;
    lineElsRef.current.get(activeIndex)?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [activeIndex]);

  // Re-expanding from the mini bar re-renders the transcript from the top;
  // jump straight to the line that is playing (after the paint that creates
  // the line elements).
  useEffect(() => {
    if (minimized || activeIndex < 0) return;
    const raf = requestAnimationFrame(() => {
      lineElsRef.current.get(activeIndex)?.scrollIntoView({ block: "center" });
    });
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- expand-only jump
  }, [minimized]);

  const markUserScroll = () => {
    userScrollAtRef.current = Date.now();
  };

  // Tap a content word → look up its definition (the lemma, or the surface for
  // function words) and open the popup.
  const define = (token: AnnotatedToken) => {
    if (episode.lang == null || !daemonBacked) {
      return; // no language, or Drive-sourced (no daemon dictionary)
    }
    const term = token.lemma ?? token.text;
    setDefinition({ term, loading: true, entries: [] });
    api
      .getDict(episode.lang, term)
      .then((r) => setDefinition({ term, loading: false, entries: r.entries }))
      .catch(() => setDefinition({ term, loading: false, entries: [] }));
  };

  // Render a line as plain text, or — when the daemon annotated it — as
  // per-token spans with optional furigana (ruby) and word-status color.
  // Content words (with a lemma) are tappable for their definition.
  const renderLineText = (line: SidecarLine) => {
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
            onClick={() => define(t)}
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

  // ── Render ─────────────────────────────────────────────────────────────
  // One <audio> element for both shapes: it must never remount when the
  // player toggles between full-bleed and mini, or playback would restart.
  const audioEl = (
      <audio
        ref={audioRef}
        src={audioSrc ?? undefined}
        preload="metadata"
        onError={() => {
          // MediaError codes: 1 aborted, 2 network (auth/unreachable),
          // 3 decode, 4 src-not-supported (load refused). Name the code so a
          // playback bug report is diagnosable.
          const me = audioRef.current?.error;
          if (me?.code === 1) return;
          const names = [
            "", "", "network error", "decode error", "format error",
          ];
          const reason = names[me?.code ?? 0] || "try again";
          setNotice(`Audio unavailable (${reason})`);
        }}
        onTimeUpdate={preview ? undefined : handleTimeUpdate}
        onPlay={(e) => {
          if (preview) return;
          if (pauseForCompetingReview(e.currentTarget, reviewing.current)) {
            return;
          }
          if (e.currentTarget.paused) return;
          setPlaying(true);
          startClock();
          holdAudible();
          if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "playing";
        }}
        onPause={() => {
          if (preview) return;
          setPlaying(false);
          stopClock();
          releaseAudible();
          sample(); // capture the exact stop position
          if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "paused";
          const audio = audioRef.current;
          if (audio && !audio.ended) positions.save(episode.id, audio.currentTime * 1000);
        }}
        onEnded={() => {
          if (preview) return;
          setPlaying(false);
          stopClock();
          releaseAudible();
          if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "none";
          trackerRef.current?.flush();
          trackAnalyticsEvent({ event: "episode_playback_completed", properties: { source: episode.source } });
          // Finished — next open should start fresh, not resume at the credits.
          positions.clear(episode.id);
        }}
        onLoadedMetadata={(e) => {
          const audio = e.currentTarget;
          const durMs = audio.duration * 1000;
          setDurationMs(durMs);
          // Some browsers reset the rate on load() — reapply (ondoku gotcha).
          audio.playbackRate = speed;
          if (pendingSeekRef.current !== null) {
            // A user seek that arrived before metadata was ready — apply it now.
            audio.currentTime = pendingSeekRef.current / 1000;
            pendingSeekRef.current = null;
            restoredRef.current = true;
          } else if (preview) {
            return;
          } else if (!restoredRef.current) {
            // Otherwise resume where this episode was left off (once per mount).
            restoredRef.current = true;
            const target = resumePositionMs(positions.load(episode.id), durMs);
            if (target > 0) {
              audio.currentTime = target / 1000;
              setCurrentMs(target);
            }
          }
          if (!preview) updatePositionState();
        }}
        onDurationChange={(e) => {
          if (Number.isFinite(e.currentTarget.duration)) {
            setDurationMs(e.currentTarget.duration * 1000);
            if (!preview) updatePositionState();
          }
        }}
      />
  );

  if (minimized) {
    return (
      <>
        {audioEl}
        <div
          className={
            // Under the shell the bar clears the bottom tab bar; on the
            // sidebar-less episode views there is no tab bar, so it hugs the
            // bottom edge instead of floating over the preview's controls.
            "fixed inset-x-2 z-40 md:bottom-3 md:right-3 " +
            (withSidebar
              ? "bottom-[calc(64px+env(safe-area-inset-bottom))] md:left-[15rem]"
              : "bottom-[calc(8px+env(safe-area-inset-bottom))] md:left-2")
          }
        >
        <div className="relative flex items-center gap-2 overflow-hidden rounded-card border border-border bg-surface/95 px-3 py-2 shadow-lg backdrop-blur">
          <button
            type="button"
            onClick={onExpand}
            className="flex min-w-0 flex-1 flex-col text-left"
            aria-label="Open the player"
          >
            <span className="truncate text-sm font-medium">{sidecar?.title ?? episode.title}</span>
            <span
              role={notice ? "status" : undefined}
              className="truncate text-xs tabular-nums text-muted"
            >
              {notice ?? (
                <>{formatDuration(currentMs)} / {formatDuration(durationMs)}</>
              )}
            </span>
          </button>
          <button
            type="button"
            onClick={togglePlay}
            disabled={reviewActive}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent text-sm text-accent-ink"
            aria-label={reviewActive ? "Playback paused during Review" : playing ? "Pause" : "Play"}
          >
            <Icon name={playing ? "pause" : "play"} size={18} />
          </button>
          <button
            type="button"
            onClick={() => {
              // Persist synchronously before the external-store update
              // unmounts this component; cleanup timing must not decide
              // whether the user's last position survives.
              dismissPlayer(audioRef.current, episode.id, positions.save.bind(positions), onDismiss);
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
              width: durationMs > 0 ? `${Math.min(100, (currentMs / durationMs) * 100)}%` : 0,
            }}
          />
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      {audioEl}
      <div className="screen" inert={covered}>
      <header className="topbar">
        <button className="icon-btn" aria-label="Back" onClick={onBack}>
          ‹
        </button>
        <h1 className="topbar-title">{sidecar?.title ?? episode.title}</h1>
        {daemonBacked && episode.takeCount > 1 && onTakes && (
          <button className="icon-btn takes-hdr" aria-label="Takes — choose which capture to keep" onClick={onTakes}>
            <Icon name="copies" />
          </button>
        )}
        {/* Synthesis is a daemon Level-2 projection — unavailable for a
            Drive-sourced episode (no local daemon to compute it). */}
        {daemonBacked && (
          <button className="icon-btn synthesis-btn" aria-label="Synthesis report" onClick={onSynthesis}>
            <Icon name="book" />
          </button>
        )}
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
        <main className="transcript" onTouchMove={markUserScroll} onWheel={markUserScroll}>
          <TargetWordsPanel source={`capture:${episode.captureId ?? episode.id}`} title={episode.show ? `${episode.show}/${episode.title}` : episode.id} lang={episode.lang ?? appLang} playing={playing} onTargets={setTargetWords}/>
          {annotated.size > 0 && (
            <div className="transcript-tools">
              <button
                className={["chip", furigana ? "on" : ""].filter(Boolean).join(" ")}
                aria-pressed={furigana}
                onClick={() => setFurigana((v) => !v)}
              >
                Furigana
              </button>
              <button
                className={["chip", wordColor ? "on" : ""].filter(Boolean).join(" ")}
                aria-pressed={wordColor}
                onClick={() => setWordColor((v) => !v)}
              >
                Colors
              </button>
            </div>
          )}
          <p className="transcript-hint">Tap a word for its meaning · tap the time to flag the line.</p>
          {sidecar.lines.map((line, i) => (
            <div
              key={line.index}
              ref={(el) => {
                if (el) lineElsRef.current.set(i, el);
                else lineElsRef.current.delete(i);
              }}
              className={[
                "line",
                i === activeIndex ? "active" : "",
                flagged.has(line.index) ? "flagged" : "",
              ]
                .filter(Boolean)
                .join(" ")}
            >
              <button
                className="line-time"
                onClick={() => flagLine(line)}
                aria-label="Flag this line for review"
              >
                {formatDuration(line.startMs)}
              </button>
              <span className="line-text">{renderLineText(line)}</span>
              {flagged.has(line.index) && (
                <span className="line-flag" aria-label="Flagged">
                  <Icon name="flag" size={16} />
                </span>
              )}
            </div>
          ))}
        </main>
      )}

      {definition && (
        <div className="def-backdrop" onClick={() => setDefinition(null)}>
          <div className="def-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="def-head">
              <span className="def-term">{definition.term}</span>
              <button className="icon-btn" aria-label="Close" onClick={() => setDefinition(null)}>
                <Icon name="x" />
              </button>
            </div>
            {definition.loading && <p className="def-status">Looking up…</p>}
            {!definition.loading && definition.entries.length === 0 && (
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
          </div>
        </div>
      )}

      <footer
        className="controls"
        style={footerInset ? { marginBottom: "calc(72px + env(safe-area-inset-bottom))" } : undefined}
      >
        {(notice || (preview && preparing && !direct && !switching)) && (
          <div className="playback-notice" role="status">
            {notice ??
              (audioSrc ? "Tap Play to switch episodes" : "Loading audio…")}
          </div>
        )}
        <div className="seek-row">
          <span>{formatDuration(currentMs)}</span>
          <input
            type="range"
            min={0}
            max={Math.max(1, Math.round(durationMs))}
            value={Math.min(Math.round(currentMs), Math.round(durationMs))}
            onChange={(e) => seekToMs(Number(e.currentTarget.value))}
            aria-label="Seek"
          />
          <span>{formatDuration(durationMs)}</span>
        </div>
        <div className="buttons-row">
          <button className="speed-btn" onClick={cycleSpeed} aria-label="Playback speed">
            {speed.toFixed(2).replace(/0$/, "")}×
          </button>
          <button className="ctl-btn" onClick={goPrev} aria-label="Previous line">
            <Icon name="skip-back" size={22} />
          </button>
          <button
            className="ctl-btn play-btn"
            onClick={togglePlay}
            disabled={preview && preparing && !audioSrc}
            aria-label={
              switching ? "Cancel playback" : playing ? "Pause" : "Play"
            }
          >
            <Icon name={playing || switching ? "pause" : "play"} size={28} />
          </button>
          <button className="ctl-btn" onClick={goNext} aria-label="Next line">
            <Icon name="skip-forward" size={22} />
          </button>
          <span className="speed-btn spacer" aria-hidden="true" />
        </div>
      </footer>

      </div>
    </>
  );
}

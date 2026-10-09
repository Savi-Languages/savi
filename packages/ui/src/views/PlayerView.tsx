import type { TargetWord } from "../lib/targets";
import { useCallback, useEffect, useRef, useState } from "react";
import { primeServiceWorkerToken, resolveAudioUrl, resolveSidecar } from "../lib/audioSource";
import { recoveryPositionMs, shouldAutoRecover } from "../lib/audioRecovery";
import { trackAnalyticsEvent } from "../lib/analytics";
import { episodeKey, type LibraryEpisode } from "../lib/driveLibrary";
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
import { resumePositionMs, type StoredPosition } from "../lib/playbackPosition";
import { wordClass } from "../lib/annotation";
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
  onBack(): void;
  onSynthesis(): void;
  onTakes?(): void;
}

export default function PlayerView({ episode, onBack, onSynthesis, onTakes }: Props) {
  const [targetWords, setTargetWords] = useState<TargetWord[]>([]);
  const targetLemmas = new Set(targetWords.map(word => word.lemma));
  const [sidecar, setSidecar] = useState<Sidecar | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Kept apart from `error` (transcript/source resolution) so recovering the
  // <audio> element can clear ITS failure without hiding a sidecar failure.
  const [audioError, setAudioError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(storedSpeed);
  const [currentMs, setCurrentMs] = useState(0);
  const currentMsRef = useRef(0);
  currentMsRef.current = currentMs;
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
    playing: () => {
      const a = audioRef.current;
      return a !== null && !a.paused && !a.ended && a.readyState >= 2;
    },
    // Sitting on a loaded-but-unstarted episode, or on one that has finished,
    // is not relistening — even with the tab focused and the mouse moving.
    everPlayed: () => (audioRef.current?.played.length ?? 0) > 0,
    ended: () => audioRef.current?.ended ?? false,
    // The witness for a screen-off phone, whose timers and timeupdate can sit
    // tens of seconds apart while the audio plays on (SV-59).
    mediaTimeMs: () => {
      const a = audioRef.current;
      return a ? a.currentTime * 1000 : undefined;
    },
    playbackRate: () => audioRef.current?.playbackRate ?? 1,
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
  // Resume-at-position bookkeeping. The resume point is keyed on the episode's
  // durable identity, so its Drive copy and the other device share it.
  const posKey = episodeKey(episode);
  // Whether this mount has applied a resume point to the element yet.
  const restoredRef = useRef(false);
  // The cross-device answer (newer of local + cloud): `undefined` while the
  // cloud read is in flight, then the row (or null = nothing stored).
  const resolvedRef = useRef<StoredPosition | null | undefined>(undefined);
  // Where the local restore put the playhead, so a late cloud answer can tell
  // whether the listener has since moved on (then the cloud must not yank it).
  const restoreAnchorRef = useRef(0);
  // The listener seeked themselves — their choice beats any late cloud answer.
  const userSeekedRef = useRef(false);
  // Saving is armed only once the listener PLAYS or SEEKS. Merely opening an
  // episode (or backing out before metadata loads, at 0:00) must never write:
  // that would stamp a stale or zero position with a fresh clock and clobber
  // the newer one another device left in the cloud.
  const dirtyRef = useRef(false);
  // Wall-clock of the last throttled local save.
  const lastSaveRef = useRef(0);
  // Playback clock + seek-readiness machine.
  const rafRef = useRef<number | null>(null);
  const sampleAtRef = useRef(0); // wall-clock of the last throttled currentMs update
  const pendingSeekRef = useRef<number | null>(null); // a seek requested before metadata loaded
  // Whether the user wants sound: set by play, cleared by a real pause. An
  // erroring element fires no pause, so this survives into the recovery.
  const wantPlayRef = useRef(false);
  const autoRecoverAtRef = useRef<number | null>(null);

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
      if (dirtyRef.current && now - lastSaveRef.current > 5000) {
        lastSaveRef.current = now;
        positions.save(posKey, tMs, audio.duration * 1000);
      }
    }
  }, [posKey, updatePositionState]);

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
  // Save the current offset — locally, and flushed to the cloud — when the
  // page is hidden, frozen, or closed, or the player unmounts, so a reload
  // (or the other device) resumes here. React unmount cleanup does NOT run
  // when the browser kills the page — exactly the case to cover — hence the
  // page-lifecycle listeners. `freeze` is the last event Chrome on Android
  // fires before it discards a background tab to reclaim memory (SV-59); a
  // screen-off phone also keeps saving from the timeupdate-driven sample loop
  // while audio plays, so an abrupt kill loses at most one tick.
  useEffect(() => {
    const persist = (keepalive: boolean) => {
      const audio = audioRef.current;
      if (!dirtyRef.current || !audio || audio.ended) return;
      positions.save(posKey, audio.currentTime * 1000, audio.duration * 1000, { flush: true, keepalive });
    };
    const onLeave = () => persist(true);
    const onVisibility = () => {
      if (document.visibilityState === "hidden") persist(true);
    };
    window.addEventListener("pagehide", onLeave);
    document.addEventListener("freeze", onLeave);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      persist(false);
      window.removeEventListener("pagehide", onLeave);
      document.removeEventListener("freeze", onLeave);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [posKey]);

  // ── Cross-device resume ────────────────────────────────────────────────
  // Apply the resolved (newer of local + cloud) resume point if it arrives
  // after metadata. The local copy was already applied at metadata time, so
  // this only moves the playhead when another device left it elsewhere — and
  // never once the listener has seeked or played on past the restore point.
  const applyResolved = useCallback(() => {
    const audio = audioRef.current;
    const resolved = resolvedRef.current;
    if (!audio || resolved === undefined || !restoredRef.current) return;
    if (userSeekedRef.current || pendingSeekRef.current !== null) return;
    const nowMs = audio.currentTime * 1000;
    if (Math.abs(nowMs - restoreAnchorRef.current) > 10_000) return;
    const target = resumePositionMs(resolved?.positionMs ?? null, audio.duration * 1000);
    if (Math.abs(target - nowMs) < 1000) return;
    audio.currentTime = target / 1000;
    restoreAnchorRef.current = target;
    setCurrentMs(target);
    setActiveIndex(findActiveLineIndex(linesRef.current, target));
    updatePositionState();
  }, [updatePositionState]);

  useEffect(() => {
    let cancelled = false;
    resolvedRef.current = undefined;
    void positions.resolve(posKey, episode.id).then((p) => {
      if (cancelled) return;
      resolvedRef.current = p;
      applyResolved();
    });
    return () => {
      cancelled = true;
    };
  }, [posKey, episode.id, applyResolved]);

  // ── Controls ───────────────────────────────────────────────────────────
  const seekToMs = useCallback(
    (ms: number) => {
      const audio = audioRef.current;
      if (!audio) return;
      userSeekedRef.current = true;
      dirtyRef.current = true;
      // Optimistic UI update regardless of readiness.
      setCurrentMs(ms);
      setActiveIndex(findActiveLineIndex(linesRef.current, ms));
      // Setting currentTime before metadata is loaded silently no-ops / clamps
      // in most browsers; defer the seek to onLoadedMetadata when not ready.
      if (audio.readyState >= 1 /* HAVE_METADATA */) {
        audio.currentTime = ms / 1000;
        updatePositionState();
      } else {
        pendingSeekRef.current = ms;
      }
    },
    [updatePositionState]
  );

  const goPrev = useCallback(() => {
    const t = prevLineStart(linesRef.current, (audioRef.current?.currentTime ?? 0) * 1000);
    if (t !== null) seekToMs(t);
  }, [seekToMs]);

  const goNext = useCallback(() => {
    const t = nextLineStart(linesRef.current, (audioRef.current?.currentTime ?? 0) * 1000);
    if (t !== null) seekToMs(t);
  }, [seekToMs]);

  // Reload a failed <audio> element in place: re-hand the service worker its
  // Drive token (a killed worker forgets it — see swDriveToken.ts), `load()`
  // again, and resume where it was. Without this an errored element stays
  // errored and every play() rejects with NotSupportedError until remount.
  const recoverAudio = useCallback(
    async (andPlay: boolean) => {
      const audio = audioRef.current;
      if (!audio) return;
      const at = recoveryPositionMs(audio.currentTime * 1000, currentMsRef.current);
      setAudioError(null);
      try {
        await primeServiceWorkerToken();
      } catch {
        // The worker can still pull a token itself; let the load decide.
      }
      if (at !== null) pendingSeekRef.current = at;
      audio.load();
      if (andPlay) {
        await audio.play().catch((e: unknown) => {
          if (audio.error) return; // onError reports it
          const detail = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
          setAudioError(`Playback failed — ${detail}`);
        });
      }
    },
    [],
  );

  const togglePlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.error) {
      // An errored element can never play; reload it (a user gesture, so no
      // rate limit) instead of surfacing "no supported sources".
      wantPlayRef.current = true;
      void recoverAudio(true);
      return;
    }
    if (audio.paused) {
      wantPlayRef.current = true;
      void audio.play().catch((e: unknown) => {
        // A load failure surfaces through onError (which may recover it);
        // don't overwrite that with play()'s generic echo of it.
        if (audio.error) return;
        // Surface the REAL failure — a DOMException name like
        // NotAllowedError (autoplay policy) points straight at the cause.
        const detail = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
        setAudioError(`Playback failed — ${detail}`);
      });
    } else audio.pause();
  }, [recoverAudio]);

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
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement) return;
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
  }, [goPrev, goNext, togglePlay]);

  // ── Lock-screen / earbud controls ──────────────────────────────────────
  useEffect(() => {
    if (!("mediaSession" in navigator)) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: sidecar?.title ?? episode.title,
      artist: "savi",
    });
    navigator.mediaSession.setActionHandler("play", () => {
      // Resuming from the lock screen after a long pause is exactly when the
      // element is likeliest to have errored (worker killed, token expired).
      if (audioRef.current?.error) {
        wantPlayRef.current = true;
        void recoverAudio(true);
        return;
      }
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
  }, [sidecar, episode.title, goPrev, goNext, seekToMs, updatePositionState, recoverAudio]);

  // ── Auto-scroll to the active line ─────────────────────────────────────
  useEffect(() => {
    if (activeIndex < 0) return;
    if (Date.now() - userScrollAtRef.current < USER_SCROLL_HOLD_MS) return;
    lineElsRef.current.get(activeIndex)?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [activeIndex]);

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

  const shownError = error ?? audioError;

  // ── Render ─────────────────────────────────────────────────────────────
  return (
    <div className="screen">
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

      {shownError !== null && (
        <div className="center-state">
          <div>
            <p>Couldn't load the episode.</p>
            <p className="state-detail">{shownError}</p>
            <button
              className="primary-btn"
              onClick={() => {
                if (error !== null) setReloadNonce((n) => n + 1);
                // The transcript retry alone left a failed <audio> failed.
                if (audioError !== null) void recoverAudio(false);
              }}
            >
              Retry
            </button>
          </div>
        </div>
      )}

      {shownError === null && sidecar === null && <div className="center-state">Loading transcript…</div>}

      {shownError === null && sidecar !== null && (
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

      <footer className="controls">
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
          <button className="ctl-btn play-btn" onClick={togglePlay} aria-label={playing ? "Pause" : "Play"}>
            <Icon name={playing ? "pause" : "play"} size={28} />
          </button>
          <button className="ctl-btn" onClick={goNext} aria-label="Next line">
            <Icon name="skip-forward" size={22} />
          </button>
          <span className="speed-btn spacer" aria-hidden="true" />
        </div>
      </footer>

      <audio
        ref={audioRef}
        src={audioSrc ?? undefined}
        preload="metadata"
        onError={() => {
          // MediaError codes: 1 aborted, 2 network (auth/unreachable),
          // 3 decode, 4 src-not-supported (load refused). Name the code so a
          // playback bug report is diagnosable.
          const me = audioRef.current?.error;
          // Chrome reports a non-2xx media response — e.g. the 401 a restarted
          // service worker gave before it could pull a token — as code 4
          // "Format error". Reload once, quietly, before believing it.
          const now = Date.now();
          if (shouldAutoRecover(autoRecoverAtRef.current, now, me?.code)) {
            autoRecoverAtRef.current = now;
            void recoverAudio(wantPlayRef.current);
            return;
          }
          const names = ["", "aborted", "network error", "decode error", "source not supported"];
          setAudioError(
            `Audio failed to load — ${me ? (names[me.code] ?? `code ${me.code}`) : "unknown"}${
              me?.message ? ` (${me.message})` : ""
            }`,
          );
        }}
        onTimeUpdate={handleTimeUpdate}
        onPlay={() => {
          wantPlayRef.current = true;
          dirtyRef.current = true;
          setPlaying(true);
          startClock();
          holdAudible();
          if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "playing";
        }}
        onPause={() => {
          wantPlayRef.current = false;
          setPlaying(false);
          stopClock();
          releaseAudible();
          sample(); // capture the exact stop position
          if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "paused";
          const audio = audioRef.current;
          if (dirtyRef.current && audio && !audio.ended) {
            positions.save(posKey, audio.currentTime * 1000, audio.duration * 1000, { flush: true });
          }
        }}
        onEnded={() => {
          setPlaying(false);
          stopClock();
          releaseAudible();
          if ("mediaSession" in navigator) navigator.mediaSession.playbackState = "none";
          trackerRef.current?.flush();
          trackAnalyticsEvent({ event: "episode_playback_completed", properties: { source: episode.source } });
          // Finished — the next open, on any device, starts fresh rather than
          // resuming at the credits.
          positions.finish(posKey, (audioRef.current?.duration ?? NaN) * 1000);
        }}
        onLoadedMetadata={(e) => {
          const audio = e.currentTarget;
          setAudioError(null);
          const durMs = audio.duration * 1000;
          setDurationMs(durMs);
          // Some browsers reset the rate on load() — reapply (ondoku gotcha).
          audio.playbackRate = speed;
          if (pendingSeekRef.current !== null) {
            // A user seek that arrived before metadata was ready — apply it now.
            audio.currentTime = pendingSeekRef.current / 1000;
            pendingSeekRef.current = null;
          } else if (!restoredRef.current) {
            // Otherwise resume where this episode was left off (once per
            // mount): the cross-device answer if it is already in, else the
            // local copy now — `applyResolved` corrects it if the cloud then
            // knows a newer spot.
            restoredRef.current = true;
            const saved =
              resolvedRef.current !== undefined
                ? resolvedRef.current
                : positions.loadLocal(posKey, episode.id);
            const target = resumePositionMs(saved?.positionMs ?? null, durMs);
            restoreAnchorRef.current = target;
            if (target > 0) {
              audio.currentTime = target / 1000;
              setCurrentMs(target);
            }
          }
          updatePositionState();
          applyResolved();
        }}
        onDurationChange={(e) => {
          if (Number.isFinite(e.currentTarget.duration)) {
            setDurationMs(e.currentTarget.duration * 1000);
            updatePositionState();
          }
        }}
      />
    </div>
  );
}

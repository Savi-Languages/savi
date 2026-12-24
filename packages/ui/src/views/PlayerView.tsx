import { setPlaybackMediaInfo } from "../lib/playbackElement";
import { hasNativePlayback, PlaybackElement } from "../lib/playbackElement";
import type { TargetWord } from "../lib/targets";
import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  episodeRangeFetcher,
  primeServiceWorkerToken,
  resolveAudioUrl,
  resolveSidecar,
} from "../lib/audioSource";
import { StreamingAudio } from "../lib/streamingAudio";
import { recoveryPositionMs, shouldAutoRecover } from "../lib/audioRecovery";
import { trackAnalyticsEvent } from "../lib/analytics";
import { episodeKey, type LibraryEpisode } from "../lib/driveLibrary";
import { formatDuration } from "../lib/format";
import { fault, toSaviError } from "../lib/saviError";
import type { SaviError } from "../lib/saviError";
import { api, drainSoon, positions, queue } from "../lib/instances";
import { useAppLang } from "../lib/appLang";
import { useEngagementClock } from "../lib/useEngagementClock";
import { PlaybackTracker } from "../lib/playbackTracker";
import { SpeechAccumulator } from "../lib/speechStats";
import { holdSelfAudio } from "../lib/selfAudio";
import { markEpisodeOpen } from "../lib/openEpisodes";
import {
  setCondensedPlayback,
  skipTarget,
  useCondensedPlayback,
} from "../lib/condensedPlayback";
import {
  decidedUpdatedAtMs,
  followsCloud,
  openingPosition,
  END_GUARD_MS,
  resumePositionMs,
  type Provisional,
  type SaveOptions,
  type StoredPosition,
} from "../lib/playbackPosition";
import { usePoster } from "../lib/usePoster";
import { youtubeThumbnail } from "../lib/showTile";
import { wordClass } from "../lib/annotation";
import { offlineReadingDictionary } from "../lib/offlineReadingDictionary";
import {
  findActiveLineIndex,
  nextLineStart,
  prevLineStart,
} from "../lib/sidecarSync";
import {
  groupTranscriptLines,
  transcriptJoiner,
} from "../lib/transcriptGrouping";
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
import FaultNotice from "./FaultNotice";
import SleepTimerControl, {
  type SleepTimerPlayback,
} from "./SleepTimerControl";
import { accountSubject } from "../lib/accountSubject";
import { flagEpisodeLine } from "../lib/flagEpisodeLine";
import LineFlagButton from "./LineFlagButton";
import LegacyPositionRecovery from "./LegacyPositionRecovery";

const SPEED_KEY = "savi.speed";
const FURIGANA_KEY = "savi.furigana";
const WORD_COLOR_KEY = "savi.wordColor";
const SPEEDS = [0.8, 0.9, 1.0, 1.1, 1.25, 1.5];
/** Pause auto-scroll for this long after the user scrubs the transcript. */
const USER_SCROLL_HOLD_MS = 3000;

export function blocksPlayerShortcut(
  target: EventTarget | null,
  unmodifiedKey?: string,
) {
  if (!(target instanceof Element)) return false;
  if (
    target.closest(
      "input, select, textarea, " +
        '[contenteditable]:not([contenteditable="false"])',
    )
  )
    return true;
  if (
    (unmodifiedKey === "ArrowLeft" || unmodifiedKey === "ArrowRight") &&
    target.closest('.sleep-timer-trigger[aria-expanded="false"]')
  )
    return false;
  return Boolean(target.closest(".sleep-timer"));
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
  /** Start immediately when this screen was reached by episode completion. */
  autoPlay?: boolean;
  onBack(): void;
  onSynthesis(): void;
  onTakes?(): void;
  onEnded?(): void;
}

export default function PlayerView({
  episode,
  autoPlay = false,
  onBack,
  onSynthesis,
  onTakes,
  onEnded,
}: Props) {
  const [targetWords, setTargetWords] = useState<TargetWord[]>([]);
  const targetLemmas = new Set(targetWords.map((word) => word.lemma));
  const [sidecar, setSidecar] = useState<Sidecar | null>(null);
  const [error, setError] = useState<SaviError | null>(null);
  // Kept apart from `error` (transcript/source resolution) so recovering the
  // <audio> element can clear ITS failure without hiding a sidecar failure.
  const [audioError, setAudioError] = useState<SaviError | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [playing, setPlaying] = useState(false);
  const [playerSettingsOpen, setPlayerSettingsOpen] = useState(false);
  const [speed, setSpeed] = useState(storedSpeed);
  const [currentMs, setCurrentMs] = useState(0);
  const currentMsRef = useRef(0);
  currentMsRef.current = currentMs;
  const [durationMs, setDurationMs] = useState(episode.durationMs);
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
  const [flagLemmas, setFlagLemmas] = useState(
    new Map<number, { owner: string; lemmas: readonly string[] }>(),
  );
  const [annotated, setAnnotated] = useState<
    ReadonlyMap<number, AnnotatedToken[]>
  >(new Map());
  const [furigana, setFurigana] = useState(() =>
    storedBool(FURIGANA_KEY, true),
  );
  const [wordColor, setWordColor] = useState(() =>
    storedBool(WORD_COLOR_KEY, true),
  );
  // Tap-to-define popup: the looked-up term + its dictionary entries.
  const [definition, setDefinition] = useState<{
    term: string;
    sentence: string;
    loading: boolean;
    entries: DictEntry[];
    metadata?: DictResponse["metadata"];
    offline?: boolean;
    error?: boolean;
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
    // A buffering stall is still "meant to be playing": keep the gap anchor.
    mediaActive: () => {
      const a = audioRef.current;
      return a !== null && !a.paused && !a.ended;
    },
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
  // Whether this mount has applied a resume point to the element yet. Until
  // it has (and metadata is in), the element's position is not the
  // listener's — nothing may be saved from it.
  const restoredRef = useRef(false);
  // The cloud's answer: settled yet, and what it said (row / null = nothing
  // stored). Only a real answer settles it — "couldn't say" (offline, a 5xx,
  // a hung read) is asked again, never decided on: deciding then would make
  // this device's provisional row the winner over a newer position the cloud
  // merely failed to report.
  const cloudSettledRef = useRef(false);
  const cloudRef = useRef<StoredPosition | null | undefined>(undefined);
  // A cloud answer moves the playhead at most once per mount…
  const cloudAppliedRef = useRef(false);
  // …never after the listener SEEKED here (their choice beats any late
  // answer), and never once they've listened on more than a few seconds past
  // where the restore put them. A quick Play while a slow first read is still
  // in flight is not a choice of position — following the answer then is
  // exactly what they wanted. Set synchronously in `seekToMs`, so there is
  // no race with the async `play` event.
  const userSeekedRef = useRef(false);
  // Where the restore put the playhead, shifted by automatic (condensed)
  // skips so only real listening counts toward the late-answer window.
  const restoreAnchorRef = useRef(0);
  // User seeks so far, so a decision can tell whether one happened while its
  // read was pending.
  const seekCountRef = useRef(0);
  // A refresh read (back on a paused player) in flight: where playback was
  // when it started and the decided time an answer must beat. Saves stay
  // provisional until it decides, exactly as for the first read.
  const refreshRef = useRef<{
    anchorMs: number;
    baseUpdatedAtMs: number;
    seeks: number;
  } | null>(null);
  // Has the position changed since the last flush? Set while playing and on
  // seeks, CLEARED by every flush — otherwise each hide/pagehide/freeze would
  // re-save a paused position with a fresh clock and beat a newer one from
  // the other device.
  const dirtyRef = useRef(false);
  // The last position known to be the listener's (metadata in, resume
  // applied, no reload pending), for flushes that can't read the element —
  // React has already detached `audioRef` when effect cleanups run.
  // `atMs` is when it was observed: a flush long after (an errored player
  // hidden minutes later) is stamped with THAT, so it can't outrank a newer
  // position another device saved in between.
  const lastGoodRef = useRef<{
    posMs: number;
    durMs: number;
    atMs: number;
  } | null>(null);
  // Media position at the previous sample — `dirtyRef` is set only when the
  // position actually MOVED. A stalled-but-unpaused element (offline,
  // buffering, an iOS audio interruption) must not keep re-saving one frozen
  // spot with a fresh clock over the other device's progress.
  const lastSampleMsRef = useRef<number | null>(null);
  // Wall-clock of the last time the position actually MOVED (played on, or a
  // user seek). Every save is stamped with this, not "now": a player stalled
  // at 1:41 for ten minutes is still "at 1:41 as of ten minutes ago", and
  // must not outrank what another device did meanwhile.
  const movedAtRef = useRef(0);
  // The position (ms) of the last throttled save, so a frozen one isn't
  // re-saved every 5 s.
  const lastSavedPosRef = useRef<number | null>(null);
  // This device's local copy as it was when the episode OPENED — before any
  // write of this mount. A late cloud answer is weighed against this, not
  // against a quick Play's own 0:00 save seconds ago.
  const localAtOpenRef = useRef<StoredPosition | null>(null);
  // Wall-clock of the last throttled local save.
  const lastSaveRef = useRef(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  // A recovery (`recoverAudio`) in flight — one at a time.
  const recoveringRef = useRef(false);
  // Playback clock + seek-readiness machine.
  const rafRef = useRef<number | null>(null);
  // wall-clock of the last throttled currentMs update
  const sampleAtRef = useRef(0);
  // a seek requested before metadata loaded
  const pendingSeekRef = useRef<number | null>(null);
  // Whether `pendingSeekRef` holds an AUTOMATIC restore — the open's resume
  // point, or a followed cloud position — rather than the listener's own
  // seek or a recovery's spot. A newer cloud answer may replace an automatic
  // hold; it must never replace what the listener chose.
  const heldRestoreRef = useRef(false);
  // Whether the user wants sound: set by play, cleared by a real pause. An
  // erroring element fires no pause, so this survives into the recovery.
  const wantPlayRef = useRef(false);
  const autoRecoverAtRef = useRef<number | null>(null);
  const autoStartedRef = useRef(false);

  // The <audio> src resolves per source: a daemon URL, the SW-proxied Drive
  // URL, or (no SW) a blob URL that must be revoked on unmount.
  // `<audio src>` — only when the episode can't be streamed (see below).
  const [audioSrc, setAudioSrc] = useState<string | null>(null);
  // The streaming player feeding the element, when there is one. It sets the
  // element's src itself (a MediaSource URL), so `audioSrc` stays null.
  const streamRef = useRef<StreamingAudio | null>(null);
  // null outside a source swap. While waiting for metadata, retain the
  // latest intent instead of calling play() on a detached stream.
  const playAfterFallbackRef = useRef<boolean | null>(null);
  const playButton = useRef<HTMLButtonElement>(null);
  const updateFallback = useCallback((play: boolean) => {
    if (playAfterFallbackRef.current === null) return false;
    playAfterFallbackRef.current = play;
    wantPlayRef.current = play;
    setPlaying(play);
    return true;
  }, []);
  const sleepTimer = useRef<SleepTimerPlayback>(null);
  const stopGeneration = useRef(0);
  const stopPendingPlayback = useCallback(() => {
    stopGeneration.current++;
    wantPlayRef.current = false;
    if (!updateFallback(false)) setPlaying(false);
  }, [updateFallback]);
  // The fallback's own source release: without a service worker (the desktop
  // included) its URL is a blob of the WHOLE episode. Released when the
  // source effect starts over or the player unmounts, like the first source.
  const fallbackRevokeRef = useRef<(() => void) | null>(null);
  // Bumped by Retry when the audio never got going at all (e.g. the Drive
  // token mint failed): starting over is the only way out of that state.
  const [audioUrlNonce, setAudioUrlNonce] = useState(0);
  // Which run of the source effect is current, so a fallback resolved after
  // it started over is released instead of installed.
  const sourceGenRef = useRef(0);

  // The stream gave up mid-play (fetches keep failing): carry on through
  // `<audio src>` at the same spot, still playing if it was.
  const fallBackToSrc = (): void => {
    const stream = streamRef.current;
    if (!stream) return;
    const gen = sourceGenRef.current;
    const el = audioRef.current;
    const at = el
      ? recoveryPositionMs(
          el.currentTime * 1000,
          lastGoodRef.current?.posMs ?? currentMsRef.current,
        )
      : null;
    stream.destroy();
    streamRef.current = null;
    if (at !== null && restoredRef.current) {
      pendingSeekRef.current = at;
      heldRestoreRef.current = false;
      showSeekTarget(at);
    }
    playAfterFallbackRef.current = wantPlayRef.current;
    setAudioError(null);
    resolveAudioUrl(episode)
      .then((resolved) => {
        // The source effect started over (or the player left) meanwhile.
        if (sourceGenRef.current !== gen) {
          resolved.revoke?.();
          return;
        }
        fallbackRevokeRef.current?.();
        fallbackRevokeRef.current = resolved.revoke ?? null;
        setAudioSrc(resolved.url);
      })
      .catch((e: unknown) => {
        if (sourceGenRef.current !== gen) return;
        updateFallback(false);
        playAfterFallbackRef.current = null;
        setAudioError(
          toSaviError(e, {
            component: "ui.playerView",
            code: "audio_unloadable",
          }),
        );
      });
  };

  // How the audio reaches the element. Streamed (streamingAudio.ts) wherever
  // the browser has Media Source Extensions and the file is a fragmented MP4:
  // full length known at once, fetching from wherever playback is. Otherwise
  // — a plain MP4, no MSE, a stream that can't start — `<audio src>` exactly
  // as before: the daemon URL, the SW-proxied Drive URL, or a blob URL.
  useEffect(() => {
    let revoke: (() => void) | undefined;
    let cancelled = false;
    const audio = audioRef.current;
    void (async () => {
      // A native foreground service owns its own media pipeline: no MSE there.
      if (audio && !hasNativePlayback() && StreamingAudio.supported()) {
        const stream = new StreamingAudio(audio, episodeRangeFetcher(episode), {
          knownDurationMs: episode.durationMs > 0 ? episode.durationMs : 0,
          onFatal: () => {
            if (!cancelled && streamRef.current === stream) fallBackToSrc();
          },
        });
        streamRef.current = stream;
        let ok = false;
        try {
          ok = await stream.start();
        } catch {
          ok = false; // the head/index fetch failed: let <audio src> try
        }
        if (cancelled) return;
        if (ok) return;
        stream.destroy();
        if (streamRef.current === stream) streamRef.current = null;
      }
      const resolved = await resolveAudioUrl(episode);
      if (cancelled) {
        resolved.revoke?.();
        return;
      }
      revoke = resolved.revoke;
      setAudioSrc(resolved.url);
    })().catch((e: unknown) => {
      // An AUDIO failure, not a transcript one — so Retry knows to start the
      // audio over rather than reload the sidecar.
      if (!cancelled)
        setAudioError(
          toSaviError(e, {
            component: "ui.playerView",
            code: "audio_unloadable",
          }),
        );
    });
    return () => {
      cancelled = true;
      sourceGenRef.current += 1;
      playAfterFallbackRef.current = null;
      streamRef.current?.destroy();
      streamRef.current = null;
      revoke?.();
      fallbackRevokeRef.current?.();
      fallbackRevokeRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fallBackToSrc
    // reads refs + episode
  }, [episode, audioUrlNonce]);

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
        if (!cancelled)
          setError(
            toSaviError(e, { component: "ui.playerView", code: "save_failed" }),
          );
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
    if (
      !("mediaSession" in navigator) ||
      typeof navigator.mediaSession.setPositionState !== "function"
    ) {
      return;
    }
    const audio = audioRef.current;
    if (!audio || !Number.isFinite(audio.duration) || audio.duration <= 0)
      return;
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

  // Where the bar should show while a seek is in flight. Some engines (seen on
  // a phone, over the stream) keep reporting the OLD position — 0:00 right
  // after opening — until the target's audio has arrived, and the bar
  // followed `currentTime` back there before jumping forward. Until the
  // element confirms the target (reports near it), the bar shows the target;
  // if playback instead runs on steadily from somewhere else (a refused
  // seek), the bar goes back to the truth.
  const seekShowRef = useRef<{ ms: number; farFromMs: number | null } | null>(
    null,
  );
  const showSeekTarget = (ms: number): void => {
    seekShowRef.current = { ms, farFromMs: null };
  };
  /** The position to DISPLAY for an element reading `tMs`. */
  const shownMs = (audio: HTMLAudioElement, tMs: number): number => {
    const show = seekShowRef.current;
    if (!show) return tMs;
    if (Math.abs(tMs - show.ms) < 1500) {
      seekShowRef.current = null; // landed
      return tMs;
    }
    if (!audio.seeking && !audio.paused) {
      show.farFromMs ??= tMs;
      if (tMs - show.farFromMs >= 3000) {
        seekShowRef.current = null; // clearly playing elsewhere
        return tMs;
      }
    }
    return show.ms;
  };

  // EVERY assignment to `currentTime` goes through here. A seek fires
  // `timeupdate`, and the next tick would otherwise measure from the old
  // position with all the wall time since the last tick — on a phone left in
  // a pocket, enough for the tracker's screen-off rule to fire every line in
  // between as heard. Ticking both clocks right before AND right after the
  // jump makes it a zero-wall-time move that neither can credit.
  const reanchoredSeek = (audio: HTMLAudioElement, toMs: number): void => {
    showSeekTarget(toMs);
    const rate = audio.playbackRate || 1;
    engagement.sample();
    trackerRef.current?.tick(audio.currentTime * 1000, {
      wallMs: Date.now(),
      rate,
    });
    audio.currentTime = toMs / 1000;
    engagement.sample();
    trackerRef.current?.tick(audio.currentTime * 1000, {
      wallMs: Date.now(),
      rate,
    });
  };

  // Is the element's position the LISTENER's? Not before metadata (it reads
  // 0), not before this mount's resume point is applied, and not while a
  // reload is pending — `load()` snaps currentTime to 0 and fires timeupdate.
  // Saving any of those would stamp 0 ("finished") with a fresh clock over
  // the real position, on every device.
  const positionIsListeners = (audio: HTMLAudioElement): boolean =>
    restoredRef.current &&
    audio.readyState >= 1 /* HAVE_METADATA */ &&
    pendingSeekRef.current === null &&
    !audio.error;

  // Where playback logically is, for the follow decisions: a held automatic
  // restore is where the open put the listener, even while the element —
  // which may know only the first fragments yet — still reads 0.
  const logicalMs = (audio: HTMLAudioElement): number =>
    heldRestoreRef.current && pendingSeekRef.current !== null
      ? pendingSeekRef.current
      : audio.currentTime * 1000;

  // The episode's length as the library knows it. A fragmented MP4 without an
  // up-front index (everything before 0.76.6, until migrated) reveals its
  // length to the element only as fragments arrive — 0:30, then 1:30, … — and
  // the element clamps every seek to that. The library's figure is what the
  // seek bar and the resume rules go by; a position past what the element
  // knows yet is HELD (`pendingSeekRef`) and applied when it gets there.
  const knownDurationMs = episode.durationMs > 0 ? episode.durationMs : 0;
  // What the seek bar spans: the whole episode, even while the element knows
  // only its first fragments — so a drag can go anywhere from the start.
  const shownDurationMs = Math.max(durationMs, knownDurationMs);
  const elementDurationMs = (audio: HTMLAudioElement): number =>
    Number.isFinite(audio.duration) && audio.duration > 0
      ? audio.duration * 1000
      : 0;
  const lengthMs = (audio: HTMLAudioElement): number =>
    Math.max(elementDurationMs(audio), knownDurationMs);
  const reachable = (audio: HTMLAudioElement, ms: number): boolean =>
    audio.readyState >= 1 && ms <= elementDurationMs(audio);

  // Apply a held position once the element can reach it — or drop it once the
  // whole file is read and it lies past the end (the library overstated the
  // length): start fresh, like `resumePositionMs` for a spot past the end.
  const applyHeldSeek = (audio: HTMLAudioElement): void => {
    const held = pendingSeekRef.current;
    // Not before the open's own restore: a seek made while the episode was
    // still opening IS that restore, and onLoadedMetadata applies it. Chrome
    // fires durationchange (with readiness already up) BEFORE loadedmetadata
    // when a stream gets its init segment; consuming the hold here left
    // onLoadedMetadata thinking nothing was held, and it restored the saved
    // spot over the listener's seek.
    if (
      held === null ||
      !restoredRef.current ||
      audio.readyState < 1 ||
      recoveringRef.current
    )
      return;
    // Where it seeks to — not read back from the element, which on some
    // engines still reports the old position until the target's audio lands.
    let at: number;
    if (!reachable(audio, held)) {
      const b = audio.buffered;
      const fullyRead =
        b.length > 0 &&
        b.end(b.length - 1) * 1000 >= elementDurationMs(audio) - 50;
      if (!fullyRead) return;
      pendingSeekRef.current = null;
      if (held < elementDurationMs(audio) - END_GUARD_MS) {
        reanchoredSeek(audio, held);
        at = held;
      } else at = audio.currentTime * 1000;
    } else {
      pendingSeekRef.current = null;
      reanchoredSeek(audio, held);
      at = held;
    }
    lastSampleMsRef.current = at;
    lastGoodRef.current = {
      posMs: at,
      durMs: lengthMs(audio),
      atMs: movedAtRef.current || Date.now(),
    };
    setCurrentMs(at);
    setActiveIndex(findActiveLineIndex(linesRef.current, at));
    updatePositionState();
  };

  // While a cloud answer is undecided — the first read, or a refresh read —
  // and the listener hasn't seeked since it started, what a decision would
  // be measured against. Null once decided.
  const undecided = (): Provisional | null => {
    if (!cloudAppliedRef.current && !userSeekedRef.current) {
      return {
        anchorMs: restoreAnchorRef.current,
        baseUpdatedAtMs: decidedUpdatedAtMs(localAtOpenRef.current),
      };
    }
    const r = refreshRef.current;
    if (r && seekCountRef.current === r.seeks)
      return { anchorMs: r.anchorMs, baseUpdatedAtMs: r.baseUpdatedAtMs };
    return null;
  };

  // Until the pending answer is DECIDED (followed or not), this device's
  // position stays on this device, marked provisional. Sent earlier — a quick
  // Play during a slow read — it would reach the cloud stamped "now" before
  // the follow decision, beat the other device's position, and survive the
  // follow; kept as a plain local row it would win the same race on the next
  // open. Returns whether the write went to the cloud too, i.e. whether the
  // caller may clear `dirtyRef`.
  const savePosition = (
    posMs: number,
    durMs: number,
    opts: SaveOptions,
  ): boolean => {
    const provisional = undecided();
    positions.save(posKey, posMs, durMs, {
      ...opts,
      ...(provisional ? { provisional } : {}),
    });
    return provisional === null;
  };

  // The decision just landed without following: send what this device held
  // back meanwhile — or, if nothing moved, make the provisional row this
  // device opened on (left before its answer) an ordinary one.
  const flushHeldBack = (): void => {
    const good = lastGoodRef.current;
    if (dirtyRef.current && good) {
      positions.save(posKey, good.posMs, good.durMs, {
        flush: true,
        observedAtMs: good.atMs,
      });
      dirtyRef.current = false;
      return;
    }
    const cur = positions.loadLocal(posKey, episode.id);
    if (cur?.provisional) {
      positions.save(posKey, cur.positionMs, cur.durationMs, {
        flush: true,
        observedAtMs: cur.updatedAtMs,
      });
    }
  };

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
    // firing. Extra ticks are free — credit comes from the delta, not the
    // count.
    engagement.sample();
    const tMs = audio.currentTime * 1000;
    // Play-time condensation: jump long non-dialogue stretches when the
    // toggle is on. Runs off the same sample loop as everything else, so it
    // also works in a backgrounded tab (timeupdate keeps firing while audio
    // plays). Guarded on `playing` so scrubbing a paused episode never
    // fights the user's finger.
    const clock = { wallMs: Date.now(), rate: audio.playbackRate || 1 };
    if (condensedRef.current && !audio.paused && !audio.ended) {
      const target = skipTarget(linesRef.current, tMs);
      if (target !== null) {
        // Skipped, not listened: move the late-answer anchors with the jump.
        restoreAnchorRef.current += target - tMs;
        if (refreshRef.current) refreshRef.current.anchorMs += target - tMs;
        trackerRef.current?.tick(tMs, clock);
        // Never measured as listening by either clock.
        reanchoredSeek(audio, target);
        return; // next timeupdate re-samples from the landing point
      }
    }
    trackerRef.current?.tick(tMs, clock);
    const displayMs = shownMs(audio, tMs);
    setActiveIndex((prev) => {
      const idx = findActiveLineIndex(linesRef.current, displayMs);
      return prev === idx ? prev : idx;
    });
    const now = Date.now();
    if (now - sampleAtRef.current >= 100) {
      sampleAtRef.current = now;
      setCurrentMs(displayMs);
      updatePositionState();
      const prevMs = lastSampleMsRef.current;
      lastSampleMsRef.current = tMs;
      // Moved = played FORWARD while the position is really the listener's.
      // Not |Δ|: a reload's `load()` snaps to 0 and its queued timeupdate can
      // land after `play()` (paused === false) — that backward jump is not
      // listening, and counting it stamped a stale spot "now" over a newer
      // one from the other device. Backward USER seeks set dirty themselves
      // (`seekToMs`).
      if (
        !audio.paused &&
        !audio.ended &&
        prevMs !== null &&
        tMs - prevMs >= 50 &&
        positionIsListeners(audio)
      ) {
        dirtyRef.current = true;
        movedAtRef.current = now;
      }
      if (positionIsListeners(audio)) {
        lastGoodRef.current = {
          posMs: tMs,
          durMs: audio.duration * 1000,
          atMs: movedAtRef.current || now,
        };
        if (
          dirtyRef.current &&
          now - lastSaveRef.current > 5000 &&
          lastSavedPosRef.current !== tMs
        ) {
          lastSaveRef.current = now;
          lastSavedPosRef.current = tMs;
          savePosition(tMs, audio.duration * 1000, {
            observedAtMs: movedAtRef.current || now,
          });
        }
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

  // Synced and local episodes use the same analyzer and learning buckets.
  const daemonBacked = episode.source === "daemon";
  useEffect(() => {
    setFlagLemmas(new Map());
    if (!sidecar || !wordTools.enabled) {
      setAnnotated(new Map());
      setStudyError(null);
      return;
    }
    let cancelled = false;
    let owner: string | null;
    try {
      owner = accountSubject(api.token);
    } catch {
      owner = null;
    }
    setStudyError(null);
    studyEpisode(episode, sidecar)
      .then(({ annotated: r }) => {
        if (!cancelled) {
          setAnnotated(new Map(r.lines.map((l) => [l.index, l.tokens])));
          const flagLemmas = new Map<
            number,
            { owner: string; lemmas: readonly string[] }
          >();
          if (owner !== null)
            for (const line of r.lines)
              if (line.flagLemmas !== undefined)
                flagLemmas.set(line.index, { owner, lemmas: line.flagLemmas });
          setFlagLemmas(flagLemmas);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setAnnotated(new Map());
          setStudyError(
            "Word tools could not load. You can still listen to the recording.",
          );
        }
      });
    return () => {
      cancelled = true;
    };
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
      if (!dirtyRef.current) return; // nothing changed since the last flush
      const audio = audioRef.current;
      // During unmount the ref is already null — fall back to the last
      // position known to be the listener's.
      const at =
        audio && !audio.ended && positionIsListeners(audio)
          ? {
              posMs: audio.currentTime * 1000,
              durMs: audio.duration * 1000,
              atMs: movedAtRef.current || Date.now(),
            }
          : lastGoodRef.current;
      if (!at) return;
      if (
        savePosition(at.posMs, at.durMs, {
          flush: true,
          keepalive,
          observedAtMs: at.atMs,
        })
      ) {
        dirtyRef.current = false;
      }
    };
    const onLeave = () => persist(true);
    const onVisibility = () => {
      if (document.visibilityState === "hidden") persist(true);
      else refreshFromCloud();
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
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refs + stable
    // store
  }, [posKey]);

  // ── Cross-device resume ────────────────────────────────────────────────
  // Move the playhead to a cloud position. Only while the listener isn't
  // using this player: not after they played or seeked here, not mid-reload.
  // Returns whether it moved; when it didn't, the caller sends what was held.
  const seekToStored = useCallback(
    (saved: StoredPosition | null): boolean => {
      const audio = audioRef.current;
      // Not over a held seek of the listener's or a recovery's; a held
      // automatic restore (an older resume point waiting for the element to
      // learn more of the file) is exactly what a newer answer replaces.
      if (
        !audio ||
        audio.readyState < 1 ||
        (pendingSeekRef.current !== null && !heldRestoreRef.current)
      )
        return false;
      const target = resumePositionMs(
        saved?.positionMs ?? null,
        lengthMs(audio),
      );
      if (Math.abs(target - logicalMs(audio)) < 1000) return false;
      // Following the other device is not listening here — re-anchor. Past
      // what the element knows yet: held, applied when it gets there.
      if (reachable(audio, target)) {
        pendingSeekRef.current = null;
        reanchoredSeek(audio, target);
      } else {
        pendingSeekRef.current = target;
        heldRestoreRef.current = true;
        showSeekTarget(target);
      }
      restoreAnchorRef.current = target;
      lastSampleMsRef.current = target;
      lastGoodRef.current = {
        posMs: target,
        durMs: lengthMs(audio),
        atMs: saved?.updatedAtMs ?? Date.now(),
      };
      // The stored row must match the screen: a reopen here resumes at the
      // followed spot, not at whatever this device saved before following.
      // Local only, stamped with the followed row's own time — the cloud
      // already holds it — and what was held back is superseded.
      positions.save(posKey, target, lengthMs(audio), {
        localOnly: true,
        observedAtMs: saved?.updatedAtMs ?? Date.now(),
      });
      dirtyRef.current = false;
      setCurrentMs(target);
      setActiveIndex(findActiveLineIndex(linesRef.current, target));
      updatePositionState();
      return true;
    },
    [posKey, updatePositionState],
  );

  // The first cloud answer, applied once per mount — however late it is.
  // The local copy was already applied at metadata; this only moves the
  // playhead when the cloud knows a NEWER spot and the listener hasn't
  // started using the player yet.
  const applyCloudOnce = useCallback(() => {
    if (
      !cloudSettledRef.current ||
      cloudAppliedRef.current ||
      !restoredRef.current
    )
      return;
    const cloud = cloudRef.current;
    if (userSeekedRef.current) {
      cloudAppliedRef.current = true; // their choice stands
      flushHeldBack();
      return;
    }
    const audio = audioRef.current;
    if (!audio || audio.readyState < 1) return; // metadata will call again
    cloudAppliedRef.current = true;
    // Listened on past the restore point by more than a few seconds: that
    // listening is the position now, whatever arrives late. Weighed against
    // the local copy as it was at open (or the row it was built on).
    const follow = followsCloud(
      cloud,
      decidedUpdatedAtMs(localAtOpenRef.current),
      logicalMs(audio),
      restoreAnchorRef.current,
    );
    if (!(follow && seekToStored(cloud))) flushHeldBack();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- flushHeldBack
    // reads refs + posKey
  }, [seekToStored]);

  // Back on a PAUSED player (phone in the pocket, desktop tab left open): the
  // other device may have moved on since. Ask again, and follow it if its
  // write is newer than anything this device saved — otherwise pressing Play
  // here would resume the old spot and overwrite the newer one.
  // A quick Play while that read is pending gets the first read's rules:
  // saves stay provisional, and the answer is followed within the late-answer
  // window of where this player was — not dropped because it is now playing.
  // Like the first read, a refresh that can't get an answer keeps asking,
  // and this device's saves stay provisional meanwhile (a seek is a decision
  // of its own and ends that). Cancelled on unmount.
  const refreshCancelRef = useRef<(() => void) | null>(null);
  useEffect(() => () => refreshCancelRef.current?.(), []);
  const refreshFromCloud = useCallback(() => {
    const audio = audioRef.current;
    if (
      !audio ||
      !audio.paused ||
      dirtyRef.current ||
      !restoredRef.current ||
      refreshRef.current
    )
      return;
    const pending = {
      anchorMs: logicalMs(audio),
      baseUpdatedAtMs: decidedUpdatedAtMs(
        positions.loadLocal(posKey, episode.id),
      ),
      seeks: seekCountRef.current,
    };
    refreshRef.current = pending;
    refreshCancelRef.current = positions.readUntilAnswered(posKey, (cloud) => {
      if (refreshRef.current !== pending) return;
      refreshCancelRef.current = null;
      const a = audioRef.current;
      const seeked = seekCountRef.current !== pending.seeks;
      refreshRef.current = null;
      if (!mountedRef.current || !a) return;
      const follow =
        !seeked &&
        followsCloud(
          cloud,
          pending.baseUpdatedAtMs,
          logicalMs(a),
          pending.anchorMs,
        );
      if (!(follow && seekToStored(cloud))) flushHeldBack();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- flushHeldBack +
    // logicalMs read refs + posKey
  }, [posKey, episode.id, seekToStored]);

  useEffect(() => {
    cloudSettledRef.current = false;
    cloudRef.current = undefined;
    localAtOpenRef.current = positions.loadLocal(posKey, episode.id);
    // Asked until the cloud really answers; until then nothing is decided and
    // this device's saves stay provisional (on the device).
    return positions.readUntilAnswered(posKey, (cloud) => {
      cloudRef.current = cloud;
      cloudSettledRef.current = true;
      applyCloudOnce();
    });
  }, [posKey, episode.id, applyCloudOnce]);

  // ── Controls ───────────────────────────────────────────────────────────
  // The seek bar SCRUBS while a finger or the mouse button is down: it shows
  // where you are dragging, and nothing else moves it — and the audio seeks
  // once, on release. Seeking on every movement made the playhead chase the
  // finger (touching near the knob first sent it back to the start), and
  // each of those seeks abandoned and restarted the stream's loading; the
  // playing position kept rewriting the knob mid-drag.
  const [scrubMs, setScrubMs] = useState<number | null>(null);
  const scrubbingRef = useRef(false);
  const scrubMsRef = useRef<number | null>(null);
  // One stable function for the window listeners (added and removed across
  // renders), reading the latest commit through a ref.
  const commitScrubRef = useRef<() => void>(() => {});
  const [commitScrub] = useState(() => (): void => commitScrubRef.current());
  commitScrubRef.current = () => {
    if (!scrubbingRef.current) return;
    scrubbingRef.current = false;
    window.removeEventListener("pointerup", commitScrub);
    window.removeEventListener("pointercancel", commitScrub);
    const ms = scrubMsRef.current;
    scrubMsRef.current = null;
    setScrubMs(null);
    if (ms !== null) seekToMs(ms); // a touch that moved nothing seeks nothing
  };
  const startScrub = (): void => {
    scrubbingRef.current = true;
    scrubMsRef.current = null;
    // Released outside the bar still ends the scrub.
    window.addEventListener("pointerup", commitScrub);
    window.addEventListener("pointercancel", commitScrub);
  };
  useEffect(
    () => () => {
      window.removeEventListener("pointerup", commitScrub);
      window.removeEventListener("pointercancel", commitScrub);
    },
    [commitScrub],
  );

  const scrollToLine = useCallback(
    (index: number, behavior: ScrollBehavior = "smooth") => {
      if (index < 0) return;
      lineElsRef.current
        .get(index)
        ?.scrollIntoView({ block: "center", behavior });
    },
    [],
  );

  const seekToMs = useCallback(
    (ms: number) => {
      const audio = audioRef.current;
      if (!audio) return;
      userSeekedRef.current = true;
      seekCountRef.current += 1;
      dirtyRef.current = true;
      showSeekTarget(ms);
      movedAtRef.current = Date.now();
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
      if (reachable(audio, ms)) {
        // Never measured as listening — in either direction, and even when a
        // stall follows (the seek's own timeupdate waits for data).
        pendingSeekRef.current = null;
        reanchoredSeek(audio, ms);
        updatePositionState();
      } else {
        // Before metadata, or past what the element knows of the length yet:
        // held, applied on metadata / as the length grows.
        pendingSeekRef.current = ms;
        heldRestoreRef.current = false;
      }
    },
    [scrollToLine, updatePositionState],
  );

  const goPrev = useCallback(() => {
    const t = prevLineStart(
      linesRef.current,
      (audioRef.current?.currentTime ?? 0) * 1000,
    );
    if (t !== null) seekToMs(t);
  }, [seekToMs]);

  const goNext = useCallback(() => {
    const t = nextLineStart(
      linesRef.current,
      (audioRef.current?.currentTime ?? 0) * 1000,
    );
    if (t !== null) seekToMs(t);
  }, [seekToMs]);

  // Reload a failed <audio> element in place: re-hand the service worker its
  // Drive token (a killed worker forgets it — see swDriveToken.ts), `load()`
  // again, and resume where it was. Without this an errored element stays
  // errored and every play() rejects with NotSupportedError until remount.
  const recoverAudio = useCallback(async (andPlay: boolean) => {
    const audio = audioRef.current;
    if (!audio) return;
    // One at a time: a second tap / lock-screen play / auto-retry during the
    // await would `load()` again and abort the first `play()`.
    if (recoveringRef.current) return;
    recoveringRef.current = true;
    wantPlayRef.current = andPlay;
    if (!andPlay) setPlaying(false);
    let reloaded = false;
    try {
      // Where the listener was. The element reads 0 after an early failure;
      // fall back to the last position known to be theirs, then the UI's.
      const at = recoveryPositionMs(
        audio.currentTime * 1000,
        lastGoodRef.current?.posMs ?? currentMsRef.current,
      );
      setAudioError(null);
      try {
        await primeServiceWorkerToken();
      } catch {
        // The worker can still pull a token itself; let the load decide.
      }
      // Left the player during the wait: a detached <audio> with a src
      // still plays, and nothing on screen could stop it.
      if (
        !mountedRef.current ||
        audioRef.current !== audio ||
        !audio.isConnected
      )
        return;
      if (at !== null) {
        pendingSeekRef.current = at;
        heldRestoreRef.current = false;
        showSeekTarget(at); // the reload snaps the element to 0 meanwhile
      }
      // A MediaSource URL can't be reloaded: the stream starts a fresh one.
      if (streamRef.current) streamRef.current.restart();
      else audio.load();
      reloaded = true;
    } finally {
      // Released as soon as the reload is issued — NOT after `play()`: a
      // network error after metadata never settles the pending play
      // promise, and a guard held across it would block every later
      // Retry and Play for the rest of the mount.
      recoveringRef.current = false;
    }
    if (reloaded && wantPlayRef.current && !sleepTimer.current?.expireIfDue()) {
      await audio.play().catch((e: unknown) => {
        if (audio.error) return; // onError reports it
        // A newer load() superseding this one is not a failure to show.
        if (e instanceof DOMException && e.name === "AbortError") return;
        setAudioError(
          toSaviError(e, {
            component: "ui.playerView",
            code: "playback_failed",
          }),
        );
      });
    }
  }, []);

  const showPause = playing && audioError === null;
  const togglePlay = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (!showPause) sleepTimer.current?.beforePlay();
    if (updateFallback(!showPause)) return;
    if (showPause) {
      wantPlayRef.current = false;
      setPlaying(false);
      audio.pause();
      return;
    }
    wantPlayRef.current = true;
    if (audio.error) {
      // An errored element can never play; reload it (a user gesture, so no
      // rate limit) instead of surfacing "no supported sources".
      void recoverAudio(true);
      return;
    }
    const generation = stopGeneration.current;
    void audio.play().catch((e: unknown) => {
      // Expiry can interrupt a pending play(). Its rejection may
      // arrive after a fresh user request has already started.
      if (
        generation !== stopGeneration.current &&
        e instanceof DOMException &&
        e.name === "AbortError"
      )
        return;
      // A load failure surfaces through onError (which may recover it);
      // don't overwrite that with play()'s generic echo of it.
      if (audio.error) return;
      // Surface the REAL failure — a DOMException name like
      // NotAllowedError (autoplay policy) points straight at the cause.
      setAudioError(
        toSaviError(e, {
          component: "ui.playerView",
          code: "playback_failed",
        }),
      );
    });
  }, [recoverAudio, showPause, updateFallback]);

  const playFromLine = useCallback(
    (line: SidecarLine) => {
      seekToMs(line.startMs);
      const audio = audioRef.current;
      if (!audio) return;
      void audio.play().catch((e: unknown) => {
        const detail =
          e instanceof Error ? `${e.name}: ${e.message}` : String(e);
        setError(
          fault({
            component: "ui.playerView",
            code: "playback_failed",
            detail,
          }),
        );
      });
    },
    [seekToMs],
  );

  const cycleSpeed = () =>
    setSpeed((s) => SPEEDS[(SPEEDS.indexOf(s) + 1) % SPEEDS.length]);

  // ── Keyboard navigation (desktop dev convenience) ──────────────────────
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const unmodifiedKey =
        e.altKey || e.ctrlKey || e.metaKey || e.shiftKey ? undefined : e.key;
      if (e.defaultPrevented || blocksPlayerShortcut(e.target, unmodifiedKey))
        return;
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

  useEffect(() => {
    setPlaybackMediaInfo(audioRef.current, {
      title: sidecar?.title ?? episode.title,
      artist: episode.show || undefined,
      artworkUrl,
      durationMs: episode.durationMs,
      lineStartsMs: (sidecar?.lines ?? []).map((l) => l.startMs),
      episodeId: episode.id,
    });
  }, [
    audioSrc,
    sidecar,
    episode.title,
    episode.show,
    episode.durationMs,
    artworkUrl,
  ]);

  // ── Lock-screen / earbud controls ──────────────────────────────────────
  useEffect(() => {
    if (!("mediaSession" in navigator)) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: sidecar?.title ?? episode.title,
      artist: episode.show || "Savi",
      artwork: artworkUrl ? [{ src: artworkUrl }] : undefined,
    });
    navigator.mediaSession.setActionHandler("play", () => {
      sleepTimer.current?.beforePlay();
      if (updateFallback(true)) return;
      // Resuming from the lock screen after a long pause is exactly when the
      // element is likeliest to have errored (worker killed, token expired).
      if (audioRef.current?.error) {
        wantPlayRef.current = true;
        void recoverAudio(true);
        return;
      }
      void audioRef.current?.play().catch(() => {});
    });
    navigator.mediaSession.setActionHandler("pause", () => {
      if (updateFallback(false)) return;
      wantPlayRef.current = false;
      audioRef.current?.pause();
    });
    // NOTE: M3 plans to repurpose nexttrack as the earbud-tap "flag" gesture.
    navigator.mediaSession.setActionHandler("previoustrack", goPrev);
    navigator.mediaSession.setActionHandler("nexttrack", goNext);
    // Lock-screen scrubber: a position the OS can render, and seek gestures.
    navigator.mediaSession.setActionHandler("seekbackward", (d) => {
      const audio = audioRef.current;
      if (audio)
        seekToMs(
          Math.max(0, (audio.currentTime - (d.seekOffset ?? 10)) * 1000),
        );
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
  }, [
    sidecar,
    episode.title,
    goPrev,
    goNext,
    seekToMs,
    updatePositionState,
    recoverAudio,
    updateFallback,
  ]);

  // ── Auto-scroll to the active line ─────────────────────────────────────
  useEffect(() => {
    if (activeIndex < 0) return;
    if (Date.now() - userScrollAtRef.current < USER_SCROLL_HOLD_MS) return;
    scrollToLine(activeIndex);
  }, [activeIndex, scrollToLine]);

  const markUserScroll = () => {
    userScrollAtRef.current = Date.now();
  };

  // Tap a content word → look up its definition (the lemma, or the surface for
  // function words) and open the popup.
  const define = (token: AnnotatedToken, line: SidecarLine) => {
    if (!(episode.lang ?? sidecar?.lang)) {
      return;
    }
    const term = token.lemma ?? token.text;
    const lang = episode.lang ?? sidecar!.lang;
    setDefinition({ term, sentence: line.text, loading: true, entries: [] });
    void (async () => {
      // Match Reading's useful offline-first behavior. The local JMdict pack
      // makes familiar Japanese definitions work on a train or weak network;
      // the cloud response then refreshes it when available.
      const offline = await offlineReadingDictionary
        .lookup(lang, term)
        .catch(() => null);
      if (offline?.entries.length) {
        setDefinition((current) =>
          current?.term === term
            ? {
                ...current,
                loading: false,
                entries: offline.entries,
                metadata: offline.metadata,
                offline: true,
              }
            : current,
        );
      }
      const response = await studyApi().getDict(lang, term);
      setDefinition((current) =>
        current?.term === term
          ? {
              ...current,
              loading: false,
              entries: response.entries,
              metadata: response.metadata,
              offline: false,
            }
          : current,
      );
    })().catch(() =>
      setDefinition((current) =>
        current?.term === term
          ? { ...current, loading: false, error: current.entries.length === 0 }
          : current,
      ),
    );
  };

  // Render a line as plain text, or — when the daemon annotated it — as
  // per-token spans with optional furigana (ruby) and word-status color.
  // Content words (with a lemma) are tappable for their definition.
  const renderLineText = (line: SidecarLine) => {
    const tokens = annotated.get(line.index);
    if (!tokens) return line.text;
    return tokens.map((t, i) => {
      const cls = wordColor ? wordClass(t) : undefined;
      const surface = t.parts?.length
        ? t.parts.map((part, index) => (
            <span
              key={index}
              className={
                part.lemma && targetLemmas.has(part.lemma)
                  ? "tok target"
                  : undefined
              }
            >
              {part.text}
            </span>
          ))
        : t.text;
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
            className={[
              "tok",
              cls,
              targetLemmas.has(t.lemma) ? "target" : undefined,
            ]
              .filter(Boolean)
              .join(" ")}
            onClick={() => define(t, line)}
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
  const transcriptGroups = useMemo(
    () => groupTranscriptLines(sidecar?.lines ?? []),
    [sidecar],
  );

  // ── Render ─────────────────────────────────────────────────────────────
  return (
    <div className="screen">
      <header className="topbar">
        <button className="icon-btn" aria-label="Back" onClick={onBack}>
          ‹
        </button>
        <h1 className="topbar-title">{sidecar?.title ?? episode.title}</h1>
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

      {shownError !== null && (
        <div className="center-state">
          <div>
            <p>Couldn't load the episode.</p>
            <FaultNotice fault={shownError} />
            <button
              className="primary-btn"
              onClick={() => {
                if (error !== null) setReloadNonce((n) => n + 1);
                // The transcript retry alone left a failed <audio> failed. If
                // the URL itself never resolved there is nothing to reload —
                // resolve it again.
                if (audioError !== null) {
                  if (audioSrc === null && !streamRef.current) {
                    setAudioError(null);
                    setAudioUrlNonce((n) => n + 1);
                  } else void recoverAudio(false);
                }
              }}
            >
              Retry
            </button>
          </div>
        </div>
      )}

      {shownError === null && sidecar === null && (
        <div className="center-state">Loading transcript…</div>
      )}

      {shownError === null && sidecar !== null && (
        <main
          className="transcript"
          onTouchMove={markUserScroll}
          onWheel={markUserScroll}
        >
          <LegacyPositionRecovery
            key={episode.id}
            episodeKey={posKey}
            legacyId={episode.id}
            onRecover={(ms) => seekToMs(resumePositionMs(ms, durationMs))}
          />
          <p className="transcript-hint">
            Tap a word for its meaning · tap a time to play from that line.
          </p>
          {transcriptGroups.map((group) => (
            <div
              key={group.positions[0]}
              ref={(el) => {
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
            >
              <button
                className="line-time"
                onClick={() => playFromLine(group.lines[0])}
                aria-label={`Play from ${formatDuration(group.startMs)}`}
              >
                {formatDuration(group.startMs)}
              </button>
              <span className="line-text">
                {group.lines.map((line, index) => (
                  <Fragment key={line.index}>
                    {index > 0
                      ? transcriptJoiner(group.lines[index - 1].text, line.text)
                      : null}
                    {renderLineText(line)}
                    <LineFlagButton
                      key={`${episode.id}:${line.index}`}
                      episodeId={episode.id}
                      lineId={line.index}
                      onFlag={() =>
                        flagEpisodeLine(
                          episode,
                          sidecar,
                          line.index,
                          flagLemmas.get(line.index),
                        )
                      }
                    />
                  </Fragment>
                ))}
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
          <section
            className="drawer player-settings"
            role="dialog"
            aria-modal="true"
            aria-label="Player settings"
          >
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
              <section
                className="player-settings-section"
                aria-label="Playback mode"
              >
                <h3>Audio</h3>
                <div
                  className="playback-mode"
                  role="group"
                  aria-label="Episode audio mode"
                >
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
                    : "Includes music, ambience, and other non-subtitled " +
                      "audio."}
                </p>
              </section>

              {annotated.size > 0 && (
                <section
                  className="player-settings-section"
                  aria-label="Transcript display"
                >
                  <h3>Transcript</h3>
                  <div className="transcript-tools">
                    <button
                      type="button"
                      className={["chip", furigana ? "on" : ""]
                        .filter(Boolean)
                        .join(" ")}
                      aria-pressed={furigana}
                      onClick={() => setFurigana((v) => !v)}
                    >
                      Furigana
                    </button>
                    <button
                      type="button"
                      className={["chip", wordColor ? "on" : ""]
                        .filter(Boolean)
                        .join(" ")}
                      aria-pressed={wordColor}
                      onClick={() => setWordColor((v) => !v)}
                    >
                      Colors
                    </button>
                  </div>
                  {studyError && (
                    <p className="player-settings-note" role="status">
                      {studyError}{" "}
                      <button
                        className="linklike"
                        onClick={() => setStudyRevision((n) => n + 1)}
                      >
                        Retry word tools
                      </button>
                    </p>
                  )}
                </section>
              )}

              <TargetWordsPanel
                source={`capture:${episode.captureId ?? episode.id}`}
                title={
                  episode.show ? `${episode.show}/${episode.title}` : episode.id
                }
                lang={episode.lang ?? appLang}
                playing={playing}
                onTargets={setTargetWords}
              />

              <section
                className="player-settings-section player-settings-actions"
                aria-label="Episode actions"
              >
                <button
                  type="button"
                  onClick={() => {
                    setPlayerSettingsOpen(false);
                    onSynthesis();
                  }}
                >
                  <Icon name="book" size={18} /> Study report
                </button>
                {daemonBacked && episode.takeCount > 1 && onTakes && (
                  <button
                    type="button"
                    onClick={() => {
                      setPlayerSettingsOpen(false);
                      onTakes();
                    }}
                  >
                    <Icon name="copies" size={18} /> Choose capture
                  </button>
                )}
              </section>
            </div>
          </section>
        </>
      )}

      {definition && (
        <div className="def-backdrop" onClick={() => setDefinition(null)}>
          <div
            className="def-sheet"
            role="dialog"
            aria-modal="true"
            aria-label={`Definition of ${definition.term}`}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="def-head">
              <span className="def-term">{definition.term}</span>
              <button
                autoFocus
                className="icon-btn"
                aria-label="Close"
                onClick={() => setDefinition(null)}
              >
                <Icon name="x" />
              </button>
            </div>
            <div className="def-quote-card">
              <p lang={episode.lang ?? sidecar?.lang}>{definition.sentence}</p>
              <button
                type="button"
                className="def-quote-play"
                aria-label="Play this subtitle"
                onClick={() => {
                  const line = sidecar?.lines.find(
                    (candidate) => candidate.text === definition.sentence,
                  );
                  if (line) playFromLine(line);
                }}
              >
                <Icon name="play" size={20} />
              </button>
            </div>
            {definition.loading && <p className="def-status">Looking up…</p>}
            {definition.error && (
              <p role="alert">
                Dictionary unavailable. Close this sheet and tap the word to
                retry.
              </p>
            )}
            {!definition.loading &&
              !definition.error &&
              definition.entries.length === 0 && (
                <p className="def-status">No dictionary entry.</p>
              )}
            {definition.entries.map((entry, ei) => (
              <div key={ei} className="def-entry">
                <div className="def-forms">
                  {entry.kanji.length > 0 && (
                    <span className="def-kanji">{entry.kanji.join("、")}</span>
                  )}
                  {entry.readings.length > 0 && (
                    <span className="def-reading">
                      {entry.readings.join("、")}
                    </span>
                  )}
                </div>
                <ol className="def-senses">
                  {entry.senses.map((sense, si) => (
                    <li key={si}>
                      {sense.pos.length > 0 && (
                        <span className="def-pos">{sense.pos.join(", ")}</span>
                      )}
                      {sense.glosses.join("; ")}
                    </li>
                  ))}
                </ol>
              </div>
            ))}
            {definition.offline && (
              <p className="def-source" role="status">
                From your offline Japanese dictionary · JMdict / EDRDG
              </p>
            )}
            {definition.metadata && (
              <div className="def-metadata">
                {definition.metadata.common && <p>Common word · JMdict</p>}
                {definition.metadata.frequencyBand && (
                  <p>
                    Newspaper frequency band:{" "}
                    {definition.metadata.frequencyBand.min.toLocaleString()}–
                    {definition.metadata.frequencyBand.max.toLocaleString()}
                  </p>
                )}
                {definition.metadata.kanjiLevels.length > 0 && (
                  <p>
                    Unofficial kanji JLPT:{" "}
                    {definition.metadata.kanjiLevels
                      .map((level) => `${level.kanji} N${level.level}`)
                      .join(" · ")}
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      <footer className="controls">
        <div className="seek-row">
          <span>{formatDuration(scrubMs ?? currentMs)}</span>
          <input
            type="range"
            min={0}
            max={Math.max(1, Math.round(shownDurationMs))}
            value={Math.min(
              Math.round(scrubMs ?? currentMs),
              Math.round(shownDurationMs),
            )}
            onPointerDown={startScrub}
            onChange={(e) => {
              const ms = Number(e.currentTarget.value);
              if (scrubbingRef.current) {
                scrubMsRef.current = ms;
                setScrubMs(ms);
              } else seekToMs(ms); // keyboard: no pointer, seek at once
            }}
            onPointerUp={commitScrub}
            onPointerCancel={commitScrub}
            aria-label="Seek"
          />
          <span>{formatDuration(shownDurationMs)}</span>
        </div>
        <div className="buttons-row">
          <button
            className="speed-btn"
            onClick={cycleSpeed}
            aria-label="Playback speed"
          >
            {speed.toFixed(2).replace(/0$/, "")}×
          </button>
          <button
            className="ctl-btn"
            onClick={goPrev}
            aria-label="Previous line"
          >
            <Icon name="skip-back" size={22} />
          </button>
          <button
            ref={playButton}
            className="ctl-btn play-btn"
            onClick={togglePlay}
            aria-label={showPause ? "Pause" : "Play"}
          >
            <Icon name={showPause ? "pause" : "play"} size={28} />
          </button>
          <button className="ctl-btn" onClick={goNext} aria-label="Next line">
            <Icon name="skip-forward" size={22} />
          </button>
          <SleepTimerControl
            audioRef={audioRef}
            playback={sleepTimer}
            playButton={playButton}
            onExpire={stopPendingPlayback}
          />
        </div>
      </footer>

      <PlaybackElement
        ref={audioRef}
        src={audioSrc ?? undefined}
        keepAlive={hasNativePlayback()}
        preload="metadata"
        onError={() => {
          playAfterFallbackRef.current = null;
          // An errored element fires no pause, so the rAF loop would keep
          // sampling a dead element — stop it here.
          stopClock();
          // Flush where the listener got to NOW, stamped with when it was
          // observed, and clear dirty — otherwise a hide or close minutes
          // later would save it with a fresh clock over whatever another
          // device has done since.
          const good = lastGoodRef.current;
          if (dirtyRef.current && good) {
            if (
              savePosition(good.posMs, good.durMs, {
                flush: true,
                observedAtMs: good.atMs,
              })
            ) {
              dirtyRef.current = false;
            }
          }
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
          const names = [
            "",
            "aborted",
            "network error",
            "decode error",
            "source not supported",
          ];
          setAudioError(
            fault({
              component: "ui.playerView",
              code: "audio_unloadable",
              facts: me ? { mediaErrorCode: me.code } : undefined,
              detail: `\
${me ? (names[me.code] ?? `code ${me.code}`) : "unknown"}${
                me?.message ? ` (${me.message})` : ""
              }`,
            }),
          );
        }}
        onTimeUpdate={(event) => {
          const audio = event.currentTarget;
          // A native foreground service can keep sending clock updates after
          // this view remounts, but its original `play` event belonged to the
          // old view. Treat the authoritative native state on every tick as
          // the source of truth for the visible control.
          const actuallyPlaying = !audio.paused && !audio.ended;
          setPlaying((wasPlaying) =>
            wasPlaying === actuallyPlaying ? wasPlaying : actuallyPlaying,
          );
          if (actuallyPlaying) {
            startClock();
            holdAudible();
            if ("mediaSession" in navigator)
              navigator.mediaSession.playbackState = "playing";
          }
          handleTimeUpdate();
        }}
        onPlay={() => {
          if (audioRef.current?.paused) return;
          setAudioError(null);
          wantPlayRef.current = true;
          // No `dirtyRef` here: pressing Play doesn't move the position.
          // Dirty is set by the sample loop once it actually advances.
          setPlaying(true);
          // Anchor the clock where playback (re)started. A lock-screen resume
          // never runs the rAF loop, so without this the next screen-off tick
          // would find no anchor and credit nothing for the whole gap.
          engagement.sample();
          startClock();
          holdAudible();
          if ("mediaSession" in navigator)
            navigator.mediaSession.playbackState = "playing";
        }}
        onPause={(event) => {
          // A queued pause may arrive after the listener resumed.
          if (!event.currentTarget.paused) return;
          // A pause from the outgoing stream must not undo a queued Play.
          if (playAfterFallbackRef.current === null) {
            // During recovery a queued pause can arrive after a new Play
            // request, while the element is still waiting for its reload.
            if (!recoveringRef.current) wantPlayRef.current = false;
            setPlaying(false);
          }
          stopClock();
          releaseAudible();
          sample(); // capture the exact stop position
          if ("mediaSession" in navigator)
            navigator.mediaSession.playbackState = "paused";
          const audio = audioRef.current;
          if (
            dirtyRef.current &&
            audio &&
            !audio.ended &&
            positionIsListeners(audio)
          ) {
            const sent = savePosition(
              audio.currentTime * 1000,
              audio.duration * 1000,
              {
                flush: true,
                observedAtMs: movedAtRef.current || Date.now(),
              },
            );
            if (sent) dirtyRef.current = false;
          }
        }}
        onEnded={() => {
          stopPendingPlayback();
          stopClock();
          releaseAudible();
          if ("mediaSession" in navigator)
            navigator.mediaSession.playbackState = "none";
          trackerRef.current?.flush();
          trackAnalyticsEvent({
            event: "episode_playback_completed",
            properties: { source: episode.source },
          });
          // Finished — the next open, on any device, starts fresh rather than
          // resuming at the credits.
          positions.finish(posKey, (audioRef.current?.duration ?? NaN) * 1000);
          dirtyRef.current = false;
          lastGoodRef.current = null;
          pendingSeekRef.current = null;
          onEnded?.();
        }}
        onLoadedMetadata={(e) => {
          const audio = e.currentTarget;
          setAudioError(null);
          // An engine that cannot read the container's duration reports 0 —
          // and 0 is finite, so it used to be taken at face value. That
          // collapsed the seek bar to a 1 ms range (every drag restarted the
          // episode) and made resume clamp to the start. Keep what the library
          // already knows.
          const reported = audio.duration * 1000;
          const durMs =
            Number.isFinite(reported) && reported > 0
              ? reported
              : episode.durationMs;
          setDurationMs(durMs);
          // Some browsers reset the rate on load() — reapply (ondoku gotcha).
          audio.playbackRate = speed;
          if (pendingSeekRef.current !== null) {
            // A user seek that arrived before metadata was ready, or the
            // position a recovery reload is restoring — apply it now (or hold
            // it until the element can reach it). It IS the listener's
            // position, so it also counts as the restore.
            const to = pendingSeekRef.current;
            if (reachable(audio, to)) {
              pendingSeekRef.current = null;
              reanchoredSeek(audio, to);
            }
            if (!restoredRef.current) restoreAnchorRef.current = to;
            restoredRef.current = true;
          } else if (autoPlay && !autoStartedRef.current) {
            // Reached from the previous episode: start this one at its
            // beginning, never at a stale saved resume point — nor at one the
            // cloud answers with later, so this counts as the listener's seek.
            autoStartedRef.current = true;
            restoredRef.current = true;
            userSeekedRef.current = true;
            restoreAnchorRef.current = 0;
            audio.currentTime = 0;
            void audio.play().catch((e: unknown) => {
              const detail =
                e instanceof Error ? `${e.name}: ${e.message}` : String(e);
              setError(
                fault({
                  component: "ui.playerView",
                  code: "playback_failed",
                  detail,
                }),
              );
            });
          } else if (!restoredRef.current) {
            // Otherwise resume where this episode was left off (once per
            // mount): the newer of local and cloud if the cloud has already
            // answered, else the local copy now — `applyCloudOnce` follows a
            // later answer that knows a newer spot.
            restoredRef.current = true;
            const local = positions.loadLocal(posKey, episode.id);
            const decided = cloudSettledRef.current;
            const saved = decided
              ? openingPosition(local, cloudRef.current)
              : local;
            if (decided) cloudAppliedRef.current = true;
            // Judged against the episode's known length: the element may know
            // only the first fragments of it yet, and a spot past THAT is not
            // "finished", it is "not loaded yet".
            const target = resumePositionMs(
              saved?.positionMs ?? null,
              lengthMs(audio),
            );
            // Resuming a provisional row (left before its answer): keep its
            // anchor, so the decision this mount makes is the one it would
            // have.
            restoreAnchorRef.current = saved?.provisional?.anchorMs ?? target;
            if (target > 0 && !reachable(audio, target)) {
              pendingSeekRef.current = target;
              heldRestoreRef.current = true;
            }
            if (decided && local?.provisional) {
              // That decision is made now: store the winner as an ordinary row.
              if (saved === local) {
                positions.save(posKey, local.positionMs, local.durationMs, {
                  flush: true,
                  observedAtMs: local.updatedAtMs,
                });
              } else if (saved) {
                positions.save(posKey, saved.positionMs, saved.durationMs, {
                  localOnly: true,
                  observedAtMs: saved.updatedAtMs,
                });
              }
            }
            if (target > 0) {
              if (pendingSeekRef.current === null)
                reanchoredSeek(audio, target);
              setCurrentMs(target);
            }
          }
          lastSampleMsRef.current = audio.currentTime * 1000;
          lastGoodRef.current = {
            posMs: audio.currentTime * 1000,
            durMs,
            atMs: Date.now(),
          };
          updatePositionState();
          applyCloudOnce();
          if (playAfterFallbackRef.current) sleepTimer.current?.expireIfDue();
          const resume = playAfterFallbackRef.current;
          playAfterFallbackRef.current = null;
          if (resume) {
            const source = sourceGenRef.current;
            const generation = stopGeneration.current;
            void audio.play().catch((e: unknown) => {
              if (
                source !== sourceGenRef.current ||
                generation !== stopGeneration.current ||
                !audio.paused ||
                audio.error
              )
                return;
              wantPlayRef.current = false;
              setPlaying(false);
              if (e instanceof DOMException && e.name === "AbortError") return;
              setAudioError(
                toSaviError(e, {
                  component: "ui.playerView",
                  code: "playback_failed",
                }),
              );
            });
          }
        }}
        onDurationChange={(e) => {
          // An engine that cannot read the container's duration reports 0, not
          // NaN — and 0 is finite. Taking it overwrote the catalog duration,
          // which collapsed the seek bar to a 1 ms range, so every drag
          // restarted the episode. Keep what the library already knows.
          const seconds = e.currentTarget.duration;
          if (Number.isFinite(seconds) && seconds > 0) {
            setDurationMs(seconds * 1000);
            updatePositionState();
            applyHeldSeek(e.currentTarget);
          }
        }}
        onProgress={(e) => applyHeldSeek(e.currentTarget)}
      />
    </div>
  );
}

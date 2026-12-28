import {
  CaptionOptions,
  ListeningCaptions,
  useCaptionMode,
} from "./ListeningCaptions";
import { startRecall, type RecallSession } from "../lib/episodeRecall";
import EpisodeRecall from "./EpisodeRecall";
import { createPortal } from "react-dom";
import { learnerKey, observe } from "../lib/localEvidence";
import { passageWords } from "../lib/vocabularyEvidence";
import LoadingLabel from "./LoadingLabel";
import {
  captionDialoguePositions,
  isSpokenCaption,
} from "../lib/captionDialogue";
import { matchesLanguage } from "../lib/languageTag";
import EpisodeTranscriptText from "./EpisodeTranscriptText";
import EpisodeWordStudy from "./EpisodeWordStudy";
import {
  episodeWordStudy,
  type EpisodeStudyGroup,
} from "../lib/episodeWordStudy";
import { episodeStudySubtitles } from "../lib/episodeReadingLibrary";
import type { SubtitleCue } from "../lib/episodeReading";
import {
  readingTokens,
  segmentReadingText,
  type ReadingToken,
} from "../lib/readingStudy";
import SettingsGroup from "./SettingsGroup";
import BookCover from "./BookCover";
import { useSearchReturn } from "../lib/useSearchReturn";
import EpisodeFind from "./EpisodeFind";
import { Glyph } from "../coast/studio/Glyph";
import "../coast/book.css";
import ReadingDialog from "./ReadingDialog";
import { AnkiExportPreference } from "./ReaderStudySettings";
import { suspendDistantTranscriptRows } from "../lib/studyTranscriptLayout";
import {
  playbackResumeCheckpoint,
  setNextPlayback,
  hasNativeListeningTime,
  hasNativeHeard,
  ownsNativeHeard,
  playbackHeardCues,
  setPlaybackMediaInfo,
} from "../lib/playbackElement";
import {
  playbackErrorName,
  wasInterrupted,
  type PlaybackHandoff,
} from "../lib/playbackHandoff";
import { hasNativePlayback, PlaybackElement } from "../lib/playbackElement";
import { prepareEpisodeVocabulary } from "../lib/reviewPreparation";
import type { TargetWord } from "../lib/targets";
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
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
import { prepareSuccessor } from "../lib/prepareSuccessor";
import { trackAnalyticsEvent } from "../lib/analytics";
import { episodeKey, type LibraryEpisode } from "../lib/driveLibrary";
import { formatDuration } from "../lib/format";
import { fault, toSaviError } from "../lib/saviError";
import type { SaviError } from "../lib/saviError";
import { api, daemonApi, drainSoon, positions, queue } from "../lib/instances";
import { useAppLang } from "../lib/appLang";
import { pauseTakePreviews, registerRelistenStop } from "../lib/nowPlaying";
import { useEngagementClock } from "../lib/useEngagementClock";
import { scrollToPlaybackLine } from "../lib/scrollToPlaybackLine";
import { PlaybackTracker } from "../lib/playbackTracker";
import { SpeechAccumulator } from "../lib/speechStats";
import { holdSelfAudio } from "../lib/selfAudio";
import { markEpisodeOpen } from "../lib/openEpisodes";
import {
  setCondensedPlayback,
  createSkipTarget,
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
  nativeCheckpointMayStart,
  playbackCheckpointDue,
  playbackDisplayDurationMs,
  resolveResumePositionMs,
} from "../lib/playbackPosition";
import { SubtitlePlaybackBoundary } from "../lib/subtitlePlaybackBoundary";
import { showKeyOf, showOf } from "../lib/episodeDisplay";
import { nowPlayingMeta } from "../lib/nowPlayingMeta";
import { usePoster } from "../lib/usePoster";
import { youtubeThumbnail } from "../lib/showTile";
import { useReadingPreferences } from "../lib/readingPreferences";
import {
  findActiveLineIndex,
  nextLineStart,
  prevLineStart,
} from "../lib/sidecarSync";
import { SentencePreview } from "../lib/sentencePreview";
import {
  groupTranscriptLines,
  transcriptGroupText,
  transcriptJoiner,
} from "../lib/transcriptGrouping";
import { ReadingRepository } from "../lib/readingRepository";
import { ReadingStudyCache } from "../lib/readingStudyCache";
import { SubtitleTranslationLoader } from "../lib/subtitleTranslation";
import type { AnnotatedToken, Sidecar, SidecarLine } from "../lib/types";

import { useEpisodeStudy } from "../lib/useEpisodeStudy";
import { episodeAssetKey } from "../lib/useEpisodeAudio";
import {
  setWordToolsPreference,
  useWordToolsPreference,
} from "../lib/wordToolsPreference";

import TargetWordsPanel from "./TargetWordsPanel";
import Icon from "./Icon";
import FaultNotice from "./FaultNotice";
import { TimerButton } from "./SleepTimerControl";
import { useSleepTimer } from "../lib/useSleepTimer";
import ReadingOfflineDictionary from "./ReadingOfflineDictionary";
import { flagEpisodeLine } from "../lib/flagEpisodeLine";
import LineFlagButton from "./LineFlagButton";
import LegacyPositionRecovery from "./LegacyPositionRecovery";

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

export function blocksPlayerShortcut(
  target: EventTarget | null,
  unmodifiedKey?: string,
) {
  if (!(target instanceof Element)) return false;
  if (
    target.closest(
      '[role="dialog"], dialog, input, select, textarea, ' +
        '[contenteditable]:not([contenteditable="false"])',
    )
  )
    return true;
  if (
    (unmodifiedKey === "ArrowLeft" || unmodifiedKey === "ArrowRight") &&
    target.closest('.sleep-timer-trigger[aria-expanded="false"]')
  )
    return false;
  return Boolean(
    target.closest(".sleep-timer") ||
    (unmodifiedKey === " " && target.closest('button, [role="button"]')),
  );
}

export function playPlayerSentence(
  preview: SentencePreview,
  boundary: SubtitlePlaybackBoundary,
  startMs: number,
  endMs: number,
) {
  // Replay owns the grouped sentence boundary now. A delayed native clock
  // from before its seek must not trigger the earlier tap-to-define stop.
  boundary.clear(preview.audio);
  return preview.play(startMs, endMs);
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

// Drive's stamp can still describe a much shorter capture. The last cue
// gives a duration floor for the sidecar the player has already loaded.
function sidecarDurationFloor(lines: Sidecar["lines"]): number {
  const lastEndMs = lines[lines.length - 1]?.endMs ?? 0;
  if (!Number.isSafeInteger(lastEndMs) || lastEndMs <= 0) return 0;
  return lines.every(
    (line) =>
      line &&
      Number.isSafeInteger(line.endMs) &&
      line.endMs >= 0 &&
      line.endMs <= lastEndMs,
  )
    ? lastEndMs
    : 0;
}

interface Props {
  episode: LibraryEpisode;
  showKey?: string;
  /** Stable account namespace for resume checkpoints across auth startup. */
  accountId?: string;
  /** Start immediately when this screen was reached by episode completion. */
  autoPlay?: boolean;
  preview?: boolean;
  covered?: boolean;
  footerInset?: boolean;
  handoff?: PlaybackHandoff;
  onPlayRequest?(): void;
  /**
   * Keep the real player mounted but render its compact control above the app
   * shell.
   */
  minimized?: boolean;
  competingAudio?: boolean;
  takeRevision?: number;
  /**
   * Keep retained audio mounted, but let another full-screen player own the
   * bottom chrome.
   */
  hideCompactControls?: boolean;
  /** Render the compact control in the app shell's reserved dock. */
  withSidebar?: boolean;
  dockHost?: HTMLElement | null;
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
  showKey,
  accountId,
  autoPlay = false,
  preview = false,
  covered = false,
  footerInset = false,
  handoff,
  onPlayRequest,
  minimized = false,
  competingAudio = false,
  takeRevision = 0,
  hideCompactControls = false,
  withSidebar = false,
  dockHost,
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
  const [highlightTargets, setHighlightTargets] = useState(() =>
    storedBool("soak.highlightTargets", true),
  );
  const targetLemmas = useMemo(
    () =>
      new Set(highlightTargets ? targetWords.map((word) => word.lemma) : []),
    [highlightTargets, targetWords],
  );
  const sidecarKey = JSON.stringify([
    accountId,
    episodeAssetKey(episode, "sidecar"),
  ]);
  const [loadedSidecar, setSidecar] = useState<{
    key: string;
    value: Sidecar;
  } | null>(null);
  const sidecar =
    loadedSidecar?.key === sidecarKey ? loadedSidecar.value : null;
  const episodeLang = episode.lang ?? sidecar?.lang;
  const dialogue = useMemo(
    () => sidecar && captionDialoguePositions(sidecar.lines, episodeLang),
    [sidecar, episodeLang],
  );
  const spokenLines = useMemo(
    () => sidecar?.lines.filter((_, i) => dialogue?.[i] === i) ?? [],
    [sidecar, dialogue],
  );
  const transportLines = useMemo(
    () => (spokenLines.length ? spokenLines : (sidecar?.lines ?? [])),
    [spokenLines, sidecar],
  );
  const skipSilence = useMemo(
    () => createSkipTarget(spokenLines),
    [spokenLines],
  );
  const skipSilenceRef = useRef(skipSilence);
  skipSilenceRef.current = skipSilence;

  const driveHint = useRef<{
    key: string;
    floorMs: number;
    settled: boolean;
  } | null>(null);
  const [error, setError] = useState<SaviError | null>(null);
  // Kept apart from `error` (transcript/source resolution) so recovering the
  // <audio> element can clear ITS failure without hiding a sidecar failure.
  const [audioError, setAudioError] = useState<SaviError | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [listen, setListen] = useState(false);
  const [finding, setFinding] = useState(false);
  const findScope = "episode:" + sidecarKey;
  const dismissFind = useSearchReturn(findScope, setFinding);
  const [moment, saveMoment] = useState<number>();
  const [flagGroup, setFlagGroup] = useState<number>();
  const [sessionFlags, setSessionFlags] = useState<{
    transcript: Sidecar;
    ids: ReadonlySet<number>;
  }>();
  const [playing, setPlaying] = useState(false);
  const [recall, offerRecall] = useState<{
    session: RecallSession;
    source: Sidecar;
  }>();
  const [attempt, showAttempt] = useState<RecallSession>();
  const availableRecall =
    recall && recall.source === sidecar && recall.session.owner === learnerKey()
      ? recall.session
      : undefined;
  const [playerSettingsOpen, setPlayerSettingsOpen] = useState(false);
  const [speed, setSpeed] = useState(storedSpeed);
  const [currentMs, setCurrentMs] = useState(() =>
    preview
      ? resumePositionMs(
          positions.loadLocal(episodeKey(episode), episode.id)?.positionMs ??
            null,
          episode.durationMs,
        )
      : 0,
  );
  const currentMsRef = useRef(currentMs);
  currentMsRef.current = currentMs;
  const [durationMs, setDurationMs] = useState(episode.durationMs);
  const transcriptDurationMs = useMemo(
    () =>
      sidecar?.lines.reduce(
        (maximum, line) => Math.max(maximum, line.endMs),
        0,
      ) ?? 0,
    [sidecar],
  );
  const knownDurationMs = playbackDisplayDurationMs(
    durationMs,
    episode.durationMs,
    transcriptDurationMs,
  );
  const unboundedDurationMs = playbackDisplayDurationMs(
    knownDurationMs,
    currentMs,
  );
  const [indexedDriveRange, setIndexedDriveRange] = useState<{
    key: string;
    durationMs: number;
  } | null>(null);
  const showLabel = showOf(episode);
  const posterKey =
    episode.showId?.trim() || showKey || showKeyOf(episode) || showLabel || "";
  const episodeThumb = youtubeThumbnail(episode.captureId);
  const showArt = usePoster(posterKey, showLabel ?? "", episodeThumb === null);
  const artworkUrl =
    episodeThumb ?? showArt?.posterUrl ?? showArt?.backdropUrl ?? undefined;
  // Furigana + word-status coloring (Japanese episodes with an analyzer).
  const wordTools = useWordToolsPreference();
  const [studyRevision, setStudyRevision] = useState(0);
  const {
    annotated: received,
    studyError,
    flagLemmas,
  } = useEpisodeStudy(
    episode,
    sidecar,
    wordTools.enabled,
    studyRevision,
    !minimized,
  );
  // An older analysis can reuse the same cue numbers after a transcript
  // edit. Never let it replace the displayed sentence or supply its flags.
  const annotated = useMemo(() => {
    const matched = new Map<number, AnnotatedToken[]>();
    const compact = (text: string) => text.replace(/\s+/gu, "");
    for (const line of sidecar?.lines ?? []) {
      const tokens = received.get(line.index);
      if (!tokens?.length) continue;
      const text = tokens.map((token) => token.text).join("");
      if (compact(text) === compact(line.text)) matched.set(line.index, tokens);
    }
    return matched;
  }, [received, sidecar]);
  const localWords = useMemo(() => {
    const words = new Map<number, AnnotatedToken[]>();
    if (matchesLanguage(episodeLang, "ja") && wordTools.enabled && sidecar) {
      for (const line of sidecar.lines) {
        if (!annotated.get(line.index)?.length)
          words.set(line.index, segmentReadingText(line.text, episodeLang));
      }
    }
    return words;
  }, [annotated, episodeLang, sidecar, wordTools.enabled]);
  const hasReadings = useMemo(() => {
    for (const tokens of annotated.values()) {
      if (tokens.some((token) => token.reading)) return true;
    }
    return false;
  }, [annotated]);
  const [furigana, setFurigana] = useState(() =>
    storedBool(FURIGANA_KEY, true),
  );
  const [wordColor, setWordColor] = useState(() =>
    storedBool(WORD_COLOR_KEY, true),
  );
  const [showTranslations, setShowTranslations] = useState(() =>
    storedBool(TRANSLATIONS_KEY, false),
  );
  const [translations, setTranslations] = useState<
    ReadonlyMap<string, TranslationState>
  >(new Map());
  const [definition, setDefinition] = useState<{
    line: SidecarLine;
    token: ReadingToken;
    tokens: ReadingToken[];
    studyGroup?: EpisodeStudyGroup;
  } | null>(null);
  const [studyNotice, setStudyNotice] = useState("");
  const [knownLemmas, setKnownLemmas] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const studyRepository = useMemo(() => new ReadingRepository(), [accountId]);
  const studyPreferences = useReadingPreferences(studyRepository.scope);
  const loadStudyTrack = useMemo(() => {
    let track: Promise<SubtitleCue[]> | undefined;
    return () => {
      if (!sidecar) return Promise.resolve([]);
      track ??= episodeStudySubtitles(
        episode,
        sidecar,
        studyRepository.scope,
      ).catch(() => {
        track = undefined;
        return [];
      });
      return track;
    };
  }, [episode, sidecar, studyRepository.scope]);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioBlocked = competingAudio || hideCompactControls;
  const competing = useRef(audioBlocked);
  const appLang = useAppLang();
  const reportedLang =
    sidecar?.lang && sidecar.lang !== "und" ? sidecar.lang : episode.lang;
  const sourceLang =
    reportedLang && reportedLang !== "und" ? reportedLang : appLang;
  const captionControl = useCaptionMode(
    JSON.stringify([learnerKey(), sourceLang]),
  );
  const translationTarget = sourceLang.toLowerCase().startsWith("en")
    ? null
    : "en";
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
    enabled: !preview && !audioBlocked && !hasNativeListeningTime(),
    kind: "relisten",
    backgroundKind: "relisten",
    lang: episodeLang ?? appLang,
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
    everPlayed: () => !minimized && (audioRef.current?.played.length ?? 0) > 0,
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
  const groupElsRef = useRef(new Map<number, HTMLElement>());
  const transcriptRef = useRef<HTMLElement | null>(null);
  const userScrollAtRef = useRef(0);
  // Resume-at-position bookkeeping. The resume point is keyed on the episode's
  // durable identity, so its Drive copy and the other device share it.
  const posKey = episodeKey(episode);
  // Whether this mount has applied a resume point to the element yet. Until
  // it has (and metadata is in), the element's position is not the
  // listener's — nothing may be saved from it.
  const restoredRef = useRef(false);
  const checkpointReadyRef = useRef(false);
  const restoredTargetRef = useRef<number | null>(null);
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
  // Set only on the view that owned a track when Android advanced it. That
  // retiring view must never checkpoint the successor under the old episode;
  // the freshly keyed successor view starts with this flag clear and can own
  // native time updates immediately, even though no second metadata event is
  // required from the already-ready foreground service.
  const nativeAdvancedAwayRef = useRef(false);
  // Playback clock + seek-readiness machine.
  const rafRef = useRef<number | null>(null);
  // wall-clock of the last throttled currentMs update
  const sampleAtRef = useRef(0);
  const persistBeforeClose = useRef<() => void>(() => {});
  // A seek held until the selected media can reach it.
  const pendingSeekRef = useRef<{ key: string; ms: number } | null>(null);
  const holdSeek = useCallback(
    (ms: number) => {
      pendingSeekRef.current = { key: sidecarKey, ms };
    },
    [sidecarKey],
  );
  // Whether `pendingSeekRef` holds an AUTOMATIC restore — the open's resume
  // point, or a followed cloud position — rather than the listener's own
  // seek or a recovery's spot. A newer cloud answer may replace an automatic
  // hold; it must never replace what the listener chose.
  const heldRestoreRef = useRef<"audio-length" | "drive-hint" | null>(null);
  // Whether the user wants sound: set by play, cleared by a real pause. An
  // erroring element fires no pause, so this survives into the recovery.
  const wantPlayRef = useRef(false);
  const autoRecoverAtRef = useRef<number | null>(null);
  const autoStartedRef = useRef(false);
  const subtitleBoundaryRef = useRef(new SubtitlePlaybackBoundary());
  const sentencePreviewRef = useRef<SentencePreview | null>(null);
  const translationsRef =
    useRef<ReadonlyMap<string, TranslationState>>(translations);
  translationsRef.current = translations;
  const translationRevisionRef = useRef(0);
  const translationCache = useMemo(
    () => new ReadingStudyCache(studyRepository),
    [studyRepository],
  );
  const translationLoader = useMemo(
    () =>
      new SubtitleTranslationLoader(translationCache, (text, target, source) =>
        api.translate(text, target, source),
      ),
    [translationCache, sidecar],
  );

  useEffect(
    () => () => {
      const audio = audioRef.current;
      if (audio) subtitleBoundaryRef.current.clear(audio);
      sentencePreviewRef.current?.cancel();
    },
    [episode.id],
  );

  // The <audio> src resolves per source: a daemon URL, the SW-proxied Drive
  // URL, or (no SW) a blob URL that must be revoked on unmount.
  // `<audio src>` — only when the episode can't be streamed (see below).
  const [audioSrc, setAudioSrc] = useState<string | null>(null);
  const openedAsPreview = useRef(preview).current;
  const native = hasNativePlayback();
  const nativeTakeover = useRef(false);
  const revokePreview = useRef<(() => void) | undefined>(undefined);
  const cancelPreview = useRef<(() => void) | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [playbackNotice, setPlaybackNotice] = useState<string | null>(null);
  useLayoutEffect(() => {
    if (!preview || covered) return;
    return () => cancelPreview.current?.();
  }, [preview, covered]);
  useEffect(() => () => revokePreview.current?.(), []);
  // The streaming player feeding the element, when there is one. It sets the
  // element's src itself (a MediaSource URL), so `audioSrc` stays null.
  const streamRef = useRef<StreamingAudio | null>(null);
  const getDeclaredDriveDuration = useCallback(
    () =>
      episode.source === "drive" ? streamRef.current?.declaredDurationMs : null,
    [episode.source],
  );
  const pendingSeekMs = useCallback(() => {
    const seek = pendingSeekRef.current;
    if (seek?.key !== sidecarKey) return null;
    const limit =
      heldRestoreRef.current === null ? getDeclaredDriveDuration() : null;
    return Math.min(seek.ms, limit ?? seek.ms);
  }, [getDeclaredDriveDuration, sidecarKey]);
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
  const stopGeneration = useRef(0);
  const stopPendingPlayback = useCallback(() => {
    stopGeneration.current++;
    nativeTakeover.current = false;
    wantPlayRef.current = false;
    if (!updateFallback(false)) setPlaying(false);
  }, [updateFallback]);
  const onSleepExpired = useCallback(() => {
    handoff?.cancel();
    stopPendingPlayback();
  }, [handoff, stopPendingPlayback]);
  const sleepTimer = useSleepTimer(audioRef, onSleepExpired, !preview);
  const { beforePlay: beforeSleepPlay, expireIfDue: expireSleepTimer } =
    sleepTimer;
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
    setIndexedDriveRange(null);
    if (at !== null && restoredRef.current) {
      holdSeek(at);
      heldRestoreRef.current = null;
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
        if (takeRevision > 0 && latestEpisodeRef.current.source === "daemon") {
          const src = new URL(resolved.url, location.href);
          src.searchParams.set("takeRevision", String(takeRevision));
          setAudioSrc(src.href);
        } else {
          setAudioSrc(resolved.url);
        }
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

  // Content identity, not the object's: a library refresh hands over a new
  // episode object, and that must not restart a persistent player's audio.
  const audioKey = JSON.stringify([
    accountId,
    episodeAssetKey(episode, "audio"),
    takeRevision,
    daemonApi.baseUrl,
  ]);
  const latestEpisodeRef = useRef(episode);
  latestEpisodeRef.current = episode;

  // How the audio reaches the element. Streamed (streamingAudio.ts) wherever
  // the browser has Media Source Extensions and the file is a fragmented MP4:
  // full length known at once, fetching from wherever playback is. Otherwise
  // — a plain MP4, no MSE, a stream that can't start — `<audio src>` exactly
  // as before: the daemon URL, the SW-proxied Drive URL, or a blob URL.
  useEffect(() => {
    if (openedAsPreview && audioUrlNonce === 0) return;
    let revoke: (() => void) | undefined;
    let cancelled = false;
    const audio = audioRef.current;
    setIndexedDriveRange(null);
    if (pendingSeekRef.current && pendingSeekRef.current.key !== sidecarKey) {
      pendingSeekRef.current = null;
      heldRestoreRef.current = null;
      seekShowRef.current = null;
      setCurrentMs(0);
    }
    void (async () => {
      // A native foreground service owns its own media pipeline: no MSE there.
      if (
        audio &&
        latestEpisodeRef.current.playback !== "saved" &&
        !hasNativePlayback() &&
        StreamingAudio.supported()
      ) {
        const episode = latestEpisodeRef.current;
        const stream = new StreamingAudio(audio, episodeRangeFetcher(episode), {
          knownDurationMs: Math.max(
            episode.durationMs > 0 ? episode.durationMs : 0,
            driveHint.current?.key === sidecarKey
              ? driveHint.current.floorMs
              : 0,
          ),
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
        if (ok) {
          const declared = stream.declaredDurationMs;
          if (
            episode.source === "drive" &&
            streamRef.current === stream &&
            declared !== null
          ) {
            setIndexedDriveRange({ key: audioKey, durationMs: declared });
          }
          return;
        }
        stream.destroy();
        if (streamRef.current === stream) streamRef.current = null;
      }
      const resolved = await resolveAudioUrl(latestEpisodeRef.current);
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
  }, [audioKey, audioUrlNonce, openedAsPreview]);

  // ── Sidecar + playback tracker ─────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    setError(null);
    const settleDriveHint = (hint: NonNullable<typeof driveHint.current>) => {
      hint.settled = true;
      const audio = audioRef.current;
      if (!cancelled && audio && streamRef.current?.usesDurationHint()) {
        applyHeldSeek(audio);
      }
    };
    resolveSidecar(episode)
      .then(async (s) => {
        if (cancelled) return;
        linesRef.current = s.lines;
        const seen =
          !!positions.loadLocal(episodeKey(episode), episode.id) ||
          !!audioRef.current?.played?.length;
        void startRecall(episode, s, seen)
          .then((session) => {
            if (cancelled || !session) return;
            offerRecall({ session, source: s });
            void session.sync().catch(() => {
              /* Offline copy remains. */
            });
          })
          .catch(() => {
            /* Storage is optional for playback. */
          });
        void prepareEpisodeVocabulary(episode, s).catch(() => {
          /* Durable retry occurs on next open; playback must not wait. */
        });
        const profile = learnerKey();
        trackerRef.current = new PlaybackTracker(s.lines, (lineIndex, atMs) => {
          const line = s.lines[lineIndex];
          if (!isSpokenCaption(line.text, episode.lang ?? s.lang)) return;
          speechRef.current.addLine(line);
          if (profile && matchesLanguage(episode.lang ?? s.lang, "ja")) {
            observe(
              profile,
              passageWords(line.text),
              "listening",
              "exposure",
              Date.now(),
              "",
              episode,
            );
          }
          if (ownsNativeHeard(audioRef.current) && episode.source !== "daemon")
            return;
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
                  lang: episode.lang ?? s.lang ?? "und",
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
        setSidecar({ key: sidecarKey, value: s });
        if (episode.source === "drive") {
          const floorMs = sidecarDurationFloor(s.lines);
          const hint = { key: sidecarKey, floorMs, settled: false };
          driveHint.current = hint;
          await streamRef.current?.extendDurationHint(floorMs);
          settleDriveHint(hint);
        }
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        if (episode.source === "drive") {
          const hint = { key: sidecarKey, floorMs: 0, settled: false };
          driveHint.current = hint;
          settleDriveHint(hint);
        }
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
  }, [sidecarKey, reloadNonce]);

  // ── Playback clock (rAF-driven) + MediaSession position ────────────────
  const updatePositionState = useCallback(() => {
    if (
      preview ||
      competing.current ||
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
  }, [preview]);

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
  // Native playback arms its checkpoints separately (`checkpointReadyRef`): a
  // retiring view that Android advanced away from must never save the
  // successor's position under the old episode.
  const checkpointAllowed = (): boolean =>
    !hasNativePlayback() || checkpointReadyRef.current;
  const positionIsListeners = (audio: HTMLAudioElement): boolean =>
    restoredRef.current &&
    audio.readyState >= 1 /* HAVE_METADATA */ &&
    pendingSeekMs() === null &&
    !audio.error;

  // Where playback logically is, for the follow decisions: a held automatic
  // restore is where the open put the listener, even while the element —
  // which may know only the first fragments yet — still reads 0.
  const logicalMs = (audio: HTMLAudioElement): number => {
    const pending = pendingSeekMs();
    return heldRestoreRef.current && pending !== null
      ? pending
      : audio.currentTime * 1000;
  };

  // The episode's length as the library knows it. A fragmented MP4 without an
  // up-front index (everything before 0.76.6, until migrated) reveals its
  // length to the element only as fragments arrive — 0:30, then 1:30, … — and
  // the element clamps every seek to that. The library's figure is what the
  // seek bar and the resume rules go by; a position past what the element
  // knows yet is HELD (`pendingSeekRef`) and applied when it gets there.
  const indexedDriveDurationMs =
    indexedDriveRange?.key === audioKey ? indexedDriveRange.durationMs : null;
  const displayedDurationMs = indexedDriveDurationMs ?? unboundedDurationMs;
  const boundDriveScrub = (ms: number) =>
    Math.min(ms, indexedDriveDurationMs ?? ms);
  const elementDurationMs = (audio: HTMLAudioElement): number =>
    Number.isFinite(audio.duration) && audio.duration > 0
      ? audio.duration * 1000
      : 0;
  const lengthMs = (audio: HTMLAudioElement): number =>
    Math.max(
      elementDurationMs(audio),
      knownDurationMs,
      driveHint.current?.key === sidecarKey ? driveHint.current.floorMs : 0,
    );
  const resumeLengthMs = (audio: HTMLAudioElement): number =>
    getDeclaredDriveDuration() ?? lengthMs(audio);
  const awaitingDriveHint = () =>
    episode.source === "drive" &&
    streamRef.current?.usesDurationHint() === true &&
    (driveHint.current?.key !== sidecarKey || !driveHint.current.settled);
  const planResume = (
    audio: HTMLAudioElement,
    saved: StoredPosition | null,
  ) => {
    const position = saved?.positionMs ?? null;
    const target = resumePositionMs(position, resumeLengthMs(audio));
    if (target > 0 || !awaitingDriveHint()) {
      return { target, waitForHint: false };
    }
    // Recheck the end guard when the legacy stream's sidecar arrives.
    const tentative = resumePositionMs(position, 0);
    return { target: tentative, waitForHint: tentative > 0 };
  };
  const reachable = (audio: HTMLAudioElement, ms: number): boolean =>
    audio.readyState >= 1 && ms <= elementDurationMs(audio);

  // Apply a held position once the element can reach it — or drop it once the
  // whole file is read and it lies past the end (the library overstated the
  // length): start fresh, like `resumePositionMs` for a spot past the end.
  const applyHeldSeek = (audio: HTMLAudioElement): void => {
    const held = pendingSeekMs();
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
    const needsDriveHint = heldRestoreRef.current === "drive-hint";
    if (needsDriveHint && awaitingDriveHint()) return;
    const canReach = reachable(audio, held);
    if (!canReach) {
      const b = audio.buffered;
      const fullyRead =
        b.length > 0 &&
        b.end(b.length - 1) * 1000 >= elementDurationMs(audio) - 50;
      if (!fullyRead || awaitingDriveHint()) return;
    }
    const shouldSeek = canReach
      ? !needsDriveHint || resumePositionMs(held, resumeLengthMs(audio)) > 0
      : held < elementDurationMs(audio) - END_GUARD_MS;
    pendingSeekRef.current = null;
    heldRestoreRef.current = null;
    // The element may still report the old position until audio lands.
    const at = shouldSeek ? held : audio.currentTime * 1000;
    if (shouldSeek) {
      reanchoredSeek(audio, held);
    } else if (needsDriveHint && restoreAnchorRef.current === held) {
      restoreAnchorRef.current = 0;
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
    sentencePreviewRef.current?.tick();
    // Engaged time (SV-21). Sampled here as well as on the clock's own
    // interval: backgrounded audio is the whole point of `relisten`, and iOS
    // Safari can freeze a hidden tab's timers while the media pipeline keeps
    // firing. Extra ticks are free — credit comes from the delta, not the
    // count.
    engagement.sample();
    const tMs = audio.currentTime * 1000;
    const restoredTarget = restoredTargetRef.current;
    if (restoredTarget !== null) {
      // Some Chromium/WebKit media pipelines accept a seek at metadata time
      // and then reset it to zero while the remaining headers settle. Keep the
      // saved target visible and reapply it once the element is seekable. Only
      // a position BEHIND the target is that reset: past it, the seek took and
      // playback has simply moved on.
      if (tMs <= restoredTarget - 1000) {
        setCurrentMs(restoredTarget);
        if (audio.readyState >= 1) audio.currentTime = restoredTarget / 1000;
        return;
      }
      restoredTargetRef.current = null;
      checkpointReadyRef.current = true;
    }
    const subtitleEnd = subtitleBoundaryRef.current.stopIfReached(
      audio,
      (endMs) => reanchoredSeek(audio, endMs),
    );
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
    const clock = { wallMs: Date.now(), rate: audio.playbackRate || 1 };
    if (
      condensedRef.current &&
      !sentencePreviewRef.current?.isActive() &&
      !audio.paused &&
      !audio.ended
    ) {
      const target = skipSilenceRef.current(tMs);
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
      if (positionIsListeners(audio) && checkpointAllowed()) {
        lastGoodRef.current = {
          posMs: tMs,
          durMs: audio.duration * 1000,
          atMs: movedAtRef.current || now,
        };
        if (
          dirtyRef.current &&
          playbackCheckpointDue(tMs, now, lastSaveRef.current) &&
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

  useLayoutEffect(() => {
    translationRevisionRef.current += 1;
    translationsRef.current = new Map();
    setTranslations(new Map());
    return () => {
      translationRevisionRef.current += 1;
    };
  }, [episode.id, sourceLang, sidecar, studyRepository.scope]);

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
  // Save the current offset — locally, and flushed to the cloud — when the
  // page is hidden, frozen, or closed, or the player unmounts, so a reload
  // (or the other device) resumes here. React unmount cleanup does NOT run
  // when the browser kills the page — exactly the case to cover — hence the
  // page-lifecycle listeners. `freeze` is the last event Chrome on Android
  // fires before it discards a background tab to reclaim memory (SV-59); a
  // screen-off phone also keeps saving from the timeupdate-driven sample loop
  // while audio plays, so an abrupt kill loses at most one tick.
  useEffect(() => {
    if (preview) return;
    const persist = (keepalive: boolean, closing = false) => {
      const audio = audioRef.current;
      const previousMs = lastSampleMsRef.current ?? restoreAnchorRef.current;
      if (
        closing &&
        audio &&
        !audio.paused &&
        !audio.ended &&
        audio.currentTime * 1000 > previousMs &&
        positionIsListeners(audio)
      ) {
        dirtyRef.current = true;
        movedAtRef.current = Date.now();
      }
      if (!dirtyRef.current) return;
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
      if (!at || !checkpointAllowed()) return;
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
    persistBeforeClose.current = () => persist(false, true);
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
  }, [preview, posKey]);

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
        (pendingSeekMs() !== null && !heldRestoreRef.current)
      )
        return false;
      const { target, waitForHint } = planResume(audio, saved);
      if (Math.abs(target - logicalMs(audio)) < 1000) return false;
      // Following the other device is not listening here — re-anchor. Past
      // what the element knows yet: held, applied when it gets there.
      restoredTargetRef.current = null;
      if (!waitForHint && reachable(audio, target)) {
        pendingSeekRef.current = null;
        heldRestoreRef.current = null;
        reanchoredSeek(audio, target);
      } else {
        holdSeek(target);
        heldRestoreRef.current = waitForHint ? "drive-hint" : "audio-length";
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
    [holdSeek, pendingSeekMs, posKey, updatePositionState],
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
      if (preview && !userSeekedRef.current && !cancelPreview.current) {
        const saved = openingPosition(localAtOpenRef.current, cloud);
        const ms = resumePositionMs(
          saved?.positionMs ?? null,
          episode.durationMs,
        );
        currentMsRef.current = ms;
        setCurrentMs(ms);
        setActiveIndex(findActiveLineIndex(linesRef.current, ms));
      }
      if (!preview) applyCloudOnce();
    });
  }, [posKey, episode.id, episode.durationMs, applyCloudOnce, preview]);

  // ── Controls ───────────────────────────────────────────────────────────
  // The seek bar SCRUBS while a finger or the mouse button is down: it shows
  // where you are dragging, and nothing else moves it — and the audio seeks
  // once, on release. Seeking on every movement made the playhead chase the
  // finger (touching near the knob first sent it back to the start), and
  // each of those seeks abandoned and restarted the stream's loading; the
  // playing position kept rewriting the knob mid-drag.
  const [scrubMs, setScrubMs] = useState<number | null>(null);
  const seekBarPositionMs = boundDriveScrub(scrubMs ?? currentMs);
  const scrubPointer = useRef<number | null>(null);
  const scrubMsRef = useRef<number | null>(null);
  const seekAfterScrub = useRef<(ms: number) => void>(() => {});
  const finishScrub = useCallback(function finish(event: Event) {
    if (scrubPointer.current === null) return;
    if ("pointerId" in event && event.pointerId !== scrubPointer.current)
      return;
    scrubPointer.current = null;
    window.removeEventListener("pointerup", finish);
    window.removeEventListener("pointercancel", finish);
    window.removeEventListener("blur", finish);
    const target = scrubMsRef.current;
    scrubMsRef.current = null;
    setScrubMs(null);
    if (event.type === "pointerup" && target !== null)
      seekAfterScrub.current(target);
  }, []);
  const startScrub = (event: React.PointerEvent<HTMLInputElement>) => {
    if (scrubPointer.current !== null || event.button !== 0) {
      event.preventDefault();
      return;
    }
    scrubPointer.current = event.pointerId;
    scrubMsRef.current = null;
    window.addEventListener("pointerup", finishScrub);
    window.addEventListener("pointercancel", finishScrub);
    window.addEventListener("blur", finishScrub);
  };
  useEffect(
    () => () => {
      window.removeEventListener("pointerup", finishScrub);
      window.removeEventListener("pointercancel", finishScrub);
      window.removeEventListener("blur", finishScrub);
    },
    [finishScrub],
  );

  const scrollToLine = useCallback(
    (index: number, behavior: ScrollBehavior = "smooth") => {
      if (index < 0) return;
      const line = lineElsRef.current.get(index);
      if (behavior === "smooth") scrollToPlaybackLine(line);
      else line?.scrollIntoView({ block: "center", behavior });
    },
    [],
  );

  const seekToMs = useCallback(
    (requestedMs: number) => {
      const audio = audioRef.current;
      const ms = Math.min(
        requestedMs,
        getDeclaredDriveDuration() ?? requestedMs,
      );
      userSeekedRef.current = true;
      seekCountRef.current += 1;
      currentMsRef.current = ms;
      if (!preview) dirtyRef.current = true;
      showSeekTarget(ms);
      movedAtRef.current = Date.now();
      if (audio) subtitleBoundaryRef.current.clear(audio);
      sentencePreviewRef.current?.cancel();
      restoredTargetRef.current = null;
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
      if (audio && reachable(audio, ms)) {
        // Never measured as listening — in either direction, and even when a
        // stall follows (the seek's own timeupdate waits for data).
        pendingSeekRef.current = null;
        reanchoredSeek(audio, ms);
        updatePositionState();
      } else {
        // Before metadata, or past what the element knows of the length yet:
        // held, applied on metadata / as the length grows.
        holdSeek(ms);
        heldRestoreRef.current = null;
      }
    },
    [
      getDeclaredDriveDuration,
      holdSeek,
      preview,
      scrollToLine,
      updatePositionState,
    ],
  );

  seekAfterScrub.current = seekToMs;

  const goPrev = useCallback(() => {
    const t = prevLineStart(
      transportLines,
      preview
        ? currentMsRef.current
        : (audioRef.current?.currentTime ?? 0) * 1000,
    );
    if (t !== null) seekToMs(t);
  }, [preview, seekToMs, transportLines]);

  const goNext = useCallback(() => {
    const t = nextLineStart(
      transportLines,
      preview
        ? currentMsRef.current
        : (audioRef.current?.currentTime ?? 0) * 1000,
    );
    if (t !== null) seekToMs(t);
  }, [preview, seekToMs, transportLines]);

  // Reload a failed <audio> element in place: re-hand the service worker its
  // Drive token (a killed worker forgets it — see swDriveToken.ts), `load()`
  // again, and resume where it was. Without this an errored element stays
  // errored and every play() rejects with NotSupportedError until remount.
  const recoverAudio = useCallback(
    async (andPlay: boolean) => {
      const audio = audioRef.current;
      if (!audio) return;
      // One at a time: a second tap / lock-screen play / auto-retry during the
      // await would `load()` again and abort the first `play()`.
      if (recoveringRef.current) return;
      recoveringRef.current = true;
      wantPlayRef.current = andPlay;
      if (!andPlay) setPlaying(false);
      const generation = sourceGenRef.current;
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
          sourceGenRef.current !== generation ||
          !audio.isConnected
        )
          return;
        if (at !== null) {
          holdSeek(at);
          heldRestoreRef.current = null;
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
      if (reloaded && wantPlayRef.current && !expireSleepTimer()) {
        await audio.play().catch((e: unknown) => {
          if (audio.error) return; // onError reports it
          // A newer load() superseding this one is not a failure to show.
          if (wasInterrupted(e)) return;
          setAudioError(
            toSaviError(e, {
              component: "ui.playerView",
              code: "playback_failed",
            }),
          );
        });
      }
    },
    [expireSleepTimer, holdSeek],
  );

  const pausePlayback = useCallback(() => {
    const audio = audioRef.current;
    const pending = wantPlayRef.current;
    stopPendingPlayback();
    sentencePreviewRef.current?.cancel();
    if (audio && (pending || !audio.paused)) audio.pause();
  }, [stopPendingPlayback]);

  useLayoutEffect(() => {
    if (preview) return;
    const stop = () => {
      handoff?.cancel();
      persistBeforeClose.current();
      pausePlayback();
    };
    const unregister = registerRelistenStop(stop);
    const unregisterOwner = handoff?.registerOwner(stop);
    return () => {
      unregister();
      unregisterOwner?.();
    };
  }, [handoff, pausePlayback, preview]);

  useLayoutEffect(() => {
    competing.current = audioBlocked;
    if (audioBlocked) {
      if (!preview) handoff?.cancel();
      if (autoPlay) autoStartedRef.current = true;
      pausePlayback();
    }
    engagement.sample();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- latest inputs
  }, [audioBlocked, autoPlay, handoff, minimized, pausePlayback, preview]);

  const reportPlayFailure = useCallback((reason: unknown) => {
    if (wasInterrupted(reason)) return;
    setPlaybackNotice(
      playbackErrorName(reason) === "NotAllowedError"
        ? "Tap Play to start this episode."
        : "Playback failed. Check the audio and try again.",
    );
  }, []);

  const playOwner = useCallback(
    (audio: HTMLAudioElement) => {
      if (competing.current) return;
      nativeTakeover.current = false;
      handoff?.playEpisode();
      sentencePreviewRef.current?.cancel();
      beforeSleepPlay();
      if (updateFallback(true)) return;
      if (audio.error) {
        wantPlayRef.current = true;
        void recoverAudio(true);
        return;
      }
      setPlaybackNotice(null);
      wantPlayRef.current = true;
      const generation = ++stopGeneration.current;
      void audio.play().catch((reason: unknown) => {
        if (generation !== stopGeneration.current || audio !== audioRef.current)
          return;
        wantPlayRef.current = false;
        if (audio.error || wasInterrupted(reason)) return;
        setAudioError(
          toSaviError(reason, {
            component: "ui.playerView",
            code: "playback_failed",
          }),
        );
      });
    },
    [beforeSleepPlay, handoff, recoverAudio, updateFallback],
  );

  const playPreview = useCallback(() => {
    if (!handoff || covered || competing.current) return;
    if (cancelPreview.current) {
      cancelPreview.current();
      return;
    }
    const audio = audioRef.current;
    setPlaybackNotice(null);
    if (!audioSrc && (!audio || episode.source !== "daemon")) {
      // Drive token minting and downloads may outlast a browser gesture.
      const controller = new AbortController();
      const cancel = () => {
        controller.abort();
        cancelPreview.current = null;
        setPreviewBusy(false);
        setPlaybackNotice(null);
      };
      const finish = handoff.track(cancel);
      cancelPreview.current = () => {
        if (finish()) cancel();
      };
      setPreviewBusy(true);
      setPlaybackNotice("Preparing audio…");
      void resolveAudioUrl(episode, controller.signal).then(
        (resolved) => {
          if (!finish()) {
            resolved.revoke?.();
            return;
          }
          cancelPreview.current = null;
          setPreviewBusy(false);
          revokePreview.current = resolved.revoke;
          setAudioSrc(resolved.url);
          setPlaybackNotice("Audio is ready. Tap Play to listen.");
        },
        (reason: unknown) => {
          if (!finish()) return;
          cancelPreview.current = null;
          setPreviewBusy(false);
          reportPlayFailure(reason);
        },
      );
      return;
    }

    const ms = Math.min(
      currentMsRef.current,
      getDeclaredDriveDuration() ?? currentMsRef.current,
    );
    holdSeek(ms);
    heldRestoreRef.current = null;
    handoff.playEpisode();
    if (native) {
      // The native bridge has one active episode. Only load it after the
      // source is ready and the learner chooses Play.
      nativeTakeover.current = true;
      userSeekedRef.current = true;
      handoff.pauseOwner();
      onPlayRequest?.();
      return;
    }
    if (!audio) return;
    if (!audioSrc && !audio.hasAttribute("src"))
      audio.src = daemonApi.audioUrl(episode.id);
    if (audio.error) audio.load();
    setPreviewBusy(true);
    const cancel = () => {
      audio.pause();
      cancelPreview.current = null;
      setPreviewBusy(false);
    };
    const finish = handoff.track(cancel);
    cancelPreview.current = () => {
      if (finish()) cancel();
    };
    if (reachable(audio, ms)) {
      audio.currentTime = ms / 1000;
      pendingSeekRef.current = null;
      restoredRef.current = true;
      restoreAnchorRef.current = ms;
    }
    // Call play in the gesture, on the element that will own playback.
    void audio.play().then(
      () => {
        if (!finish()) return;
        cancelPreview.current = null;
        setPreviewBusy(false);
        if (audio.paused || audio.ended) return;
        userSeekedRef.current = true;
        handoff.pauseOwner();
        onPlayRequest?.();
      },
      (reason: unknown) => {
        if (!finish()) return;
        cancelPreview.current = null;
        setPreviewBusy(false);
        reportPlayFailure(reason);
      },
    );
  }, [
    audioSrc,
    covered,
    episode,
    getDeclaredDriveDuration,
    handoff,
    holdSeek,
    native,
    onPlayRequest,
    reportPlayFailure,
  ]);

  // A failed element can still report paused=false. Use the visible action
  // so both the button and Space can restart playback after an error.
  const showPause = (playing && audioError === null) || previewBusy;
  const togglePlay = useCallback(() => {
    if (covered || competing.current) return;
    if (preview) {
      playPreview();
      return;
    }
    const audio = audioRef.current;
    if (!audio) return;
    if (showPause) {
      handoff?.cancel();
      pausePlayback();
    } else playOwner(audio);
  }, [
    covered,
    handoff,
    playOwner,
    playPreview,
    preview,
    pausePlayback,
    showPause,
  ]);

  const playFromLine = useCallback(
    (line: SidecarLine) => {
      seekToMs(line.startMs);
      if (preview) {
        if (!cancelPreview.current) playPreview();
        return;
      }
      const audio = audioRef.current;
      if (audio && audio.paused) playOwner(audio);
    },
    [playOwner, playPreview, preview, seekToMs],
  );

  const playSentencePreview = useCallback(
    (line: SidecarLine) => {
      const audio = audioRef.current;
      if (!audio) return Promise.reject(Error("Audio is not ready yet."));
      let preview = sentencePreviewRef.current;
      if (!preview || preview.audio !== audio) {
        preview?.cancel();
        preview = new SentencePreview(audio);
        sentencePreviewRef.current = preview;
      }
      const position = linesRef.current.findIndex(
        (candidate) => candidate.index === line.index,
      );
      setCurrentMs(line.startMs);
      setActiveIndex(position);
      requestAnimationFrame(() => scrollToLine(position));
      return playPlayerSentence(
        preview,
        subtitleBoundaryRef.current,
        line.startMs,
        line.endMs,
      ).catch((e: unknown) => {
        const detail =
          e instanceof Error ? `${e.name}: ${e.message}` : String(e);
        setError(
          fault({
            component: "ui.playerView",
            code: "playback_failed",
            detail: detail,
          }),
        );
        throw e;
      });
    },
    [scrollToLine],
  );

  const cycleSpeed = () =>
    setSpeed((s) => SPEEDS[(SPEEDS.indexOf(s) + 1) % SPEEDS.length]);

  // ── Keyboard navigation (desktop dev convenience) ──────────────────────
  useEffect(() => {
    if (minimized || covered) return;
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
  }, [goPrev, goNext, togglePlay, minimized, covered]);

  useEffect(() => {
    if (preview) return;
    setPlaybackMediaInfo(audioRef.current, {
      title: sidecar?.title ?? episode.title,
      artist: showLabel ?? undefined,
      artworkUrl,
      durationMs: knownDurationMs,
      lineStartsMs: transportLines.map((line) => line.startMs),
      episodeId: episode.id,
      lang: sourceLang,
      heardCues:
        hasNativeHeard() && episode.source !== "daemon" && sidecar
          ? playbackHeardCues(spokenLines)
          : undefined,
    });
  }, [
    preview,
    audioSrc,
    sidecar,
    episode.title,
    showLabel,
    episode.id,
    knownDurationMs,
    artworkUrl,
    sourceLang,
  ]);

  useEffect(() => {
    if (preview || !hasNativePlayback()) return;
    const audio = audioRef.current as
      (HTMLAudioElement & { clearNext?: () => Promise<void> }) | null;
    // Invalidate before resolving a replacement, including repeat-current.
    void audio?.clearNext?.().catch((error) => {
      setError(
        fault({
          component: "ui.playerView",
          code: "playback_failed",
          detail: String(error),
        }),
      );
    });
    if (!audioSrc || !nextEpisode) return;
    let cancelled = false;
    const cancel = prepareSuccessor(
      () => resolveAudioUrl(nextEpisode),
      async (url) => {
        const successor =
          hasNativeHeard() && nextEpisode.source !== "daemon"
            ? await resolveSidecar(nextEpisode).catch(() => {
                if (!cancelled)
                  setError(
                    fault({
                      component: "ui.playerView",
                      code: "load_failed",
                      detail:
                        "Next episode audio is ready, but its background " +
                        "word tracking is unavailable until subtitles " +
                        "load.",
                    }),
                  );
                return null;
              })
            : null;
        if (cancelled) return;
        await setNextPlayback(audioRef.current, url, {
          title: nextEpisode.title,
          artist: showOf(nextEpisode) ?? undefined,
          durationMs: nextEpisode.durationMs,
          lineStartsMs: successor?.lines.map((line) => line.startMs) ?? [],
          heardCues: successor ? playbackHeardCues(successor.lines) : undefined,
          episodeId: nextEpisode.id,
          lang:
            nextEpisode.lang && nextEpisode.lang !== "und"
              ? nextEpisode.lang
              : appLang,
        });
      },
      (error: unknown) => {
        const detail = error instanceof Error ? error.message : String(error);
        setError(
          fault({
            component: "ui.playerView",
            code: "playback_failed",
            detail: `Couldn't prepare continuous playback: ${detail}`,
          }),
        );
      },
    );
    return () => {
      cancelled = true;
      cancel();
    };
  }, [
    preview,
    audioSrc,
    nextEpisode?.id,
    nextEpisode?.source,
    nextEpisode?.drive?.audioRevision,
  ]);

  // ── Lock-screen / earbud controls ──────────────────────────────────────
  useEffect(() => {
    if (preview || audioBlocked || !("mediaSession" in navigator)) return;
    const metadata = new MediaMetadata(
      nowPlayingMeta({
        episodeTitle: episode.title,
        sidecarTitle: sidecar?.title,
        show: showLabel,
        thumbUrl: episodeThumb,
        posterUrl: showArt?.posterUrl,
        backdropUrl: showArt?.backdropUrl,
      }),
    );
    const session = navigator.mediaSession;
    session.metadata = metadata;
    const actions: MediaSessionAction[] = [];
    const bind = (
      action: MediaSessionAction,
      handler: MediaSessionActionHandler,
    ) => {
      // The OS can deliver queued actions after a playback handoff.
      session.setActionHandler(action, (details) => {
        if (
          session.metadata === metadata &&
          audioRef.current &&
          !competing.current
        ) {
          handler(details);
        }
      });
      actions.push(action);
    };
    bind("play", () => {
      const audio = audioRef.current;
      if (audio) playOwner(audio);
    });
    bind("pause", () => {
      handoff?.cancel();
      if (updateFallback(false)) return;
      stopPendingPlayback();
      audioRef.current?.pause();
    });
    // NOTE: M3 plans to repurpose nexttrack as the earbud-tap "flag" gesture.
    bind("previoustrack", goPrev);
    bind("nexttrack", goNext);
    // Lock-screen scrubber: a position the OS can render, and seek gestures.
    bind("seekbackward", (d) => {
      const audio = audioRef.current;
      if (audio)
        seekToMs(
          Math.max(0, (audio.currentTime - (d.seekOffset ?? 10)) * 1000),
        );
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
      if (!audioRef.current || competing.current) {
        session.playbackState = "none";
      }
      session.metadata = null;
      for (const action of actions) session.setActionHandler(action, null);
    };
  }, [
    preview,
    audioBlocked,
    sidecar?.title,
    episode.title,
    showLabel,
    episodeThumb,
    showArt?.posterUrl,
    showArt?.backdropUrl,
    goPrev,
    goNext,
    seekToMs,
    updatePositionState,
    handoff,
    playOwner,
    stopPendingPlayback,
    updateFallback,
  ]);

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
    const frame = requestAnimationFrame(() =>
      scrollToLine(activeIndex, "auto"),
    );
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

  const transcriptGroups = useMemo(
    () => groupTranscriptLines(sidecar?.lines ?? [], dialogue),
    [sidecar, dialogue],
  );
  const searchTranslations = useMemo(() => {
    const result = new Map<number, string>();
    if (finding)
      for (const group of transcriptGroups) {
        const entry = translations.get(transcriptGroupText(group.lines));
        if (entry?.status === "ready")
          for (const line of group.lines) result.set(line.index, entry.text);
      }
    return result;
  }, [finding, transcriptGroups, translations]);
  const openDefinition = useCallback(
    (line: SidecarLine, tokens: AnnotatedToken[], token: ReadingToken) => {
      const audio = audioRef.current;
      if (audio && annotated.has(line.index)) {
        subtitleBoundaryRef.current.armForDefinition(audio, line.endMs);
      } else pausePlayback();
      setStudyNotice("");
      const group = transcriptGroups.find((candidate) =>
        candidate.lines.includes(line),
      );
      if (
        sidecar &&
        group &&
        group.lines.length > 1 &&
        tokens.map((word) => word.text).join("") === line.text
      ) {
        let offset = 0;
        const tokenIndex = tokens.findIndex((word) => {
          const selected = token.textOffset === offset;
          offset += word.text.length;
          return selected;
        });
        if (tokenIndex >= 0) {
          const groupAnnotations = new Map<number, AnnotatedToken[]>();
          for (const cue of group.lines) {
            const words =
              cue === line
                ? tokens
                : (localWords.get(cue.index) ?? annotated.get(cue.index));
            if (words) groupAnnotations.set(cue.index, words);
          }
          const study = episodeWordStudy(
            episode,
            sourceLang,
            sidecar.lines,
            group,
            groupAnnotations,
            line.index,
            tokenIndex,
          );
          setDefinition({
            line,
            token: study.token,
            tokens: study.tokens,
            studyGroup: study.studyGroup,
          });
          return;
        }
      }
      setDefinition({
        line,
        tokens: readingTokens(line.text, undefined, tokens, episodeLang),
        token,
      });
    },
    [
      annotated,
      episode,
      episodeLang,
      localWords,
      pausePlayback,
      sidecar,
      sourceLang,
      transcriptGroups,
    ],
  );
  const displayAnnotations = useMemo(() => {
    if (!knownLemmas.size) return annotated;
    return new Map(
      [...annotated].map(([id, tokens]) => [
        id,
        tokens.map((token) =>
          token.lemma && knownLemmas.has(token.lemma)
            ? { ...token, bucket: "known" as const }
            : token,
        ),
      ]),
    );
  }, [annotated, knownLemmas]);
  const renderLineText = (line: SidecarLine) => {
    const local = localWords.get(line.index);
    const tokens = local ?? displayAnnotations.get(line.index);
    if (!tokens) return line.text;
    return (
      <EpisodeTranscriptText
        line={line}
        tokens={tokens}
        wordColor={wordColor && !local}
        furigana={furigana}
        targetLemmas={targetLemmas}
        onWord={openDefinition}
      />
    );
  };

  const showLabelForView = showOf(episode);
  const titleForView = sidecar?.title ?? episode.title;
  const displayedIndex = dialogue?.[activeIndex] ?? activeIndex;
  const selectedCue = sidecar?.lines[displayedIndex];
  const lineToReplay = selectedCue ?? sidecar?.lines[0];
  const captionTranslation = useMemo(() => {
    if (
      !listen ||
      !showTranslations ||
      !translationTarget ||
      captionControl.mode === "full"
    )
      return;
    const group = transcriptGroups.find((g) =>
      g.positions.includes(displayedIndex),
    );
    if (!group || group.lines.length !== 1) return;
    const entry = translations.get(transcriptGroupText(group.lines));
    return entry?.status === "ready" ? entry.text : undefined;
  }, [
    listen,
    showTranslations,
    translationTarget,
    captionControl.mode,
    transcriptGroups,
    displayedIndex,
    translations,
  ]);
  const closeMoment = () => {
    sentencePreviewRef.current?.cancel();
    saveMoment(undefined);
  };
  const replayLine = (line: SidecarLine) => {
    void playSentencePreview(line).catch(() =>
      setStudyNotice("Could not play this line."),
    );
  };
  const markFlag = async (line: SidecarLine, transcript: Sidecar) => {
    const result = await flagEpisodeLine(
      episode,
      transcript,
      line.index,
      annotated.has(line.index) ? flagLemmas.get(line.index) : undefined,
    );
    setSessionFlags((prev) => ({
      transcript,
      ids: new Set(prev?.transcript === transcript ? prev.ids : []).add(
        line.index,
      ),
    }));
    setStudyNotice(
      result === "bookmark"
        ? "Line saved to Review by episode."
        : "Line flagged for vocabulary review.",
    );
  };
  const modalOpen =
    definition !== null ||
    playerSettingsOpen ||
    (!!attempt && availableRecall === attempt) ||
    moment !== undefined ||
    finding;
  useLayoutEffect(() => {
    if (modalOpen && transcriptRef.current)
      return suspendDistantTranscriptRows(transcriptRef.current);
  }, [modalOpen, sidecar]);
  function playbackStarted(audio: HTMLAudioElement) {
    if (preview || audio.paused) return;
    if (competing.current) {
      audio.pause();
      return;
    }
    pauseTakePreviews(audio);
    setPlaybackNotice(null);
    setAudioError(null);
    sentencePreviewRef.current?.observePlay();
    subtitleBoundaryRef.current.observePlay();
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
  }

  useEffect(() => {
    const audio = audioRef.current;
    if (!native && openedAsPreview && audio && !audio.ended)
      playbackStarted(audio);
    // Sample only when the preview becomes the owner.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preview, openedAsPreview, native]);

  useEffect(() => {
    if (!showTranslations || !translationTarget || activeIndex < 0) return;
    const activeGroup = transcriptGroups.find((group) =>
      group.positions.includes(activeIndex),
    );
    if (activeGroup) ensureTranslation(transcriptGroupText(activeGroup.lines));
  }, [
    activeIndex,
    ensureTranslation,
    showTranslations,
    transcriptGroups,
    translationTarget,
  ]);

  useEffect(() => {
    if (
      !showTranslations ||
      !translationTarget ||
      transcriptGroups.length === 0
    )
      return;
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
    for (const element of groupElsRef.current.values())
      observer.observe(element);
    return () => observer.disconnect();
  }, [
    ensureTranslation,
    showTranslations,
    transcriptGroups,
    translationTarget,
  ]);

  // One playback element for both the full transcript and compact player.
  // Keeping it at the same child position prevents React (and Android's
  // foreground service bridge) from restarting audio when navigation changes.
  const playbackElement = (!preview || !native) && (
    <PlaybackElement
      ref={audioRef}
      src={audioSrc ?? undefined}
      keepAlive={hasNativePlayback()}
      resumeOwner={accountId}
      resumeEpisodeId={episode.id}
      preload="metadata"
      onError={() => {
        if (preview) return;
        playAfterFallbackRef.current = null;
        // An errored element fires no pause, so the rAF loop would keep
        // sampling a dead element — stop it here.
        stopClock();
        // Flush where the listener got to NOW, stamped with when it was
        // observed, and clear dirty — otherwise a hide or close minutes
        // later would save it with a fresh clock over whatever another
        // device has done since.
        const good = lastGoodRef.current;
        if (dirtyRef.current && good && checkpointAllowed()) {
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
        const name = me ? (names[me.code] ?? `code ${me.code}`) : "unknown";
        setAudioError(
          fault({
            component: "ui.playerView",
            code: "audio_unloadable",
            detail: `Audio failed to load: ${name}${
              me?.message ? ` (${me.message})` : ""
            }`,
          }),
        );
      }}
      onTimeUpdate={(event) => {
        if (preview) return;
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
        if (actuallyPlaying && competing.current) {
          audio.pause();
          return;
        }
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
      onPlay={({ currentTarget }) => playbackStarted(currentTarget)}
      onSeeked={({ currentTarget }) => {
        subtitleBoundaryRef.current.confirmPause(currentTarget, (ms) =>
          reanchoredSeek(currentTarget, ms),
        );
      }}
      onPause={(event) => {
        // Ignore stale events from a replaced stream or a rapid resume.
        if (preview || !event.currentTarget.paused) return;
        const paused = event.currentTarget;
        subtitleBoundaryRef.current.confirmPause(paused, (ms) =>
          reanchoredSeek(paused, ms),
        );
        handoff?.cancel();
        if (playAfterFallbackRef.current === null) {
          // An errored browser element can deliver a queued pause while
          // recovery is waiting for a token. Explicit Pause clears intent
          // directly, and native transport controls report it here.
          if (
            !recoveringRef.current ||
            !event.currentTarget.error ||
            hasNativePlayback()
          ) {
            wantPlayRef.current = false;
          }
          setPlaying(false);
        }
        stopClock();
        releaseAudible();
        sample(); // capture the exact stop position
        if (!competing.current && "mediaSession" in navigator)
          navigator.mediaSession.playbackState = "paused";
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
        if (
          dirtyRef.current &&
          checkpointAllowed() &&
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
        if (preview) return;
        stopPendingPlayback();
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
          if (checkpointAllowed()) {
            const sent = savePosition(subtitleEnd, lengthMs(audio!), {
              flush: true,
            });
            if (sent) dirtyRef.current = false;
          }
          if ("mediaSession" in navigator)
            navigator.mediaSession.playbackState = "paused";
          return;
        }
        if ("mediaSession" in navigator)
          navigator.mediaSession.playbackState = "none";
        trackerRef.current?.flush();
        trackAnalyticsEvent({
          event: "episode_playback_completed",
          properties: { source: episode.source },
        });
        // Finished — the next open, on any device, starts fresh rather than
        // resuming at the credits.
        positions.finish(posKey, (audio?.duration ?? NaN) * 1000);
        dirtyRef.current = false;
        lastGoodRef.current = null;
        pendingSeekRef.current = null;
        if (repeatOnEnded && audio) {
          audio.currentTime = 0;
          void audio.play().catch((error: unknown) => {
            const detail =
              error instanceof Error
                ? `${error.name}: ${error.message}`
                : String(error);
            setError(
              fault({
                component: "ui.playerView",
                code: "playback_failed",
                detail: `Couldn't replay this recording: ${detail}`,
              }),
            );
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
        positions.finish(posKey, episode.durationMs);
        dirtyRef.current = false;
        lastGoodRef.current = null;
        pendingSeekRef.current = null;
        onEnded?.();
      }}
      onLoadedMetadata={(event) => {
        const audio = event.currentTarget;
        if (preview && !cancelPreview.current) return;
        setAudioError(null);
        const reported = audio.duration * 1000;
        const durMs = playbackDisplayDurationMs(
          reported,
          episode.durationMs,
          transcriptDurationMs,
        );
        setDurationMs(durMs);
        audio.playbackRate = speed;
        const pending = pendingSeekMs();
        if (pending !== null) {
          // A user seek that arrived before metadata was ready, or the
          // position a recovery reload is restoring — apply it now (or hold
          // it until the element can reach it). It IS the listener's
          // position, so it also counts as the restore.
          const to = pending;
          const needsDriveHint = heldRestoreRef.current === "drive-hint";
          if (!needsDriveHint && reachable(audio, to)) {
            pendingSeekRef.current = null;
            heldRestoreRef.current = null;
            restoredTargetRef.current = to;
            reanchoredSeek(audio, to);
          }
          if (!restoredRef.current) restoreAnchorRef.current = to;
          restoredRef.current = true;
          if (needsDriveHint) applyHeldSeek(audio);
        } else if (preview) {
          return;
        } else if (autoPlay && !competing.current && !autoStartedRef.current) {
          // Reached from the previous episode: start this one at its
          // beginning, never at a stale saved resume point — nor at one the
          // cloud answers with later, so this counts as the listener's seek.
          restoredRef.current = true;
          userSeekedRef.current = true;
          restoreAnchorRef.current = 0;
          checkpointReadyRef.current = true;
          autoStartedRef.current = true;
          sentencePreviewRef.current?.cancel();
          subtitleBoundaryRef.current.clear(audio);
          audio.currentTime = 0;
          void audio.play().catch((error: unknown) => {
            const detail =
              error instanceof Error
                ? `${error.name}: ${error.message}`
                : String(error);
            setError(
              fault({
                component: "ui.playerView",
                code: "playback_failed",
                detail: `Couldn't start the next episode: ${detail}`,
              }),
            );
          });
        } else if (!restoredRef.current) {
          // Otherwise resume where this episode was left off (once per
          // mount): the newer of local and cloud if the cloud has already
          // answered, else the local copy now — `applyCloudOnce` follows a
          // later answer that knows a newer spot. A native checkpoint beats
          // both: it is what this device actually played while the WebView
          // was frozen, so no late answer may move it either.
          restoredRef.current = true;
          const nativeCheckpoint = playbackResumeCheckpoint(audio);
          const local = positions.loadLocal(posKey, episode.id);
          const decided = cloudSettledRef.current;
          const saved = decided
            ? openingPosition(local, cloudRef.current)
            : local;
          if (decided) cloudAppliedRef.current = true;
          // Judged against the episode's known length: the element may know
          // only the first fragments of it yet, and a spot past THAT is not
          // "finished", it is "not loaded yet".
          const { target, waitForHint } =
            nativeCheckpoint === null
              ? planResume(audio, saved)
              : {
                  target: resolveResumePositionMs(
                    nativeCheckpoint,
                    saved?.positionMs ?? null,
                    lengthMs(audio),
                  ),
                  waitForHint: false,
                };
          // Resuming a provisional row (left before its answer): keep its
          // anchor, so the decision this mount makes is the one it would have.
          restoreAnchorRef.current =
            nativeCheckpoint === null
              ? (saved?.provisional?.anchorMs ?? target)
              : target;
          if (nativeCheckpoint !== null) {
            userSeekedRef.current = true;
            positions.save(posKey, target, lengthMs(audio));
          } else if (decided && local?.provisional) {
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
            if (!waitForHint && reachable(audio, target)) {
              restoredTargetRef.current = target;
              reanchoredSeek(audio, target);
            } else {
              holdSeek(target);
              heldRestoreRef.current = waitForHint
                ? "drive-hint"
                : "audio-length";
            }
            setCurrentMs(target);
          } else {
            checkpointReadyRef.current = true;
          }
        }
        if (preview) return;
        if (nativeTakeover.current) playOwner(audio);
        lastSampleMsRef.current = audio.currentTime * 1000;
        lastGoodRef.current = {
          posMs: audio.currentTime * 1000,
          durMs,
          atMs: Date.now(),
        };
        updatePositionState();
        applyCloudOnce();
        if (playAfterFallbackRef.current) expireSleepTimer();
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
            if (wasInterrupted(e)) return;
            setAudioError(
              toSaviError(e, {
                component: "ui.playerView",
                code: "playback_failed",
              }),
            );
          });
        }
      }}
      onDurationChange={(event) => {
        const seconds = event.currentTarget.duration;
        if (Number.isFinite(seconds) && seconds > 0) {
          setDurationMs(seconds * 1000);
          updatePositionState();
          applyHeldSeek(event.currentTarget);
        }
      }}
      onProgress={(event) => {
        if (!preview || cancelPreview.current)
          applyHeldSeek(event.currentTarget);
      }}
      onNativeAdopt={(audio) => {
        // Native already crossed the episode boundary (or retained this
        // recording while its view was away). Never restart a playing track,
        // or override a sleep/user pause that happened before React caught up.
        restoredRef.current = true;
        restoredTargetRef.current = null;
        checkpointReadyRef.current = true;
        autoStartedRef.current = true;
        userSeekedRef.current = true;
        setDurationMs(
          playbackDisplayDurationMs(
            audio.duration * 1000,
            episode.durationMs,
            transcriptDurationMs,
          ),
        );
        setCurrentMs(audio.currentTime * 1000);
        updatePositionState();
      }}
    />
  );

  if (covered || (minimized && hideCompactControls)) {
    return <>{playbackElement}</>;
  }

  if (minimized) {
    // Only the compact controls move to the shell. The audio element
    // retains its identity across navigation, expand and minimize.
    const controls = (
      <div
        className={
          withSidebar
            ? "relative z-20 w-full"
            : // Above the report (20), below modal backdrops (30).
              "fixed inset-x-2 z-[25] " +
              "bottom-[calc(8px+env(safe-area-inset-bottom))] " +
              "md:bottom-3 md:left-2 md:right-3"
        }
      >
        <div
          className={
            "relative flex items-center overflow-hidden bg-surface/95 " +
            "backdrop-blur " +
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
            disabled={competingAudio}
            className={
              "flex h-9 w-9 shrink-0 items-center justify-center " +
              "rounded-full bg-accent text-accent-ink"
            }
            aria-label={
              competingAudio
                ? "Playback paused during Review"
                : showPause
                  ? "Pause"
                  : "Play"
            }
          >
            <Icon name={showPause ? "pause" : "play"} size={18} />
          </button>
          <button
            type="button"
            onClick={() => {
              engagement.sample();
              persistBeforeClose.current();
              pausePlayback();
              onDismiss?.();
            }}
            className={
              "flex h-8 w-8 shrink-0 items-center justify-center " +
              "rounded-full text-muted hover:bg-surface-2"
            }
            aria-label="Close the player"
          >
            <Icon name="x" size={18} />
          </button>
          <span
            aria-hidden
            className={
              "absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-accent"
            }
            style={{
              width:
                durationMs > 0
                  ? `${Math.min(100, (currentMs / durationMs) * 100)}%`
                  : 0,
            }}
          />
        </div>
      </div>
    );
    return (
      <>
        {playbackElement}
        {withSidebar && dockHost ? createPortal(controls, dockHost) : controls}
      </>
    );
  }

  // ── Render ─────────────────────────────────────────────────────────────
  return (
    <>
      {playbackElement}
      <div
        className={
          footerInset
            ? "screen playback-screen with-mini-player"
            : "screen playback-screen"
        }
        data-mode={listen ? "listen" : "read"}
      >
        <header className="topbar book-head">
          <button className="icon-btn" aria-label="Back" onClick={onBack}>
            <Glyph name="Down" />
          </button>
          {episodeNavigation && (
            <button
              type="button"
              className="icon-btn episode-step"
              aria-label={
                episodeNavigation.previous
                  ? `Previous episode: ${episodeNavigation.previous.label}`
                  : "No previous episode"
              }
              title={
                episodeNavigation.previous
                  ? `Previous: ${episodeNavigation.previous.label}`
                  : "First episode"
              }
              disabled={!episodeNavigation.previous}
              onClick={episodeNavigation.previous?.open}
            >
              <Icon name="chevron-left" size={24} />
            </button>
          )}
          <div role="group" aria-label="Reading and listening">
            <button aria-pressed={!listen} onClick={() => setListen(false)}>
              Read
            </button>
            <button aria-pressed={listen} onClick={() => setListen(true)}>
              Listen
            </button>
          </div>
          {episodeNavigation && (
            <span className="episode-position">
              Episode {episodeNavigation.position} of {episodeNavigation.total}
            </span>
          )}
          {episodeNavigation && (
            <button
              type="button"
              className="icon-btn episode-step"
              aria-label={
                episodeNavigation.next
                  ? `Next episode: ${episodeNavigation.next.label}`
                  : "No next episode"
              }
              title={
                episodeNavigation.next
                  ? `Next: ${episodeNavigation.next.label}`
                  : "Latest episode"
              }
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
            <Glyph name="Options" />
          </button>
        </header>

        {audioError !== null && (
          <div className="player-audio-fault">
            <FaultNotice fault={audioError} />
            <button
              type="button"
              className="secondary-btn"
              onClick={() => {
                if (audioSrc === null && !streamRef.current) {
                  setAudioError(null);
                  setAudioUrlNonce((n) => n + 1);
                } else void recoverAudio(false);
              }}
            >
              Retry audio
            </button>
          </div>
        )}

        {error !== null && (
          <div className="center-state">
            <div>
              <p>Couldn't load the episode.</p>
              <FaultNotice fault={error} />
              <button
                type="button"
                className="primary-btn"
                onClick={() => setReloadNonce((n) => n + 1)}
              >
                Retry
              </button>
            </div>
          </div>
        )}

        {error === null && sidecar === null && (
          <div className="center-state">
            <LoadingLabel>Loading transcript…</LoadingLabel>
          </div>
        )}

        {listen && sidecar && (
          <section className="book-listen">
            <div className="book-record" data-coast-studio="">
              <div data-active={showPause}>
                <BookCover url={artworkUrl} title={episode.title ?? ""} />
              </div>
              <button
                ref={listen ? playButton : undefined}
                className="record-play"
                aria-label={showPause ? "Pause" : "Play"}
                disabled={audioBlocked}
                onClick={togglePlay}
              >
                <Icon name={showPause ? "pause" : "play"} size={32} />
              </button>
            </div>
            <h1>{titleForView}</h1>
            {showLabelForView && <p>{showLabelForView}</p>}
            {lineToReplay && (
              <ListeningCaptions
                key={JSON.stringify([
                  sidecarKey,
                  lineToReplay.index,
                  seekCountRef.current,
                ])}
                now={currentMs}
                control={captionControl}
                line={lineToReplay}
                tokens={displayAnnotations.get(lineToReplay.index)}
                translation={captionTranslation}
                lang={sourceLang}
                read={() => setListen(false)}
              />
            )}
          </section>
        )}
        {sidecar !== null && (
          <main
            ref={transcriptRef}
            inert={listen || undefined}
            className={
              transcriptGroups.length > 100
                ? "transcript transcript-long"
                : "transcript"
            }
            onTouchMove={markUserScroll}
            onWheel={markUserScroll}
          >
            <div className="book-title">
              <div>
                <h1>{titleForView}</h1>
                {showLabelForView && <p>{showLabelForView}</p>}
              </div>
            </div>
            {!preview && (
              <LegacyPositionRecovery
                key={episode.id}
                episodeKey={posKey}
                legacyId={episode.id}
                episode={episode}
                lines={sidecar.lines}
                title={titleForView}
                onRecover={(ms) => seekToMs(resumePositionMs(ms, durationMs))}
              />
            )}
            <p className="transcript-hint">
              Tap a word for its meaning · tap a time to play from that line.
            </p>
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
                  group.positions.includes(displayedIndex) ? "active" : "",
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
                          ? transcriptJoiner(
                              group.lines[index - 1].text,
                              line.text,
                            )
                          : null}
                        <span
                          data-cue-position={group.positions[index]}
                          aria-current={
                            group.positions[index] === displayedIndex ||
                            undefined
                          }
                          className={
                            showPause &&
                            selectedCue === line &&
                            currentMs >= line.startMs &&
                            currentMs < line.endMs
                              ? "speaking-cue"
                              : undefined
                          }
                        >
                          {renderLineText(line)}
                        </span>
                        {group.lines.length === 1 && (
                          <LineFlagButton
                            key={`${episode.id}:${line.index}`}
                            episodeId={episode.id}
                            lineId={line.index}
                            onFlag={() => markFlag(line, sidecar)}
                          />
                        )}
                      </Fragment>
                    ))}
                  </span>
                  {group.lines.length > 1 && (
                    <>
                      <button
                        type="button"
                        className="line-flag-button"
                        aria-label={
                          "Flag a line at " + formatDuration(group.startMs)
                        }
                        aria-expanded={flagGroup === group.positions[0]}
                        onClick={() =>
                          setFlagGroup((open) =>
                            open === group.positions[0]
                              ? undefined
                              : group.positions[0],
                          )
                        }
                      >
                        <Icon name="flag" size={16} />
                      </button>
                      {flagGroup === group.positions[0] && (
                        <span className="line-flag-choices">
                          {group.lines.map((line) => (
                            <span key={line.index}>
                              {line.text}
                              <LineFlagButton
                                episodeId={episode.id}
                                lineId={line.index}
                                onFlag={() => markFlag(line, sidecar)}
                              />
                            </span>
                          ))}
                        </span>
                      )}
                    </>
                  )}
                  {showTranslations &&
                    translationTarget &&
                    (() => {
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
                          <span
                            className="line-translation loading"
                            role="status"
                          >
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

        {finding && sidecar && (
          <EpisodeFind
            lines={sidecar.lines}
            scope={findScope}
            translations={searchTranslations}
            close={() => {
              dismissFind();
              setFinding(false);
            }}
            seek={(ms) => {
              setListen(false);
              setFinding(false);
              seekToMs(ms);
            }}
            lang={sourceLang}
            current={selectedCue?.index}
            flags={
              sessionFlags?.transcript === sidecar
                ? sessionFlags.ids
                : undefined
            }
            annotations={annotated}
          />
        )}
        {attempt && availableRecall === attempt && sidecar && (
          <EpisodeRecall
            key={attempt.key}
            session={attempt}
            lang={episodeLang ?? sidecar.lang}
            lines={sidecar.lines}
            play={playSentencePreview}
            stop={pausePlayback}
            close={() => {
              pausePlayback();
              showAttempt(undefined);
            }}
          />
        )}
        {moment !== undefined && sidecar && (
          <ReadingDialog
            title="Save a moment"
            sheet
            onClose={closeMoment}
            footer={
              <button
                type="button"
                className="coast-sheet-done"
                onClick={closeMoment}
              >
                <Icon name="play" size={15} /> Return to audio
              </button>
            }
          >
            <div className="moment-lines">
              {sidecar.lines[moment] && (
                <section className="coast-moment-preview">
                  <span lang={sourceLang}>{sidecar.lines[moment].text}</span>
                  <button
                    type="button"
                    aria-label="Replay this sentence"
                    onClick={() => replayLine(sidecar.lines[moment])}
                  >
                    <Icon name="volume" size={19} />
                  </button>
                </section>
              )}
              {sidecar.lines
                .slice(Math.max(0, moment - 1), moment + 2)
                .map((line) => (
                  <div key={line.index}>
                    <button type="button" onClick={() => playFromLine(line)}>
                      {formatDuration(line.startMs)}
                    </button>
                    <span lang={sourceLang}>{line.text}</span>
                    <LineFlagButton
                      episodeId={episode.id}
                      lineId={line.index}
                      onFlag={() => markFlag(line, sidecar)}
                    />
                  </div>
                ))}
              <button
                type="button"
                className="coast-sheet-row"
                onClick={() => {
                  closeMoment();
                  setFinding(true);
                }}
              >
                <Icon name="search" /> Find another line
              </button>
            </div>
          </ReadingDialog>
        )}
        {playerSettingsOpen && (
          <ReadingDialog
            title="Player settings"
            sheet
            onClose={() => setPlayerSettingsOpen(false)}
          >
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

              <SettingsGroup title="Speed and repeat" icon="clock">
                <label className="coast-sheet-row">
                  Playback speed
                  <select
                    value={speed}
                    onChange={(event) =>
                      setSpeed(Number(event.currentTarget.value))
                    }
                  >
                    {SPEEDS.map((rate) => (
                      <option key={rate} value={rate}>
                        {rate}×
                      </option>
                    ))}
                  </select>
                </label>
                {!preview && lineToReplay && (
                  <button
                    type="button"
                    className="coast-sheet-row"
                    onClick={() => {
                      setPlayerSettingsOpen(false);
                      replayLine(lineToReplay);
                    }}
                  >
                    <Icon name="refresh" /> Repeat this line
                  </button>
                )}
              </SettingsGroup>
              {!preview && <TimerButton timer={sleepTimer} row />}

              <section
                className="player-settings-section"
                aria-label="Transcript display"
              >
                <SettingsGroup title="Transcript display" icon="captions">
                  <CaptionOptions control={captionControl} />
                  <AnkiExportPreference
                    prefs={studyPreferences.preferences}
                    update={studyPreferences.update}
                  />
                  <label className="player-setting-toggle">
                    <span>Word tools</span>
                    <input
                      type="checkbox"
                      role="switch"
                      aria-label="Word tools"
                      checked={wordTools.enabled}
                      onChange={(event) =>
                        setWordToolsPreference(api, event.target.checked)
                      }
                    />
                  </label>
                  <label className="player-setting-toggle">
                    <span>Highlight listening targets</span>
                    <input
                      type="checkbox"
                      checked={highlightTargets}
                      onChange={(event) => {
                        const checked = event.target.checked;
                        setHighlightTargets(checked);
                        try {
                          localStorage.setItem(
                            "soak.highlightTargets",
                            checked ? "1" : "0",
                          );
                        } catch {}
                      }}
                    />
                  </label>
                  {sidecar?.captionTrust && (
                    <p className="text-sm text-muted">
                      {
                        {
                          human: "Creator-provided captions",
                          auto: "Auto-generated captions",
                          autoTranslated: "Auto-translated captions",
                        }[sidecar.captionTrust]
                      }
                    </p>
                  )}
                  {translationTarget ? (
                    <label className="player-setting-toggle">
                      <span>
                        <strong>Show translations</strong>
                        <small>
                          Show an English machine translation of this
                          transcript.
                        </small>
                      </span>
                      <input
                        aria-label="Show translations"
                        role="switch"
                        type="checkbox"
                        checked={showTranslations}
                        onChange={(event) =>
                          setShowTranslations(event.target.checked)
                        }
                      />
                    </label>
                  ) : (
                    <p className="player-settings-note">
                      Translations are hidden for English audio.
                    </p>
                  )}
                  {annotated.size > 0 && (
                    <div className="transcript-tools">
                      {hasReadings && (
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
                      )}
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
                  )}
                  <label className="player-setting-toggle">
                    <span>
                      <strong>Sentence translation in word dialogs</strong>
                      <small>
                        Show the full sentence in English in Reading and
                        Re-listen.
                      </small>
                    </span>
                    <input
                      aria-label="Sentence translation in word dialogs"
                      role="switch"
                      type="checkbox"
                      checked={studyPreferences.preferences.sentenceTranslation}
                      onChange={(event) =>
                        studyPreferences.update({
                          sentenceTranslation: event.target.checked,
                        })
                      }
                    />
                  </label>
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
                </SettingsGroup>
              </section>

              {matchesLanguage(episodeLang, "ja") && wordTools.enabled && (
                <SettingsGroup
                  title="Offline Japanese dictionary"
                  icon="download"
                >
                  <ReadingOfflineDictionary />
                </SettingsGroup>
              )}
              <TargetWordsPanel
                initiallyCollapsed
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
                  className="coast-sheet-row"
                  disabled={!sidecar}
                  onClick={() => {
                    setPlayerSettingsOpen(false);
                    setFinding(true);
                  }}
                >
                  <Icon name="search" size={18} /> Find in episode
                </button>
                <button
                  type="button"
                  className="coast-sheet-row"
                  disabled={!sidecar?.lines.length}
                  onClick={() => {
                    setPlayerSettingsOpen(false);
                    saveMoment(Math.max(0, displayedIndex));
                  }}
                >
                  <Icon name="flag" size={18} />
                  <span>
                    Save or study this line
                    <small>{formatDuration(lineToReplay?.startMs ?? 0)}</small>
                  </span>
                </button>
                {availableRecall && (
                  <button
                    className="coast-sheet-row"
                    type="button"
                    onClick={() => {
                      setPlayerSettingsOpen(false);
                      pausePlayback();
                      showAttempt(availableRecall);
                    }}
                  >
                    <Icon name="book" size={18} /> Episode recall
                  </button>
                )}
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
          </ReadingDialog>
        )}

        {studyNotice && (
          <div role="status" className="reading-notice">
            {studyNotice}
            <button
              aria-label="Dismiss message"
              onClick={() => setStudyNotice("")}
            >
              ×
            </button>
          </div>
        )}
        {definition && sidecar && (
          <EpisodeWordStudy
            key={`${episode.id}:${definition.line.index}`}
            episode={episode}
            sidecar={sidecar}
            line={definition.line}
            initialToken={definition.token}
            tokens={definition.tokens}
            studyGroup={definition.studyGroup}
            scope={studyRepository.scope}
            loadTrack={loadStudyTrack}
            preferences={studyPreferences.preferences}
            playClip={(startMs, endMs) =>
              playSentencePreview({ ...definition.line, startMs, endMs })
            }
            onClose={closeDefinition}
            onPreferences={studyPreferences.update}
            onMarkedKnown={(lemma) =>
              setKnownLemmas((current) => new Set(current).add(lemma))
            }
            loadAudio={async () => {
              if (!audioSrc) return undefined;
              const localFetch =
                (
                  globalThis as typeof globalThis & {
                    CapacitorWebFetch?: typeof fetch;
                  }
                ).CapacitorWebFetch ?? fetch;
              const response =
                daemonApi.hasBaseUrl &&
                audioSrc.startsWith(daemonApi.baseUrl + "/")
                  ? await daemonApi.fetchRaw(audioSrc)
                  : await (audioSrc.startsWith("blob:")
                      ? localFetch.call(globalThis, audioSrc)
                      : fetch(audioSrc));
              if (!response.ok)
                throw Error("Original episode audio is unavailable.");
              return response.blob();
            }}
            onSaved={setStudyNotice}
          />
        )}
        <footer className="controls">
          {playbackNotice && (
            <p className="playback-notice" role="status">
              {playbackNotice}
            </p>
          )}
          <div className="seek-row">
            <progress
              aria-hidden="true"
              max={Math.max(1, displayedDurationMs)}
              value={seekBarPositionMs}
            />
            <span>{formatDuration(seekBarPositionMs)}</span>
            <input
              type="range"
              min={0}
              max={Math.max(1, Math.round(displayedDurationMs))}
              value={Math.min(
                Math.round(seekBarPositionMs),
                Math.round(displayedDurationMs),
              )}
              onPointerDown={startScrub}
              onChange={(e) => {
                const ms = Number(e.currentTarget.value);
                if (scrubPointer.current !== null) {
                  scrubMsRef.current = ms;
                  setScrubMs(ms);
                } else seekToMs(ms); // keyboard: no pointer, seek at once
              }}
              aria-label="Seek"
            />
            <span>{formatDuration(displayedDurationMs)}</span>
          </div>
          <div className="buttons-row">
            <button
              className="speed-btn"
              onClick={cycleSpeed}
              aria-label={"Playback speed " + speed + "×"}
            >
              {speed.toFixed(2).replace(/0$/, "")}×
            </button>
            <button
              className="ctl-btn"
              onClick={goPrev}
              aria-label="Previous line"
              disabled={prevLineStart(transportLines, currentMs) === null}
            >
              <Icon name="skip-back" size={22} />
            </button>
            {(!listen || !sidecar) && (
              <button
                ref={playButton}
                className="ctl-btn play-btn"
                onClick={togglePlay}
                aria-label={
                  previewBusy
                    ? "Cancel playback request"
                    : showPause
                      ? "Pause"
                      : "Play"
                }
              >
                <Icon name={showPause ? "pause" : "play"} size={28} />
              </button>
            )}
            <button
              className="ctl-btn"
              onClick={goNext}
              aria-label="Next line"
              disabled={nextLineStart(transportLines, currentMs) === null}
            >
              <Icon name="skip-forward" size={22} />
            </button>
            {!preview && (
              <TimerButton timer={sleepTimer} playButton={playButton} />
            )}
          </div>
        </footer>
      </div>
    </>
  );
}

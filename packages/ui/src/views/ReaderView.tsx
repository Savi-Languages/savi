import { api } from "../lib/instances";
import { ReadingStudyCache } from "../lib/readingStudyCache";
import { SubtitleTranslationLoader } from "../lib/subtitleTranslation";
import { useWarmStudyProgress } from "../lib/studyProgress";
import { MiniPlayer, useDock } from "./MiniPlayer";
import BookCover from "./BookCover";
import ReadingExport from "./ReadingExport";
import ReadingExportQueue from "./ReadingExportQueue";
import { readingFile } from "../lib/readingExport";
import { readingAccountScope } from "../lib/readingRepository";
import BookAudio from "./BookAudio";
import ReadingCredits from "./ReadingCredits";
import ReadingConflict from "./ReadingConflict";
import BookDetails from "./BookDetails";
import { useSearchReturn } from "../lib/useSearchReturn";
import FindBook from "./FindBook";
import { languageLabel } from "./languageLabel";
import { ToolRow } from "./ToolRow";
import { TextAppearance } from "./ReaderAppearance";
import { Glyph } from "../coast/studio/Glyph";
import "../coast/book.css";
import { navigate, readerOrigin, useRoute } from "../lib/navigation";
import LoadingLabel from "./LoadingLabel";
import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import Icon from "./Icon";
import { captionDialoguePositions } from "../lib/captionDialogue";
import { scrollToPlaybackLine } from "../lib/scrollToPlaybackLine";
import {
  type FileExport,
  canChooseDestination,
  exportFile,
  saveToDevice,
} from "../lib/fileExport";

import { ReadingRepository } from "../lib/readingRepository";
import { usePassageContact } from "../lib/vocabularyEvidence";

import ReadingOfflineDictionary from "./ReadingOfflineDictionary";
import { hiraganaReading } from "../lib/readingFurigana";
import {
  activeReadingIndex,
  mostRecentReadingIndex,
  type ReadingProgress,
  type ReadingRecord,
  type ReadingSentence,
} from "../lib/reading";
import {
  ReadingPlayer,
  ReadingPlaybackError,
  type ReadingPlayback,
} from "../lib/readingPlayer";
import { useReadingPreferences } from "../lib/readingPreferences";
import { matchesLanguage } from "../lib/languageTag";
import {
  readingEvidenceForDocument,
  readingTokens,
  readingReviewItem,
  type ReadingEvidence,
  type ReadingToken,
} from "../lib/readingStudy";
import { PlaybackElement, setPlaybackMediaInfo } from "../lib/playbackElement";
import { holdSelfAudio } from "../lib/selfAudio";
import { loadReadingAudio, uploadReadingAudio } from "../lib/readingAudio";
import ReadingEpisodeNext from "./ReadingEpisodeNext";
import {
  cacheEpisodeReadingAudio,
  resolveEpisodeReadingAudio,
} from "../lib/episodeReadingLibrary";
import { useAudioSync } from "../lib/audioSyncSettings";
import ReadingDialog from "./ReadingDialog";
import ReaderStudySettings from "./ReaderStudySettings";
import SettingsGroup from "./SettingsGroup";
import WordStudyDialog from "./WordStudyDialog";
import ReadingPlaybackTools from "./ReadingPlaybackTools";
import ReadingWordButton from "./ReadingWordButton";
import "../reading.css";
const PAGE_SIZE = 24;
const readingStatusLabel: Record<
  NonNullable<ReadingToken["status"]>,
  string
> = {
  known: "known",
  studied: "learning",
  encountered: "seen before",
  new_to_baseline: "new to your recorded history",
  no_evidence: "unassessed",
};
const blankPlayback: ReadingPlayback = {
  timeMs: 0,
  durationMs: 0,
  playing: false,
  active: -1,
  displayActive: -1,
  rate: 1,
  intensive: false,
  waiting: false,
  sleepUntil: null,
  error: "",
};
function time(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const minutes = String(Math.floor(s / 60)).padStart(2, "0");
  return minutes + ":" + String(s % 60).padStart(2, "0");
}
function BookWordStudy({
  document,
  selection: initial,
  ...props
}: Omit<ComponentProps<typeof WordStudyDialog>, "item" | "onSelect"> & {
  document: ReadingRecord["document"];
}) {
  const [token, setToken] = useState(initial.token);
  const item = useMemo(
    () => readingReviewItem(document, initial.index, token),
    [document, initial.index, token],
  );
  return (
    <WordStudyDialog
      {...props}
      item={item}
      selection={{ index: initial.index, token }}
      onSelect={setToken}
    />
  );
}

export default function ReaderView({
  id,
  onBack,
  fromShow,
}: {
  id: string;
  onBack: () => void;
  fromShow?: boolean;
}) {
  const route = useRoute();
  const encounter =
    route.page === "reading" && route.bookId === id
      ? route.encounter
      : undefined;
  const origin = readerOrigin();
  const backLabel =
    origin === "/home"
      ? "Back to Home"
      : origin === "/stats/saved"
        ? "Back to Saved"
        : fromShow
          ? "Back to episodes"
          : "Back to reading library";
  const repository = useMemo(() => new ReadingRepository(), []),
    [loaded, setLoaded] = useState<ReadingRecord | null>(null),
    [attempt, setAttempt] = useState(0),
    [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    setLoaded(null);
    setError("");
    repository
      .open(id)
      .then(({ record }) => {
        if (alive) setLoaded(record);
      })
      .catch((e) => {
        if (alive)
          setError(e instanceof Error ? e.message : "Could not open the book.");
      });
    return () => {
      alive = false;
    };
  }, [id, repository, attempt]);
  if (!loaded || loaded.document.id !== id)
    return (
      <div className="reading-loading coast-opening">
        <button onClick={onBack}>{backLabel}</button>
        <p role={error ? "alert" : "status"}>
          {error || <LoadingLabel>Opening your book…</LoadingLabel>}
        </p>
        {error && (
          <button onClick={() => setAttempt((n) => n + 1)}>Retry</button>
        )}
      </div>
    );
  return (
    <ReaderSession
      key={loaded.document.id}
      initial={loaded}
      repository={repository}
      onBack={onBack}
      showBookmarks={!encounter && origin === "/stats/saved"}
      showOptions={
        route.page === "reading" && route.bookId === id && route.bookOptions
      }
      encounter={encounter}
      backLabel={backLabel}
    />
  );
}
export function ReaderSession({
  encounter,
  initial,
  repository,
  onBack,
  showOptions = false,
  showBookmarks = false,
  backLabel = "Back to reading library",
}: {
  initial: ReadingRecord;
  repository: ReadingRepository;
  onBack: () => void;
  showOptions?: boolean;
  showBookmarks?: boolean;
  encounter?: import("../lib/navigation").ReadingEncounter;
  backLabel?: string;
}) {
  const dock = useDock();
  const { document: doc } = initial;
  useWarmStudyProgress();
  const isJapanese = matchesLanguage(doc.lang, "ja");
  const dialogue = useMemo(
    () => doc.source && captionDialoguePositions(doc.sentences, doc.lang),
    [doc],
  );
  const [record, setRecord] = useState(initial),
    [hasCloudCopy, setHasCloudCopy] = useState(initial.version > 0),
    [error, setError] = useState(""),
    [syncing, setSyncing] = useState(false),
    [exporting, setExporting] = useState(false);
  const baseline = useRef(initial.progress);
  const progress = useRef(initial.progress),
    saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null),
    mounted = useRef(true),
    confirmedVersion = useRef(initial.version),
    progressRevision = useRef(0);
  const {
    preferences: prefs,
    update: preferences,
    status: preferenceStatus,
  } = useReadingPreferences(repository.scope);
  const translationKey =
    "savi.reading.english-subtitle:" + repository.scope + ":" + doc.id;
  const [showEnglish, setShowEnglish] = useState(() => {
    try {
      return localStorage.getItem(translationKey) === "true";
    } catch {
      return false;
    }
  });
  const translateRef = useRef(showEnglish);
  useEffect(() => {
    translateRef.current = showEnglish;
    try {
      localStorage.setItem(translationKey, String(showEnglish));
    } catch {}
    return () => {
      translateRef.current = false;
    };
  }, [translationKey, showEnglish]);
  const translationLoader = useMemo(
    () =>
      new SubtitleTranslationLoader(
        new ReadingStudyCache(repository),
        async (text, target, source) => {
          const check = () => {
            if (
              !translateRef.current ||
              readingAccountScope() !== repository.scope
            )
              throw Error("Reading translation is no longer active.");
          };
          check();
          const result = await api.translate(text, target, source);
          check();
          return result;
        },
      ),
    [repository],
  );
  // Playback can move the visible passage without changing saved progress.
  const [location, setLocation] = useState(initial.progress.sentence);
  const page = Math.floor(location / PAGE_SIZE);
  const [range, setRange] = useState({
      start: Math.max(
        0,
        Math.floor(initial.progress.sentence / PAGE_SIZE) * PAGE_SIZE -
          PAGE_SIZE,
      ),
      end: Math.min(
        doc.sentences.length,
        Math.floor(initial.progress.sentence / PAGE_SIZE) * PAGE_SIZE +
          PAGE_SIZE * 2,
      ),
    }),
    [follow, setFollow] = useState(true),
    [settings, setSettings] = useState(false),
    [options, setOptions] = useState(showOptions),
    [contents, setContents] = useState(showBookmarks);
  const findScope = JSON.stringify([
    "book",
    repository.scope,
    doc.lang,
    doc.id,
  ]);
  const dismissFind = useSearchReturn(findScope, setContents);
  const [selection, setSelection] = useState<{
      index: number;
      token?: ReadingToken;
    } | null>(null),
    [notice, setNotice] = useState(""),
    [settingsError, setSettingsError] = useState("");
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 5000);
    return () => clearTimeout(timer);
  }, [notice]);
  const [evidence, setEvidence] = useState<ReadingEvidence | null>(null),
    [evidenceError, setEvidenceError] = useState(""),
    [evidenceRevision, setEvidenceRevision] = useState(0);
  const [audioUrl, setAudioUrl] = useState(""),
    [audioStatus, setAudioStatus] = useState<string | null>(null),
    [audioRevision, setAudioRevision] = useState(0),
    [playback, setPlayback] = useState(blankPlayback);
  const [playNext, setPlayNext] = useState(true);
  const [episodeEnded, setEpisodeEnded] = useState(false);
  const [scrubMs, setScrubMs] = useState<number | null>(null);
  const scrub = useRef<{ pointerId: number; ms?: number } | null>(null);
  const audio = useRef<HTMLAudioElement>(null),
    controller = useRef<ReadingPlayer | null>(null),
    scroll = useRef<HTMLDivElement>(null),
    prependAnchor = useRef<{ index: number; top: number } | null>(null),
    loadMore = useRef<HTMLButtonElement>(null),
    jumpTo = useRef<number | null>(initial.progress.sentence),
    lastAudioSave = useRef(initial.progress.audioMs);
  const hasTimedText = useMemo(
    () => doc.sentences.some((sentence) => sentence.startMs !== undefined),
    [doc],
  );
  const hasReadings = useMemo(
    () =>
      isJapanese ||
      doc.sentences.some(
        (s) => s.furigana?.length || s.words?.some((word) => word.reading),
      ) ||
      evidence?.sentences.some((s) => s.tokens.some((t) => t.reading)),
    [doc, evidence, isJapanese],
  );
  const studyOpen = useRef(false);
  const audioSync = useAudioSync();
  const scrollCheckpoint = useRef<(() => void) | null>(null);
  const restoringPosition = useRef(false);
  async function flush() {
    scrollCheckpoint.current?.();
    const position = controller.current?.checkpointPositionMs;
    if (position !== undefined && position !== progress.current.audioMs) {
      progress.current = { ...progress.current, audioMs: position };
      progressRevision.current++;
    }
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    const saved = await repository.save(
      doc.id,
      progress.current,
      baseline,
      "checkpoint",
    );
    void repository
      .sync(doc.id)
      .then((result) => {
        confirmedVersion.current = Math.max(
          confirmedVersion.current,
          result.record.version,
        );
        if (mounted.current && result.record.version > 0) setHasCloudCopy(true);
      })
      .catch((e) => {
        if (mounted.current) setError(String(e));
      });
    if (mounted.current) {
      setRecord({ ...saved.record, progress: progress.current });
      setError("");
    }
    return saved;
  }
  function changeProgress(patch: Partial<ReadingProgress>, immediate = false) {
    progressRevision.current++;
    progress.current = {
      ...progress.current,
      ...patch,
      ...(patch.sentence === undefined ? {} : { lastReadAtMs: Date.now() }),
    };
    setRecord((r) => ({ ...r, progress: progress.current }));
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(
      () =>
        void flush().catch((e) => {
          if (mounted.current) setError(String(e));
        }),
      immediate ? 0 : 750,
    );
  }
  useEffect(() => {
    changeProgress(
      {
        startedAtMs: progress.current.startedAtMs ?? Date.now(),
        lastReadAtMs: Date.now(),
      },
      true,
    );
  }, [doc.id]);
  function applyCloudProgress(remote: ReadingRecord) {
    const moved =
      remote.progress.sentence !== progress.current.sentence ||
      remote.progress.audioMs !== progress.current.audioMs;
    confirmedVersion.current = remote.version;
    baseline.current = remote.progress;
    progress.current = remote.progress;
    setRecord(remote);
    setHasCloudCopy(remote.version > 0);
    if (!moved) return;
    jump(remote.progress.sentence, false, false);
    lastAudioSave.current = remote.progress.audioMs;
    controller.current?.restorePosition(remote.progress.audioMs);
  }
  useEffect(() => {
    mounted.current = true;
    const save = () =>
      void flush().catch((e) => {
        if (mounted.current) setError(String(e));
      });
    const refresh = () => {
      controller.current?.tick();
      if (
        document.visibilityState === "hidden" ||
        saveTimer.current ||
        controller.current?.snapshot().playing
      )
        save();
      else {
        const revision = progressRevision.current;
        const idle = () =>
          mounted.current &&
          !saveTimer.current &&
          progressRevision.current === revision &&
          !controller.current?.snapshot().playing &&
          !document.querySelector("dialog[open]");
        if (idle())
          void repository
            .open(doc.id, (remote, progressOnly) => {
              if (
                !idle() ||
                (!progressOnly && remote.version <= confirmedVersion.current)
              )
                return false;
              applyCloudProgress(remote);
              return true;
            })
            .catch((e) => {
              if (mounted.current) setError(String(e));
            });
      }
    };
    // Two readers can remain visible at once. Refresh only an idle
    // capture. Never interrupt playback, edits or a word study dialog.
    const poll =
      doc.source || doc.origin === "device-capture"
        ? window.setInterval(() => {
            if (
              document.hidden ||
              !navigator.onLine ||
              saveTimer.current ||
              controller.current?.snapshot().playing ||
              document.querySelector("dialog[open]")
            )
              return;
            refresh();
          }, 45000)
        : undefined;
    window.addEventListener("pagehide", save);
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      mounted.current = false;
      if (saveTimer.current) {
        clearTimeout(saveTimer.current);
        void flush().catch(() => {});
      }
      window.clearInterval(poll);
      window.removeEventListener("pagehide", save);
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [repository, doc.id]);
  useEffect(() => {
    let alive = true;
    let revoke: (() => void) | undefined;
    setAudioStatus(null);
    const resolve = async () => {
      const copy = encounter?.download;
      if (copy) {
        if (
          copy.scope !== readingAccountScope() ||
          copy.id !== doc.id ||
          copy.scope !== repository.scope
        )
          throw Error("Saved source changed. Reopen it.");
        const url = URL.createObjectURL(copy.audio);
        return { url, revoke: () => URL.revokeObjectURL(url) };
      }
      if (doc.source) return resolveEpisodeReadingAudio(repository, record);
      const durable = await repository.audioSource(doc.id);
      if (readingAccountScope() !== repository.scope)
        throw Error("Account changed. Reopen this book.");
      if (durable) return { url: durable.url };
      const blob = await loadReadingAudio(repository, record);
      if (!blob) return null;
      const url = URL.createObjectURL(blob);
      return { url, revoke: () => URL.revokeObjectURL(url) };
    };
    void resolve()
      .then((source) => {
        if (!alive) {
          source?.revoke?.();
          return;
        }
        revoke = source?.revoke;
        setAudioUrl(source?.url ?? "");
        setAudioStatus(
          source ? "" : "Add the audiobook on this device to listen.",
        );
      })
      .catch((e) => {
        if (alive) {
          setAudioUrl("");
          setAudioStatus(e instanceof Error ? e.message : String(e));
        }
      });
    return () => {
      alive = false;
      revoke?.();
    };
  }, [repository, doc.id, audioRevision, encounter?.download]);
  useEffect(() => {
    const element = audio.current;
    if (!element || !audioUrl) return;
    setPlaybackMediaInfo(element, {
      title: doc.title,
      artist: doc.author || "Soak Reading",
      durationMs: Math.max(0, ...doc.sentences.map((s) => s.endMs ?? 0)),
      lineStartsMs: doc.sentences.flatMap((s) =>
        s.startMs === undefined ? [] : [s.startMs],
      ),
    });
    const player = new ReadingPlayer(
      element,
      doc.sentences,
      holdSelfAudio,
      0,
      () => {
        if (!doc.source) return;
        changeProgress(
          { finished: true, sentence: doc.sentences.length - 1 },
          true,
        );
        setEpisodeEnded(true);
      },
      dialogue,
    );
    controller.current = player;
    player.setRate(prefs.rate);
    player.setIntensive(prefs.intensive);
    player.resumeAt(progress.current.audioMs, () => {});
    let rendered = player.snapshot();
    const unsub = player.subscribe(() => {
      const state = player.snapshot();
      // The modal owns the screen while a pronunciation clip plays.
      // Keep transport and passage changes immediate. Limit clock-only renders
      // on long transcripts, particularly while the player is minimized.
      if (
        !studyOpen.current &&
        (state.playing !== rendered.playing ||
          state.active !== rendered.active ||
          state.displayActive !== rendered.displayActive ||
          state.durationMs !== rendered.durationMs ||
          state.error !== rendered.error ||
          !state.playing ||
          state.repeatCount !== rendered.repeatCount ||
          state.rate !== rendered.rate ||
          state.sleepUntil !== rendered.sleepUntil ||
          state.intensive !== rendered.intensive ||
          Math.abs(state.timeMs - rendered.timeMs) >= 100)
      ) {
        rendered = state;
        setPlayback(state);
      }
      if (
        player.positionRestored &&
        (Math.abs(state.timeMs - lastAudioSave.current) >= 3000 ||
          (!state.playing && state.timeMs !== lastAudioSave.current))
      ) {
        lastAudioSave.current = state.timeMs;
        changeProgress({ audioMs: state.timeMs });
      }
    });
    setPlayback(player.snapshot());
    if ("mediaSession" in navigator) {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: doc.title,
        artist: doc.author || "Soak Reading",
      });
      const handle = (
        action: MediaSessionAction,
        fn: MediaSessionActionHandler | null,
      ) => {
        try {
          navigator.mediaSession.setActionHandler(action, fn);
        } catch {}
      };
      handle("play", () => void run(() => player.play()));
      handle("pause", () => player.pause());
      handle("seekbackward", (details) =>
        player.seekBy(-(details.seekOffset ?? 10) * 1000),
      );
      handle("seekforward", (details) =>
        player.seekBy((details.seekOffset ?? 10) * 1000),
      );
      handle("seekto", (details) => {
        if (details.seekTime !== undefined)
          player.seek(details.seekTime * 1000);
      });
    }
    return () => {
      const position = player.checkpointPositionMs;
      if (position !== undefined)
        progress.current = {
          ...progress.current,
          audioMs: position,
        };
      unsub();
      player.dispose();
      controller.current = null;
      if ("mediaSession" in navigator) {
        navigator.mediaSession.metadata = null;
        for (const action of [
          "play",
          "pause",
          "seekbackward",
          "seekforward",
          "seekto",
        ] as MediaSessionAction[]) {
          try {
            navigator.mediaSession.setActionHandler(action, null);
          } catch {}
        }
      }
    };
  }, [audioUrl, doc, dialogue]);
  useEffect(() => {
    controller.current?.setRate(prefs.rate);
  }, [prefs.rate]);
  useEffect(() => {
    controller.current?.setIntensive(prefs.intensive);
  }, [prefs.intensive]);
  useEffect(() => {
    if ("mediaSession" in navigator) {
      navigator.mediaSession.playbackState = playback.playing
        ? "playing"
        : "paused";
      try {
        if (playback.durationMs > 0)
          navigator.mediaSession.setPositionState({
            duration: playback.durationMs / 1000,
            position: Math.min(playback.timeMs, playback.durationMs) / 1000,
            playbackRate: playback.rate,
          });
      } catch {}
    }
  }, [
    Math.floor(playback.timeMs / 1000),
    playback.playing,
    playback.rate,
    playback.durationMs,
  ]);
  useEffect(() => {
    let alive = true;
    setEvidenceError("");
    if (!hasCloudCopy && !doc.source) return;
    readingEvidenceForDocument(doc, page * PAGE_SIZE, PAGE_SIZE)
      .then((r) => {
        if (alive)
          setEvidence((previous) => ({
            ...r,
            sentences: [
              ...(previous?.sentences ?? []).filter(
                (s) => !r.sentences.some((next) => next.index === s.index),
              ),
              ...r.sentences,
            ],
          }));
      })
      .catch(() => {
        if (alive)
          setEvidenceError("Word details are temporarily unavailable.");
      });
    return () => {
      alive = false;
    };
  }, [doc.id, page, hasCloudCopy, evidenceRevision]);
  function jump(index: number, seek = false, persist = true) {
    const n = Math.max(0, Math.min(index, doc.sentences.length - 1));
    // Navigation and audio following already have an explicit destination.
    // Only a later manual scroll should replace the saved reading position.
    restoringPosition.current = true;
    if (persist && !seek) {
      const state = controller.current?.snapshot();
      if (state?.playing || state?.waiting) setFollow(false);
    }
    jumpTo.current = n;
    setLocation(n);
    setRange((current) =>
      n >= current.start && n < current.end
        ? current
        : {
            start: Math.max(0, n - PAGE_SIZE),
            end: Math.min(doc.sentences.length, n + PAGE_SIZE * 2),
          },
    );
    if (persist) changeProgress({ sentence: n });
    const startMs = doc.sentences[n].startMs;
    if (seek && startMs !== undefined)
      void run(async () => controller.current?.seekToAudio(startMs));
    requestAnimationFrame(() => {
      const row = scroll.current?.querySelector(`[data-sentence="${n}"]`);
      if (row) {
        if (n === 0 && scroll.current) scroll.current.scrollTop = 0;
        else if (scroll.current) {
          const viewport = scroll.current.getBoundingClientRect();
          const passage = row.getBoundingClientRect();
          if (passage.top < viewport.top || passage.bottom > viewport.bottom)
            row.scrollIntoView({ block: "start", behavior: "instant" });
        }
        jumpTo.current = null;
      }
    });
  }
  useLayoutEffect(() => {
    const anchor = prependAnchor.current;
    if (anchor && scroll.current) {
      const row = scroll.current.querySelector(
        `[data-sentence="${anchor.index}"]`,
      );
      if (row)
        scroll.current.scrollTop +=
          row.getBoundingClientRect().top - anchor.top;
      prependAnchor.current = null;
    }
    const index = jumpTo.current;
    if (index !== null) {
      const row = scroll.current?.querySelector(`[data-sentence="${index}"]`);
      if (row) {
        if (index === 0 && scroll.current) scroll.current.scrollTop = 0;
        else if (scroll.current) {
          const viewport = scroll.current.getBoundingClientRect();
          const passage = row.getBoundingClientRect();
          if (passage.top < viewport.top || passage.bottom > viewport.bottom)
            row.scrollIntoView({ block: "start" });
        }
        jumpTo.current = null;
      }
    }
  }, [range]);
  function seekTimeline(ms: number) {
    const player = controller.current;
    if (!player) return;
    const wasPlaying = player.snapshot().playing;
    player.seek(ms);
    setFollow(true);
    if (!wasPlaying) {
      const index = player.recentPassage(ms);
      if (index >= 0) jump(index, false, false);
    }
  }
  function finishScrub(pointerId: number, commit: boolean) {
    if (scrub.current?.pointerId !== pointerId) return;
    const ms = scrub.current.ms;
    scrub.current = null;
    setScrubMs(null);
    if (commit && ms !== undefined) seekTimeline(ms);
  }

  useEffect(() => {
    // Let the browser thumb own the drag. Capturing its pointer on the input
    // itself prevents subsequent native thumb movement in WebKit.
    const release = (e: PointerEvent) => finishScrub(e.pointerId, true);
    const cancel = (e: PointerEvent) => finishScrub(e.pointerId, false);
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", cancel);
    return () => {
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", cancel);
    };
  }, [doc.sentences]);
  const timedPassage =
    playback.active >= 0
      ? playback.active
      : audioUrl && playback.durationMs > 0
        ? mostRecentReadingIndex(doc.sentences, playback.timeMs)
        : -1;
  const currentPassage = dialogue?.[timedPassage] ?? timedPassage;
  const spoken = doc.sentences[currentPassage];
  const speaking =
    !!spoken && playback.playing && playback.timeMs < spoken.endMs!;
  useEffect(() => {
    if (
      dock?.hidden ||
      !follow ||
      currentPassage < 0 ||
      (!playback.playing && !playback.waiting)
    )
      return;
    restoringPosition.current = true;
    const index = currentPassage;
    setLocation(index);
    if (index < range.start || index >= range.end) {
      jumpTo.current = index;
      setRange({
        start: Math.max(0, index - PAGE_SIZE),
        end: Math.min(doc.sentences.length, index + PAGE_SIZE * 2),
      });
    } else
      scrollToPlaybackLine(
        scroll.current?.querySelector(`[data-sentence="${index}"]`),
      );
  }, [currentPassage, playback.playing, playback.waiting, follow]);
  useEffect(() => {
    if (!scroll.current || !loadMore.current) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting))
          setRange((current) => ({
            ...current,
            end: Math.min(doc.sentences.length, current.end + PAGE_SIZE),
          }));
      },
      { root: scroll.current, rootMargin: "400px" },
    );
    observer.observe(loadMore.current);
    return () => observer.disconnect();
  }, [range.end, doc.sentences.length]);
  useEffect(() => {
    const root = scroll.current;
    if (!root) return;
    let timer: ReturnType<typeof setTimeout>;
    let dirty = false;
    // Only a gesture that actually scrolls the transcript suspends follow.
    let scrollIntentUntil = 0;
    const checkpoint = () => {
      if (!dirty || restoringPosition.current) return;
      dirty = false;
      const top = root.getBoundingClientRect().top;
      const visible = Array.from(
        root.querySelectorAll<HTMLElement>("[data-sentence]"),
      ).find((el) => el.getBoundingClientRect().bottom > top + 40);
      if (!visible) return;
      const index = Number(visible.dataset.sentence);
      if (index !== progress.current.sentence)
        changeProgress({ sentence: index });
      setLocation(index);
    };
    scrollCheckpoint.current = checkpoint;
    const update = () => {
      if (restoringPosition.current) return;
      if (performance.now() < scrollIntentUntil) {
        const state = controller.current?.snapshot();
        if (state?.playing || state?.waiting) setFollow(false);
      }
      dirty = true;
      clearTimeout(timer);
      timer = setTimeout(checkpoint, 250);
    };
    root.addEventListener("scroll", update, { passive: true });
    const userScroll = (event: Event) => {
      if (event.type === "pointerdown") {
        const pointer = event as PointerEvent;
        if (
          pointer.pointerType !== "mouse" ||
          pointer.target !== root ||
          pointer.offsetX < root.clientWidth
        )
          return;
      }
      if (
        event instanceof KeyboardEvent &&
        !["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"].includes(
          event.key,
        )
      )
        return;
      if (event instanceof WheelEvent && (!event.deltaY || event.ctrlKey))
        return;
      if ("touches" in event && (event as TouchEvent).touches.length !== 1)
        return;
      restoringPosition.current = false;
      scrollIntentUntil = performance.now() + 350;
    };
    const inputs = ["pointerdown", "wheel", "touchmove", "keydown"] as const;
    for (const event of inputs)
      root.addEventListener(event, userScroll, { passive: true });
    return () => {
      checkpoint();
      scrollCheckpoint.current = null;
      clearTimeout(timer);
      root.removeEventListener("scroll", update);
      for (const event of inputs) root.removeEventListener(event, userScroll);
    };
  }, [doc.id]);
  async function run(
    task: () => Promise<unknown>,
    reportError: (message: string) => void = setError,
  ) {
    reportError("");
    try {
      await task();
    } catch (e) {
      if (e instanceof ReadingPlaybackError && reportError === setError) return;
      reportError(e instanceof Error ? e.message : String(e));
    }
  }
  async function removeLocalAudio() {
    if (doc.source || syncing || !audioUrl) return;
    setSyncing(true);
    await run(async () => {
      if (readingAccountScope() !== repository.scope)
        throw Error("Account changed. Reopen this book.");
      controller.current?.pause();
      await repository.removeLocalAudio(doc.id);
      setAudioUrl("");
      setAudioStatus("Audio removed from this device.");
      setNotice("Audio removed. Your book and progress are still here.");
    });
    setSyncing(false);
  }
  async function replace(file: File | undefined) {
    if (!file) return;
    if (file.size > 500 * 1024 * 1024) {
      setError("Audio must be smaller than 500 MB.");
      return;
    }
    controller.current?.pause();
    await run(async () => {
      await repository.setAudio(doc.id, file);
      setNotice("");
      changeProgress({ audioFileId: null }, true);
      setAudioRevision((n) => n + 1);
    });
  }
  const [prepared, setPrepared] = useState<FileExport>();
  const [exportFault, setExportFault] = useState("");
  const [exported, setExported] = useState(false);
  async function exportText(mode: "save" | "share" | "device" = "save") {
    if (exporting) return;
    setExporting(true);
    await run(
      async () => {
        if (readingAccountScope() !== repository.scope)
          throw Error("Account changed. Reopen this book.");
        const file =
          tool === "Export text" ? prepared : readingFile(record, true, false);
        if (!file) throw Error("Choose an export format first.");
        const { filename, mime, blob } = file;
        if (mode === "device") {
          if (!(await saveToDevice({ filename, mime, blob }))) return;
        } else if (mode === "share") {
          const files = [new File([blob], filename, { type: mime })];
          if (!navigator.canShare?.({ files }))
            throw Error("Sharing is unavailable. Download a copy instead.");
          try {
            await navigator.share({ files, title: doc.title });
          } catch (e) {
            if (e instanceof DOMException && e.name === "AbortError") return;
            throw e;
          }
        } else await exportFile({ filename, mime, blob });
        if (tool === "Export text") setExported(true);
        else setNotice("Reading export prepared.");
      },
      tool === "Export text" ? setExportFault : setSettingsError,
    );
    setExporting(false);
  }
  async function cloudAudio() {
    setSyncing(true);
    await run(async () => {
      await flush();
      const id = await uploadReadingAudio(repository, {
        ...record,
        progress: progress.current,
      });
      changeProgress({ audioFileId: id });
      await flush();
      setNotice("Audiobook saved to your Drive.");
    });
    setSyncing(false);
  }
  const openDictionary = useCallback((index: number, token?: ReadingToken) => {
    controller.current?.pause();
    studyOpen.current = true;
    setSelection({ index, token });
    setLocation(index);
    changeProgress({ sentence: index });
  }, []);
  const seekWord = useCallback((timeMs: number) => {
    setFollow(true);
    void run(async () => {
      await controller.current?.playFromTime(timeMs);
    });
  }, []);

  const evidenceByIndex = useMemo(
    () => new Map(evidence?.sentences.map((s) => [s.index, s.tokens])),
    [evidence],
  );
  const studyIndex = playback.playing ? playback.active : location;
  const [panel, setPanel] = useState<"sleep" | "replay" | null>(null);
  const [later, defer] = useState(false);
  const conflict =
    error.includes("another device") || error.includes("another tab");
  useEffect(() => {
    if (!conflict) defer(false);
    else controller.current?.pause();
  }, [conflict]);
  const [tool, setTool] = useState<string | null>(null);
  usePassageContact(
    scroll,
    doc,
    studyIndex,
    evidenceByIndex.get(studyIndex),
    playback.playing,
    dock?.hidden ||
      !!selection ||
      settings ||
      contents ||
      options ||
      !!panel ||
      !!tool ||
      playback.waiting,
  );
  const chaptersByIndex = useMemo(
    () => new Map(doc.chapters?.map((c) => [c.sentence, c.title])),
    [doc.chapters],
  );
  const continueLabel = useMemo(() => {
    if (!playback.waiting) return "Continue to next sentence";
    if (controller.current?.hasNextPassage(playback.active))
      return "Continue to next sentence";
    return playback.timeMs >= playback.durationMs
      ? "Finish listening"
      : "Continue audio";
  }, [
    doc,
    playback.active,
    playback.waiting,
    playback.durationMs,
    playback.timeMs,
  ]);
  const rendered = doc.sentences.slice(range.start, range.end);
  const knownPercent = useMemo(() => {
    let total = 0;
    let known = 0;
    for (const sentence of evidence?.sentences ?? []) {
      for (const token of sentence.tokens) {
        if (!token.reportable) continue;
        total++;
        if (token.status === "known") known++;
      }
    }
    return total ? Math.round((known / total) * 100) : null;
  }, [evidence]);
  const [listen, setListen] = useState(false);
  const openedEncounter = useRef<typeof encounter>(undefined);
  useEffect(() => {
    if (!encounter || openedEncounter.current === encounter) return;
    const { index, text, listen: requested } = encounter;
    const sentence = doc.sentences[index];
    if (!sentence || sentence.text !== text) {
      openedEncounter.current = encounter;
      setNotice("The saved line has changed. Showing your last position.");
      return;
    }
    if (requested && !audioUrl && !audioStatus) return;
    openedEncounter.current = encounter;
    const timed = requested && !!audioUrl && sentence.startMs !== undefined;
    jump(index, timed, false);
    setListen(timed);
    if (requested && !timed)
      setNotice("Audio unavailable. Showing the saved line.");
  }, [encounter, doc, audioUrl, audioStatus]);

  function openTool(name: string) {
    setOptions(false);
    setTool(name);
  }
  const audiobookBody = (
    <>
      {!doc.source && (
        <>
          <label className="reading-file-button">
            Replace audio on this device
            <input
              type="file"
              accept="audio/*,.m4a,.flac"
              onChange={(e) => void replace(e.target.files?.[0])}
            />
          </label>
          <button
            disabled={!audioUrl || syncing || !audioSync.enabled}
            onClick={() => void cloudAudio()}
          >
            {record.progress.audioFileId
              ? "Audio saved to Drive"
              : "Save audio to Drive"}
          </button>
        </>
      )}
      {doc.source && (
        <>
          <p className="reading-small">
            {doc.source.transcriptScope === "captured-only"
              ? "Captured transcript"
              : "Original subtitle transcript"}
            {" · "}
            {encounter?.download
              ? "On device"
              : doc.source.audioCoverage === "partial"
                ? "Audio for some passages"
                : doc.source.audioCoverage === "none"
                  ? "Text only"
                  : "Original episode audio"}
          </p>
          {!encounter?.download && (
            <button
              disabled={!audioUrl || syncing}
              onClick={() => {
                setSyncing(true);
                void cacheEpisodeReadingAudio(repository, record)
                  .then(() =>
                    setNotice("Episode audio saved for offline listening."),
                  )
                  .catch((e) => setError(String(e)))
                  .finally(() => setSyncing(false));
              }}
            >
              {syncing ? (
                <LoadingLabel>Saving…</LoadingLabel>
              ) : (
                "Save episode audio offline"
              )}
            </button>
          )}
        </>
      )}
      {!doc.source && !audioSync.enabled && (
        <small>
          Enable audio sync in Soak Settings to listen on your other devices.
        </small>
      )}
    </>
  );
  function archiveBook() {
    void run(async () => {
      changeProgress({ archived: true });
      await flush();
      onBack();
    });
  }
  const manageBookBody = (
    <>
      <button disabled={exporting} onClick={() => void exportText()}>
        {exporting ? (
          <LoadingLabel>Preparing export…</LoadingLabel>
        ) : (
          "Export text and alignment"
        )}
      </button>
      <button onClick={archiveBook}>Archive book</button>
      <small>Archived books can be restored from the library.</small>
    </>
  );
  const readingSourcesBody = <ReadingCredits />;
  const wordStudyBody = (
    <>
      <div className="reading-settings">
        <ReaderStudySettings prefs={prefs} update={preferences} />
        <label className="coast-after">
          Sentence translation in word dialogs
          <input
            type="checkbox"
            checked={prefs.sentenceTranslation}
            onChange={(event) =>
              preferences({ sentenceTranslation: event.target.checked })
            }
          />
        </label>
        {doc.origin === "device-capture" && (
          <p className="reading-small">
            Translation sends the selected passage even when transcript sync is
            off.
          </p>
        )}
        {evidenceError && (
          <button onClick={() => setEvidenceRevision((n) => n + 1)}>
            Retry word details
          </button>
        )}
      </div>
    </>
  );

  const followingAudio =
    follow && currentPassage >= 0 && (playback.playing || playback.waiting);
  const fontSize = listen ? prefs.listenSize : prefs.readSize;
  // A saved listening size may differ from the reading size. Keep the line
  // in place when pausing or browsing away from the currently spoken passage.
  useLayoutEffect(() => {
    const root = scroll.current;
    if (!root) return;
    const top = root.getBoundingClientRect().top;
    const anchor = Array.from(
      root.querySelectorAll<HTMLElement>("[data-sentence]"),
    ).find((row) => row.getBoundingClientRect().bottom > top + 40);
    const before = anchor?.getBoundingClientRect().top;
    root.style.setProperty("--reading-font", fontSize + "px");
    if (anchor && before !== undefined)
      root.scrollTop += anchor.getBoundingClientRect().top - before;
  }, [fontSize]);
  return (
    <div
      data-mode={listen ? "listen" : "read"}
      data-coast={prefs.night ? "dark" : undefined}
      data-face={prefs.typeface}
      data-spacing={prefs.spacing}
      data-listening-focus={followingAudio || undefined}
      className={`reading-reader${prefs.night ? " reading-night" : ""}`}
    >
      <MiniPlayer
        title={doc.title}
        playing={playback.playing}
        error={playback.error}
        toggle={() =>
          playback.playing
            ? controller.current?.pause()
            : void run(() => controller.current!.play())
        }
      />
      <header className="reading-reader-head book-head">
        <button
          aria-label={backLabel}
          onClick={() =>
            void run(async () => {
              await flush();
              if (
                audioUrl &&
                dock &&
                (playback.playing || listen || playback.timeMs > 0)
              )
                dock.minimize();
              else onBack();
            })
          }
        >
          <Glyph name="Down" />
        </button>
        <div role="group" aria-label="Reading and listening">
          <button aria-pressed={!listen} onClick={() => setListen(false)}>
            Read
          </button>
          <button aria-pressed={listen} onClick={() => setListen(true)}>
            Listen
          </button>
        </div>
        <button aria-label="Book options" onClick={() => setOptions(true)}>
          <Glyph name="Options" />
        </button>
      </header>

      {options && (
        <ReadingDialog
          title="Book options"
          heading="Reading tools"
          onClose={() => setOptions(false)}
        >
          <div className="coast-tools">
            <ToolRow
              title="Text and reading aids"
              label="Reader settings"
              icon="sliders"
              select={() => {
                setOptions(false);
                setSettings(true);
              }}
            />
            <ToolRow
              title="Find in book"
              detail="Find a passage"
              label="Book contents"
              icon="search"
              select={() => {
                setOptions(false);

                setContents(true);
              }}
            />
            <ToolRow
              title="Study this sentence"
              icon="globe"
              select={() => {
                setOptions(false);
                openDictionary(
                  listen && currentPassage >= 0 ? currentPassage : location,
                );
              }}
            />
            {audioUrl && (
              <ToolRow
                title="Playback and sleep timer"
                icon="clock"
                select={() => {
                  setOptions(false);
                  setPanel("replay");
                }}
              />
            )}
            <h3>This book</h3>
            <ToolRow
              title="Audiobook"
              icon="headphones"
              select={() => openTool("Audiobook")}
            />
            <ToolRow
              title="Book details"
              icon="book"
              select={() => openTool("Book details")}
            />
            <ToolRow
              title="Export text"
              icon="download"
              select={() => {
                setNotice("");
                setExportFault("");
                setExported(false);
                setPrepared(undefined);
                openTool("Export a reading");
              }}
            />
            <ToolRow
              title={
                record.progress.finished ? "Mark as reading" : "Finish reading"
              }
              icon="check"
              select={() => openTool("Reading progress")}
            />
            <h3>Study</h3>
            <ToolRow
              title="Study preferences"
              icon="settings"
              select={() => openTool("Study preferences")}
            />
            <ToolRow
              title="Dictionary and reading credits"
              icon="copies"
              select={() => openTool("Dictionary and reading credits")}
            />
          </div>
        </ReadingDialog>
      )}
      {tool === "Export a reading" && (
        <ReadingExport
          record={record}
          repository={repository}
          onClose={() => setTool(null)}
          onReady={(file) => {
            setPrepared(file);
            setTool("Export text");
          }}
        />
      )}
      {tool && tool !== "Export a reading" && (
        <ReadingDialog
          title={tool === "Export text" ? "Save or share" : tool}
          footer={
            tool === "Reading progress" ? (
              <button
                className="coast-sheet-done"
                onClick={() => {
                  changeProgress(
                    {
                      finished: !record.progress.finished,
                      sentence: record.progress.finished
                        ? location
                        : doc.sentences.length - 1,
                    },
                    true,
                  );
                  setTool(null);
                }}
              >
                <Icon name="check" size={18} />
                {record.progress.finished
                  ? "Mark as reading"
                  : doc.source
                    ? "Mark as finished"
                    : "Mark book as finished"}
              </button>
            ) : tool === "Audiobook" && audioUrl ? (
              <button
                className="coast-sheet-done"
                onClick={() => {
                  setTool(null);
                  setListen(true);
                }}
              >
                <Icon name="headphones" size={20} />
                Listen
              </button>
            ) : tool === "Export text" ? (
              <button
                className="coast-sheet-done file-cancel"
                onClick={() => {
                  setPrepared(undefined);
                  setTool(null);
                }}
              >
                {exported ? "Done" : "Cancel"}
              </button>
            ) : undefined
          }
          page={tool === "Book details"}
          heading={
            tool === "Book details"
              ? ""
              : tool === "Audiobook"
                ? "Book audio"
                : tool === "Dictionary and reading credits"
                  ? "Reading credits"
                  : tool === "Reading progress"
                    ? record.progress.finished
                      ? "Continue reading"
                      : "Finish reading"
                    : undefined
          }
          onClose={() => {
            setPrepared(undefined);
            setTool(
              tool === "Export text" && !exported ? "Export a reading" : null,
            );
          }}
        >
          <div className="coast-tools reading-settings">
            {tool === "Export text" ? (
              exportFault ? (
                <p role="alert">{exportFault}</p>
              ) : (
                exported && <p role="status">Reading export prepared.</p>
              )
            ) : (
              (error || notice) && <p role="status">{error || notice}</p>
            )}
            {tool === "Book details" && (
              <BookDetails
                record={record}
                index={location}
                known={knownPercent}
                audio={!!audioUrl}
                duration={playback.durationMs ? time(playback.durationMs) : ""}
                open={openTool}
                close={() => setTool(null)}
                archive={archiveBook}
              />
            )}
            {tool === "Audiobook" &&
              (doc.source ? (
                audiobookBody
              ) : (
                <BookAudio
                  resolving={audioStatus === null}
                  record={record}
                  audio={!!audioUrl}
                  replace={replace}
                  remove={removeLocalAudio}
                  restore={() => setAudioRevision((n) => n + 1)}
                  sync={cloudAudio}
                  enabled={audioSync.enabled}
                  busy={syncing || audioStatus === null}
                />
              ))}
            {tool === "Dictionary and reading credits" && readingSourcesBody}
            {tool === "Study preferences" && (
              <div className="reader-study-prefs">
                <ReaderStudySettings prefs={prefs} update={preferences} sheet />
                <aside>
                  <Icon name="privacy" size={18} />
                  <div>
                    Translating a selection sends that passage to the provider,
                    even when transcript sync is off.
                    <button
                      onClick={() =>
                        navigate({ page: "settings", privacy: true })
                      }
                    >
                      Privacy controls
                    </button>
                  </div>
                </aside>
                {evidenceError && (
                  <button onClick={() => setEvidenceRevision((n) => n + 1)}>
                    Retry word details
                  </button>
                )}
              </div>
            )}
            {tool === "Export text" && prepared && (
              <>
                <div className="export-book">
                  <Icon name="file" />
                  <strong>
                    {prepared.filename}
                    <small>{prepared.blob.size.toLocaleString()} bytes</small>
                  </strong>
                </div>
                <ToolRow
                  icon="download"
                  title={exporting ? "Preparing export…" : "Download a copy"}
                  detail="Save the file on your device"
                  disabled={exporting}
                  select={() => void exportText()}
                />
                {canChooseDestination() && (
                  <ToolRow
                    icon="folder"
                    title="Save to device"
                    detail="Choose where to save the file"
                    disabled={exporting}
                    select={() => void exportText("device")}
                  />
                )}
                {typeof navigator.share === "function" && (
                  <ToolRow
                    icon="share"
                    title="More sharing options"
                    detail="Choose a destination on this device"
                    disabled={exporting}
                    select={() => void exportText("share")}
                  />
                )}
                <p className="file-contents">
                  The download saves a local copy. Your audio stays in the
                  library.
                </p>
              </>
            )}
            {tool === "Reading progress" && (
              <>
                <section className="finish-book">
                  <div className="book-landscape" />
                  <h3 lang={doc.lang}>{doc.title}</h3>
                  <p>
                    You can return to any of the {doc.sentences.length}{" "}
                    passages, including your saved passages.
                  </p>
                </section>
                {doc.source && !record.progress.finished && (
                  <ReadingEpisodeNext
                    compact
                    document={doc}
                    repository={repository}
                    beforeOpen={flush}
                  />
                )}
              </>
            )}
          </div>
        </ReadingDialog>
      )}
      {conflict && !later && (
        <ReadingConflict
          local={record}
          repository={repository}
          close={() => defer(true)}
          restore={(remote) => {
            if (!mounted.current) return;
            setError("");
            applyCloudProgress(remote);
          }}
        />
      )}
      {(!conflict || later) && (error || preferenceStatus) && (
        <div role="alert" className="reading-error">
          {error || preferenceStatus}
          {conflict && (
            <button onClick={() => defer(false)}>Choose your place</button>
          )}
        </div>
      )}
      {evidenceError && (
        <div role="status" className="reading-error">
          {evidenceError}
          <button onClick={() => setEvidenceRevision((n) => n + 1)}>
            Retry word details
          </button>
        </div>
      )}
      {listen && (
        <div className="book-listen">
          <div className="book-record" data-coast-studio="">
            <div data-active={playback.playing}>
              <BookCover source={doc.source} title={doc.title} />
            </div>
            {audioUrl && (
              <button
                className="record-play"
                aria-label={
                  playback.waiting
                    ? continueLabel
                    : playback.playing
                      ? "Pause"
                      : "Play"
                }
                onClick={() =>
                  playback.playing
                    ? controller.current?.pause()
                    : void run(() => controller.current!.play())
                }
              >
                {playback.playing ? (
                  <Icon name="pause" size={32} />
                ) : (
                  <Glyph name="Play" />
                )}
              </button>
            )}
          </div>
          <h1 lang={doc.lang}>{doc.title}</h1>
          <p>{doc.author}</p>
          {currentPassage >= 0 && (
            <ReadingPassage
              listenOnly
              index={currentPassage}
              lang={doc.lang}
              sentence={doc.sentences[currentPassage]}
              evidence={evidenceByIndex.get(currentPassage)}
              active
              playing={playback.playing}
              timeMs={-1}
              furigana={prefs.furigana}
              wordColor={prefs.wordColor}
              translationLoader={showEnglish ? translationLoader : undefined}
              bookmarked={false}
              onOpen={openDictionary}
              onSeek={audioUrl ? seekWord : undefined}
            />
          )}
        </div>
      )}
      <div
        inert={listen || undefined}
        className="reading-scroll"
        ref={scroll}
        tabIndex={0}
        role="region"
        aria-label="Passages"
        onKeyDown={(event) => {
          if (
            event.target !== event.currentTarget ||
            (event.key !== "Home" && event.key !== "End") ||
            event.altKey ||
            event.metaKey ||
            event.shiftKey
          )
            return;
          event.preventDefault();
          setFollow(false);
          const index = event.key === "Home" ? 0 : doc.sentences.length - 1;
          jump(index);
        }}
      >
        <article
          className="reading-paper"
          data-timed={
            (hasTimedText && (!!audioUrl || audioStatus === null)) || undefined
          }
          aria-label="Book text"
        >
          {range.start === 0 && (
            <div className="book-title">
              <div>
                <h1 lang={doc.lang}>{doc.title}</h1>
                <p>
                  {[doc.author, languageLabel(doc.lang)]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </div>
              <button
                aria-label={
                  record.progress.bookmarks.includes(location)
                    ? "Remove saved passage"
                    : "Save current passage"
                }
                aria-pressed={record.progress.bookmarks.includes(location)}
                onClick={() =>
                  changeProgress(
                    {
                      bookmarks: record.progress.bookmarks.includes(location)
                        ? record.progress.bookmarks.filter(
                            (i) => i !== location,
                          )
                        : [...record.progress.bookmarks, location],
                    },
                    true,
                  )
                }
              >
                <Glyph name="Bookmark" />
              </button>
            </div>
          )}
          {range.start > 0 && (
            <button
              className="reading-load-more"
              onClick={() => {
                const row = scroll.current?.querySelector(
                  `[data-sentence="${range.start}"]`,
                );
                if (row)
                  prependAnchor.current = {
                    index: range.start,
                    top: row.getBoundingClientRect().top,
                  };
                setRange((current) => ({
                  ...current,
                  start: Math.max(0, current.start - PAGE_SIZE),
                }));
              }}
            >
              Read earlier passages
            </button>
          )}
          {rendered.map((sentence, localIndex) => {
            const index = range.start + localIndex;
            return (
              <ReadingPassage
                key={index}
                index={index}
                sentence={sentence}
                lang={doc.lang}
                chapter={chaptersByIndex.get(index)}
                evidence={evidenceByIndex.get(index)}
                active={currentPassage === index}
                playing={currentPassage === index && speaking}
                timeMs={
                  currentPassage === index && (speaking || playback.waiting)
                    ? playback.timeMs
                    : -1
                }
                furigana={prefs.furigana}
                wordColor={prefs.wordColor}
                translationLoader={showEnglish ? translationLoader : undefined}
                bookmarked={record.progress.bookmarks.includes(index)}
                onOpen={openDictionary}
                onSeek={audioUrl ? seekWord : undefined}
              />
            );
          })}
          {range.end < doc.sentences.length && (
            <button
              ref={loadMore}
              className="reading-load-more"
              onClick={() =>
                setRange((current) => ({
                  ...current,
                  end: Math.min(doc.sentences.length, current.end + PAGE_SIZE),
                }))
              }
            >
              Read more passages
            </button>
          )}
          {range.end >= doc.sentences.length && (
            <button
              className="reading-finish"
              onClick={() =>
                changeProgress(
                  {
                    finished: !record.progress.finished,
                    sentence: doc.sentences.length - 1,
                  },
                  true,
                )
              }
            >
              {record.progress.finished
                ? "Finished · Mark as reading"
                : doc.source
                  ? "Finish episode"
                  : "Mark book as finished"}
            </button>
          )}
          {doc.source && (record.progress.finished || episodeEnded) && (
            <ReadingEpisodeNext
              document={doc}
              repository={repository}
              beforeOpen={flush}
              autoplay={episodeEnded && playNext}
            />
          )}
        </article>
      </div>
      <footer
        className="reading-audio-bar"
        data-waiting={playback.waiting || undefined}
      >
        {!follow && currentPassage >= 0 && audioUrl && (
          <button
            className="reading-follow"
            onClick={(event) => {
              setFollow(true);
              jump(currentPassage, false, false);
              if (event.detail === 0)
                scroll.current?.focus({ preventScroll: true });
            }}
          >
            <Icon name="waveform" size={18} />
            Follow audio
          </button>
        )}
        {audioUrl && playback.waiting && (
          <div
            className="reading-sentence-study"
            role="group"
            aria-label="Sentence study"
          >
            <button
              aria-label="Replay sentence"
              onClick={() => void run(() => controller.current!.replay())}
            >
              Replay
            </button>

            {currentPassage >= 0 && (
              <button onClick={() => openDictionary(currentPassage)}>
                Study sentence
              </button>
            )}
          </div>
        )}
        <PlaybackElement
          ref={audio}
          src={audioUrl || undefined}
          preload="metadata"
        />
        {!audioUrl ? (
          <div className="reading-audio-missing">
            <span role="status">
              {audioStatus ?? <LoadingLabel>Loading audio…</LoadingLabel>}
            </span>
            {!doc.source && audioStatus !== null && (
              <label className="reading-file-button">
                Choose audio
                <input
                  type="file"
                  accept="audio/*,.m4a,.flac"
                  onChange={(e) => void replace(e.target.files?.[0])}
                />
              </label>
            )}
            {!doc.source &&
              record.progress.audioFileId &&
              audioSync.enabled &&
              audioStatus !== null && (
                <button onClick={() => setAudioRevision((n) => n + 1)}>
                  Download from Drive
                </button>
              )}
            {doc.source && audioStatus !== null && (
              <button onClick={() => setAudioRevision((n) => n + 1)}>
                Retry original audio
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="reader-transport">
              {!listen && (
                <button
                  className="reading-play"
                  aria-label={
                    playback.waiting
                      ? continueLabel
                      : playback.playing
                        ? "Pause"
                        : "Play"
                  }
                  title={playback.waiting ? continueLabel : undefined}
                  onClick={() =>
                    playback.playing
                      ? controller.current?.pause()
                      : void run(() => controller.current!.play())
                  }
                >
                  <Icon name={playback.playing ? "pause" : "play"} />
                </button>
              )}
              <div
                className="reader-timeline"
                style={{
                  "--played":
                    (100 * (scrubMs ?? playback.timeMs)) /
                      Math.max(1, playback.durationMs) +
                    "%",
                }}
              >
                <input
                  aria-label="Audio position"
                  aria-valuetext={
                    playback.durationMs > 0
                      ? time(scrubMs ?? playback.timeMs)
                      : "Waiting for audio duration"
                  }
                  type="range"
                  min="0"
                  max={playback.durationMs || 1}
                  step="100"
                  disabled={playback.durationMs <= 0}
                  value={Math.min(
                    scrubMs ?? playback.timeMs,
                    playback.durationMs || 1,
                  )}
                  onPointerDown={(e) => {
                    if (!e.isPrimary || e.button !== 0) return;
                    scrub.current = { pointerId: e.pointerId };
                  }}
                  onChange={(e) => {
                    const ms = Number(e.target.value);
                    if (scrub.current) {
                      scrub.current.ms = ms;
                      setScrubMs(ms);
                    } else seekTimeline(ms);
                  }}
                />
                <span>
                  {time(
                    scrubMs ??
                      (playback.durationMs > 0 || playback.playing
                        ? playback.timeMs
                        : record.progress.audioMs),
                  )}
                </span>
                <span>
                  {playback.durationMs > 0 ? (
                    time(playback.durationMs)
                  ) : playback.error || playback.playing ? (
                    "–:––"
                  ) : (
                    <LoadingLabel>Loading audio…</LoadingLabel>
                  )}
                </span>
              </div>
              <ReadingPlaybackTools
                panel={panel}
                setPanel={setPanel}
                rate={prefs.rate}
                onRate={(rate) => preferences({ rate })}
                repeating={playback.repeatCount ?? 1}
                onRepeat={(on) => {
                  if (on !== 1 && prefs.intensive)
                    preferences({ intensive: false });
                  controller.current?.setRepeat(on);
                }}
                next={doc.source ? playNext : undefined}
                onNext={setPlayNext}
                intensive={prefs.intensive}
                onIntensive={(intensive) => {
                  if (intensive) controller.current?.setRepeat(false);
                  preferences({ intensive });
                }}
                remaining={
                  playback.sleepUntil
                    ? time(playback.sleepUntil - Date.now())
                    : null
                }
                onSleep={(minutes) => controller.current?.setSleep(minutes)}
                onReplay={(slow, previous) =>
                  void run(() => controller.current!.replay(slow, previous))
                }
                onBack={() =>
                  void run(async () => {
                    const player = controller.current!;
                    player.seekBy(-10000);
                    await player.play();
                  })
                }
              />
              {listen && (
                <>
                  <button
                    aria-label="Previous passage"
                    disabled={currentPassage <= 0}
                    onClick={() => jump(currentPassage - 1, true)}
                  >
                    <Glyph name="SkipPrevious" />
                  </button>
                  <button
                    aria-label="Next passage"
                    disabled={
                      doc.sentences[currentPassage + 1]?.startMs === undefined
                    }
                    onClick={() => jump(currentPassage + 1, true)}
                  >
                    <Glyph name="SkipNext" />
                  </button>
                  <button
                    aria-label="Replay passage"
                    onClick={() => void run(() => controller.current!.replay())}
                  >
                    <Glyph name="ReplayOne" />
                  </button>
                </>
              )}
            </div>
            {playback.error && (
              <p role="alert" className="reading-error">
                {playback.error}
              </p>
            )}
          </>
        )}
      </footer>
      {notice && (
        <div role="status" className="reading-notice">
          {notice}
          <button aria-label="Dismiss message" onClick={() => setNotice("")}>
            ×
          </button>
        </div>
      )}
      {selection && (
        <BookWordStudy
          key={selection.index}
          document={doc}
          cardEpisodeId={doc.source?.episodeId}
          passages={doc.sentences}
          sentence={doc.sentences[selection.index]}
          selection={selection}
          tokens={readingTokens(
            doc.sentences[selection.index].text,
            doc.sentences[selection.index].words,
            evidenceByIndex.get(selection.index),
            doc.lang,
          )}
          bookmarked={record.progress.bookmarks.includes(selection.index)}
          onBookmark={() =>
            changeProgress(
              {
                bookmarks: progress.current.bookmarks.includes(selection.index)
                  ? progress.current.bookmarks.filter(
                      (i) => i !== selection.index,
                    )
                  : [...progress.current.bookmarks, selection.index],
              },
              true,
            )
          }
          playClip={
            controller.current
              ? (start, end) => controller.current!.clip(start, end)
              : undefined
          }
          repository={repository}
          loadAudio={() => loadReadingAudio(repository, record)}
          preferences={prefs}
          onPreferences={preferences}
          onMarkedKnown={(word) =>
            setEvidence(
              (current) =>
                current && {
                  ...current,
                  sentences: current.sentences.map((passage) => ({
                    ...passage,
                    tokens: passage.tokens.map((token) =>
                      token.lemma === word && token.reportable
                        ? { ...token, status: "known" }
                        : token,
                    ),
                  })),
                },
            )
          }
          onClose={() => {
            studyOpen.current = false;
            if (controller.current) setPlayback(controller.current.snapshot());
            setSelection(null);
            setEvidenceRevision((n) => n + 1);
          }}
          onSaved={setNotice}
        />
      )}

      {settings && (
        <ReadingDialog
          title="Reader settings"
          heading="Text and reading aids"
          onClose={() => setSettings(false)}
        >
          <div className="reading-settings">
            {(settingsError || error) && (
              <p role="alert" className="reading-study-success reading-error">
                {settingsError || error}
              </p>
            )}
            {notice && (
              <p role="status" className="reading-study-success">
                {notice}
              </p>
            )}
            <TextAppearance
              prefs={prefs}
              update={preferences}
              lang={isJapanese ? "ja" : doc.lang}
              hasReadings={!!hasReadings}
              sample={
                isJapanese
                  ? undefined
                  : doc.sentences[currentPassage]?.text.slice(0, 100)
              }
            />
            <label className="coast-after">
              Color words by learning status
              <input
                type="checkbox"
                checked={prefs.wordColor}
                onChange={(event) =>
                  preferences({ wordColor: event.target.checked })
                }
              />
            </label>
            <ul className="reading-color-key" aria-label="Word color key">
              <li>
                <span className="reading-color-swatch is-learning" />
                Blue · Learning
              </li>
              <li>
                <span className="reading-color-swatch is-seen" />
                Dark blue · Seen before
              </li>
              <li>
                <span className="reading-color-swatch is-new" />
                Orange · New to your recorded history
              </li>
              <li>
                <span className="reading-color-swatch is-known" />
                White · Known, grammar, or unassessed
              </li>
            </ul>
            {!matchesLanguage(doc.lang, "en") && (
              <label className="coast-after">
                <span>
                  Show English translations
                  <small>
                    Sends visible passages to the translation provider.
                  </small>
                </span>
                <input
                  type="checkbox"
                  aria-label="Show English translations"
                  checked={showEnglish}
                  onChange={(event) => setShowEnglish(event.target.checked)}
                />
              </label>
            )}
            <SettingsGroup title="Word study" icon="book">
              {wordStudyBody}
            </SettingsGroup>
            {prefs.showAnkiExport && (
              <SettingsGroup title="Anki exports" icon="cards">
                <ReadingExportQueue repository={repository} />
              </SettingsGroup>
            )}
            <SettingsGroup title="Listening" icon="headphones">
              <div className="reading-settings">
                <label>
                  <input
                    type="checkbox"
                    checked={prefs.intensive}
                    onChange={(e) =>
                      preferences({ intensive: e.target.checked })
                    }
                  />
                  Pause after each sentence
                </label>
                <label>
                  Sleep timer
                  <select
                    aria-label="Sleep timer"
                    value={playback.sleepUntil ? "active" : ""}
                    onChange={(e) => {
                      if (e.target.value !== "active")
                        controller.current?.setSleep(
                          e.target.value ? Number(e.target.value) : null,
                        );
                    }}
                    disabled={!audioUrl}
                  >
                    <option value="">Off</option>
                    {playback.sleepUntil && (
                      <option value="active">Timer active</option>
                    )}
                    {[5, 10, 15, 30, 45, 60].map((n) => (
                      <option key={n} value={n}>
                        {n} minutes
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </SettingsGroup>
            {isJapanese && (
              <SettingsGroup
                title="Offline Japanese dictionary"
                icon="download"
              >
                <ReadingOfflineDictionary />
              </SettingsGroup>
            )}

            <SettingsGroup title="Audiobook" icon="waveform">
              {audiobookBody}
            </SettingsGroup>
            <SettingsGroup title="Manage book" icon="settings">
              {manageBookBody}
            </SettingsGroup>
            <SettingsGroup title="Reading data sources" icon="copies">
              {readingSourcesBody}
            </SettingsGroup>
          </div>
        </ReadingDialog>
      )}
      {contents && (
        <FindBook
          scope={findScope}
          annotations={evidenceByIndex}
          repository={repository}
          doc={doc}
          bookmarks={record.progress.bookmarks}
          bookmarkTab={showBookmarks}
          saved={record.progress.sentence}
          current={listen && currentPassage >= 0 ? currentPassage : location}
          known={knownPercent}
          format={time}
          close={() => {
            dismissFind();
            setContents(false);
          }}
          choose={(index, resume) => {
            const timed = doc.sentences[index]?.startMs !== undefined;
            if (listen && (resume || !timed)) setListen(false);
            jump(index, !resume && (listen || followingAudio) && timed);
            setContents(false);
          }}
        />
      )}
    </div>
  );
}
// The browser can wrap text inside a word button. Placing its punctuation
// inside the same button keeps Japanese brackets with the name at large sizes.
function passageWords(tokens: ReadingToken[]) {
  const words: {
    token: ReadingToken;
    index: number;
    offset: number;
    prefix: string;
    suffix: string;
  }[] = [];
  let offset = 0;
  for (const [index, token] of tokens.entries()) {
    const last = words.at(-1);
    if (
      !token.lemma &&
      last?.token.lemma &&
      /^[\p{Pe}\p{Pf}、。，．！？：；…!?,.:;]+$/u.test(token.text)
    ) {
      last.suffix += token.text;
    } else {
      let prefix = "";
      if (token.lemma) {
        while (words.length) {
          const previous = words[words.length - 1].token;
          if (previous.lemma || !/^[\p{Ps}\p{Pi}]+$/u.test(previous.text))
            break;
          prefix = previous.text + prefix;
          words.pop();
        }
      }
      words.push({ token, index, offset, prefix, suffix: "" });
    }
    offset += token.text.length;
  }
  return words;
}
// Only the active passage receives clock updates; a long book must not rebuild
// thousands of word buttons on every audio tick.
const ReadingPassage = memo(function ReadingPassage({
  listenOnly = false,
  index,
  sentence,
  lang,
  chapter,
  evidence,
  active,
  playing,
  timeMs,
  furigana,
  wordColor,
  translationLoader,
  bookmarked,
  onOpen,
  onSeek,
}: {
  listenOnly?: boolean;
  index: number;
  sentence: ReadingSentence;
  lang: string;
  chapter?: string;
  evidence?: ReadingToken[];
  active: boolean;
  playing: boolean;
  timeMs: number;
  furigana: boolean;
  wordColor: boolean;
  translationLoader?: SubtitleTranslationLoader;
  bookmarked: boolean;
  onOpen: (index: number, token?: ReadingToken) => void;
  onSeek?: (timeMs: number) => void;
}) {
  const tokens = useMemo(
    () => readingTokens(sentence.text, sentence.words, evidence, lang),
    [sentence, evidence, lang],
  );
  const wordIndex = timeMs >= 0 ? activeReadingIndex(tokens, timeMs) : -1;
  const words = useMemo(() => passageWords(tokens), [tokens]);
  const start = sentence.startMs;
  const isJapanese = matchesLanguage(lang, "ja");
  const line = (
    <p lang={lang}>
      {words.map(({ token, index: i, offset, prefix, suffix }) => {
        const rawReading =
          token.reading ??
          sentence.furigana?.find((r) => r.word === token.text)?.reading;
        const reading =
          rawReading && isJapanese ? hiraganaReading(rawReading) : rawReading;
        const text =
          furigana && reading && reading !== token.text ? (
            <ruby>
              {token.text}
              <rt>{reading}</rt>
            </ruby>
          ) : (
            token.text
          );
        return token.lemma ? (
          <ReadingWordButton
            key={i}
            aria-current={wordIndex === i || undefined}
            onHold={
              onSeek && (token.startMs ?? sentence.startMs) !== undefined
                ? () => onSeek(token.startMs ?? sentence.startMs!)
                : undefined
            }
            className={
              `reading-word ` +
              `${wordColor && token.status ? `word-${token.status}` : ""} ` +
              `${wordIndex === i ? "word-speaking" : ""}`
            }
            onClick={() =>
              onOpen(index, {
                ...token,
                textOffset: offset,
              })
            }
            aria-label={
              `${token.text}${reading ? ` (${reading})` : ""}` +
              (wordColor && token.status
                ? `, ${readingStatusLabel[token.status]}`
                : "") +
              ": look up"
            }
          >
            {prefix}
            {text}
            {suffix}
          </ReadingWordButton>
        ) : (
          <span key={i}>{text}</span>
        );
      })}
    </p>
  );
  const translation = translationLoader && !matchesLanguage(lang, "en") && (
    <ReadingPassageTranslation
      loader={translationLoader}
      text={sentence.text}
      source={lang}
    />
  );
  if (listenOnly)
    return (
      <div className="coast-listen-copy">
        {line}
        {translation}
      </div>
    );
  return (
    <Fragment>
      {chapter && <h2 className="reading-chapter">{chapter}</h2>}
      <section
        data-sentence={index}
        aria-current={active || undefined}
        data-playing={playing || undefined}
        data-bookmarked={bookmarked || undefined}
        className={`reading-passage ${active ? "is-active" : ""}`}
      >
        {onSeek && start !== undefined && (
          <button
            className="reading-cue"
            aria-label={`Play passage ${index + 1}`}
            title={`Play passage ${index + 1}`}
            onClick={() => onSeek(start)}
          >
            <Icon name="play" size={17} />
          </button>
        )}
        {line}
        {translation}
        <button
          className="reading-study"
          aria-label={`Open passage ${index + 1}`}
          title={`Study passage ${index + 1}`}
          onClick={() => onOpen(index)}
        >
          <Icon name={bookmarked ? "check" : "book"} size={17} />
        </button>
      </section>
    </Fragment>
  );
});

function ReadingPassageTranslation({
  loader,
  source,
  text,
}: {
  loader: SubtitleTranslationLoader;
  source: string;
  text: string;
}) {
  const element = useRef<HTMLSpanElement>(null);
  const [state, setState] = useState<
    | { status: "idle" | "loading" }
    | { status: "ready"; text: string }
    | { status: "error" }
  >({ status: "idle" });
  const load = useCallback(() => {
    setState({ status: "loading" });
    void loader
      .load(source, "en", text)
      .then((translation) => setState({ status: "ready", text: translation }))
      .catch(() => setState({ status: "error" }));
  }, [loader, source, text]);
  useEffect(() => {
    const node = element.current;
    if (!node || state.status !== "idle") return;
    if (typeof IntersectionObserver === "undefined") {
      load();
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          load();
        }
      },
      {
        root: node.closest(".reading-scroll"),
        rootMargin: "180px 0px",
        threshold: 0.01,
      },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [load, state.status]);
  return (
    <span ref={element} className="reading-passage-translation" lang="en">
      {state.status === "ready" && state.text}
      {(state.status === "idle" || state.status === "loading") &&
        "Translating…"}
      {state.status === "error" && (
        <button type="button" onClick={load}>
          Translation unavailable · Retry
        </button>
      )}
    </span>
  );
}

import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import Icon from "./Icon";
import { exportFile } from "../lib/fileExport";
import { hasAnkiFileExport } from "../lib/ankiFileExport";
import { exportReadingAnki } from "../lib/readingAnkiExport";
import {
  ReadingRepository,
  readingAccountScope,
} from "../lib/readingRepository";
import { ReadingStudyCache } from "../lib/readingStudyCache";
import { readingCardAudio } from "../lib/readingCardAudio";
import { offlineReadingDictionary } from "../lib/offlineReadingDictionary";
import ReadingExportQueue from "./ReadingExportQueue";
import ReadingTextSelection from "./ReadingTextSelection";
import ReadingOfflineDictionary from "./ReadingOfflineDictionary";
import { readingExpression } from "../lib/readingExpression";
import { hiraganaReading } from "../lib/readingFurigana";
import {
  activeReadingIndex,
  type ReadingProgress,
  type ReadingRecord,
  type ReadingSentence,
} from "../lib/reading";
import { ReadingPlayer, type ReadingPlayback } from "../lib/readingPlayer";
import { useReadingPreferences } from "../lib/readingPreferences";
import {
  readingEvidenceForDocument,
  readingTokens,
  readingReviewItem,
  readingStudyApi,
  saveReadingTarget,
  markReadingKnown,
  type ReadingEvidence,
  type ReadingToken,
} from "../lib/readingStudy";
import type { DictResponse } from "../lib/types";
import { PlaybackElement, setPlaybackMediaInfo } from "../lib/playbackElement";
import { holdSelfAudio } from "../lib/selfAudio";
import { api, daemonApi } from "../lib/instances";
import { readingClip } from "../lib/readingLocalTools";
import type { ReadingPreferences } from "../lib/readingPreferences";
import { loadReadingAudio, uploadReadingAudio } from "../lib/readingAudio";
import ReadingEpisodeNext from "./ReadingEpisodeNext";
import {
  cacheEpisodeReadingAudio,
  resolveEpisodeReadingAudio,
} from "../lib/episodeReadingLibrary";
import { useAudioSync } from "../lib/audioSyncSettings";
import { readCardDisplay } from "../lib/reviewCard";
import { SubtitleTranslationLoader } from "../lib/subtitleTranslation";
import ReadingDialog from "./ReadingDialog";
import ReadingPlaybackTools from "./ReadingPlaybackTools";
import ReadingWordButton from "./ReadingWordButton";
import ReviewCardDetails from "./ReviewCardDetails";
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
  rate: 1,
  intensive: false,
  waiting: false,
  sleepUntil: null,
  error: "",
};
function time(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
export default function ReaderView({
  id,
  onBack,
}: {
  id: string;
  onBack: () => void;
}) {
  const repository = useMemo(() => new ReadingRepository(), []),
    [loaded, setLoaded] = useState<{
      record: ReadingRecord;
      pending: boolean;
    } | null>(null),
    [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    setError("");
    repository
      .open(id)
      .then((r) => {
        if (alive) setLoaded(r);
      })
      .catch((e) => {
        if (alive) setError(String(e));
      });
    return () => {
      alive = false;
    };
  }, [id, repository]);
  if (!loaded || loaded.record.document.id !== id)
    return (
      <div className="reading-loading">
        <button onClick={onBack}>← Reading library</button>
        <p role={error ? "alert" : "status"}>{error || "Opening your book…"}</p>
        {error && (
          <button
            onClick={() => {
              setError("");
              void repository
                .open(id)
                .then(setLoaded)
                .catch((e) => setError(String(e)));
            }}
          >
            Retry
          </button>
        )}
      </div>
    );
  return (
    <ReaderSession
      key={loaded.record.document.id}
      initial={loaded.record}
      initialPending={loaded.pending}
      repository={repository}
      onBack={onBack}
    />
  );
}
export function ReaderSession({
  initial,
  initialPending = false,
  repository,
  onBack,
}: {
  initial: ReadingRecord;
  initialPending?: boolean;
  repository: ReadingRepository;
  onBack: () => void;
}) {
  const { document: doc } = initial;
  const [record, setRecord] = useState(initial),
    [, setPending] = useState(initialPending),
    [error, setError] = useState(""),
    [syncing, setSyncing] = useState(false),
    [exporting, setExporting] = useState(false);
  const progress = useRef(initial.progress),
    saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null),
    mounted = useRef(true),
    progressRevision = useRef(0);
  const {
    preferences: savedPrefs,
    update: savePreferences,
    status: preferenceStatus,
  } = useReadingPreferences(repository.scope);
  const translationCache = useMemo(
    () => new ReadingStudyCache(repository),
    [repository],
  );
  const translationLoader = useMemo(
    () =>
      new SubtitleTranslationLoader(
        translationCache,
        (text, target, source) => api.translate(text, target, source),
      ),
    [translationCache],
  );
  const [episodeMode, setEpisodeMode] = useState<"read" | "listen">("read");
  const englishSubtitleKey = `savi.reading.english-subtitle:${repository.scope}:${doc.id}`;
  const [showEnglishSubtitle, setShowEnglishSubtitle] = useState(() => {
    try {
      return localStorage.getItem(englishSubtitleKey) === "true";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem(englishSubtitleKey, String(showEnglishSubtitle));
    } catch {
      // The reader remains usable when local preferences are unavailable.
    }
  }, [englishSubtitleKey, showEnglishSubtitle]);
  const prefs = doc.source ? { ...savedPrefs, mode: episodeMode } : savedPrefs;
  function preferences(patch: Partial<ReadingPreferences>) {
    if (doc.source && patch.mode) {
      setEpisodeMode(patch.mode);
      const { mode: _, ...rest } = patch;
      if (Object.keys(rest).length) savePreferences(rest);
    } else savePreferences(patch);
  }
  const [page, setPage] = useState(
      Math.floor(initial.progress.sentence / PAGE_SIZE),
    ),
    [range, setRange] = useState({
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
    [exportQueue, setExportQueue] = useState(false),
    [contents, setContents] = useState(false);
  useEffect(() => {
    if (!showEnglishSubtitle || doc.lang.toLowerCase() === "en") return;
    let cancelled = false;
    const start = page * PAGE_SIZE;
    const texts = Array.from(
      new Set(
        doc.sentences
          .slice(start, Math.min(doc.sentences.length, start + PAGE_SIZE + 8))
          .map((sentence) => sentence.text.trim())
          .filter(Boolean),
      ),
    );
    const warm = async () => {
      for (const text of texts) {
        if (cancelled || document.hidden) return;
        await translationLoader.prefetch(doc.lang, "en", text);
      }
    };
    const idle = window.requestIdleCallback?.(() => void warm(), {
      timeout: 1_500,
    });
    const timer = idle === undefined
      ? window.setTimeout(() => void warm(), 250)
      : undefined;
    return () => {
      cancelled = true;
      if (idle !== undefined) window.cancelIdleCallback?.(idle);
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [doc.id, doc.lang, doc.sentences, page, showEnglishSubtitle, translationLoader]);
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
  const [knownLemmas, setKnownLemmas] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [audioUrl, setAudioUrl] = useState(""),
    [audioStatus, setAudioStatus] = useState("Looking for audio…"),
    [audioRevision, setAudioRevision] = useState(0),
    [playback, setPlayback] = useState(blankPlayback);
  const [episodeEnded, setEpisodeEnded] = useState(false);
  const audio = useRef<HTMLAudioElement>(null),
    controller = useRef<ReadingPlayer | null>(null),
    scroll = useRef<HTMLDivElement>(null),
    prependAnchor = useRef<{ index: number; top: number } | null>(null),
    loadMore = useRef<HTMLButtonElement>(null),
    jumpTo = useRef<number | null>(initial.progress.sentence),
    lastAudioSave = useRef(initial.progress.audioMs),
    audioResumed = useRef(false);
  const audioSync = useAudioSync();
  const scrollCheckpoint = useRef<(() => void) | null>(null);
  async function flush() {
    scrollCheckpoint.current?.();
    const position = audioResumed.current ? controller.current?.snapshot().timeMs : undefined;
    if (position !== undefined && position !== progress.current.audioMs) {
      progress.current = { ...progress.current, audioMs: position };
      progressRevision.current++;
    }
    const revision = progressRevision.current;
    if (saveTimer.current) {
      clearTimeout(saveTimer.current);
      saveTimer.current = null;
    }
    const saved = await repository.save(doc.id, progress.current, true);
    void repository
      .sync(doc.id)
      .then((result) => {
        if (mounted.current && progressRevision.current === revision) {
          setPending(result.pending);
        }
      })
      .catch((e) => {
        if (mounted.current) setError(String(e));
      });
    if (mounted.current) {
      setRecord({ ...saved.record, progress: progress.current });
      if (progressRevision.current === revision) setPending(saved.pending);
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
    setPending(true);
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
  useEffect(() => {
    mounted.current = true;
    const save = () =>
      void flush().catch((e) => {
        if (mounted.current) setError(String(e));
      });
    const visibility = () => {
      controller.current?.tick();
      if (document.visibilityState === "hidden") save();
    };
    window.addEventListener("pagehide", save);
    window.addEventListener("online", save);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      mounted.current = false;
      if (saveTimer.current) {
        clearTimeout(saveTimer.current);
        void flush().catch(() => {});
      }
      window.removeEventListener("pagehide", save);
      window.removeEventListener("online", save);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [repository, doc.id]);
  useEffect(() => {
    let alive = true;
    let revoke: (() => void) | undefined;
    setAudioStatus("Looking for audio…");
    const resolve = async () => {
      if (doc.source) return resolveEpisodeReadingAudio(repository, record);
      const durable = await repository.audioSource(doc.id);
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
          setAudioStatus(String(e));
        }
      });
    return () => {
      alive = false;
      revoke?.();
    };
  }, [repository, doc.id, audioRevision]);
  useEffect(() => {
    const element = audio.current;
    if (!element || !audioUrl) return;
    setPlaybackMediaInfo(element, {
      title: doc.title,
      artist: doc.author || "Savi Reading",
      durationMs: Math.max(0, ...doc.sentences.map(s => s.endMs ?? 0)),
      lineStartsMs: doc.sentences.flatMap(s => s.startMs === undefined ? [] : [s.startMs]),
    });
    const player = new ReadingPlayer(
      element,
      doc.sentences,
      holdSelfAudio,
      () => {
        if (!doc.source) return;
        changeProgress(
          { finished: true, sentence: doc.sentences.length - 1 },
          true,
        );
        setEpisodeEnded(true);
      },
    );
    controller.current = player;
    player.setRate(prefs.rate);
    player.setIntensive(prefs.intensive);
    audioResumed.current = false;
    const savedAudioMs = progress.current.audioMs;
    const resume = () => {
      player.seek(savedAudioMs);
      audioResumed.current = true;
    };
    element.addEventListener("loadedmetadata", resume, { once: true });
    if (element.readyState >= 1) resume();
    const unsub = player.subscribe(() => {
      const state = player.snapshot();
      setPlayback(state);
      if (audioResumed.current && (
        Math.abs(state.timeMs - lastAudioSave.current) >= 3000 ||
        (!state.playing && state.timeMs !== lastAudioSave.current)
      )) {
        lastAudioSave.current = state.timeMs;
        changeProgress({ audioMs: state.timeMs });
      }
    });
    setPlayback(player.snapshot());
    if ("mediaSession" in navigator) {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: doc.title,
        artist: doc.author || "Savi Reading",
      });
      const handle = (
        action: MediaSessionAction,
        fn: MediaSessionActionHandler | null,
      ) => {
        try {
          navigator.mediaSession.setActionHandler(action, fn);
        } catch {}
      };
      handle(
        "play",
        () => void player.play().catch((e) => setError(String(e))),
      );
      handle("pause", () => player.pause());
      handle("seekbackward", (details) =>
        player.seek(
          player.snapshot().timeMs - (details.seekOffset ?? 10) * 1000,
        ),
      );
      handle("seekforward", (details) =>
        player.seek(
          player.snapshot().timeMs + (details.seekOffset ?? 10) * 1000,
        ),
      );
      handle("seekto", (details) => {
        if (details.seekTime !== undefined)
          player.seek(details.seekTime * 1000);
      });
    }
    return () => {
      if (audioResumed.current) progress.current = {
        ...progress.current,
        audioMs: player.snapshot().timeMs,
      };
      audioResumed.current = false;
      unsub();
      player.dispose();
      controller.current = null;
      element.removeEventListener("loadedmetadata", resume);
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
  }, [audioUrl, doc.id]);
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
    readingEvidenceForDocument(doc, page * PAGE_SIZE, PAGE_SIZE, {
      enhanceLocalEpisode: prefs.furigana || prefs.wordColor,
    })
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
  }, [doc.id, page, evidenceRevision, prefs.furigana, prefs.wordColor]);
  function jump(index: number, seek = false) {
    const n = Math.max(0, Math.min(index, doc.sentences.length - 1));
    jumpTo.current = n;
    setPage(Math.floor(n / PAGE_SIZE));
    setRange((current) =>
      n >= current.start && n < current.end
        ? current
        : {
            start: Math.max(0, n - PAGE_SIZE),
            end: Math.min(doc.sentences.length, n + PAGE_SIZE * 2),
          },
    );
    changeProgress({ sentence: n });
    if (seek && doc.sentences[n].startMs !== undefined)
      controller.current?.seek(doc.sentences[n].startMs!);
    requestAnimationFrame(() => {
      const row = scroll.current?.querySelector(`[data-sentence="${n}"]`);
      if (row) {
        row.scrollIntoView({ block: "start", behavior: "instant" });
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
        row.scrollIntoView({ block: "start" });
        jumpTo.current = null;
      }
    }
  }, [range]);
  useEffect(() => {
    if (
      !follow ||
      playback.active < 0 ||
      (!playback.playing && !playback.waiting)
    )
      return;
    const index = playback.active;
    setPage(Math.floor(index / PAGE_SIZE));
    if (index < range.start || index >= range.end) {
      jumpTo.current = index;
      setRange({
        start: Math.max(0, index - PAGE_SIZE),
        end: Math.min(doc.sentences.length, index + PAGE_SIZE * 2),
      });
    } else
      scroll.current
        ?.querySelector(`[data-sentence="${index}"]`)
        ?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [playback.active, playback.playing, playback.waiting, follow]);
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
    const checkpoint = () => {
      if (!dirty) return;
      dirty = false;
      const top = root.getBoundingClientRect().top;
      const visible = Array.from(
        root.querySelectorAll<HTMLElement>("[data-sentence]"),
      ).find((el) => el.getBoundingClientRect().bottom > top + 40);
      if (!visible) return;
      const index = Number(visible.dataset.sentence);
      if (prefs.mode === "read") changeProgress({ sentence: index });
      if (prefs.mode === "read" || !follow)
        setPage(Math.floor(index / PAGE_SIZE));
    };
    scrollCheckpoint.current = checkpoint;
    const update = () => {
      dirty = true;
      clearTimeout(timer);
      timer = setTimeout(checkpoint, 250);
    };
    root.addEventListener("scroll", update, { passive: true });
    return () => {
      checkpoint();
      scrollCheckpoint.current = null;
      clearTimeout(timer);
      root.removeEventListener("scroll", update);
    };
  }, [prefs.mode, follow]);
  async function run(
    task: () => Promise<unknown>,
    reportError: (message: string) => void = setError,
  ) {
    reportError("");
    try {
      await task();
    } catch (e) {
      reportError(e instanceof Error ? e.message : String(e));
    }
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
      changeProgress({ audioFileId: null }, true);
      setAudioRevision((n) => n + 1);
    });
  }
  async function exportText() {
    if (exporting) return;
    setExporting(true);
    await run(async () => {
      const filename =
        Array.from(doc.title.replace(/[\\/:*?"<>|]/g, "_"))
          .slice(0, 60)
          .join("") + ".json";
      await exportFile({
        filename,
        mime: "application/json",
        blob: new Blob([JSON.stringify(doc, null, 2)], {
          type: "application/json",
        }),
      });
      setNotice("Reading export prepared.");
    }, setSettingsError);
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
    setSelection({ index, token });
    setPage(Math.floor(index / PAGE_SIZE));
    changeProgress({ sentence: index });
  }, []);
  const seekWord = useCallback((timeMs: number) => {
    void run(async () => {
      controller.current?.seek(timeMs);
      await controller.current?.play();
    });
  }, []);
  const playPassage = useCallback((index: number) => {
    void run(async () => {
      await controller.current?.playFromSentence(index);
    });
  }, []);
  const evidenceByIndex = useMemo(
    () =>
      new Map(
        evidence?.sentences.map((sentence) => [
          sentence.index,
          sentence.tokens.map((token) =>
            token.lemma && knownLemmas.has(token.lemma)
              ? { ...token, status: "known" as const }
              : token,
          ),
        ]),
      ),
    [evidence, knownLemmas],
  );
  const chaptersByIndex = useMemo(
    () => new Map(doc.chapters?.map((c) => [c.sentence, c.title])),
    [doc.chapters],
  );
  const continueLabel = useMemo(() => {
    if (!playback.waiting) return "Continue to next sentence";
    if (
      doc.sentences.some(
        (s, i) => i > playback.active && s.startMs !== undefined,
      )
    )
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
  const rendered = doc.sentences.slice(range.start, range.end),
    known = Array.from(evidenceByIndex.values())
      .flatMap((tokens) => tokens)
      .filter((t) => t.reportable),
    knownPercent = known.length
      ? Math.round(
          (known.filter((t) => t.status === "known").length / known.length) *
            100,
        )
      : null;
  return (
    <div
      data-listening-focus={
        (prefs.mode === "listen" && (playback.playing || playback.waiting)) ||
        undefined
      }
      className={`reading-reader ${prefs.night ? "reading-night" : ""} reading-mode-${prefs.mode}`}
      style={
        {
          "--reading-font": `${prefs.mode === "read" ? prefs.readSize : prefs.listenSize}px`,
        } as CSSProperties
      }
    >
      <header className="reading-reader-head">
        <button
          aria-label="Back to reading library"
          onClick={() =>
            void run(async () => {
              await flush();
              onBack();
            })
          }
        >
          ←
        </button>
        <div>
          <h1>{doc.title}</h1>
        </div>
        <button aria-label="Book contents" onClick={() => setContents(true)}>
          <Icon name="book" />
        </button>
        <button aria-label="Reader settings" onClick={() => setSettings(true)}>
          Aa
        </button>
      </header>
      <div className="reading-modebar">
        <div className="reading-tabs" role="group" aria-label="Reader mode">
          <button
            aria-pressed={prefs.mode === "listen"}
            onClick={() => {
              preferences({ mode: "listen" });
              setFollow(true);
            }}
          >
            Listen
          </button>
          <button
            aria-pressed={prefs.mode === "read"}
            onClick={() => {
              preferences({ mode: "read" });
              jump(progress.current.sentence);
            }}
          >
            Read
          </button>
        </div>
        <span>
          {knownPercent === null
            ? "Tap a word to study"
            : `${knownPercent}% known · analyzed text`}
        </span>
      </div>
      {doc.source && (
        <p className="reading-source-note">
          {doc.source.transcriptScope === "captured-only"
            ? "Available captured transcript"
            : "Original subtitle transcript"}{" "}
          ·{" "}
          {doc.source.audioCoverage === "partial"
            ? "Original audio is available for some passages"
            : doc.source.audioCoverage === "none"
              ? "Text only"
              : "Original episode audio"}
        </p>
      )}
      {!hasAnkiFileExport() && (
        <ReadingExportQueue
          repository={repository}
          onOpen={() => setExportQueue(true)}
        />
      )}
      {(error || preferenceStatus) && (
        <div role="alert" className="reading-error">
          {error || preferenceStatus}
          {error.includes("another device") && (
            <button
              onClick={() =>
                void run(async () => {
                  const r = await repository.useCloudVersion(doc.id);
                  progress.current = r.progress;
                  setRecord(r);
                  setPending(false);
                  jump(r.progress.sentence);
                  controller.current?.seek(r.progress.audioMs);
                })
              }
            >
              Use cloud progress
            </button>
          )}
        </div>
      )}
      <div
        className="reading-scroll"
        ref={scroll}
      >
        <article className="reading-paper" aria-label="Book text">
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
          {evidenceError && (
            <p className="reading-evidence-status" role="status">
              {evidenceError}{" "}
              <button
                aria-label="Retry word details"
                onClick={() => setEvidenceRevision((n) => n + 1)}
              >
                Retry
              </button>
            </p>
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
                active={playback.active === index}
                timeMs={
                  playback.active === index &&
                  (playback.playing || playback.waiting)
                    ? playback.timeMs
                    : -1
                }
                furigana={prefs.furigana}
                wordColor={prefs.wordColor}
                showTranslation={showEnglishSubtitle}
                translationLoader={translationLoader}
                onOpen={openDictionary}
                onPlay={audioUrl ? playPassage : undefined}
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
              autoplay={episodeEnded}
            />
          )}
        </article>
      </div>
      {prefs.mode === "listen" && !follow && (
        <button
          className="reading-follow"
          onClick={() => {
            setFollow(true);
            if (playback.active >= 0) jump(playback.active);
          }}
        >
          Follow audio ↓
        </button>
      )}
      <footer
        className="reading-audio-bar"
        data-waiting={playback.waiting || undefined}
      >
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
            <button
              className="reading-primary"
              aria-label={continueLabel}
              onClick={() => void run(() => controller.current!.play())}
            >
              {continueLabel === "Finish listening" ? "Done" : "Continue →"}
            </button>
            <button
              onClick={() => openDictionary(Math.max(0, playback.active))}
            >
              Study sentence
            </button>
          </div>
        )}
        <PlaybackElement
          ref={audio}
          src={audioUrl || undefined}
          preload="metadata"
        />
        {!audioUrl ? (
          <div className="reading-audio-missing">
            <span role="status">{audioStatus}</span>
            {!doc.source && (
              <label className="reading-file-button">
                Choose audio
                <input
                  type="file"
                  accept="audio/*,.m4a,.flac"
                  onChange={(e) => void replace(e.target.files?.[0])}
                />
              </label>
            )}
            {doc.source && (
              <button onClick={() => setAudioRevision((n) => n + 1)}>
                Retry original audio
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="reading-seek">
              <span>{time(playback.timeMs)}</span>
              <input
                aria-label="Audio position"
                type="range"
                min="0"
                max={playback.durationMs || 1}
                step="100"
                value={Math.min(playback.timeMs, playback.durationMs || 1)}
                onChange={(e) =>
                  controller.current?.seek(Number(e.target.value))
                }
              />
              <span>{time(playback.durationMs)}</span>
            </div>
            <div className="reading-controls">
              {!playback.waiting && (
                <button
                  className="reading-play"
                  aria-label={
                    playback.playing
                      ? "Pause"
                      : playback.waiting
                        ? "Continue to next sentence"
                        : "Play"
                  }
                  onClick={() =>
                    playback.playing
                      ? controller.current?.pause()
                      : void run(() => controller.current!.play())
                  }
                >
                  <Icon name={playback.playing ? "pause" : "play"} />
                </button>
              )}
              <select
                aria-label="Playback speed"
                value={prefs.rate}
                onChange={(e) => preferences({ rate: Number(e.target.value) })}
              >
                {[0.5, 0.75, 1, 1.25, 1.5, 2].map((rate) => (
                  <option key={rate} value={rate}>
                    {rate}×
                  </option>
                ))}
              </select>
              <ReadingPlaybackTools
                pauseAfterSentence={prefs.intensive}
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
                    player.seek(player.snapshot().timeMs - 10000);
                    await player.play();
                  })
                }
                onPauseAfterSentence={(enabled) =>
                  preferences({ intensive: enabled })
                }
              />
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
        <ReadingDictionary
          key={`${selection.index}:${selection.token?.text}:${selection.token?.textOffset}`}
          doc={doc}
          selection={selection}
          tokens={readingTokens(
            doc.sentences[selection.index].text,
            doc.sentences[selection.index].words,
            evidenceByIndex.get(selection.index),
          )}
          onSelect={(token) => setSelection({ index: selection.index, token })}
          bookmarked={record.progress.bookmarks.includes(selection.index)}
          onBookmark={() =>
            changeProgress({
              bookmarks: record.progress.bookmarks.includes(selection.index)
                ? record.progress.bookmarks.filter((i) => i !== selection.index)
                : [...record.progress.bookmarks, selection.index],
            })
          }
          player={controller.current}
          repository={repository}
          preferences={prefs}
          showEnglishSubtitle={showEnglishSubtitle}
          onPreferences={preferences}
          onClose={() => {
            setSelection(null);
            setEvidenceRevision((n) => n + 1);
          }}
          onSaved={setNotice}
          onMarkedKnown={(lemma) =>
            setKnownLemmas((current) => new Set(current).add(lemma))
          }
        />
      )}
      {exportQueue && (
        <ReadingDialog
          title="Anki exports"
          onClose={() => setExportQueue(false)}
        >
          <ReadingExportQueue repository={repository} />
        </ReadingDialog>
      )}
      {settings && (
        <ReadingDialog
          title="Reader settings"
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
            <h3 className="reading-settings-heading">Display</h3>
            <label>
              <input
                type="checkbox"
                checked={prefs.furigana}
                onChange={(e) => preferences({ furigana: e.target.checked })}
              />
              Furigana
            </label>
            <label>
              <input
                aria-label="Show English translations"
                type="checkbox"
                checked={showEnglishSubtitle}
                onChange={(e) => setShowEnglishSubtitle(e.target.checked)}
              />
              <span>
                Show English translations
                <small>
                  Below each passage and in the word dialog for this episode
                </small>
              </span>
            </label>
            <label>
              <input
                aria-label="Color words by learning status"
                type="checkbox"
                checked={prefs.wordColor}
                onChange={(e) => preferences({ wordColor: e.target.checked })}
              />
              <span>
                Color words by learning status
                <small>
                  Highlight words that may still need your attention
                </small>
              </span>
            </label>
            <ul className="reading-color-key" aria-label="Word color key">
              <li>
                <span
                  className="reading-color-swatch is-learning"
                  aria-hidden="true"
                />
                Blue · Learning
              </li>
              <li>
                <span
                  className="reading-color-swatch is-seen"
                  aria-hidden="true"
                />
                Dark blue · Seen before
              </li>
              <li>
                <span
                  className="reading-color-swatch is-new"
                  aria-hidden="true"
                />
                Orange · New to your recorded history
              </li>
              <li>
                <span
                  className="reading-color-swatch is-known"
                  aria-hidden="true"
                />
                White · Known, grammar, or unassessed
              </li>
            </ul>
            <label>
              <input
                type="checkbox"
                checked={prefs.night}
                onChange={(e) => preferences({ night: e.target.checked })}
              />
              Warm night colors
            </label>
            {(["read", "listen"] as const).map((mode) => (
              <label key={mode}>
                {mode === "read" ? "Reading" : "Listening"} text size
                <select
                  value={prefs[`${mode}Size`]}
                  onChange={(e) =>
                    preferences({ [`${mode}Size`]: Number(e.target.value) })
                  }
                >
                  {[16, 18, 20, 24].map((size) => (
                    <option key={size} value={size}>
                      {size} px
                    </option>
                  ))}
                </select>
              </label>
            ))}
            <h3 className="reading-settings-heading">Listening</h3>
            <label>
              <input
                type="checkbox"
                checked={prefs.intensive}
                onChange={(e) => preferences({ intensive: e.target.checked })}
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
            <ReadingOfflineDictionary />
            <div className="reading-settings-section">
              <h3>Anki exports</h3>
              {hasAnkiFileExport() ? (
                <p>
                  Look up a word and choose Export to Anki to create a deck
                  file. Open the file in Anki to import it. You can export it
                  again if the share sheet was closed.
                </p>
              ) : (
                <ReadingExportQueue repository={repository} />
              )}
            </div>
            <div className="reading-settings-section">
              <h3>Audiobook</h3>
              <p className="reading-small">
                {doc.title}
                {doc.author ? ` · ${doc.author}` : ""}
              </p>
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
                  <p>Audio is linked to your saved episode.</p>
                  <button
                    disabled={!audioUrl || syncing}
                    onClick={() => {
                      setSyncing(true);
                      void cacheEpisodeReadingAudio(repository, record)
                        .then(() =>
                          setNotice(
                            "Episode audio saved for offline listening.",
                          ),
                        )
                        .catch((e) => setError(String(e)))
                        .finally(() => setSyncing(false));
                    }}
                  >
                    {syncing ? "Saving…" : "Save episode audio offline"}
                  </button>
                </>
              )}
              {!audioSync.enabled && (
                <small>
                  Enable audio sync in Savi Settings to listen on your other
                  devices.
                </small>
              )}
            </div>
            <div className="reading-settings-section">
              <button disabled={exporting} onClick={() => void exportText()}>
                {exporting ? "Preparing export…" : "Export text and alignment"}
              </button>
              <button
                onClick={() =>
                  void run(async () => {
                    changeProgress({ archived: true });
                    await flush();
                    onBack();
                  })
                }
              >
                Archive book
              </button>
              <small>Archived books can be restored from the library.</small>
            </div>
            <details className="reading-settings-section">
              <summary>Reading data sources</summary>
              <small>
                Dictionary: JMdict / EDRDG. Kanji readings: KANJIDIC. Unofficial
                kanji JLPT levels: David Luz Gouveia’s kanji-data (MIT), from
                Jonathan Waller’s JLPT resources. Frequency bands describe
                newspaper usage; they are not exact ranks. AI pitch suggestions
                are labeled separately.
              </small>
              <a
                href="https://github.com/davidluzgouveia/kanji-data/blob/master/LICENSE"
                target="_blank"
                rel="noreferrer"
              >
                Kanji data license
              </a>
            </details>
          </div>
        </ReadingDialog>
      )}
      {contents && (
        <ReadingDialog title="Book contents" onClose={() => setContents(false)}>
          <div className="reading-contents">
            {doc.chapters?.map((c) => (
              <button
                key={c.sentence}
                onClick={() => {
                  jump(c.sentence, prefs.mode === "listen");
                  setContents(false);
                }}
              >
                {c.title}
              </button>
            ))}
            <p>
              {doc.sentences.length.toLocaleString()} passages ·{" "}
              {record.progress.bookmarks.length} bookmarks
            </p>
            <form
              className="reading-jump"
              onSubmit={(e) => {
                e.preventDefault();
                const value = Number(
                  new FormData(e.currentTarget).get("passage"),
                );
                if (
                  !Number.isInteger(value) ||
                  value < 1 ||
                  value > doc.sentences.length
                )
                  return;
                jump(value - 1);
                setContents(false);
              }}
            >
              <label>
                Go to passage
                <input
                  name="passage"
                  type="number"
                  required
                  step="1"
                  min="1"
                  max={doc.sentences.length}
                  defaultValue={record.progress.sentence + 1}
                />
              </label>
              <button type="submit">Go</button>
            </form>
            <button
              onClick={() => {
                jump(record.progress.sentence);
                setContents(false);
              }}
            >
              Resume reading
            </button>
            {record.progress.bookmarks
              .slice()
              .sort((a, b) => a - b)
              .map((index) => (
                <button
                  key={index}
                  onClick={() => {
                    jump(index);
                    setContents(false);
                  }}
                >
                  <Icon name="star" /> {index + 1} ·{" "}
                  {doc.sentences[index].text.slice(0, 70)}
                </button>
              ))}
          </div>
        </ReadingDialog>
      )}
    </div>
  );
}
function ReadingDictionary({
  doc,
  selection,
  onSelect,
  tokens,
  bookmarked,
  onBookmark,
  player,
  repository,
  preferences,
  showEnglishSubtitle,
  onPreferences,
  onClose,
  onSaved,
  onMarkedKnown,
}: {
  repository: ReadingRepository;
  preferences: ReadingPreferences;
  showEnglishSubtitle: boolean;
  onPreferences: (patch: Partial<ReadingPreferences>) => void;
  doc: ReadingRecord["document"];
  selection: { index: number; token?: ReadingToken };
  onSelect: (token: ReadingToken) => void;
  tokens: ReadingToken[];
  bookmarked: boolean;
  onBookmark: () => void;
  player: ReadingPlayer | null;
  onClose: () => void;
  onSaved: (message: string) => void;
  onMarkedKnown: (lemma: string) => void;
}) {
  const { index, token } = selection,
    sentence = doc.sentences[index],
    item = useMemo(
      () => readingReviewItem(doc, index, token),
      [doc, index, token],
    );
  const cardAudio = readingCardAudio(sentence, token, preferences.cardType);
  const tokenOffsets = useMemo(() => {
    let offset = 0;
    return tokens.map((word) => {
      const start = offset;
      offset += word.text.length;
      return start;
    });
  }, [tokens]);
  const selectionStart =
    token?.textOffset ?? (token ? sentence.text.indexOf(token.text) : -1);
  const quoteText = (word: ReadingToken, i: number) => {
    if (!token) return word.text;
    const from = Math.max(0, selectionStart - tokenOffsets[i]);
    const to = Math.min(
      word.text.length,
      selectionStart + token.text.length - tokenOffsets[i],
    );
    if (to <= from) return word.text;
    return (
      <>
        {word.text.slice(0, from)}
        <span className="reading-selected-word">
          {word.text.slice(from, to)}
        </span>
        {word.text.slice(to)}
      </>
    );
  };
  const [includeAudio, setIncludeAudio] = useState(!!player && !!cardAudio);
  const studyCache = useMemo(
    () => new ReadingStudyCache(repository),
    [repository],
  );
  const [dictionarySaved, setDictionarySaved] = useState(false);
  const [dictionaryOffline, setDictionaryOffline] = useState(false);
  const [translationSaved, setTranslationSaved] = useState(false);
  const [showTranslation, setShowTranslation] = useState(true);
  const [error, setError] = useState(""),
    [success, setSuccess] = useState(""),
    [dictionaryError, setDictionaryError] = useState(""),
    [lookupRevision, setLookupRevision] = useState(0),
    [busy, setBusy] = useState(false),
    [translation, setTranslation] = useState(""),
    [phraseTranslation, setPhraseTranslation] = useState(""),
    [dictionary, setDictionary] = useState<DictResponse | null>(null);
  useEffect(() => {
    let alive = true;
    setDictionaryError("");
    setDictionary(null);
    setDictionarySaved(false);
    setDictionaryOffline(false);
    if (token) {
      const word = token.lemma ?? token.text;
      void (async () => {
        if (
          doc.lang === "ja" &&
          token.textOffset !== undefined &&
          !token.exactLookup
        ) {
          const match = await offlineReadingDictionary
            .longest(sentence.text.slice(token.textOffset))
            .catch(() => null);
          if (!alive || readingAccountScope() !== repository.scope) return;
          if (
            match &&
            match.term.startsWith(token.text) &&
            match.term.length > token.text.length
          ) {
            onSelect({
              ...readingExpression(match.term, token.textOffset, tokens),
              expressionBase: token,
              reading: match.entries[0]?.readings[0],
            });
            return;
          }
        }
        const cached = await studyCache.dictionary(doc.lang, word);
        if (!alive) return;
        if (cached) {
          setDictionary(cached);
          setDictionarySaved(true);
          if (!lookupRevision) return;
        }
        const offline = await offlineReadingDictionary
          .lookup(doc.lang, word)
          .catch(() => null);
        if (!alive) return;
        if (offline?.entries.length) {
          setDictionary(offline);
          setDictionaryOffline(true);
          if (!lookupRevision) return;
        }
        const result = await readingStudyApi().getDict(doc.lang, word);
        if (!alive || readingAccountScope() !== repository.scope) return;
        const saved = await studyCache.saveDictionary(doc.lang, word, result);
        if (alive) {
          setDictionary(result);
          setDictionarySaved(saved);
          setDictionaryOffline(false);
        }
      })().catch((error) => {
        if (alive)
          setDictionaryError(
            error instanceof Error
              ? error.message
              : "Check your connection and retry.",
          );
      });
    }
    return () => {
      alive = false;
    };
  }, [doc.lang, token, lookupRevision, studyCache]);
  useEffect(() => {
    let alive = true;
    setTranslation("");
    setPhraseTranslation("");
    setTranslationSaved(false);
    setShowTranslation(showEnglishSubtitle);
    void studyCache
      .translation(doc.lang, "en", sentence.text)
      .then(async (saved) => {
        if (alive && saved) {
          setTranslation(saved);
          setTranslationSaved(true);
          return;
        }
        if (!alive || !showEnglishSubtitle) return;
        const result = await api.translate(sentence.text, "en", doc.lang);
        if (!alive || !result.text.trim()) return;
        const persisted = await studyCache.saveTranslation(
          doc.lang,
          "en",
          sentence.text,
          result.text,
        );
        if (alive) {
          setTranslation(result.text);
          setTranslationSaved(persisted);
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [studyCache, doc.lang, sentence.text, showEnglishSubtitle]);
  async function run(task: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <ReadingDialog
      title={token?.text ?? `Passage ${index + 1}`}
      onClose={onClose}
      sheet
      footer={
        token ? (
          <div className="reading-dictionary-actions">
            <button
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await saveReadingTarget(item, false);
                  setSuccess("Saved to your Savi bookmarks.");
                  onSaved("Saved to your Savi bookmarks.");
                })
              }
            >
              Save word
            </button>
            <button
              className="reading-primary"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await saveReadingTarget(item, true);
                  setSuccess("Added to Savi review.");
                  onSaved("Added to Savi review.");
                })
              }
            >
              Learn this word
            </button>
            <button
              aria-label="Already know this word"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  await markReadingKnown(item);
                  onMarkedKnown(token.lemma ?? token.text);
                  onSaved("Marked known in your Savi vocabulary.");
                  onClose();
                })
              }
            >
              Mark known
            </button>
          </div>
        ) : undefined
      }
    >
      <div className="reading-dictionary">
        {success && (
          <p role="status" className="reading-study-success">
            {success}
          </p>
        )}
        <div className="reading-quote-card">
          <p lang={doc.lang} className="reading-quote">
            {tokens.map((word, i) =>
              word.lemma ? (
                <button
                  key={i}
                  className="reading-word"
                  aria-label={`${word.text}${word.reading ? ` (${word.reading})` : ""}: look up`}
                  onClick={() =>
                    onSelect({ ...word, textOffset: tokenOffsets[i] })
                  }
                >
                  {quoteText(word, i)}
                </button>
              ) : (
                <span key={i}>{quoteText(word, i)}</span>
              ),
            )}
          </p>
          {player && sentence.startMs !== undefined && (
            <button
              className="reading-quote-play bg-accent"
              aria-label="Play sentence"
              disabled={busy}
              onClick={() =>
                void run(() => player.clip(sentence.startMs!, sentence.endMs!))
              }
            >
              <Icon name="play" />
            </button>
          )}
        </div>
        {token?.expressionBase && (
          <p className="reading-small">
            Matched a longer expression.{" "}
            <button
              onClick={() =>
                onSelect({ ...token.expressionBase!, exactLookup: true })
              }
            >
              Look up only {token.expressionBase.text}
            </button>
          </p>
        )}
        <ReadingTextSelection
          text={sentence.text}
          lang={doc.lang}
          tokens={tokens}
          token={token}
          onSelect={onSelect}
        />
        {!!item.context?.length && (
          <details className="reading-dialog-bottom">
            <summary>Preceding context</summary>
            {(item.context ?? []).map((s, i) => (
              <p key={i} lang={doc.lang}>
                {s}
              </p>
            ))}
          </details>
        )}
        {translation && showTranslation && (
          <section
            className="reading-translation"
            aria-label="Sentence translation"
          >
            <p lang="en">{translation}</p>
            <p className="reading-small">
              {translationSaved
                ? "Translation saved on this device"
                : "Translation available for this session"}
            </p>
          </section>
        )}
        {phraseTranslation && (
          <section className="reading-translation" aria-label="Selected text translation">
            <p lang="en">{phraseTranslation}</p>
          </section>
        )}
        {dictionaryError && (
          <p role="alert" className="reading-error">
            {dictionarySaved || dictionaryOffline
              ? "Could not refresh. Your saved definition is still available."
              : "Dictionary unavailable."}{" "}
            {dictionaryError}{" "}
            <button onClick={() => setLookupRevision((n) => n + 1)}>
              Retry dictionary
            </button>
          </p>
        )}
        {token && !dictionary && !dictionaryError && (
          <p role="status">Looking up word…</p>
        )}
        {dictionary?.entries.length === 0 && (
          <p className="reading-small">
            No dictionary entry found for this word.
          </p>
        )}
        {dictionary?.entries.map((entry, i) => (
          <section key={i}>
            <p className="reading-dict-reading">{entry.readings.join(" · ")}</p>
            {entry.senses.slice(0, 10).map((sense, j) => (
              <p key={j}>
                <small className="reading-dict-pos">
                  {sense.pos
                    .map((pos) =>
                      pos === "CommonNoun"
                        ? "noun"
                        : pos === "SuruVerb"
                          ? "する verb"
                          : pos
                              .replace(/([a-z])([A-Z])/g, "$1 $2")
                              .toLowerCase(),
                    )
                    .join(" · ")}{" "}
                </small>
                {sense.glosses.join("; ")}
              </p>
            ))}
          </section>
        ))}
        {dictionarySaved && (
          <div className="reading-cache-status reading-small">
            <span>Definition saved for offline use</span>
            <button
              disabled={busy}
              onClick={() => setLookupRevision((n) => n + 1)}
            >
              Refresh definition
            </button>
          </div>
        )}
        {dictionaryOffline && (
          <p className="reading-small" role="status">
            From your offline Japanese dictionary · JMdict / EDRDG
          </p>
        )}
        {dictionary?.metadata && (
          <div className="reading-dictionary-metadata reading-small">
            {dictionary.metadata.common && <p>Common word · JMdict</p>}
            {dictionary.metadata.frequencyBand && (
              <p>
                Newspaper frequency band:{" "}
                {dictionary.metadata.frequencyBand.min.toLocaleString()}–
                {dictionary.metadata.frequencyBand.max.toLocaleString()} ·
                JMdict
              </p>
            )}
            {dictionary.metadata.kanjiLevels.length > 0 && (
              <p>
                Unofficial kanji JLPT:{" "}
                {dictionary.metadata.kanjiLevels
                  .map((k) => `${k.kanji} N${k.level}`)
                  .join(" · ")}
              </p>
            )}
          </div>
        )}
        <div className="reading-dictionary-actions">
          {!token && (
            <button
              aria-label={`${bookmarked ? "Remove" : "Add"} bookmark for passage ${index + 1}`}
              aria-pressed={bookmarked}
              onClick={onBookmark}
            >
              <Icon name="star" /> {bookmarked ? "Bookmarked" : "Bookmark"}
            </button>
          )}
          {player && token?.startMs !== undefined && (
            <button
              onClick={() =>
                void run(() => player.clip(token.startMs!, token.endMs!))
              }
            >
              Play word
            </button>
          )}
          <button
            disabled={busy}
            onClick={() =>
              void run(async () => {
                const result = await api.translate(
                  token?.text ?? sentence.text,
                  "en",
                  doc.lang,
                  sentence.text,
                );
                if (!result.text.trim())
                  throw Error("No translation returned. Try again.");
                if (token) setPhraseTranslation(result.text);
                else {
                  const saved = await studyCache.saveTranslation(
                    doc.lang,
                    "en",
                    sentence.text,
                    result.text,
                  );
                  setTranslation(result.text);
                  setTranslationSaved(saved);
                  setShowTranslation(true);
                }
              })
            }
          >
            {translation || phraseTranslation
              ? "Update translation"
              : token
                ? "Translate selected word or phrase"
                : "Translate sentence"}
          </button>
          {translation && (
            <button onClick={() => setShowTranslation((show) => !show)}>
              {showTranslation ? "Hide translation" : "Show translation"}
            </button>
          )}
        </div>
        {token && (
          <>
            <details className="reading-study-disclosure reading-dialog-bottom reading-export-bottom">
              <summary>Export to Anki</summary>
              <div className="reading-anki-fields">
                <label>
                  Card front
                  <select
                    aria-label="Card front"
                    value={preferences.cardType}
                    onChange={(e) =>
                      onPreferences({
                        cardType: e.target.value as "word" | "sentence",
                      })
                    }
                  >
                    <option value="sentence">Sentence</option>
                    <option value="word">Word</option>
                  </select>
                </label>
                <label>
                  Anki deck
                  <input
                    value={preferences.ankiDeck}
                    onChange={(e) =>
                      onPreferences({ ankiDeck: e.target.value })
                    }
                    maxLength={200}
                  />
                </label>
              </div>
              <label className="reading-inline-label">
                <input
                  type="checkbox"
                  checked={includeAudio && !!cardAudio}
                  disabled={!player || !cardAudio}
                  onChange={(e) => setIncludeAudio(e.target.checked)}
                />
                <span>
                  Original {cardAudio?.kind ?? "sentence"} audio on the back
                </span>
              </label>
              {preferences.cardType === "word" &&
                cardAudio?.kind === "sentence" && (
                  <p className="reading-small">
                    Word timing is unavailable. The audio option uses the
                    original sentence.
                  </p>
                )}
              <button
                disabled={
                  busy || (!daemonApi.hasBaseUrl && !hasAnkiFileExport())
                }
                onClick={() =>
                  void run(async () => {
                    let clip: string | undefined;
                    if (includeAudio && cardAudio) {
                      const blob = await loadReadingAudio(
                        repository,
                        (await repository.open(doc.id)).record,
                      );
                      if (!blob)
                        throw Error(
                          "Choose this audiobook on the current device first.",
                        );
                      clip = await readingClip(
                        blob,
                        cardAudio.startMs,
                        cardAudio.endMs,
                      );
                    }
                    const message = await exportReadingAnki({
                      repository,
                      item,
                      deck: preferences.ankiDeck,
                      cardType: preferences.cardType,
                      audioBase64: clip,
                      reading: token.reading,
                      dictionary,
                      sourceTitle: doc.title,
                    });
                    setSuccess(message);
                    onSaved(message);
                  })
                }
              >
                {hasAnkiFileExport()
                  ? "Create Anki deck file"
                  : "Export card to Anki"}
              </button>
              {hasAnkiFileExport() && (
                <p>
                  Save or open the deck file in Anki. Importing it adds a new
                  card without a review history.
                </p>
              )}
              {!daemonApi.hasBaseUrl && !hasAnkiFileExport() && (
                <p>Open Savi on your computer to export to AnkiConnect.</p>
              )}
            </details>
            <ReviewCardDetails
              item={item}
              kanjiFirst
              display={{
                ...readCardDisplay(),
                screenshot: false,
                audio: false,
                meaning: true,
                kanji: true,
                examples: true,
              }}
            />
          </>
        )}
        {!token && (
          <button
            disabled={busy}
            onClick={() =>
              void run(async () => {
                await saveReadingTarget(item, false);
                onSaved("Passage saved to your Savi bookmarks.");
              })
            }
          >
            Save passage
          </button>
        )}
        {busy && <p role="status">Working…</p>}
        {error && (
          <p role="alert" className="reading-error">
            {error}
          </p>
        )}
      </div>
    </ReadingDialog>
  );
}

// Only the active passage receives clock updates; a long book must not rebuild
// thousands of word buttons on every audio tick.
const ReadingPassage = memo(function ReadingPassage({
  index,
  sentence,
  lang,
  chapter,
  evidence,
  active,
  timeMs,
  furigana,
  wordColor,
  showTranslation,
  translationLoader,
  onOpen,
  onPlay,
  onSeek,
}: {
  index: number;
  sentence: ReadingSentence;
  lang: string;
  chapter?: string;
  evidence?: ReadingToken[];
  active: boolean;
  timeMs: number;
  furigana: boolean;
  wordColor: boolean;
  showTranslation: boolean;
  translationLoader: SubtitleTranslationLoader;
  onOpen: (index: number, token?: ReadingToken) => void;
  onPlay?: (index: number) => void;
  onSeek?: (timeMs: number) => void;
}) {
  const tokens = useMemo(
    () => readingTokens(sentence.text, sentence.words, evidence),
    [sentence, evidence],
  );
  const wordIndex = timeMs >= 0 ? activeReadingIndex(tokens, timeMs) : -1;
  return (
    <Fragment>
      {chapter && <h2 className="reading-chapter">{chapter}</h2>}
      <section
        data-sentence={index}
        className={`reading-passage ${active ? "is-active" : ""}`}
        aria-current={active ? "true" : undefined}
      >
        <div className="reading-line-tools">
          <button
            className="reading-passage-action"
            aria-label={onPlay ? `Play passage ${index + 1}` : `Study passage ${index + 1}`}
            title={onPlay ? `Play passage ${index + 1}` : `Study passage ${index + 1}`}
            onClick={() => (onPlay ? onPlay(index) : onOpen(index))}
          >
            <Icon name={onPlay ? (active ? "waveform" : "play") : "book"} size={18} />
          </button>
        </div>
        <p lang={lang}>
          {tokens.map((token, i) => {
            const rawReading =
              token.reading ??
              sentence.furigana?.find((r) => r.word === token.text)?.reading;
            const reading =
              rawReading && lang === "ja"
                ? hiraganaReading(rawReading)
                : rawReading;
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
                onHold={
                  onSeek && (token.startMs ?? sentence.startMs) !== undefined
                    ? () => onSeek(token.startMs ?? sentence.startMs!)
                    : undefined
                }
                className={`reading-word ${wordColor && token.status ? `word-${token.status}` : ""} ${wordIndex === i ? "word-speaking" : ""}`}
                onClick={() =>
                  onOpen(index, {
                    ...token,
                    textOffset: tokens
                      .slice(0, i)
                      .reduce((n, t) => n + t.text.length, 0),
                  })
                }
                aria-label={`${token.text}${reading ? ` (${reading})` : ""}${wordColor && token.status ? `, ${readingStatusLabel[token.status]}` : ""}: look up`}
              >
                {text}
              </ReadingWordButton>
            ) : (
              <span key={i}>{text}</span>
            );
          })}
        </p>
        {showTranslation && lang.toLowerCase() !== "en" && (
          <ReadingPassageTranslation
            loader={translationLoader}
            source={lang}
            text={sentence.text}
          />
        )}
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
      {(state.status === "idle" || state.status === "loading") && "Translating…"}
      {state.status === "error" && (
        <button type="button" onClick={load}>
          Translation unavailable · Retry
        </button>
      )}
    </span>
  );
}

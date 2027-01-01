import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { samePassageTiming, type ReadingRecord } from "../../lib/reading";
import type { ReadingEncounter } from "../../lib/navigation";
import { useSearchReturn } from "../../lib/useSearchReturn";
import type { ReadingPlayer } from "../../lib/readingPlayer";
import { matchesLanguage } from "../../lib/languageTag";
import { useReadingPreferences } from "../../lib/readingPreferences";
import type { ReadingRepository } from "../../lib/readingRepository";
import type { ReadingToken } from "../../lib/readingStudy";
import { useWarmStudyProgress } from "../../lib/studyProgress";
import { usePassageContact } from "../../lib/vocabularyEvidence";
import FindBook from "../FindBook";
import { MiniPlayer, useDock } from "../MiniPlayer";
import { ReadListenPage } from "../ReadListenPage";
import ReadingConflict from "../ReadingConflict";
import { BookWordStudy, type BookWordSelection } from "./BookWordStudy";
import { ReaderBookTools } from "./ReaderBookTools";
import { ReaderContent } from "./ReaderContent";
import { ReaderSettingsDialog } from "./ReaderSettingsDialog";
import {
  ReaderTransportBar,
  type ReaderPlaybackPanel,
} from "./ReaderTransportBar";
import { RetryWordDetails } from "./RetryWordDetails";
import { formatReaderTime as time, linkedPassage } from "./readerActions";
import { useReaderAudio } from "./useReaderAudio";
import { useLocalVideo } from "./useLocalVideo";
import { YouTubePreview } from "./YouTubePreview";
import { youTubePreviewEnabled } from "../../lib/youTubePreview";
import { useReaderEvidence } from "./useReaderEvidence";
import { useReaderExports } from "./useReaderExports";
import { useReaderPlayback } from "./useReaderPlayback";
import { useReaderProgress } from "./useReaderProgress";
import { useReaderTranslation } from "./useReaderTranslation";
import { READER_PAGE_SIZE, useReaderViewport } from "./useReaderViewport";

export function ReaderSession({
  encounter,
  initial,
  pending = false,
  repository,
  onBack,
  showOptions = false,
  showBookmarks = false,
  backLabel = "Back to reading library",
}: {
  initial: ReadingRecord;
  pending?: boolean;
  repository: ReadingRepository;
  onBack: () => void;
  showOptions?: boolean;
  showBookmarks?: boolean;
  encounter?: ReadingEncounter;
  backLabel?: string;
}) {
  const dock = useDock();
  const { document: doc } = initial;
  useWarmStudyProgress();
  const isJapanese = matchesLanguage(doc.lang, "ja");
  const [listen, setListen] = useState(false);
  const [selection, setSelection] = useState<BookWordSelection | null>(null);
  const [settings, setSettings] = useState(false);
  const [options, setOptions] = useState(showOptions);
  const [contents, setContents] = useState(showBookmarks);
  const findScope = JSON.stringify([
    "book",
    repository.scope,
    doc.lang,
    doc.id,
  ]);
  const dismissFind = useSearchReturn(findScope, setContents);
  const [notice, setNotice] = useState("");
  const [settingsError, setSettingsError] = useState("");
  const [tool, setTool] = useState<string | null>(null);
  const [panel, setPanel] = useState<ReaderPlaybackPanel>(null);
  const audio = useRef<HTMLAudioElement>(null);
  const controller = useRef<ReadingPlayer | null>(null);
  const lastAudioSave = useRef(initial.progress.audioMs);
  const scrollCheckpoint = useRef<(() => void) | null>(null);
  const studyOpen = useRef(false);

  const {
    preferences: prefs,
    update: preferences,
    status: preferenceStatus,
  } = useReadingPreferences(repository.scope);
  const { showEnglish, setShowEnglish, translationLoader } =
    useReaderTranslation(repository, doc.id);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 5000);
    return () => clearTimeout(timer);
  }, [notice]);
  const {
    record,
    hasCloudCopy,
    error,
    setError,
    progress,
    flush,
    changeProgress,
    restoreProgress,
    run,
  } = useReaderProgress({
    initial,
    pending,
    repository,
    controller,
    scrollCheckpoint,
    lastAudioSave,
    onCloudPosition(index) {
      jump(index, false, false);
    },
  });
  const audioSource = useReaderAudio({
    encounter,
    doc,
    record,
    repository,
    controller,
    progress,
    changeProgress,
    flush,
    run,
    setError,
    setNotice,
  });
  const { status: audioStatus } = audioSource;
  const video = useLocalVideo(
    doc,
    repository.scope,
    !dock?.hidden &&
      !audioSource.url &&
      !audioSource.downloaded &&
      !record.progress.audioFileId &&
      audioStatus !== null,
    setNotice,
  );
  const audioUrl = video.clip?.url ?? audioSource.url;
  const {
    playback,
    playAction,
    playNext,
    setPlayNext,
    episodeEnded,
    currentPassage,
    speaking,
    resumeRendering,
  } = useReaderPlayback({
    doc,
    audioUrl,
    videoStartMs: video.clip?.startMs,
    prefs,
    audio: video.clip ? video.element : audio,
    controller,
    progress,
    lastAudioSave,
    studyOpen,
    changeProgress,
    run,
  });
  const viewport = useReaderViewport({
    doc,
    initialLocation: initial.progress.sentence,
    fontSize: listen ? prefs.listenSize : prefs.readSize,
    hidden: dock?.hidden,
    currentPassage,
    playback,
    controller,
    progress,
    scrollCheckpoint,
    changeProgress,
    run,
  });
  const { location, setLocation, jump, scroll, followingAudio } = viewport;
  const [preview, setPreview] = useState<{
    index: number;
    book: typeof doc;
    scope: string;
  }>();
  const canPreview =
    youTubePreviewEnabled() && !!video.choose && !video.clip && !selection;
  const cue =
    canPreview && preview?.book === doc && preview.scope === repository.scope
      ? preview.index
      : undefined;
  useEffect(() => {
    if (preview && cue === undefined) setPreview(undefined);
  }, [preview, cue]);
  const dismissPreview = useCallback(() => setPreview(undefined), []);
  const {
    evidence,
    evidenceByIndex,
    evidenceError,
    knownPercent,
    markKnown,
    retry,
  } = useReaderEvidence(
    doc,
    Math.floor(location / READER_PAGE_SIZE),
    hasCloudCopy,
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
  const exportControls = useReaderExports({
    record,
    bookTitle: doc.title,
    repository,
    tool,
    run,
    setNotice,
    setSettingsError,
  });
  const openDictionary = useCallback((index: number, token?: ReadingToken) => {
    controller.current?.pause();
    studyOpen.current = true;
    setSelection({ index, token });
    setLocation(index);
    changeProgress({ sentence: index });
  }, []);
  const studyIndex = playback.playing ? playback.active : location;
  const [later, defer] = useState(false);
  const conflict =
    error.includes("another device") || error.includes("another tab");
  useEffect(() => {
    if (!conflict) defer(false);
    else controller.current?.pause();
  }, [conflict]);
  usePassageContact(
    scroll,
    doc,
    studyIndex,
    evidenceByIndex.get(studyIndex),
    playback.playing,
    dock?.hidden ||
      cue !== undefined ||
      !!selection ||
      settings ||
      contents ||
      options ||
      !!panel ||
      !!tool ||
      playback.waiting,
  );
  const openedEncounter = useRef<typeof encounter>(undefined);
  const [linked, showLink] = useState<ReadingEncounter>();
  // Only the reading highlight changes. Leave progress and audio alone.
  const highlight = linkedPassage(
    linked === encounter ? linked : undefined,
    doc.sentences[location],
    { location, listen, playing: playback.playing, waiting: playback.waiting },
  );
  useEffect(() => {
    if (linked && highlight === undefined) showLink(undefined);
  }, [linked, highlight]);
  useEffect(() => {
    if (!encounter || openedEncounter.current === encounter) return;
    const { index, text, listen: requested } = encounter;
    const sentence = doc.sentences[index];
    if (
      !sentence ||
      sentence.text !== text ||
      (encounter.timing && !samePassageTiming(encounter.timing, sentence))
    ) {
      openedEncounter.current = encounter;
      setNotice("The saved line has changed. Showing your last position.");
      return;
    }
    if (requested && !audioUrl && !audioStatus) return;
    openedEncounter.current = encounter;
    const timed = requested && !!audioUrl && sentence.startMs !== undefined;
    jump(index, timed, false);
    showLink(timed ? undefined : encounter);
    setListen(timed);
    if (requested && !timed)
      setNotice("Audio unavailable. Showing the saved line.");
  }, [encounter, doc, audioUrl, audioStatus]);
  function archiveBook() {
    void run(async () => {
      changeProgress({ archived: true });
      await flush();
      onBack();
    });
  }

  return (
    <ReadListenPage
      listen={listen}
      setListen={setListen}
      data-coast={prefs.night ? "dark" : undefined}
      data-face={prefs.typeface}
      data-spacing={prefs.spacing}
      data-listening-focus={followingAudio || undefined}
      className={prefs.night ? "reading-night" : undefined}
      backLabel={backLabel}
      onBack={() =>
        void run(async () => {
          if (video.clip) controller.current?.pause();
          await flush();
          if (
            audioSource.url &&
            dock &&
            (playback.playing || listen || playback.timeMs > 0)
          )
            dock.minimize();
          else {
            if (video.clip) video.close();
            onBack();
          }
        })
      }
      settingsLabel="Book options"
      onSettings={() => setOptions(true)}
    >
      <MiniPlayer
        title={doc.title}
        playing={playback.playing}
        error={playback.error}
        toggle={playAction.onToggle}
      />

      <ReaderBookTools
        doc={doc}
        record={record}
        repository={repository}
        options={options}
        closeOptions={() => setOptions(false)}
        openSettings={() => {
          setOptions(false);
          setSettings(true);
        }}
        openContents={() => {
          setOptions(false);
          setContents(true);
        }}
        studySentence={() => {
          setOptions(false);
          openDictionary(
            listen && currentPassage >= 0 ? currentPassage : location,
          );
        }}
        openPlaybackTools={() => {
          setOptions(false);
          setPanel("replay");
        }}
        tool={tool}
        setTool={setTool}
        audioSource={audioSource}
        exportControls={exportControls}
        location={location}
        knownPercent={knownPercent}
        duration={playback.durationMs}
        notice={notice}
        error={error}
        prefs={prefs}
        preferences={preferences}
        evidenceError={evidenceError}
        retryEvidence={retry}
        changeProgress={changeProgress}
        listenToBook={() => setListen(true)}
        archiveBook={archiveBook}
        flush={flush}
      />
      {conflict && !later && (
        <ReadingConflict
          local={record}
          repository={repository}
          close={() => defer(true)}
          restore={restoreProgress}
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
          <RetryWordDetails retry={retry} />
        </div>
      )}
      {video.view}
      <ReaderContent
        doc={doc}
        record={record}
        repository={repository}
        listen={listen}
        hasAudio={!!audioUrl}
        resolvingAudio={audioStatus === null}
        playAction={playAction}
        currentPassage={highlight ?? currentPassage}
        playing={playback.playing}
        speaking={speaking}
        waiting={playback.waiting}
        timeMs={playback.timeMs}
        viewport={viewport}
        evidenceByIndex={evidenceByIndex}
        prefs={prefs}
        translationLoader={showEnglish ? translationLoader : undefined}
        openDictionary={openDictionary}
        changeProgress={changeProgress}
        flush={flush}
        episodeEnded={episodeEnded}
        playNext={playNext}
      />
      <ReaderTransportBar
        doc={doc}
        record={record}
        audio={audio}
        video={!!video.clip}
        chooseVideo={
          video.choose ? (file) => video.choose?.(file, location) : undefined
        }
        previewYouTube={
          canPreview
            ? () => {
                const index =
                  listen && currentPassage >= 0 ? currentPassage : location;
                if (doc.sentences[index]?.startMs === undefined) return;
                // Cancel any pending file read before switching sources.
                video.close();
                setPreview({ index, book: doc, scope: repository.scope });
              }
            : undefined
        }
        controller={controller}
        audioSource={audioSource}
        listen={listen}
        currentPassage={currentPassage}
        viewport={viewport}
        playback={playback}
        playAction={playAction}
        panel={panel}
        setPanel={setPanel}
        prefs={prefs}
        preferences={preferences}
        playNext={playNext}
        setPlayNext={setPlayNext}
        openDictionary={openDictionary}
        run={run}
      />
      {notice && (
        <div role="status" className="reading-notice">
          {notice}
          <button aria-label="Dismiss message" onClick={() => setNotice("")}>
            ×
          </button>
        </div>
      )}
      {cue !== undefined && doc.sentences[cue]?.startMs !== undefined && (
        <YouTubePreview
          text={doc.sentences[cue].text}
          startMs={doc.sentences[cue].startMs}
          onClose={dismissPreview}
          onStudy={() => {
            dismissPreview();
            openDictionary(cue);
          }}
        />
      )}
      {selection && (
        <BookWordStudy
          key={selection.index}
          document={doc}
          record={record}
          selection={selection}
          evidence={evidenceByIndex.get(selection.index)}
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
          preferences={prefs}
          onPreferences={preferences}
          onMarkedKnown={markKnown}
          onClose={() => {
            resumeRendering();
            setSelection(null);
            retry();
          }}
          onSaved={setNotice}
        />
      )}
      {settings && (
        <ReaderSettingsDialog
          doc={doc}
          record={record}
          repository={repository}
          audioSource={audioSource}
          exportControls={exportControls}
          close={() => setSettings(false)}
          prefs={prefs}
          preferences={preferences}
          isJapanese={isJapanese}
          hasReadings={!!hasReadings}
          currentPassage={currentPassage}
          showEnglish={showEnglish}
          setShowEnglish={setShowEnglish}
          error={settingsError || error}
          notice={notice}
          evidenceError={evidenceError}
          retryEvidence={retry}
          sleepUntil={playback.sleepUntil}
          setSleep={(minutes) => controller.current?.setSleep(minutes)}
          archiveBook={archiveBook}
        />
      )}
      {contents && (
        <FindBook
          key={findScope}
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
            if (video.clip && !resume) {
              // A previous save message can cover the chosen line in landscape.
              setNotice("");
              controller.current?.pause();
              viewport.setFollow(true);
              jump(index, timed);
            } else jump(index, !resume && (listen || followingAudio) && timed);
            setContents(false);
          }}
        />
      )}
    </ReadListenPage>
  );
}

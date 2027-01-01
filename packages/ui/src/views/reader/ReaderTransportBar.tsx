import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import type { ReadingDocument, ReadingRecord } from "../../lib/reading";
import type { ReadingPlayback, ReadingPlayer } from "../../lib/readingPlayer";
import { PlaybackElement } from "../../lib/playbackElement";
import type { ReadingPreferences } from "../../lib/readingPreferences";
import { Glyph } from "../../coast/studio/Glyph";
import LoadingLabel from "../LoadingLabel";
import Icon from "../Icon";
import {
  PassageSteps,
  ReaderTransport,
  type PlaybackAction,
} from "../ReadListenPage";
import ReadingPlaybackTools from "../ReadingPlaybackTools";
import { formatReaderTime as time, type ReaderRun } from "./readerActions";
import { ReaderAudioFilePicker } from "./ReaderAudioFilePicker";
import type { ReaderViewport } from "./useReaderViewport";
import type { ReaderAudio } from "./useReaderAudio";

export type ReaderPlaybackPanel = "sleep" | "replay" | null;

export function ReaderTransportBar({
  doc,
  record,
  audio,
  video,
  chooseVideo,
  previewYouTube,
  controller,
  audioSource,
  listen,
  currentPassage,
  viewport: { follow, setFollow, jump, scroll },
  playback,
  playAction,
  panel,
  setPanel,
  prefs,
  preferences,
  playNext,
  setPlayNext,
  openDictionary,
  run,
}: {
  doc: ReadingDocument;
  record: ReadingRecord;
  audio: RefObject<HTMLAudioElement | null>;
  video: boolean;
  chooseVideo?: (file: File | undefined) => void;
  previewYouTube?: () => void;
  controller: RefObject<ReadingPlayer | null>;
  audioSource: ReaderAudio;
  listen: boolean;
  currentPassage: number;
  viewport: Pick<ReaderViewport, "follow" | "setFollow" | "jump" | "scroll">;
  playback: ReadingPlayback;
  playAction: PlaybackAction;
  panel: ReaderPlaybackPanel;
  setPanel: (panel: ReaderPlaybackPanel) => void;
  prefs: ReadingPreferences;
  preferences: (patch: Partial<ReadingPreferences>) => void;
  playNext: boolean;
  setPlayNext: (next: boolean) => void;
  openDictionary: (index: number) => void;
  run: ReaderRun;
}) {
  const {
    status: audioStatus,
    replace,
    syncEnabled,
    restoreAudio,
  } = audioSource;
  const hasMedia = video || !!audioSource.url;
  const [scrubMs, setScrubMs] = useState<number | null>(null);
  const scrub = useRef<{ pointerId: number; ms?: number } | null>(null);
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
  return (
    <footer
      className="reading-audio-bar"
      data-waiting={playback.waiting || undefined}
    >
      {!follow && currentPassage >= 0 && hasMedia && (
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
      {hasMedia && playback.waiting && (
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
      {!video && (
        <PlaybackElement
          ref={audio}
          src={audioSource.url || undefined}
          preload="metadata"
        />
      )}
      {!hasMedia ? (
        <div className="reading-audio-missing">
          <span role="status">
            <span>
              {audioStatus ?? <LoadingLabel>Loading audio…</LoadingLabel>}
            </span>
            {chooseVideo && " Video stays on this device for this session."}
          </span>
          {!doc.source && audioStatus !== null && (
            <ReaderAudioFilePicker label="Choose audio" replace={replace} />
          )}
          {chooseVideo && (
            <label className="reading-file-button reading-video-picker">
              Choose video
              <input
                type="file"
                accept="video/mp4,video/webm,.mp4,.webm"
                aria-description="Only for this session. The video stays local."
                onChange={(event) => {
                  chooseVideo(event.currentTarget.files?.[0]);
                  event.currentTarget.value = "";
                }}
              />
            </label>
          )}
          {previewYouTube && (
            <button className="reading-file-button" onClick={previewYouTube}>
              YouTube preview
            </button>
          )}
          {!doc.source &&
            record.progress.audioFileId &&
            syncEnabled &&
            audioStatus !== null && (
              <button onClick={restoreAudio}>Download from Drive</button>
            )}
          {doc.source && audioStatus !== null && (
            <button onClick={restoreAudio}>Retry original audio</button>
          )}
        </div>
      ) : (
        <>
          <ReaderTransport
            action={listen ? undefined : playAction}
            position={scrubMs ?? playback.timeMs}
            duration={playback.durationMs}
            currentLabel={time(
              scrubMs ??
                (playback.durationMs > 0 || playback.playing
                  ? playback.timeMs
                  : record.progress.audioMs),
            )}
            durationLabel={
              playback.durationMs > 0 ? (
                time(playback.durationMs)
              ) : playback.error || playback.playing ? (
                "–:––"
              ) : (
                <LoadingLabel>Loading audio…</LoadingLabel>
              )
            }
            range={{
              "aria-label": video ? "Video position" : "Audio position",
              "aria-valuetext":
                playback.durationMs > 0
                  ? time(scrubMs ?? playback.timeMs)
                  : "Waiting for audio duration",
              step: 100,
              disabled: playback.durationMs <= 0,
              onPointerDown(e) {
                if (!e.isPrimary || e.button !== 0) return;
                scrub.current = { pointerId: e.pointerId };
              },
              onChange(e) {
                const ms = Number(e.target.value);
                if (scrub.current) {
                  scrub.current.ms = ms;
                  setScrubMs(ms);
                } else seekTimeline(ms);
              },
            }}
          >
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
                <PassageSteps
                  unit="passage"
                  previous={
                    currentPassage > 0
                      ? () => jump(currentPassage - 1, true)
                      : undefined
                  }
                  next={
                    doc.sentences[currentPassage + 1]?.startMs !== undefined
                      ? () => jump(currentPassage + 1, true)
                      : undefined
                  }
                />
                <button
                  aria-label="Replay passage"
                  onClick={() => void run(() => controller.current!.replay())}
                >
                  <Glyph name="ReplayOne" />
                </button>
              </>
            )}
          </ReaderTransport>
          {playback.error && (
            <p role="alert" className="reading-error">
              {playback.error}
            </p>
          )}
        </>
      )}
    </footer>
  );
}

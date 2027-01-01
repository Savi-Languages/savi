import { useEffect, useMemo, useState, type RefObject } from "react";
import { captionDialoguePositions } from "../../lib/captionDialogue";
import {
  mostRecentReadingIndex,
  type ReadingDocument,
  type ReadingProgress,
} from "../../lib/reading";
import { ReadingPlayer, type ReadingPlayback } from "../../lib/readingPlayer";
import { setPlaybackMediaInfo } from "../../lib/playbackElement";
import { holdSelfAudio } from "../../lib/selfAudio";
import type { ReadingPreferences } from "../../lib/readingPreferences";
import type { ChangeProgress, ReaderRun } from "./readerActions";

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

export function useReaderPlayback({
  doc,
  audioUrl,
  videoStartMs,
  prefs,
  audio,
  controller,
  progress,
  lastAudioSave,
  studyOpen,
  changeProgress,
  run,
}: {
  doc: ReadingDocument;
  audioUrl: string;
  videoStartMs?: number;
  prefs: Pick<ReadingPreferences, "rate" | "intensive">;
  audio: RefObject<HTMLAudioElement | null>;
  controller: RefObject<ReadingPlayer | null>;
  progress: RefObject<ReadingProgress>;
  lastAudioSave: RefObject<number>;
  studyOpen: RefObject<boolean>;
  changeProgress: ChangeProgress;
  run: ReaderRun;
}) {
  const dialogue = useMemo(
    () => doc.source && captionDialoguePositions(doc.sentences, doc.lang),
    [doc],
  );
  const [playback, setPlayback] = useState(blankPlayback);
  const [playNext, setPlayNext] = useState(true);
  const [episodeEnded, setEpisodeEnded] = useState(false);
  useEffect(() => {
    const element = audio.current;
    if (!element || !audioUrl) {
      setPlayback(blankPlayback);
      return;
    }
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
      videoStartMs !== undefined,
    );
    controller.current = player;
    player.setRate(prefs.rate);
    player.setIntensive(prefs.intensive);
    player.resumeAt(videoStartMs ?? progress.current.audioMs, () => {});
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
        !player.sessionOnly &&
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
        } catch {
          // Browsers can support only a subset of these media actions.
        }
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
        if (player.sessionOnly) {
          try {
            navigator.mediaSession.setPositionState();
          } catch {
            // Not every WebView implements the position API.
          }
        }
        for (const action of [
          "play",
          "pause",
          "seekbackward",
          "seekforward",
          "seekto",
        ] as MediaSessionAction[]) {
          try {
            navigator.mediaSession.setActionHandler(action, null);
          } catch {
            // Continue clearing the supported actions on this device.
          }
        }
      }
    };
  }, [audioUrl, doc, dialogue, videoStartMs]);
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
      } catch {
        // The next playback update can retry once metadata settles.
      }
    }
  }, [
    Math.floor(playback.timeMs / 1000),
    playback.playing,
    playback.rate,
    playback.durationMs,
  ]);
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
  const playAction = {
    playing: playback.playing,
    label: playback.waiting ? continueLabel : undefined,
    onToggle: () =>
      playback.playing
        ? controller.current?.pause()
        : void run(() => controller.current!.play()),
  };

  function resumeRendering() {
    studyOpen.current = false;
    if (controller.current) setPlayback(controller.current.snapshot());
  }
  return {
    playback,
    playAction,
    playNext,
    setPlayNext,
    episodeEnded,
    currentPassage,
    speaking,
    resumeRendering,
  };
}

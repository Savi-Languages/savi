import type {
  usePlayerElement,
  usePlaybackSession,
  usePlaybackIntent,
} from "./playerElementState";
import type { usePlayerTimeState } from "./playerPosition";
import type { usePlayerSeeking } from "./playerSeeking";
import type {
  usePlayerTranscript,
  useEpisodeArtwork,
} from "./playerTranscript";
import type { usePlayerTransport } from "./playerTransport";
import type { usePlayerControls } from "./playerViewState";
import type { PlayerViewProps } from "./playerViewTypes";
import { useNativeQueue } from "./useNativeQueue";
import { usePlayerShortcuts } from "./usePlayerShortcuts";
import { useCallback, useEffect } from "react";

interface PlayerQueueOptions {
  minimized: boolean;
  covered: boolean;
  preview: boolean;
  queueLoading: boolean;
  repeatOnEnded: boolean;
  seeking: Pick<ReturnType<typeof usePlayerSeeking>, "goPrev" | "goNext">;
  transport: Pick<
    ReturnType<typeof usePlayerTransport>,
    "togglePlay" | "reportPlayFailure"
  >;
  element: Pick<
    ReturnType<typeof usePlayerElement>,
    "audioRef" | "appLang" | "sourceLang" | "competing" | "audioBlocked"
  >;
  session: Pick<ReturnType<typeof usePlaybackSession>, "audioSrc">;
  episode: PlayerViewProps["episode"];
  nextEpisode: PlayerViewProps["nextEpisode"];
  onEnded: PlayerViewProps["onEnded"];
  transcript: Pick<
    ReturnType<typeof usePlayerTranscript>,
    "sidecar" | "transportLines" | "spokenLines"
  >;
  artwork: Pick<ReturnType<typeof useEpisodeArtwork>, "artworkUrl">;
  time: Pick<ReturnType<typeof usePlayerTimeState>, "knownDurationMs">;
  viewState: Pick<ReturnType<typeof usePlayerControls>, "setError">;
  intent: Pick<
    ReturnType<typeof usePlaybackIntent>,
    "waitingForQueue" | "expireSleepTimer"
  >;
}

export function usePlayerQueue({
  minimized,
  covered,
  preview,
  queueLoading,
  repeatOnEnded,
  seeking,
  transport,
  element,
  session,
  episode,
  nextEpisode,
  onEnded,
  transcript,
  artwork,
  time,
  viewState,
  intent,
}: PlayerQueueOptions) {
  const { goPrev, goNext } = seeking;
  const { togglePlay, reportPlayFailure } = transport;
  const { audioRef, appLang, sourceLang, competing, audioBlocked } = element;
  const { audioSrc } = session;
  const { sidecar, transportLines, spokenLines } = transcript;
  const { artworkUrl } = artwork;
  const { knownDurationMs } = time;
  const { setError } = viewState;
  const { waitingForQueue, expireSleepTimer } = intent;

  usePlayerShortcuts({ minimized, covered, goPrev, goNext, togglePlay });

  useNativeQueue({
    audioRef,
    preview,
    audioSrc,
    episode,
    nextEpisode,
    sidecar,
    artworkUrl,
    queueLoading,
    knownDurationMs,
    transportLines,
    spokenLines,
    appLang,
    sourceLang,
    setError,
  });

  // An episode opened by notification may finish before the library resolves.
  // Carry only that completion across the load, never a seek or a takeover.
  const continueQueue = useCallback(
    (audio: HTMLAudioElement | null) => {
      waitingForQueue.current = false;
      if (repeatOnEnded && audio) {
        audio.currentTime = 0;
        void audio.play().catch(reportPlayFailure);
      } else if (onEnded) onEnded();
      else waitingForQueue.current = queueLoading;
    },
    [onEnded, queueLoading, repeatOnEnded, reportPlayFailure],
  );
  useEffect(() => {
    if (!waitingForQueue.current) return;
    const audio = audioRef.current;
    if (competing.current || !audio?.ended || expireSleepTimer())
      waitingForQueue.current = false;
    else if (onEnded || !queueLoading) continueQueue(audio);
  }, [continueQueue, onEnded, queueLoading, audioBlocked, expireSleepTimer]);
  return { continueQueue };
}

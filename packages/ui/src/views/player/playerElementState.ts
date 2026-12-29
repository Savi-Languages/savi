import { learnerKey } from "../../lib/localEvidence";
import { useCaptionMode } from "../ListeningCaptions";
import { useAppLang } from "../../lib/appLang";
import { hasNativePlayback } from "../../lib/playbackElement";
import { SentencePreview } from "../../lib/sentencePreview";
import { SubtitlePlaybackBoundary } from "../../lib/subtitlePlaybackBoundary";
import { useSleepTimer } from "../../lib/useSleepTimer";
import type { usePlayerTranscript } from "./playerTranscript";
import type { usePlayerControls } from "./playerViewState";
import type { PlayerViewProps } from "./playerViewTypes";
import { usePlayerSpeed } from "./usePlayerSpeed";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

interface PlayerElementOptions {
  competingAudio: boolean;
  hideCompactControls: boolean;
  episode: PlayerViewProps["episode"];
  transcript: Pick<ReturnType<typeof usePlayerTranscript>, "sidecar">;
}

export function usePlayerElement({
  competingAudio,
  hideCompactControls,
  episode,
  transcript,
}: PlayerElementOptions) {
  const { sidecar } = transcript;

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
  return {
    audioRef,
    audioBlocked,
    competing,
    appLang,
    sourceLang,
    captionControl,
  };
}

interface PlaybackSessionOptions {
  transcript: Pick<ReturnType<typeof usePlayerTranscript>, "sidecar">;
  element: Pick<ReturnType<typeof usePlayerElement>, "audioRef">;
  episode: PlayerViewProps["episode"];
  preview: boolean;
  covered: boolean;
}

export function usePlaybackSession({
  transcript,
  element,
  episode,
  preview,
  covered,
}: PlaybackSessionOptions) {
  const { audioRef } = element;

  // Whether the user wants sound: set by play, cleared by a real pause. An
  // erroring element fires no pause, so this survives into the recovery.
  const wantPlayRef = useRef(false);
  const autoRecoverAtRef = useRef<number | null>(null);
  const autoStartedRef = useRef(false);
  const subtitleBoundaryRef = useRef(new SubtitlePlaybackBoundary());
  const sentencePreviewRef = useRef<SentencePreview | null>(null);

  useEffect(
    () => () => {
      const audio = audioRef.current;
      if (audio) subtitleBoundaryRef.current.clear(audio);
      sentencePreviewRef.current?.cancel();
    },
    [episode.id, transcript.sidecar],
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
  return {
    wantPlayRef,
    autoRecoverAtRef,
    autoStartedRef,
    subtitleBoundaryRef,
    sentencePreviewRef,
    audioSrc,
    setAudioSrc,
    openedAsPreview,
    native,
    nativeTakeover,
    revokePreview,
    cancelPreview,
    previewBusy,
    setPreviewBusy,
    playbackNotice,
    setPlaybackNotice,
  };
}

interface PlaybackIntentOptions {
  session: Pick<
    ReturnType<typeof usePlaybackSession>,
    "wantPlayRef" | "nativeTakeover"
  >;
  viewState: Pick<ReturnType<typeof usePlayerControls>, "setPlaying">;
  handoff: PlayerViewProps["handoff"];
  element: Pick<ReturnType<typeof usePlayerElement>, "audioRef">;
  preview: boolean;
  queueLoading: boolean;
}

export function usePlaybackIntent({
  session,
  viewState,
  handoff,
  element,
  preview,
  queueLoading,
}: PlaybackIntentOptions) {
  const { wantPlayRef, nativeTakeover } = session;
  const { setPlaying } = viewState;
  const { audioRef } = element;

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
  const waitingForQueue = useRef(false);
  const stopPendingPlayback = useCallback(() => {
    waitingForQueue.current = false;
    stopGeneration.current++;
    nativeTakeover.current = false;
    wantPlayRef.current = false;
    if (!updateFallback(false)) setPlaying(false);
  }, [updateFallback]);
  const onSleepExpired = useCallback(() => {
    handoff?.cancel();
    stopPendingPlayback();
  }, [handoff, stopPendingPlayback]);
  const sleepTimer = useSleepTimer(
    audioRef,
    onSleepExpired,
    !preview,
    queueLoading,
  );
  const { beforePlay: beforeSleepPlay, expireIfDue: expireSleepTimer } =
    sleepTimer;
  return {
    playAfterFallbackRef,
    playButton,
    updateFallback,
    stopGeneration,
    waitingForQueue,
    stopPendingPlayback,
    sleepTimer,
    beforeSleepPlay,
    expireSleepTimer,
  };
}

interface PlayerSpeedAndPreviewOptions {
  session: Pick<ReturnType<typeof usePlaybackSession>, "sentencePreviewRef">;
  episode: PlayerViewProps["episode"];
  element: Pick<ReturnType<typeof usePlayerElement>, "sourceLang" | "audioRef">;
}

export function usePlayerSpeedAndPreview({
  session,
  episode,
  element,
}: PlayerSpeedAndPreviewOptions) {
  const { sentencePreviewRef } = session;
  const { sourceLang, audioRef } = element;

  useEffect(() => () => sentencePreviewRef.current?.cancel(), []);
  useEffect(() => {
    sentencePreviewRef.current?.cancel();
    sentencePreviewRef.current = null;
  }, [episode.id, sourceLang]);

  const speedControl = usePlayerSpeed(audioRef);
  const { speed, cycleSpeed } = speedControl;
  return { speedControl, speed, cycleSpeed };
}

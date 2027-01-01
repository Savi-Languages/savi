import { resolveAudioUrl } from "../../lib/audioSource";
import { daemonApi } from "../../lib/instances";
import { playbackErrorName, wasInterrupted } from "../../lib/playbackHandoff";
import { fault, toSaviError } from "../../lib/saviError";
import { SentencePreview } from "../../lib/sentencePreview";
import { SubtitlePlaybackBoundary } from "../../lib/subtitlePlaybackBoundary";
import type { SidecarLine } from "../../lib/types";
import type { useStreamState } from "./playerAudioSource";
import type { useCheckpointState } from "./playerCheckpoints";
import type {
  usePlaybackSession,
  usePlayerElement,
  usePlaybackIntent,
} from "./playerElementState";
import type {
  usePlayerTimeState,
  useSeekState,
  usePlayerPosition,
} from "./playerPosition";
import type { usePlayerRecovery } from "./playerRecovery";
import type { usePlayerSeeking } from "./playerSeeking";
import type { usePlayerViewport } from "./playerTranscript";
import type { usePlayerControls } from "./playerViewState";
import type { PlayerViewProps } from "./playerViewTypes";
import { useCallback, useLayoutEffect, useRef } from "react";

export function playPlayerSentence(
  preview: SentencePreview,
  boundary: SubtitlePlaybackBoundary,
  startMs: number,
  endMs: number,
  onProgress?: () => void,
) {
  // Replay owns the grouped sentence boundary now. A delayed native clock
  // from before its seek must not trigger the earlier tap-to-define stop.
  boundary.clear(preview.audio);
  return preview.play(startMs, endMs, onProgress);
}

interface PlayerTransportOptions {
  session: Pick<
    ReturnType<typeof usePlaybackSession>,
    | "setPlaybackNotice"
    | "nativeTakeover"
    | "sentencePreviewRef"
    | "wantPlayRef"
    | "cancelPreview"
    | "audioSrc"
    | "setPreviewBusy"
    | "revokePreview"
    | "setAudioSrc"
    | "native"
    | "previewBusy"
    | "subtitleBoundaryRef"
  >;
  element: Pick<ReturnType<typeof usePlayerElement>, "competing" | "audioRef">;
  handoff: PlayerViewProps["handoff"];
  episode: PlayerViewProps["episode"];
  onPlayRequest: PlayerViewProps["onPlayRequest"];
  intent: Pick<
    ReturnType<typeof usePlaybackIntent>,
    "beforeSleepPlay" | "updateFallback" | "stopGeneration"
  >;
  recovery: Pick<
    ReturnType<typeof usePlayerRecovery>,
    "recoverAudio" | "pausePlayback"
  >;
  viewState: Pick<
    ReturnType<typeof usePlayerControls>,
    "setAudioError" | "playing" | "audioError" | "setActiveIndex" | "setError"
  >;
  covered: boolean;
  preview: boolean;
  time: Pick<
    ReturnType<typeof usePlayerTimeState>,
    "currentMsRef" | "setCurrentMs"
  >;
  stream: Pick<ReturnType<typeof useStreamState>, "getDeclaredDriveDuration">;
  seekState: Pick<
    ReturnType<typeof useSeekState>,
    "holdSeek" | "heldRestoreRef" | "pendingSeekRef"
  >;
  checkpoints: Pick<
    ReturnType<typeof useCheckpointState>,
    "userSeekedRef" | "restoredRef" | "restoreAnchorRef" | "posKey"
  >;
  position: Pick<ReturnType<typeof usePlayerPosition>, "reachable">;
  seeking: Pick<ReturnType<typeof usePlayerSeeking>, "seekToMs">;
  viewport: Pick<
    ReturnType<typeof usePlayerViewport>,
    "linesRef" | "scrollToLine"
  >;
}

export function usePlayerTransport({
  session,
  element,
  handoff,
  episode,
  onPlayRequest,
  intent,
  recovery,
  viewState,
  covered,
  preview,
  time,
  stream,
  seekState,
  checkpoints,
  position,
  seeking,
  viewport,
}: PlayerTransportOptions) {
  const {
    setPlaybackNotice,
    nativeTakeover,
    sentencePreviewRef,
    wantPlayRef,
    cancelPreview,
    audioSrc,
    setPreviewBusy,
    revokePreview,
    setAudioSrc,
    native,
    previewBusy,
    subtitleBoundaryRef,
  } = session;
  const { competing, audioRef } = element;
  const { beforeSleepPlay, updateFallback, stopGeneration } = intent;
  const { recoverAudio, pausePlayback } = recovery;
  const { setAudioError, playing, audioError, setActiveIndex, setError } =
    viewState;
  const { currentMsRef, setCurrentMs } = time;
  const { getDeclaredDriveDuration } = stream;
  const { holdSeek, heldRestoreRef, pendingSeekRef } = seekState;
  const { userSeekedRef, restoredRef, restoreAnchorRef, posKey } = checkpoints;
  const { reachable } = position;
  const { seekToMs } = seeking;
  const { linesRef, scrollToLine } = viewport;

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

  const preparedPreview = useRef<(() => boolean) | null>(null);
  const playPreview = useCallback(() => {
    if (!handoff || covered || competing.current) return;
    if (cancelPreview.current) {
      cancelPreview.current();
      return;
    }
    const audio = audioRef.current;
    setPlaybackNotice(null);
    if (
      !audioSrc &&
      (!audio || episode.source !== "daemon" || episode.playback)
    ) {
      const controller = new AbortController();
      const cancel = () => {
        controller.abort();
        preparedPreview.current = null;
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
          if (controller.signal.aborted) {
            resolved.revoke?.();
            return;
          }
          preparedPreview.current = finish;
          revokePreview.current = resolved.revoke;
          setAudioSrc(resolved.url);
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

    // A different source of this recording can still be playing. Follow it
    // until takeover unless the listener picked a position in the preview.
    const ownerTime = () =>
      userSeekedRef.current ? undefined : handoff.positionFor(posKey);
    const limit = (at: number) =>
      Math.min(at, getDeclaredDriveDuration() ?? at);
    const ms = limit(ownerTime() ?? currentMsRef.current);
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
    const align = (at: number) => {
      if (!reachable(audio, at)) {
        holdSeek(at);
        return;
      }
      audio.currentTime = at / 1000;
      pendingSeekRef.current = null;
      restoredRef.current = true;
      restoreAnchorRef.current = at;
    };
    align(ms);
    // Ready sources play in the gesture. If a browser blocks a delayed
    // start, reportPlayFailure lets the learner retry on this same element.
    void audio.play().then(
      () => {
        if (!finish()) return;
        cancelPreview.current = null;
        setPreviewBusy(false);
        if (audio.paused || audio.ended) return;
        const latest = ownerTime();
        if (latest !== undefined && latest !== ms) align(limit(latest));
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
    posKey,
    reportPlayFailure,
  ]);

  // Wait for React to attach the URL before playing. Keep the request
  // cancellable through that commit and consume the original tap only once.
  useLayoutEffect(() => {
    if (!audioSrc || !preparedPreview.current) return;
    const finish = preparedPreview.current;
    preparedPreview.current = null;
    if (!finish()) return;
    cancelPreview.current = null;
    setPreviewBusy(false);
    playPreview();
  }, [audioSrc, playPreview]);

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
    (line: SidecarLine, onProgress?: () => void) => {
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
        onProgress,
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
  return {
    reportPlayFailure,
    playOwner,
    showPause,
    togglePlay,
    playFromLine,
    playSentencePreview,
  };
}

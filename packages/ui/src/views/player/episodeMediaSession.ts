import { useCallback, type RefObject } from "react";
import {
  nowPlayingMeta,
  type NowPlayingMetaInput,
} from "../../lib/nowPlayingMeta";

type AudioRef = RefObject<HTMLAudioElement | null>;

export function useMediaPosition(
  audioRef: AudioRef,
  competing: RefObject<boolean>,
  preview: boolean,
) {
  return useCallback(() => {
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
  }, [audioRef, competing, preview]);
}

interface EpisodeControls {
  audioRef: AudioRef;
  competing: RefObject<boolean>;
  playOwner(audio: HTMLAudioElement): void;
  pause(): void;
  goPrev(): void;
  goNext(): void;
  seekToMs(ms: number): void;
  updatePositionState(): void;
}

// Keep ownership checks next to registration and cleanup. An old cleanup
// must leave the new owner's handlers and metadata alone.
export function bindEpisodeMediaSession(
  input: NowPlayingMetaInput,
  {
    audioRef,
    competing,
    playOwner,
    pause,
    goPrev,
    goNext,
    seekToMs,
    updatePositionState,
  }: EpisodeControls,
) {
  const metadata = new MediaMetadata(nowPlayingMeta(input));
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
  bind("pause", pause);
  // NOTE: M3 plans to repurpose nexttrack as the earbud-tap "flag" gesture.
  bind("previoustrack", goPrev);
  bind("nexttrack", goNext);
  // Lock-screen scrubber: a position the OS can render, and seek gestures.
  bind("seekbackward", (d) => {
    const audio = audioRef.current;
    if (audio)
      seekToMs(Math.max(0, (audio.currentTime - (d.seekOffset ?? 10)) * 1000));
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
}

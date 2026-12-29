import { pauseTakePreviews } from "../../lib/nowPlaying";
import { bindEpisodeMediaSession } from "./episodeMediaSession";
import type { usePlayerClock } from "./playerClock";
import type {
  usePlayerElement,
  usePlaybackIntent,
  usePlaybackSession,
} from "./playerElementState";
import type { usePlayerEngagement } from "./playerEngagement";
import type { usePlayerPosition } from "./playerPosition";
import type { usePlayerSeeking } from "./playerSeeking";
import type {
  usePlayerTranscript,
  useEpisodeArtwork,
} from "./playerTranscript";
import type { usePlayerTransport } from "./playerTransport";
import type { usePlayerControls } from "./playerViewState";
import type { PlayerViewProps } from "./playerViewTypes";
import { useEffect } from "react";

interface PlayerMediaSessionOptions {
  preview: boolean;
  element: Pick<
    ReturnType<typeof usePlayerElement>,
    "audioBlocked" | "audioRef" | "competing"
  >;
  episode: PlayerViewProps["episode"];
  handoff: PlayerViewProps["handoff"];
  transcript: Pick<ReturnType<typeof usePlayerTranscript>, "sidecar">;
  artwork: Pick<
    ReturnType<typeof useEpisodeArtwork>,
    "showLabel" | "episodeThumb" | "showArt"
  >;
  transport: Pick<ReturnType<typeof usePlayerTransport>, "playOwner">;
  intent: Pick<
    ReturnType<typeof usePlaybackIntent>,
    "updateFallback" | "stopPendingPlayback"
  >;
  seeking: Pick<
    ReturnType<typeof usePlayerSeeking>,
    "goPrev" | "goNext" | "seekToMs"
  >;
  position: Pick<ReturnType<typeof usePlayerPosition>, "updatePositionState">;
}

export function usePlayerMediaSession({
  preview,
  element,
  episode,
  handoff,
  transcript,
  artwork,
  transport,
  intent,
  seeking,
  position,
}: PlayerMediaSessionOptions) {
  const { audioBlocked, audioRef, competing } = element;
  const { sidecar } = transcript;
  const { showLabel, episodeThumb, showArt } = artwork;
  const { playOwner } = transport;
  const { updateFallback, stopPendingPlayback } = intent;
  const { goPrev, goNext, seekToMs } = seeking;
  const { updatePositionState } = position;

  // ── Lock-screen / earbud controls ──────────────────────────────────────
  useEffect(() => {
    if (preview || audioBlocked || !("mediaSession" in navigator)) return;
    return bindEpisodeMediaSession(
      {
        episodeTitle: episode.title,
        sidecarTitle: sidecar?.title,
        show: showLabel,
        thumbUrl: episodeThumb,
        posterUrl: showArt?.posterUrl,
        backdropUrl: showArt?.backdropUrl,
      },
      {
        audioRef,
        competing,
        playOwner,
        pause() {
          handoff?.cancel();
          if (updateFallback(false)) return;
          stopPendingPlayback();
          audioRef.current?.pause();
        },
        goPrev,
        goNext,
        seekToMs,
        updatePositionState,
      },
    );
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
}

interface PlaybackStartedOptions {
  preview: boolean;
  element: Pick<ReturnType<typeof usePlayerElement>, "competing" | "audioRef">;
  session: Pick<
    ReturnType<typeof usePlaybackSession>,
    | "setPlaybackNotice"
    | "sentencePreviewRef"
    | "subtitleBoundaryRef"
    | "wantPlayRef"
    | "native"
    | "openedAsPreview"
  >;
  viewState: Pick<
    ReturnType<typeof usePlayerControls>,
    "setAudioError" | "setPlaying"
  >;
  activity: Pick<
    ReturnType<typeof usePlayerEngagement>,
    "engagement" | "holdAudible"
  >;
  clock: Pick<ReturnType<typeof usePlayerClock>, "startClock">;
}

export function usePlaybackStarted({
  preview,
  element,
  session,
  viewState,
  activity,
  clock,
}: PlaybackStartedOptions) {
  const { competing, audioRef } = element;
  const {
    setPlaybackNotice,
    sentencePreviewRef,
    subtitleBoundaryRef,
    wantPlayRef,
    native,
    openedAsPreview,
  } = session;
  const { setAudioError, setPlaying } = viewState;
  const { engagement, holdAudible } = activity;
  const { startClock } = clock;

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
  return { playbackStarted };
}

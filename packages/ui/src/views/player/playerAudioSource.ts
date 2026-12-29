import { recoveryPositionMs } from "../../lib/audioRecovery";
import { episodeRangeFetcher, resolveAudioUrl } from "../../lib/audioSource";
import { daemonApi } from "../../lib/instances";
import { hasNativePlayback } from "../../lib/playbackElement";
import { toSaviError } from "../../lib/saviError";
import { StreamingAudio } from "../../lib/streamingAudio";
import { episodeAssetKey } from "../../lib/useEpisodeAudio";
import type { useCheckpointState } from "./playerCheckpoints";
import type {
  usePlayerElement,
  usePlaybackIntent,
  usePlaybackSession,
} from "./playerElementState";
import type { useSeekState, usePlayerTimeState } from "./playerPosition";
import type { usePlayerTranscript } from "./playerTranscript";
import type { usePlayerControls } from "./playerViewState";
import type { PlayerViewProps } from "./playerViewTypes";
import { useCallback, useEffect, useRef, useState } from "react";

interface StreamStateOptions {
  episode: PlayerViewProps["episode"];
  seekState: Pick<
    ReturnType<typeof useSeekState>,
    "pendingSeekRef" | "heldRestoreRef"
  >;
  transcript: Pick<ReturnType<typeof usePlayerTranscript>, "sidecarKey">;
}

export function useStreamState({
  episode,
  seekState,
  transcript,
}: StreamStateOptions) {
  const { pendingSeekRef, heldRestoreRef } = seekState;
  const { sidecarKey } = transcript;

  // The streaming player feeding the element, when there is one. It sets the
  // element's src itself (a MediaSource URL), so `audioSrc` stays null.
  const streamRef = useRef<StreamingAudio | null>(null);
  const getDeclaredDriveDuration = useCallback(
    () =>
      episode.source === "drive" ? streamRef.current?.declaredDurationMs : null,
    [episode.source],
  );
  const pendingSeekMs = useCallback(() => {
    const seek = pendingSeekRef.current;
    if (seek?.key !== sidecarKey) return null;
    const limit =
      heldRestoreRef.current === null ? getDeclaredDriveDuration() : null;
    return Math.min(seek.ms, limit ?? seek.ms);
  }, [getDeclaredDriveDuration, sidecarKey]);
  return { streamRef, getDeclaredDriveDuration, pendingSeekMs };
}

interface PlayerAudioSourceOptions {
  stream: Pick<ReturnType<typeof useStreamState>, "streamRef">;
  element: Pick<ReturnType<typeof usePlayerElement>, "audioRef">;
  checkpoints: Pick<
    ReturnType<typeof useCheckpointState>,
    "lastGoodRef" | "restoredRef"
  >;
  time: Pick<
    ReturnType<typeof usePlayerTimeState>,
    "currentMsRef" | "setIndexedDriveRange" | "setCurrentMs"
  >;
  seekState: Pick<
    ReturnType<typeof useSeekState>,
    | "holdSeek"
    | "heldRestoreRef"
    | "showSeekTarget"
    | "pendingSeekRef"
    | "clearTarget"
  >;
  intent: Pick<
    ReturnType<typeof usePlaybackIntent>,
    "playAfterFallbackRef" | "updateFallback"
  >;
  session: Pick<
    ReturnType<typeof usePlaybackSession>,
    "wantPlayRef" | "setAudioSrc" | "openedAsPreview"
  >;
  viewState: Pick<ReturnType<typeof usePlayerControls>, "setAudioError">;
  episode: PlayerViewProps["episode"];
  accountId: PlayerViewProps["accountId"];
  takeRevision: number;
  transcript: Pick<
    ReturnType<typeof usePlayerTranscript>,
    "sidecarKey" | "driveHint"
  >;
}

export function usePlayerAudioSource({
  stream,
  element,
  checkpoints,
  time,
  seekState,
  intent,
  session,
  viewState,
  episode,
  accountId,
  takeRevision,
  transcript,
}: PlayerAudioSourceOptions) {
  const { streamRef } = stream;
  const { audioRef } = element;
  const { lastGoodRef, restoredRef } = checkpoints;
  const { currentMsRef, setIndexedDriveRange, setCurrentMs } = time;
  const {
    holdSeek,
    heldRestoreRef,
    showSeekTarget,
    pendingSeekRef,
    clearTarget,
  } = seekState;
  const { playAfterFallbackRef, updateFallback } = intent;
  const { wantPlayRef, setAudioSrc, openedAsPreview } = session;
  const { setAudioError } = viewState;
  const { sidecarKey, driveHint } = transcript;

  // The fallback's own source release: without a service worker (the desktop
  // included) its URL is a blob of the WHOLE episode. Released when the
  // source effect starts over or the player unmounts, like the first source.
  const fallbackRevokeRef = useRef<(() => void) | null>(null);
  // Bumped by Retry when the audio never got going at all (e.g. the Drive
  // token mint failed): starting over is the only way out of that state.
  const [audioUrlNonce, setAudioUrlNonce] = useState(0);
  // Which run of the source effect is current, so a fallback resolved after
  // it started over is released instead of installed.
  const sourceGenRef = useRef(0);

  // The stream gave up mid-play (fetches keep failing): carry on through
  // `<audio src>` at the same spot, still playing if it was.
  const fallBackToSrc = (): void => {
    const stream = streamRef.current;
    if (!stream) return;
    const gen = sourceGenRef.current;
    const el = audioRef.current;
    const at = el
      ? recoveryPositionMs(
          el.currentTime * 1000,
          lastGoodRef.current?.posMs ?? currentMsRef.current,
        )
      : null;
    stream.destroy();
    streamRef.current = null;
    setIndexedDriveRange(null);
    if (at !== null && restoredRef.current) {
      holdSeek(at);
      heldRestoreRef.current = null;
      showSeekTarget(at);
    }
    playAfterFallbackRef.current = wantPlayRef.current;
    setAudioError(null);
    resolveAudioUrl(episode)
      .then((resolved) => {
        // The source effect started over (or the player left) meanwhile.
        if (sourceGenRef.current !== gen) {
          resolved.revoke?.();
          return;
        }
        fallbackRevokeRef.current?.();
        fallbackRevokeRef.current = resolved.revoke ?? null;
        if (takeRevision > 0 && latestEpisodeRef.current.source === "daemon") {
          const src = new URL(resolved.url, location.href);
          src.searchParams.set("takeRevision", String(takeRevision));
          setAudioSrc(src.href);
        } else {
          setAudioSrc(resolved.url);
        }
      })
      .catch((e: unknown) => {
        if (sourceGenRef.current !== gen) return;
        updateFallback(false);
        playAfterFallbackRef.current = null;
        setAudioError(
          toSaviError(e, {
            component: "ui.playerView",
            code: "audio_unloadable",
          }),
        );
      });
  };

  // Content identity, not the object's: a library refresh hands over a new
  // episode object, and that must not restart a persistent player's audio.
  const audioKey = JSON.stringify([
    accountId,
    episodeAssetKey(episode, "audio"),
    takeRevision,
    daemonApi.baseUrl,
  ]);
  const latestEpisodeRef = useRef(episode);
  latestEpisodeRef.current = episode;

  // How the audio reaches the element. Streamed (streamingAudio.ts) wherever
  // the browser has Media Source Extensions and the file is a fragmented MP4:
  // full length known at once, fetching from wherever playback is. Otherwise
  // — a plain MP4, no MSE, a stream that can't start — `<audio src>` exactly
  // as before: the daemon URL, the SW-proxied Drive URL, or a blob URL.
  useEffect(() => {
    if (openedAsPreview && audioUrlNonce === 0) return;
    let revoke: (() => void) | undefined;
    let cancelled = false;
    const audio = audioRef.current;
    setIndexedDriveRange(null);
    if (pendingSeekRef.current && pendingSeekRef.current.key !== sidecarKey) {
      pendingSeekRef.current = null;
      heldRestoreRef.current = null;
      clearTarget();
      setCurrentMs(0);
    }
    void (async () => {
      // A native foreground service owns its own media pipeline: no MSE there.
      if (
        audio &&
        latestEpisodeRef.current.playback !== "saved" &&
        !hasNativePlayback() &&
        StreamingAudio.supported()
      ) {
        const episode = latestEpisodeRef.current;
        const stream = new StreamingAudio(audio, episodeRangeFetcher(episode), {
          knownDurationMs: Math.max(
            episode.durationMs > 0 ? episode.durationMs : 0,
            driveHint.current?.key === sidecarKey
              ? driveHint.current.floorMs
              : 0,
          ),
          onFatal: () => {
            if (!cancelled && streamRef.current === stream) fallBackToSrc();
          },
        });
        streamRef.current = stream;
        let ok = false;
        try {
          ok = await stream.start();
        } catch {
          ok = false; // the head/index fetch failed: let <audio src> try
        }
        if (cancelled) return;
        if (ok) {
          const declared = stream.declaredDurationMs;
          if (
            episode.source === "drive" &&
            streamRef.current === stream &&
            declared !== null
          ) {
            setIndexedDriveRange({ key: audioKey, durationMs: declared });
          }
          return;
        }
        stream.destroy();
        if (streamRef.current === stream) streamRef.current = null;
      }
      const resolved = await resolveAudioUrl(latestEpisodeRef.current);
      if (cancelled) {
        resolved.revoke?.();
        return;
      }
      revoke = resolved.revoke;
      setAudioSrc(resolved.url);
    })().catch((e: unknown) => {
      // An AUDIO failure, not a transcript one — so Retry knows to start the
      // audio over rather than reload the sidecar.
      if (!cancelled)
        setAudioError(
          toSaviError(e, {
            component: "ui.playerView",
            code: "audio_unloadable",
          }),
        );
    });
    return () => {
      cancelled = true;
      sourceGenRef.current += 1;
      playAfterFallbackRef.current = null;
      streamRef.current?.destroy();
      streamRef.current = null;
      revoke?.();
      fallbackRevokeRef.current?.();
      fallbackRevokeRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fallBackToSrc
    // reads refs + episode
  }, [audioKey, audioUrlNonce, openedAsPreview]);
  return { setAudioUrlNonce, sourceGenRef, audioKey };
}

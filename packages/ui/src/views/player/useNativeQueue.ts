import {
  setNextPlayback,
  hasNativeHeard,
  playbackHeardCues,
  setPlaybackMediaInfo,
} from "../../lib/playbackElement";
import { hasNativePlayback } from "../../lib/playbackElement";
import { useEffect } from "react";
import { resolveAudioUrl, resolveSidecar } from "../../lib/audioSource";
import { prepareSuccessor } from "../../lib/prepareSuccessor";
import { type LibraryEpisode } from "../../lib/driveLibrary";
import { fault } from "../../lib/saviError";
import type { SaviError } from "../../lib/saviError";
import { showOf } from "../../lib/episodeDisplay";
import type { Sidecar, SidecarLine } from "../../lib/types";
interface NativeQueue {
  audioRef: React.RefObject<HTMLAudioElement | null>;
  preview: boolean;
  audioSrc: string | null;
  episode: LibraryEpisode;
  nextEpisode?: LibraryEpisode;
  sidecar: Sidecar | null;
  artworkUrl?: string;
  queueLoading: boolean;
  knownDurationMs: number;
  transportLines: SidecarLine[];
  spokenLines: SidecarLine[];
  appLang: string;
  sourceLang: string;
  setError: (error: SaviError) => void;
}

// Keep Android metadata and the staged successor with the owning audio node.
export function useNativeQueue({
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
}: NativeQueue) {
  const showLabel = showOf(episode);
  useEffect(() => {
    if (preview) return;
    setPlaybackMediaInfo(audioRef.current, {
      title: sidecar?.title ?? episode.title,
      artist: showLabel ?? undefined,
      artworkUrl,
      durationMs: knownDurationMs,
      lineStartsMs: transportLines.map((line) => line.startMs),
      episodeId: episode.id,
      hasSuccessor: !!nextEpisode || queueLoading,
      lang: sourceLang,
      heardCues:
        hasNativeHeard() && episode.source !== "daemon" && sidecar
          ? playbackHeardCues(spokenLines)
          : undefined,
    });
  }, [
    preview,
    audioSrc,
    sidecar,
    episode.title,
    showLabel,
    episode.id,
    nextEpisode?.id,
    queueLoading,
    knownDurationMs,
    artworkUrl,
    sourceLang,
  ]);

  useEffect(() => {
    if (preview || !hasNativePlayback()) return;
    const audio = audioRef.current as
      (HTMLAudioElement & { clearNext?: () => Promise<void> }) | null;
    // Invalidate before resolving a replacement, including repeat-current.
    void audio?.clearNext?.().catch((error) => {
      setError(
        fault({
          component: "ui.playerView",
          code: "playback_failed",
          detail: String(error),
        }),
      );
    });
    if (!audioSrc || !nextEpisode) return;
    let cancelled = false;
    const cancel = prepareSuccessor(
      () => resolveAudioUrl(nextEpisode),
      async (url) => {
        const successor =
          hasNativeHeard() && nextEpisode.source !== "daemon"
            ? await resolveSidecar(nextEpisode).catch(() => {
                if (!cancelled)
                  setError(
                    fault({
                      component: "ui.playerView",
                      code: "load_failed",
                      detail:
                        "Next episode audio is ready, but its background " +
                        "word tracking is unavailable until subtitles " +
                        "load.",
                    }),
                  );
                return null;
              })
            : null;
        if (cancelled) return;
        await setNextPlayback(audioRef.current, url, {
          title: nextEpisode.title,
          artist: showOf(nextEpisode) ?? undefined,
          durationMs: nextEpisode.durationMs,
          lineStartsMs: successor?.lines.map((line) => line.startMs) ?? [],
          heardCues: successor ? playbackHeardCues(successor.lines) : undefined,
          episodeId: nextEpisode.id,
          lang:
            nextEpisode.lang && nextEpisode.lang !== "und"
              ? nextEpisode.lang
              : appLang,
        });
      },
      (error: unknown) => {
        const detail = error instanceof Error ? error.message : String(error);
        setError(
          fault({
            component: "ui.playerView",
            code: "playback_failed",
            detail: `Couldn't prepare continuous playback: ${detail}`,
          }),
        );
      },
    );
    return () => {
      cancelled = true;
      cancel();
    };
  }, [
    preview,
    audioSrc,
    nextEpisode?.id,
    nextEpisode?.source,
    nextEpisode?.drive?.audioRevision,
  ]);
}

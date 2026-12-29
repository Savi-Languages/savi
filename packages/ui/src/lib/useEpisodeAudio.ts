import { useEffect, useRef, useState } from "react";
import { resolveAudioUrl } from "./audioSource";
import { daemonApi } from "./instances";
import type { LibraryEpisode } from "./driveLibrary";

/** Content identity, not a library refresh object's identity. */
export function episodeAssetKey(
  episode: LibraryEpisode,
  kind: "audio" | "sidecar",
) {
  return JSON.stringify([
    episode.source,
    episode.playback,
    episode.id,
    episode.captureId,
    kind === "audio"
      ? episode.drive?.audioFileId
      : episode.drive?.sidecarFileId,
    kind === "audio"
      ? episode.drive?.audioRevision
      : episode.drive?.sidecarRevision,
    // Refresh local subtitle data when capture grows, without reloading the
    // stable audio URL and resetting an active HTML media element.
    episode.source === "daemon" && kind === "sidecar"
      ? [episode.durationMs, episode.lineCount]
      : null,
  ]);
}
export function useEpisodeAudio(
  episode: LibraryEpisode,
  accountId: string | undefined,
  retry: number,
  onError: (s: string) => void,
) {
  const key = JSON.stringify([
    accountId,
    retry,
    episodeAssetKey(episode, "audio"),
    daemonApi.baseUrl,
  ]);
  const [state, setState] = useState<{ key: string; url: string } | null>(null);
  const latest = useRef(episode);
  latest.current = episode;
  const errorHandler = useRef(onError);
  errorHandler.current = onError;
  useEffect(() => {
    let cancelled = false;
    let revoke: (() => void) | undefined;
    resolveAudioUrl(latest.current)
      .then((result) => {
        if (cancelled) {
          result.revoke?.();
          return;
        }
        revoke = result.revoke;
        setState({ key, url: result.url });
      })
      .catch((error) => {
        if (!cancelled)
          errorHandler.current(
            error instanceof Error ? error.message : String(error),
          );
      });
    return () => {
      cancelled = true;
      revoke?.();
    };
  }, [key, retry]);
  return state?.key === key ? state.url : null;
}

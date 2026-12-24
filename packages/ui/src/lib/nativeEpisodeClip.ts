import { resolveAudioUrl } from "./audioSource";
import { createPlaybackAudio, disposePlaybackAudio } from "./playbackElement";
import type { LibraryEpisode } from "./driveLibrary";
import type { PlayingClip } from "./clipPlayback";
/** Native engines consume the account-scoped recording directly and enforce
 * its line boundary even while the WebView is suspended. */
export async function playNativeEpisodeClip(
  episode: LibraryEpisode,
  startMs: number,
  endMs: number,
  current: () => boolean,
): Promise<PlayingClip> {
  const source = await resolveAudioUrl(episode);
  if (!current()) {
    source.revoke?.();
    throw Error("Playback cancelled");
  }
  const audio = createPlaybackAudio(source.url, { startMs, endMs });
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    disposePlaybackAudio(audio);
    source.revoke?.();
  };
  audio.addEventListener("ended", stop, { once: true });
  audio.addEventListener("error", stop, { once: true });
  try {
    audio.load();
    await audio.play();
    if (!current()) throw Error("Playback cancelled");
    return { stop };
  } catch (error) {
    stop();
    throw error;
  }
}

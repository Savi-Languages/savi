import type { LibraryEpisode } from "./driveLibrary";
import { compareEpisodesLatestFirst, showGroups } from "./episodeDisplay";
import { buildShowLibrary } from "./showLibrary";

function sameEpisode(a: LibraryEpisode, b: LibraryEpisode): boolean {
  return a.id === b.id && a.source === b.source;
}

/** The route key for an episode in the full Re-listen library. */
export function continuousShowKey(
  episodes: readonly LibraryEpisode[],
  episode: LibraryEpisode,
): string {
  return showGroups([...episodes]).keyFor(episode) ?? `episode:${episode.id}`;
}

/**
 * The current show's slice of the cross-show autoplay queue. The player uses
 * this for its visible position and manual previous/next controls, while
 * completion still advances through the full Re-listen queue.
 */
export function currentShowPlaybackQueue(
  episodes: readonly LibraryEpisode[],
  current: LibraryEpisode,
): LibraryEpisode[] {
  const groups = showGroups([...episodes]);
  const keyFor = (episode: LibraryEpisode) =>
    groups.keyFor(episode) ?? `episode:${episode.id}`;
  const currentKey = keyFor(current);
  return episodes.filter((episode) => keyFor(episode) === currentKey);
}

/**
 * The endless Re-listen order: show cards use the same newest-first order as
 * the library screen, while episodes inside each show advance chronologically.
 * Standalone recordings remain one-item shows in their library-card position.
 */
export function buildContinuousPlaybackQueue(
  episodes: readonly LibraryEpisode[],
): LibraryEpisode[] {
  if (episodes.length === 0) return [];
  const all = [...episodes];
  const groups = showGroups(all);
  const byShow = new Map<string, LibraryEpisode[]>();

  for (const episode of all) {
    const key = groups.keyFor(episode) ?? `episode:${episode.id}`;
    const entries = byShow.get(key);
    if (entries) entries.push(episode);
    else byShow.set(key, [episode]);
  }

  return buildShowLibrary(all).shows.flatMap((show) =>
    [...(byShow.get(show.key) ?? [])].sort((a, b) =>
      compareEpisodesLatestFirst(b, a),
    ),
  );
}

/** Return the circular successor, or undefined for a stale/non-library item. */
export function nextContinuousEpisode(
  queue: readonly LibraryEpisode[],
  current: LibraryEpisode,
): LibraryEpisode | undefined {
  const index = queue.findIndex((candidate) => sameEpisode(candidate, current));
  if (index < 0 || queue.length === 0) return undefined;
  return queue[(index + 1) % queue.length];
}

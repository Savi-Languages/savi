// Pure half of EpisodeResolver: which library episode a URL names.

import type { LibraryEpisode } from "./driveLibrary";
import type { PendingEpisode, Route } from "./navigation";

/** The concrete route for a pending episode, or null when the library has no
 *  episode with that id. Matched on the display id the URL carries. */
export function resolvePendingEpisode(
  episodes: readonly LibraryEpisode[],
  pending: PendingEpisode,
): Route | null {
  const episode = episodes.find((ep) => ep.id === pending.id);
  if (!episode) return null;
  return {
    page: "relisten",
    episode,
    view: pending.view,
    ...(pending.showKey !== undefined ? { showKey: pending.showKey } : {}),
  };
}

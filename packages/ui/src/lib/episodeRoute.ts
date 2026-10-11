// Pure half of EpisodeResolver: which library episode a URL names, and when
// it is safe to say the episode is gone.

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

/** A library listing, and whether EVERY source actually answered. */
export interface LibraryListing {
  episodes: readonly LibraryEpisode[];
  complete: boolean;
}

export type PendingOutcome =
  | { kind: "found"; route: Route }
  /** Every source answered and none has it: safe to leave this URL. */
  | { kind: "gone" }
  /** A source failed, so absence proves nothing — keep the URL, offer Retry. */
  | { kind: "unavailable" };

/**
 * What to do with a pending episode URL. Only a COMPLETE listing may declare
 * an episode gone: on a restored tab with a flaky network (Drive listing
 * failed, settings unreachable so Drive looks off), "not found" is a lie, and
 * acting on it would replace the very URL this feature exists to keep. Pure.
 */
export function pendingOutcome(listing: LibraryListing, pending: PendingEpisode): PendingOutcome {
  const route = resolvePendingEpisode(listing.episodes, pending);
  if (route) return { kind: "found", route };
  return listing.complete ? { kind: "gone" } : { kind: "unavailable" };
}

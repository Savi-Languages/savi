// Pure half of the route resolver: which show / episode a URL's opaque
// tokens name, and when it is safe to say one is gone.

import type { LibraryEpisode } from "./driveLibrary";
import { showGroups, showOf } from "./episodeDisplay";
import {
  episodeTokens,
  showToken,
  type EpisodeView,
  type PendingEpisode,
  type Route,
} from "./navigation";

/** A library listing, and whether EVERY source actually answered. */
export interface LibraryListing {
  episodes: readonly LibraryEpisode[];
  complete: boolean;
}

/** A route that still needs the library: a show or an episode by token. */
export type PendingRoute =
  | { page: "relisten"; pendingShow: string }
  | { page: "relisten"; pendingEpisode: PendingEpisode };

export type PendingOutcome =
  | { kind: "found"; route: Route }
  /** Every source answered and none has it: safe to leave this URL. */
  | { kind: "gone" }
  /** A source failed, so absence proves nothing — keep the URL, offer Retry. */
  | { kind: "unavailable" };

/**
 * Every key the shows grid could have used for these episodes. EpisodeList
 * groups the CURRENT LANGUAGE's episodes, and folder→showId aliasing depends
 * on which episodes are in the set, so collect keys for the whole library and
 * for each language's slice (an episode with no language is in every slice).
 * A single-episode card's key is `episode:<id>` (see showLibrary).
 */
export function candidateShowKeys(
  episodes: readonly LibraryEpisode[],
): Set<string> {
  const keys = new Set<string>();
  const langs = new Set(
    episodes.map((ep) => ep.lang).filter((l): l is string => l != null),
  );
  const slices = [
    episodes,
    ...[...langs].map((l) =>
      episodes.filter((ep) => ep.lang == null || ep.lang === l),
    ),
  ];
  for (const slice of slices) {
    const groups = showGroups([...slice]);
    for (const ep of slice) {
      const single = `episode:${ep.id}`;
      keys.add(groups.keyFor(ep) ?? single);
      // Flat captures used their single-episode URL before filename grouping.
      if (!showOf(ep) && !ep.showId) keys.add(single);
    }
  }
  return keys;
}

export function findShowKey(
  episodes: readonly LibraryEpisode[],
  token: string,
): string | undefined {
  for (const key of candidateShowKeys(episodes))
    if (showToken(key) === token) return key;
  return undefined;
}

/**
 * What to do with a pending route. Only a COMPLETE listing may declare a show
 * or episode gone: on a restored tab with a flaky network (Drive listing
 * failed, settings unreachable so Drive looks off), "not found" is a lie, and
 * acting on it would replace the very URL this feature exists to keep. An
 * episode whose show token no longer matches still opens — backing out of it
 * then goes to the grid. Pure.
 */
/**
 * The route for an episode found by itself (a Drive-id link). Its show is
 * matched against the link's show token from the episode's own candidate
 * keys; one that needs the rest of the library to recognise (a renamed show
 * joined by alias) is left out, and backing out then goes to the grid —
 * the same as an episode whose show token no longer matches. Pure.
 */
export function outcomeForEpisode(
  episode: LibraryEpisode,
  pending: { view: EpisodeView; showToken?: string },
): Route {
  const showKey =
    pending.showToken !== undefined
      ? findShowKey([episode], pending.showToken)
      : undefined;
  return {
    page: "relisten",
    episode,
    view: pending.view,
    ...(showKey !== undefined ? { showKey } : {}),
  };
}

export function pendingOutcome(
  listing: LibraryListing,
  pending: PendingRoute,
): PendingOutcome {
  const missing: PendingOutcome = listing.complete
    ? { kind: "gone" }
    : { kind: "unavailable" };
  if ("pendingShow" in pending) {
    const showKey = findShowKey(listing.episodes, pending.pendingShow);
    return showKey !== undefined
      ? { kind: "found", route: { page: "relisten", showKey } }
      : missing;
  }
  const { token, view, showToken: showTok } = pending.pendingEpisode;
  // Any token naming it: a hashed link must survive the episode coming back
  // as its Drive copy (whose own links carry the Drive id), and vice versa.
  const episode = listing.episodes.find((ep) =>
    episodeTokens(ep).includes(token),
  );
  if (!episode) return missing;
  const showKey =
    showTok !== undefined ? findShowKey(listing.episodes, showTok) : undefined;
  return {
    kind: "found",
    route: {
      page: "relisten",
      episode,
      view,
      ...(showKey !== undefined ? { showKey } : {}),
    },
  };
}

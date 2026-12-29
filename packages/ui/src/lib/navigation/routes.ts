import { playerIdentity, type LibraryEpisode } from "../driveLibrary";
import type { PassageTiming } from "../reading";

/** Routes stay distinct so existing app links keep working. */
export type PageId =
  "home" | "relisten" | "reading" | "review" | "media" | "stats" | "settings";

export interface ReadingEncounter {
  index: number;
  text: string;
  listen: boolean;
  timing?: PassageTiming;
  // In-memory reference only. A browser download has no daemon manifest.
  download?: { scope: string; id: string; audio: Blob };
}
/** Which drill-down of an episode is open. These render OUTSIDE the shell —
 *  they are full-bleed and own their own back affordance. */
export type EpisodeView = "player" | "synthesis" | "takes";

export const REVIEW_SECTIONS = [
  "episodes",
  "flashcards",
  "immersion",
  "chat",
  "scene-history",
] as const;
export type ReviewSection = (typeof REVIEW_SECTIONS)[number];

export type Route =
  | { page: "home" }
  /** The shows grid — the Re-listen landing. */
  | { page: "relisten" }
  /** One show's episodes, newest first. */
  | { page: "relisten"; showKey: string }
  /** An episode drill-down. */
  | {
      page: "relisten";
      episode: LibraryEpisode;
      view: EpisodeView;
      showKey?: string;
      /** Ordered episodes from the list that opened this player. Kept in the
       * route so completion can advance without a second library fetch. */
      episodeQueue?: LibraryEpisode[];
      /** True only for the episode reached automatically at completion. */
      autoPlay?: boolean;
    }
  /** A show reached by URL alone (a reload, a restored tab, history forward):
   *  the URL carries only an opaque token, resolved against the library. */
  | { page: "relisten"; pendingShow: string }
  /** An episode drill-down reached by URL alone, likewise unresolved. App
   *  resolves it against the library and replaces it with the real route. */
  | { page: "relisten"; pendingEpisode: PendingEpisode }
  /**
   * `pendingShow`: a Reading show's URL token, not yet resolved (see
   * `hydrate`).
   */
  | {
      page: "reading";
      bookId?: string;
      bookOptions?: boolean;
      // Open a saved passage in memory. Never put transcript text in the URL.
      encounter?: ReadingEncounter;
      downloads?: boolean;
      shows?: boolean;
      showKey?: string;
      pendingShow?: string;
    }
  | { page: "review"; section?: ReviewSection }
  /** The media selector (SV-30, split into Shows/Movies sub-tabs at SV-48):
   *  watchlist + simulation setup live in-page. */
  | { page: "media"; picks?: boolean; tab?: MediaTab }
  /** `browse` opens the word list, a drill-down of the Words tab's charts. */
  | {
      page: "stats";
      tab?: StatsTab;
      browse?: boolean;
      bucket?: import("../types").Bucket;
    }
  | {
      page: "settings";
      privacy?: boolean;
      drive?: boolean;
      more?: boolean;
      background?: boolean;
    };

export type StatsTab = "time" | "words" | "saved";

/** What a URL says about an episode before the library is loaded: opaque
 *  tokens (see `episodeToken` / `showToken`), never ids or titles. */
export interface PendingEpisode {
  token: string;
  view: EpisodeView;
  showToken?: string;
}

/** The Media page's two sub-tabs (SV-48). */
export type MediaTab = "shows" | "movies";

export const PAGES: readonly PageId[] = [
  "home",
  "relisten",
  "review",
  // Media remains accessible via saved links while its tab is hidden.
  "stats",
  "settings",
];

export const PAGE_LABELS: Record<PageId, string> = {
  home: "Home",
  relisten: "Library",
  reading: "Library",
  review: "Review",
  media: "Media",
  stats: "Stats",
  settings: "Settings",
};

/** Is this route one of the full-bleed episode drill-downs? Those bypass the
 *  shell chrome entirely, which is what keeps the pre-SV-22 views untouched. */
export function isEpisodeView(
  route: Route,
): route is Extract<Route, { episode: LibraryEpisode }> {
  return route.page === "relisten" && "episode" in route;
}

/** An open reading document owns the full-screen reading surface and its
 * playback footer. Other Reading routes still use the ordinary app shell. */
export function isReadingDocument(
  route: Route,
): route is Extract<Route, { page: "reading" }> & { bookId: string } {
  return route.page === "reading" && Boolean(route.bookId);
}

/** Adjacent episodes in the ordered queue that opened the player.
 *
 * The queue is oldest-to-newest, so `previous` is the episode immediately to
 * the left and `next` is immediately to the right. Match both source and id:
 * a local capture and its synced Drive copy can share an id while pointing at
 * different audio sources. */
export function episodeNeighbors(
  queue: readonly LibraryEpisode[] | undefined,
  current: Pick<LibraryEpisode, "id" | "source" | "captureId">,
): {
  index: number;
  total: number;
  previous: LibraryEpisode | undefined;
  next: LibraryEpisode | undefined;
} | null {
  if (!queue?.length) return null;
  const identity = playerIdentity(current);
  const index = queue.findIndex(
    (candidate) => playerIdentity(candidate) === identity,
  );
  if (index < 0) return null;
  return {
    index,
    total: queue.length,
    previous: queue[index - 1],
    next: queue[index + 1],
  };
}

/**
 * Where "back" goes from here, or `null` when this is already a root.
 *
 * Pure and unit-tested — the back affordance is easy to get subtly wrong
 * (synthesis must return to the player, not to the list, because the player
 * is still mounted underneath it and playing).
 */
export function backTarget(route: Route): Route | null {
  if (route.page === "settings" && route.privacy) return { page: "settings" };
  if (route.page === "review") return route.section ? { page: "review" } : null;
  // The word list is a drill-down of the Words charts, so it owes a way back
  // to them — the only non-Re-listen route that does.
  if (route.page === "stats") {
    return route.browse ? { page: "stats", tab: "words" } : null;
  }
  if (route.page === "reading") {
    if (route.bookId) {
      if (route.showKey)
        return { page: "reading", shows: true, showKey: route.showKey };
      if (route.pendingShow)
        return { page: "reading", shows: true, pendingShow: route.pendingShow };
      return { page: "reading" };
    }
    if (route.showKey || route.pendingShow)
      return { page: "reading", shows: true };
    return null;
  }
  if (route.page !== "relisten") return null;

  if ("pendingEpisode" in route) {
    const { showToken } = route.pendingEpisode;
    return showToken !== undefined
      ? { page: "relisten", pendingShow: showToken }
      : { page: "relisten" };
  }
  if ("pendingShow" in route) return { page: "relisten" };

  if (isEpisodeView(route)) {
    // Synthesis sits ON TOP of a still-playing player; leaving it must not
    // tear the audio down.
    if (route.view === "synthesis") {
      return {
        page: "relisten",
        episode: route.episode,
        view: "player",
        showKey: route.showKey,
        ...(route.episodeQueue ? { episodeQueue: route.episodeQueue } : {}),
      };
    }
    return route.showKey !== undefined
      ? { page: "relisten", showKey: route.showKey }
      : { page: "relisten" };
  }

  if ("showKey" in route) return { page: "relisten" };
  return null;
}

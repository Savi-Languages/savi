// Navigation (SV-22).
//
// Before this, App.tsx held a `useState<Route>` and prop-drilled `onOpen*` /
// `onBack` callbacks through five views. That worked while the app was one
// list plus its drill-downs; it stops working the moment Stats wants to say
// "you watched 40 minutes of Go! Live Your Way" and link to that show.
//
// Deliberately NOT react-router: it buys URL sync we have no use for (there
// are no deep links, and a Tauri webview's history is its own question), and
// costs a dependency plus a provider. A `useSyncExternalStore` singleton is
// ~40 lines and matches the pattern already used by appLang, audioSyncSettings,
// driveSyncStatus, and libraryRevision.

import { useSyncExternalStore } from "react";
import type { LibraryEpisode } from "./driveLibrary";

/** The five sidebar destinations. */
export type PageId = "relisten" | "reading" | "review" | "media" | "stats" | "settings";

/** Episode drill-downs own their back affordance and hide global navigation.
 * English reading retains the shell's reserved compact-player row. */
export type EpisodeView = "player" | "synthesis" | "takes" | "english";

export type Route =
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
  | { page: "reading"; bookId?: string; shows?: boolean; showKey?: string }
  | { page: "review" }
  /** The media selector (SV-30, split into Shows/Movies sub-tabs at SV-48):
   *  watchlist + simulation setup live in-page. */
  | { page: "media"; tab?: MediaTab }
  /** `browse` opens the word list, a drill-down of the Words tab's charts. */
  | { page: "stats"; tab?: StatsTab; browse?: boolean }
  | { page: "settings" };

export type StatsTab = "time" | "words";

/** The Media page's two sub-tabs (SV-48). */
export type MediaTab = "shows" | "movies";

export const PAGES: readonly PageId[] = ["relisten", "reading", "review", "media", "stats", "settings"];

export const PAGE_LABELS: Record<PageId, string> = {
  relisten: "Re-listen",
  reading: "Reading",
  review: "Review",
  media: "Media",
  stats: "Stats",
  settings: "Settings",
};

/** Is this route one of the full-bleed episode drill-downs? Those bypass the
 *  shell chrome entirely, which is what keeps the pre-SV-22 views untouched. */
export function isEpisodeView(route: Route): route is Extract<Route, { episode: LibraryEpisode }> {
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
  current: Pick<LibraryEpisode, "id" | "source">,
): {
  index: number;
  total: number;
  previous: LibraryEpisode | undefined;
  next: LibraryEpisode | undefined;
} | null {
  if (!queue?.length) return null;
  const index = queue.findIndex(
    (candidate) => candidate.id === current.id && candidate.source === current.source,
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
  // The word list is a drill-down of the Words charts, so it owes a way back
  // to them — the only non-Re-listen route that does.
  if (route.page === "stats") {
    return route.browse ? { page: "stats", tab: "words" } : null;
  }
  if (route.page === "reading") {
    if(route.bookId) return route.showKey ? {page:"reading",shows:true,showKey:route.showKey} : {page:"reading"};
    if(route.showKey) return {page:"reading",shows:true};
    return route.shows ? {page:"reading"} : null;
  }
  if (route.page !== "relisten") return null;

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

// ── The store ────────────────────────────────────────────────────────────

let current: Route = { page: "relisten" };
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

export function navigate(route: Route): void {
  current = route;
  emit();
}

/** Go back, or no-op at a root. */
export function goBack(): void {
  const target = backTarget(current);
  if (target) navigate(target);
}

export function getRoute(): Route {
  return current;
}

/** Reset to the landing route — called on sign-out so the next user doesn't
 *  land inside the previous one's episode. */
export function resetRoute(): void {
  current = { page: "relisten" };
  emit();
}

/** Register for route changes. Exported because `useSyncExternalStore` needs
 *  it and because it makes the store testable without a DOM. */
export function subscribeRoute(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useRoute(): Route {
  return useSyncExternalStore(subscribeRoute, getRoute, getRoute);
}

// Navigation (SV-22).
//
// Before this, App.tsx held a `useState<Route>` and prop-drilled `onOpen*` /
// `onBack` callbacks through five views. That worked while the app was one
// list plus its drill-downs; it stops working the moment Stats wants to say
// "you watched 40 minutes of Go! Live Your Way" and link to that show.
//
// Deliberately NOT react-router: a `useSyncExternalStore` singleton matches the
// pattern already used by appLang, audioSyncSettings, driveSyncStatus, and
// libraryRevision, and costs no dependency or provider.
//
// URLs (0.76.4). Every screen has its own PATH (`/relisten/show/<key>/episode/
// <id>`), mirrored into the browser history. Chrome on Android discards a
// backgrounded tab to reclaim memory, and reopening it reloads the page: with
// the route held only in memory that landed the listener on the home screen
// every time. The browser restores a discarded tab's URL, so the route now
// survives — and the phone's back gesture walks the app's own screens.
// Real paths rather than `#/...`: every host already answers unknown paths with
// index.html (Firebase's `**` rewrite, Vite's dev fallback, Tauri's asset
// resolver), and a hash route would collide with Supabase's `#access_token=`
// redirect the day a magic-link/OAuth login lands. App paths must never start
// with `/v2/`, `/assets/`, `/drive-audio`, or name a real file (`/sw.js`).
import { useSyncExternalStore } from "react";
import type { LibraryEpisode } from "./driveLibrary";
import { type Route, backTarget, isEpisodeView } from "./navigation/routes";
import {
  showToken,
  episodeTokens,
  parsePath,
  routeToPath,
  redactRoutePath,
} from "./navigation/paths";
export {
  type PageId,
  type EpisodeView,
  type ReviewSection,
  type ReadingEncounter,
  type Route,
  type StatsTab,
  type PendingEpisode,
  type MediaTab,
  PAGES,
  PAGE_LABELS,
  isEpisodeView,
  isReadingDocument,
  episodeNeighbors,
  backTarget,
} from "./navigation/routes";
export {
  isDriveFileToken,
  setRouteSalt,
  showToken,
  episodeToken,
  episodeTokens,
  routeToPath,
  parsePath,
  redactRoutePath,
} from "./navigation/paths";

// ── The store ────────────────────────────────────────────────────────────

/** Shows and episodes this session has opened, by URL token, so history
 *  back/forward to their URLs lands straight on them instead of re-resolving.
 */
const knownShows = new Map<string, string>();
const knownEpisodes = new Map<
  string,
  { episode: LibraryEpisode; episodeQueue?: LibraryEpisode[] }
>();

function remember(route: Route): void {
  if (route.page === "reading" && route.showKey !== undefined)
    knownShows.set(showToken(route.showKey), route.showKey);
  if (route.page !== "relisten") return;
  if ("showKey" in route && route.showKey !== undefined)
    knownShows.set(showToken(route.showKey), route.showKey);
  if ("episode" in route)
    for (const tok of episodeTokens(route.episode))
      knownEpisodes.set(tok, {
        episode: route.episode,
        episodeQueue: route.episodeQueue,
      });
}

/** A pending show/episode this session already holds becomes the real route. */
function hydrate(route: Route): Route {
  if (route.page === "reading" && route.pendingShow !== undefined) {
    const { pendingShow, ...rest } = route;
    const showKey = knownShows.get(pendingShow);
    // A cold session resolves the opaque token after its catalog has loaded.
    return showKey !== undefined ? { ...rest, showKey } : route;
  }
  if (route.page !== "relisten") return route;
  if ("pendingShow" in route) {
    const showKey = knownShows.get(route.pendingShow);
    return showKey !== undefined ? { page: "relisten", showKey } : route;
  }
  if ("pendingEpisode" in route) {
    const { token, view, showToken: showTok } = route.pendingEpisode;
    const remembered = knownEpisodes.get(token);
    const episode = remembered?.episode;
    const showKey = showTok !== undefined ? knownShows.get(showTok) : undefined;
    // Both halves must be known, or the back target would silently change.
    if (episode && (showTok === undefined || showKey !== undefined)) {
      return {
        page: "relisten",
        episode,
        view,
        ...(remembered?.episodeQueue
          ? { episodeQueue: remembered.episodeQueue }
          : {}),
        ...(showKey !== undefined ? { showKey } : {}),
      };
    }
  }
  return route;
}

/** The browser half, absent under node (tests) — the store then stays purely
 *  in memory, exactly as before URLs existed. */
function browser(): { location: Location; history: History } | null {
  if (typeof window === "undefined" || typeof history === "undefined")
    return null;
  return { location: window.location, history };
}

/** What we stamp into each history entry we create: the path of the entry
 *  beneath it, so `goBack` can tell when "back" in the app IS browser back. */
interface EntryState {
  saviPrev: string;
  searchResult?: number;
  searchOrigin?: number;
}

export interface SearchState {
  scope: string;
  query: string;
  filter: string;
  limit: number;
  scroll: number;
  unfamiliar?: boolean;
}

// Only opaque handles enter history. Queries stay in this session.
const searches = new Map<number, SearchState>();
let sequence = 0;
export function restoredSearch(scope: string) {
  const key = browser()?.history.state?.searchOrigin;
  const saved = searches.get(key);
  return saved?.scope === scope ? saved : undefined;
}
export function showingSearchResult(scope: string) {
  return searches.get(browser()?.history.state?.searchResult)?.scope === scope;
}
export function dismissSearch(scope: string) {
  if (restoredSearch(scope))
    searches.delete(browser()?.history.state.searchOrigin);
}
export function openSearchResult(search: SearchState, route: Route = current) {
  const b = browser();
  if (b) {
    const key = ++sequence;
    const here = b.location.pathname;
    try {
      const state = b.history.state;
      b.history.replaceState({ ...state, searchOrigin: key }, "");
      b.history.pushState(
        { saviPrev: here, searchResult: key },
        "",
        route === current ? b.location.href : routeToPath(route),
      );
      searches.delete(state?.searchOrigin);
      if (searches.size >= 12) searches.delete(searches.keys().next().value!);
      searches.set(key, search);
    } catch {
      if (route !== current) navigate(route);
      return;
    }
  }
  if (route !== current) navigate(route, { replace: true });
}

let current: Route = (() => {
  const b = browser();
  if (!b) return { page: "relisten" };
  const route = parsePath(b.location.pathname);
  // Canonicalise the address the app booted on (`/` → `/home`,
  // `/stats/time` → `/stats`), in place: a second entry for the same screen
  // would be a back press that does nothing.
  // Only the app's own paths (and `/`): an unknown path — the /qa/ harness, a
  // future static page — renders as the landing route but keeps its address.
  const canonical = routeToPath(route);
  const ownPath =
    b.location.pathname === "/" ||
    redactRoutePath(b.location.pathname) !== "/:other";
  if (ownPath && canonical !== b.location.pathname) {
    try {
      b.history.replaceState(
        b.history.state,
        "",
        canonical + b.location.search + b.location.hash,
      );
    } catch {
      // a host that refuses history writes still works in memory
    }
  }
  return route;
})();
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

if (typeof window !== "undefined") {
  // Browser back/forward (or the Android back gesture): the URL already
  // moved; follow it.
  window.addEventListener("popstate", () => {
    current = hydrate(parsePath(window.location.pathname));
    emit();
  });
}

export interface NavigateOptions {
  /** Replace the current history entry instead of adding one — for
   *  corrections (a resolved or vanished episode), not user navigation. */
  replace?: boolean;
}

export function navigate(route: Route, opts: NavigateOptions = {}): void {
  remember(route);
  route = hydrate(route);
  current = route;
  const b = browser();
  if (b) {
    const path = routeToPath(route);
    const here = b.location.pathname;
    if (path !== here) {
      try {
        if (opts.replace) {
          b.history.replaceState(b.history.state, "", path);
        } else {
          const state: EntryState = { saviPrev: here };
          b.history.pushState(state, "", path);
        }
      } catch {
        // A host that refuses history writes still navigates in memory.
      }
    }
  }
  emit();
}

export function readerOrigin() {
  const state = browser()?.history.state as Partial<EntryState> | null;
  const path = state?.saviPrev;
  if (path === "/home" || path === "/stats/saved") return path;
  return undefined;
}

/** Go back, or no-op at a root. When the entry beneath this one IS the back
 *  target, this is browser back — so the app's back button and the phone's
 *  back gesture agree and history doesn't grow. Otherwise (opened from a URL,
 *  nothing beneath) the target replaces this entry. */
export function goBack(): void {
  const history = browser()?.history;
  if (history && searches.has(history.state?.searchResult)) {
    history.back();
    return;
  }
  let target = backTarget(current);
  if (!target) return;
  const b = browser();
  const prev = (b?.history.state as Partial<EntryState> | null)?.saviPrev;
  if (
    current.page === "review" &&
    (current.section === "chat" || current.section === "scene-history") &&
    prev === "/review/immersion"
  )
    target = { page: "review", section: "immersion" };
  if (current.page === "settings" && current.privacy && prev) {
    const source = parsePath(prev);
    if (
      source.page === "reading" &&
      source.bookId &&
      routeToPath(source) === prev
    )
      target = hydrate(source);
  }
  const origin = readerOrigin();
  if (current.page === "reading" && current.bookId && origin) {
    target = parsePath(origin);
  }
  // A show can open either the reader or the player. Return to the exact
  // filter and scroll position that launched it, even after a page reload.
  const token =
    "showKey" in target && target.showKey !== undefined
      ? showToken(target.showKey)
      : "pendingShow" in target
        ? target.pendingShow
        : undefined;
  if (prev && token && !isEpisodeView(target)) {
    if (
      prev === `/relisten/show/${token}` ||
      prev === `/reading/shows/${token}`
    ) {
      target = hydrate(parsePath(prev));
    }
  }
  if (b && prev === routeToPath(target)) {
    // Update in memory now (keeps the episode object for synthesis → player);
    // the popstate that follows re-parses the same path.
    current = target;
    emit();
    b.history.back();
    return;
  }
  navigate(target, { replace: true });
}

export function getRoute(): Route {
  return current;
}

/** Reset to the landing route — called on sign-out so the next user doesn't
 *  land inside the previous one's episode. */
export function resetRoute(): void {
  searches.clear();
  knownEpisodes.clear();
  knownShows.clear();
  navigate({ page: "relisten" }, { replace: true });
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

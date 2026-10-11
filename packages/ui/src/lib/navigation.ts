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

/** The five sidebar destinations. */
export type PageId = "relisten" | "review" | "media" | "stats" | "settings";

/** Which drill-down of an episode is open. These render OUTSIDE the shell —
 *  they are full-bleed and own their own back affordance. */
export type EpisodeView = "player" | "synthesis" | "takes";

export type Route =
  /** The shows grid — the Re-listen landing. */
  | { page: "relisten" }
  /** One show's episodes, newest first. */
  | { page: "relisten"; showKey: string }
  /** An episode drill-down. */
  | { page: "relisten"; episode: LibraryEpisode; view: EpisodeView; showKey?: string }
  /** An episode drill-down reached by URL alone (a reload, a restored tab,
   *  history forward) whose episode object isn't loaded yet. App resolves it
   *  against the library and replaces it with the real route. */
  | { page: "relisten"; pendingEpisode: PendingEpisode }
  | { page: "review" }
  /** The media selector (SV-30, split into Shows/Movies sub-tabs at SV-48):
   *  watchlist + simulation setup live in-page. */
  | { page: "media"; tab?: MediaTab }
  /** `browse` opens the word list, a drill-down of the Words tab's charts. */
  | { page: "stats"; tab?: StatsTab; browse?: boolean }
  | { page: "settings" };

export type StatsTab = "time" | "words";

/** What a URL says about an episode before the library is loaded. */
export interface PendingEpisode {
  id: string;
  view: EpisodeView;
  showKey?: string;
}

/** The Media page's two sub-tabs (SV-48). */
export type MediaTab = "shows" | "movies";

export const PAGES: readonly PageId[] = ["relisten", "review", "media", "stats", "settings"];

export const PAGE_LABELS: Record<PageId, string> = {
  relisten: "Re-listen",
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
  if (route.page !== "relisten") return null;

  if ("pendingEpisode" in route) {
    const { showKey } = route.pendingEpisode;
    return showKey !== undefined ? { page: "relisten", showKey } : { page: "relisten" };
  }

  if (isEpisodeView(route)) {
    // Synthesis sits ON TOP of a still-playing player; leaving it must not
    // tear the audio down.
    if (route.view === "synthesis") {
      return { page: "relisten", episode: route.episode, view: "player", showKey: route.showKey };
    }
    return route.showKey !== undefined
      ? { page: "relisten", showKey: route.showKey }
      : { page: "relisten" };
  }

  if ("showKey" in route) return { page: "relisten" };
  return null;
}

// ── URLs ─────────────────────────────────────────────────────────────────

const VIEWS: readonly EpisodeView[] = ["player", "synthesis", "takes"];
const STATS_TABS: readonly StatsTab[] = ["time", "words"];
const MEDIA_TABS: readonly MediaTab[] = ["shows", "movies"];

/** One path segment. Episode ids and show keys hold `/`, `:` and spaces, so
 *  each is encoded whole — `/` becomes `%2F` and stays inside its segment. */
const seg = (v: string): string => encodeURIComponent(v);

function episodePath(id: string, view: EpisodeView, showKey?: string): string {
  const base = showKey !== undefined ? `/relisten/show/${seg(showKey)}` : "/relisten";
  return `${base}/episode/${seg(id)}${view === "player" ? "" : `/${view}`}`;
}

/** The path for a route. Pure; `parsePath` is its inverse. */
export function routeToPath(route: Route): string {
  switch (route.page) {
    case "relisten":
      if ("pendingEpisode" in route) {
        const p = route.pendingEpisode;
        return episodePath(p.id, p.view, p.showKey);
      }
      if ("episode" in route) return episodePath(route.episode.id, route.view, route.showKey);
      if ("showKey" in route) return `/relisten/show/${seg(route.showKey)}`;
      return "/relisten";
    case "review":
      return "/review";
    // A default tab is the bare page: `/media` and `/media/shows` are one
    // screen and must be one URL, or switching to it adds a history entry
    // that "back" walks through without anything changing.
    case "media":
      return route.tab && route.tab !== "shows" ? `/media/${route.tab}` : "/media";
    case "stats":
      if (route.browse) return "/stats/words/browse";
      return route.tab && route.tab !== "time" ? `/stats/${route.tab}` : "/stats";
    case "settings":
      return "/settings";
  }
}

/** The route a path names. Anything unrecognised — including `/` — is the
 *  landing page, so a stale or mistyped URL never strands the app. An episode
 *  comes back as `pendingEpisode`: a URL carries only its id. Pure. */
export function parsePath(pathname: string): Route {
  let parts: string[];
  try {
    parts = pathname
      .split("/")
      .filter((p) => p !== "")
      .map((p) => decodeURIComponent(p));
  } catch {
    return { page: "relisten" }; // malformed %-escape
  }
  const [head, ...rest] = parts;
  switch (head) {
    case "review":
      return { page: "review" };
    case "settings":
      return { page: "settings" };
    case "media": {
      const tab = rest[0] as MediaTab | undefined;
      return tab && tab !== "shows" && MEDIA_TABS.includes(tab) ? { page: "media", tab } : { page: "media" };
    }
    case "stats": {
      const tab = rest[0] as StatsTab | undefined;
      if (!tab || !STATS_TABS.includes(tab)) return { page: "stats" };
      if (tab === "words" && rest[1] === "browse") return { page: "stats", tab, browse: true };
      return tab === "time" ? { page: "stats" } : { page: "stats", tab };
    }
    case "relisten": {
      let i = 0;
      let showKey: string | undefined;
      if (rest[i] === "show" && rest[i + 1] !== undefined) {
        showKey = rest[i + 1];
        i += 2;
      }
      if (rest[i] === "episode" && rest[i + 1] !== undefined) {
        const id = rest[i + 1];
        const v = rest[i + 2] as EpisodeView | undefined;
        const view = v && VIEWS.includes(v) ? v : "player";
        return { page: "relisten", pendingEpisode: { id, view, ...(showKey !== undefined ? { showKey } : {}) } };
      }
      return showKey !== undefined ? { page: "relisten", showKey } : { page: "relisten" };
    }
    default:
      return { page: "relisten" };
  }
}

/**
 * The path with every user-specific segment replaced by a placeholder —
 * `/relisten/show/:show/episode/:episode` — for anything that leaves the
 * device. Show keys and episode ids carry show and episode TITLES, and
 * analytics may only carry codes (hard constraint #2). Anything not an app
 * route collapses to `/:other`, since an unknown path is unknown content. Pure.
 */
export function redactRoutePath(pathname: string): string {
  const head = pathname.split("/").filter((p) => p !== "")[0];
  if (head === undefined) return "/";
  if (head !== "relisten" && head !== "review" && head !== "media" && head !== "stats" && head !== "settings") {
    return "/:other";
  }
  const route = parsePath(pathname);
  if (route.page !== "relisten") return routeToPath(route);
  if ("pendingEpisode" in route) {
    const { view, showKey } = route.pendingEpisode;
    return `${showKey !== undefined ? "/relisten/show/:show" : "/relisten"}/episode/:episode${view === "player" ? "" : `/${view}`}`;
  }
  return "showKey" in route ? "/relisten/show/:show" : "/relisten";
}

// ── The store ────────────────────────────────────────────────────────────

/** Episodes this session has opened, by id, so history back/forward to an
 *  episode URL lands straight in the player instead of re-resolving. */
const knownEpisodes = new Map<string, LibraryEpisode>();

/** A pending episode this session already holds becomes the real route. */
function hydrate(route: Route): Route {
  if (route.page === "relisten" && "pendingEpisode" in route) {
    const { id, view, showKey } = route.pendingEpisode;
    const episode = knownEpisodes.get(id);
    if (episode) return { page: "relisten", episode, view, ...(showKey !== undefined ? { showKey } : {}) };
  }
  return route;
}

/** The browser half, absent under node (tests) — the store then stays purely
 *  in memory, exactly as before URLs existed. */
function browser(): { location: Location; history: History } | null {
  if (typeof window === "undefined" || typeof history === "undefined") return null;
  return { location: window.location, history };
}

/** What we stamp into each history entry we create: the path of the entry
 *  beneath it, so `goBack` can tell when "back" in the app IS browser back. */
interface EntryState {
  saviPrev: string;
}

let current: Route = (() => {
  const b = browser();
  if (!b) return { page: "relisten" };
  const route = parsePath(b.location.pathname);
  // Canonicalise the address the app booted on (`/` → `/relisten`,
  // `/stats/time` → `/stats`), in place: a second entry for the same screen
  // would be a back press that does nothing.
  // Only the app's own paths (and `/`): an unknown path — the /qa/ harness, a
  // future static page — renders as the landing route but keeps its address.
  const canonical = routeToPath(route);
  const ownPath = b.location.pathname === "/" || redactRoutePath(b.location.pathname) !== "/:other";
  if (ownPath && canonical !== b.location.pathname) {
    try {
      b.history.replaceState(b.history.state, "", canonical + b.location.search + b.location.hash);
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
  if ("episode" in route) knownEpisodes.set(route.episode.id, route.episode);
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

/** Go back, or no-op at a root. When the entry beneath this one IS the back
 *  target, this is browser back — so the app's back button and the phone's
 *  back gesture agree and history doesn't grow. Otherwise (opened from a URL,
 *  nothing beneath) the target replaces this entry. */
export function goBack(): void {
  const target = backTarget(current);
  if (!target) return;
  const b = browser();
  const prev = (b?.history.state as Partial<EntryState> | null)?.saviPrev;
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
  knownEpisodes.clear();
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

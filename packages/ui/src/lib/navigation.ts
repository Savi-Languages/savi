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
import {
  episodeKey,
  playerIdentity,
  type LibraryEpisode,
} from "./driveLibrary";
import { sha256Hex } from "./sha256";

/** Routes stay distinct so existing app links keep working. */
export type PageId =
  "home" | "relisten" | "reading" | "review" | "media" | "stats" | "settings";

/** Which drill-down of an episode is open. These render OUTSIDE the shell —
 *  they are full-bleed and own their own back affordance. */
export interface ReadingEncounter {
  index: number;
  text: string;
  listen: boolean;
  // In-memory reference only. A browser download has no daemon manifest.
  download?: { scope: string; id: string; audio: Blob };
}
export type EpisodeView = "player" | "synthesis" | "takes";

const REVIEW_SECTIONS = [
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
      bucket?: import("./types").Bucket;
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

// ── URLs ─────────────────────────────────────────────────────────────────
//
// A URL never carries a show key or an episode id: those hold show and
// episode TITLES (`Go Live Your Way/S01E15 Episode 15 - es - …`, folder
// names, `legacy-show:<name>`), and an address lands in browser history,
// address-bar suggestions, Chrome Sync (the user's Google account) and the
// back stack the next person on a shared device sees. Each segment is an
// opaque token instead, resolved back against the library (or this session's
// memory of what it opened):
//   - shows, and episodes with no Drive copy: a truncated, per-user salted
//     SHA-256 of the value;
//   - Drive episodes (0.76.9): the audio file's Drive id — opaque already,
//     and resolvable by itself (`episodeByDriveFile`) without listing the
//     whole library or hashing it. NOT the capture id: that is the platform
//     id or a title slug (`netflix_80209013`), i.e. what was watched.

const VIEWS: readonly EpisodeView[] = ["player", "synthesis", "takes"];
const STATS_TABS: readonly StatsTab[] = ["time", "words", "saved"];
const MEDIA_TABS: readonly MediaTab[] = ["shows", "movies"];
const TOKEN_RE = /^[0-9a-f]{16}$/;
/** A Reading book's id: a client-generated UUID (the cloud rejects anything
 *  else), so unlike a show key or capture id it says nothing about the book. */
const BOOK_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A Drive file id: URL-safe, and never 16 lowercase hex like a hash token. */
const DRIVE_TOKEN_RE = /^[A-Za-z0-9_-]{20,128}$/;

/** Is this episode token a Drive file id (vs a hashed token)? */
export function isDriveFileToken(token: string): boolean {
  return DRIVE_TOKEN_RE.test(token) && !TOKEN_RE.test(token);
}

/** Per-user salt (the signed-in user's id), so a token can't be reversed
 *  against a public catalogue — `show:netflix:80209013` is guessable, the
 *  same keyed by a user id is not — while staying stable across that user's
 *  own devices, which is what lets a URL reopen anywhere they're signed in. */
let routeSalt = "";

/** Set by the auth gate on sign-in ("" on sign-out). */
export function setRouteSalt(salt: string): void {
  routeSalt = salt;
}

/** 64 bits of SHA-256: opaque, URL-safe, and collision-free at library size. */
function routeToken(value: string): string {
  return sha256Hex(routeSalt ? `${routeSalt}\u0000${value}` : value).slice(
    0,
    16,
  );
}

/** The URL token for a show-grid key (`showGroups` key or `episode:<id>`). */
export function showToken(showKey: string): string {
  return routeToken(`show:${showKey}`);
}

/** The URL token for an episode: its audio file's Drive id when it is a Drive
 *  episode (see the URLs note above), else a hash of its DURABLE identity. */
type TokenEpisode = {
  id: string;
  captureId?: string | null;
  source?: string;
  drive?: { audioFileId?: string } | null;
};

export function episodeToken(episode: TokenEpisode): string {
  const fileId =
    episode.source === "drive" ? episode.drive?.audioFileId : undefined;
  if (fileId && isDriveFileToken(fileId)) return fileId;
  return hashedEpisodeToken(episode);
}

function hashedEpisodeToken(episode: TokenEpisode): string {
  return routeToken(`episode:${episodeKey(episode)}`);
}

/** Every token that names this episode. Links are made on different devices
 *  and versions: a hashed one (before 0.76.9, or from a device that has only
 *  the daemon copy) must still find the episode when this listing returns its
 *  Drive copy, and a Drive-id one must find it when its Drive copy is listed
 *  under any source. Both name the same durable identity. */
export function episodeTokens(episode: TokenEpisode): string[] {
  const tokens = [hashedEpisodeToken(episode)];
  const fileId = episode.drive?.audioFileId;
  if (fileId && isDriveFileToken(fileId)) tokens.unshift(fileId);
  return tokens;
}

function episodePath(
  token: string,
  view: EpisodeView,
  showTok?: string,
): string {
  const base =
    showTok !== undefined ? `/relisten/show/${showTok}` : "/relisten";
  return `${base}/episode/${token}${view === "player" ? "" : `/${view}`}`;
}

function readingPath(route: Extract<Route, { page: "reading" }>): string {
  // A show key holds the show's title: only its token may reach a URL.
  const showTok =
    route.showKey !== undefined ? showToken(route.showKey) : route.pendingShow;
  const base =
    showTok !== undefined
      ? `/reading/shows/${showTok}`
      : route.shows
        ? "/reading/shows"
        : "/reading";
  if (route.downloads) return "/reading/downloads";
  return route.bookId !== undefined ? `${base}/${route.bookId}` : base;
}

/** The path for a route. Pure; `parsePath` is its inverse up to resolution
 *  (it gives back tokens, which `hydrate` or the resolver turn into data). */
export function routeToPath(route: Route): string {
  switch (route.page) {
    case "home":
      return "/home";
    case "relisten":
      if ("pendingEpisode" in route) {
        const p = route.pendingEpisode;
        return episodePath(p.token, p.view, p.showToken);
      }
      if ("pendingShow" in route) return `/relisten/show/${route.pendingShow}`;
      if ("episode" in route) {
        return episodePath(
          episodeToken(route.episode),
          route.view,
          route.showKey !== undefined ? showToken(route.showKey) : undefined,
        );
      }
      if ("showKey" in route)
        return `/relisten/show/${showToken(route.showKey)}`;
      return "/relisten";
    case "reading":
      return readingPath(route);
    case "review":
      return route.section ? `/review/${route.section}` : "/review";
    // A default tab is the bare page: `/media` and `/media/shows` are one
    // screen and must be one URL, or switching to it adds a history entry
    // that "back" walks through without anything changing.
    case "media":
      if (route.picks) return "/media/picks";
      return route.tab && route.tab !== "shows"
        ? `/media/${route.tab}`
        : "/media";
    case "stats":
      if (route.browse)
        return "/stats/words/browse" + (route.bucket ? "/" + route.bucket : "");
      return route.tab && route.tab !== "time"
        ? `/stats/${route.tab}`
        : "/stats";
    case "settings":
      if (route.privacy) return "/settings/privacy";
      if (route.background) return "/settings/background";
      return route.drive
        ? "/settings/drive"
        : route.more
          ? "/settings/more"
          : "/settings";
  }
}

function parseReadingPath(rest: string[]): Route {
  if (rest[0] === "downloads") return { page: "reading", downloads: true };
  if (rest[0] !== "shows")
    return BOOK_ID_RE.test(rest[0] ?? "")
      ? { page: "reading", bookId: rest[0] }
      : { page: "reading" };
  if (!TOKEN_RE.test(rest[1] ?? "")) return { page: "reading", shows: true };
  const route = { page: "reading", shows: true, pendingShow: rest[1] } as const;
  return BOOK_ID_RE.test(rest[2] ?? "") ? { ...route, bookId: rest[2] } : route;
}

/** The route a path names. Anything unrecognised — including `/` and a
 *  malformed token — is the landing page, so a stale or mistyped URL never
 *  strands the app. Shows and episodes come back PENDING: a URL carries only
 *  their tokens. Pure. */
export function parsePath(pathname: string): Route {
  const parts = pathname.split("/").filter((p) => p !== "");
  const [head, ...rest] = parts;
  switch (head) {
    case undefined:
    case "home":
      return { page: "home" };
    case "reading":
      return parseReadingPath(rest);
    case "review": {
      const section = REVIEW_SECTIONS.find((value) => value === rest[0]);
      return section ? { page: "review", section } : { page: "review" };
    }
    case "settings":
      if (rest[0] === "background")
        return { page: "settings", background: true };
      if (rest[0] === "privacy") return { page: "settings", privacy: true };
      if (rest[0] === "drive") return { page: "settings", drive: true };
      return rest[0] === "more"
        ? { page: "settings", more: true }
        : { page: "settings" };
    case "media": {
      if (rest[0] === "picks") return { page: "media", picks: true };
      const tab = rest[0] as MediaTab | undefined;
      return tab && tab !== "shows" && MEDIA_TABS.includes(tab)
        ? { page: "media", tab }
        : { page: "media" };
    }
    case "stats": {
      const tab = rest[0] as StatsTab | undefined;
      if (!tab || !STATS_TABS.includes(tab)) return { page: "stats" };
      if (tab === "words" && rest[1] === "browse") {
        const bucket = rest[2];
        if (bucket === "known" || bucket === "word_box" || bucket === "new")
          return { page: "stats", tab, browse: true, bucket };
        return { page: "stats", tab, browse: true };
      }
      return tab === "time" ? { page: "stats" } : { page: "stats", tab };
    }
    case "relisten": {
      let i = 0;
      let showTok: string | undefined;
      if (rest[i] === "show") {
        if (!TOKEN_RE.test(rest[i + 1] ?? "")) return { page: "relisten" };
        showTok = rest[i + 1];
        i += 2;
      }
      if (rest[i] === "episode") {
        const tok = rest[i + 1] ?? "";
        if (!TOKEN_RE.test(tok) && !isDriveFileToken(tok)) {
          return showTok !== undefined
            ? { page: "relisten", pendingShow: showTok }
            : { page: "relisten" };
        }
        const v = rest[i + 2] as EpisodeView | undefined;
        const view = v && VIEWS.includes(v) ? v : "player";
        return {
          page: "relisten",
          pendingEpisode: {
            token: rest[i + 1],
            view,
            ...(showTok !== undefined ? { showToken: showTok } : {}),
          },
        };
      }
      return showTok !== undefined
        ? { page: "relisten", pendingShow: showTok }
        : { page: "relisten" };
    }
    default:
      return { page: "relisten" };
  }
}

/**
 * The path with every per-user segment replaced by a placeholder —
 * `/relisten/show/:show/episode/:episode` — for anything that leaves the
 * device. The tokens are opaque, but they are still stable per-user ids, and
 * analytics may only carry codes (hard constraint #2). Anything not an app
 * route collapses to `/:other`, since an unknown path is unknown content. Pure.
 */
export function redactRoutePath(pathname: string): string {
  const head = pathname.split("/").filter((p) => p !== "")[0];
  if (head === undefined) return "/";
  if (
    head !== "home" &&
    head !== "relisten" &&
    head !== "reading" &&
    head !== "review" &&
    head !== "media" &&
    head !== "stats" &&
    head !== "settings"
  ) {
    return "/:other";
  }
  const route = parsePath(pathname);
  if (route.page === "reading") {
    const base =
      route.pendingShow !== undefined
        ? "/reading/shows/:show"
        : route.shows
          ? "/reading/shows"
          : "/reading";
    return route.bookId !== undefined ? `${base}/:book` : base;
  }
  if (route.page !== "relisten") return routeToPath(route);
  if ("pendingEpisode" in route) {
    const { view, showToken: show } = route.pendingEpisode;
    const base = show !== undefined ? "/relisten/show/:show" : "/relisten";
    const tail = view === "player" ? "" : `/${view}`;
    return `${base}/episode/:episode${tail}`;
  }
  return "pendingShow" in route ? "/relisten/show/:show" : "/relisten";
}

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

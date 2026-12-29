import { episodeKey } from "../driveLibrary";
import { sha256Hex } from "../sha256";
import {
  type EpisodeView,
  type StatsTab,
  type MediaTab,
  type Route,
  REVIEW_SECTIONS,
} from "./routes";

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

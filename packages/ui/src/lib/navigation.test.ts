import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  backTarget,
  getRoute,
  goBack,
  isEpisodeView,
  navigate,
  PAGE_LABELS,
  PAGES,
  parsePath,
  resetRoute,
  routeToPath,
  subscribeRoute,
  type Route,
} from "./navigation";
import { pendingOutcome, resolvePendingEpisode } from "./episodeRoute";
import type { LibraryEpisode } from "./driveLibrary";

const episode = {
  id: "Go Live Your Way/S01E15",
  title: "S01E15",
  lang: "es",
  lineCount: 300,
  durationMs: 1_400_000,
  takeCount: 1,
  source: "daemon",
} as unknown as LibraryEpisode;

beforeEach(() => resetRoute());

describe("backTarget", () => {
  it("has no target at the shows grid", () => {
    expect(backTarget({ page: "relisten" })).toBeNull();
  });

  it("returns from a show's episodes to the shows grid", () => {
    expect(backTarget({ page: "relisten", showKey: "netflix:80209013" })).toEqual({
      page: "relisten",
    });
  });

  it("returns from the player to the show it came from", () => {
    expect(
      backTarget({ page: "relisten", episode, view: "player", showKey: "netflix:80209013" }),
    ).toEqual({ page: "relisten", showKey: "netflix:80209013" });
  });

  it("falls back to the grid when the player was opened without a show", () => {
    // e.g. followed from a Stats link rather than drilled into.
    expect(backTarget({ page: "relisten", episode, view: "player" })).toEqual({ page: "relisten" });
  });

  it("returns from synthesis to the PLAYER, not the list", () => {
    // Synthesis is an overlay on a still-mounted, still-playing player.
    // Sending it back to the list would tear the audio down mid-sentence.
    expect(
      backTarget({ page: "relisten", episode, view: "synthesis", showKey: "s1" }),
    ).toEqual({ page: "relisten", episode, view: "player", showKey: "s1" });
  });

  it("returns from takes to the show, not the player", () => {
    // Takes is a sibling of the player, not an overlay on it.
    expect(backTarget({ page: "relisten", episode, view: "takes", showKey: "s1" })).toEqual({
      page: "relisten",
      showKey: "s1",
    });
  });

  it("has no target on the other four pages", () => {
    for (const route of [
      { page: "review" },
      { page: "media" },
      { page: "stats" },
      { page: "settings" },
    ] as Route[]) {
      expect(backTarget(route)).toBeNull();
    }
  });
});

describe("isEpisodeView", () => {
  it("distinguishes drill-downs from list routes", () => {
    expect(isEpisodeView({ page: "relisten", episode, view: "player" })).toBe(true);
    expect(isEpisodeView({ page: "relisten" })).toBe(false);
    expect(isEpisodeView({ page: "relisten", showKey: "s1" })).toBe(false);
    expect(isEpisodeView({ page: "stats" })).toBe(false);
  });
});

describe("the route store", () => {
  it("starts at the shows grid", () => {
    expect(getRoute()).toEqual({ page: "relisten" });
  });

  it("notifies subscribers on navigate", () => {
    const seen: Route[] = [];
    const listener = vi.fn(() => seen.push(getRoute()));
    // Subscribe exactly the way useSyncExternalStore does.
    const unsub = subscribeRoute(listener);

    navigate({ page: "stats", tab: "words" });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(seen[0]).toEqual({ page: "stats", tab: "words" });

    unsub();
    navigate({ page: "review" });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("goBack walks the drill-down chain and stops at the root", () => {
    navigate({ page: "relisten", episode, view: "synthesis", showKey: "s1" });
    goBack();
    expect(getRoute()).toEqual({ page: "relisten", episode, view: "player", showKey: "s1" });
    goBack();
    expect(getRoute()).toEqual({ page: "relisten", showKey: "s1" });
    goBack();
    expect(getRoute()).toEqual({ page: "relisten" });
    goBack();
    // Already at a root — stays put rather than throwing or looping.
    expect(getRoute()).toEqual({ page: "relisten" });
  });

  it("goBack is a no-op on a top-level page", () => {
    navigate({ page: "stats" });
    goBack();
    expect(getRoute()).toEqual({ page: "stats" });
  });

  it("resetRoute returns to the landing page", () => {
    // Sign-out: the next user must not land inside the previous one's episode.
    navigate({ page: "relisten", episode, view: "player" });
    resetRoute();
    expect(getRoute()).toEqual({ page: "relisten" });
  });
});

describe("media navigation", () => {
  it("replaces the shows destination with media", () => {
    expect(PAGES).toContain("media");
    expect(PAGES).not.toContain("shows");
    expect(PAGE_LABELS.media).toBe("Media");
  });

  it("carries a sub-tab, defaulting to shows when absent", () => {
    const route: Route = { page: "media", tab: "movies" };
    expect(route.tab).toBe("movies");
    const bare: Route = { page: "media" };
    expect(bare.tab ?? "shows").toBe("shows");
  });
});

describe("URLs (routeToPath / parsePath)", () => {
  it("maps every screen to its own path and back", () => {
    const cases: [Route, string][] = [
      [{ page: "relisten" }, "/relisten"],
      [{ page: "relisten", showKey: "netflix:80209013" }, "/relisten/show/netflix%3A80209013"],
      [{ page: "review" }, "/review"],
      [{ page: "media" }, "/media"],
      [{ page: "media", tab: "movies" }, "/media/movies"],
      [{ page: "stats" }, "/stats"],
      [{ page: "stats", tab: "words" }, "/stats/words"],
      [{ page: "stats", tab: "words", browse: true }, "/stats/words/browse"],
      [{ page: "settings" }, "/settings"],
    ];
    for (const [route, path] of cases) {
      expect(routeToPath(route)).toBe(path);
      expect(parsePath(path)).toEqual(route);
    }
  });

  it("keeps an episode id with slashes and spaces inside ONE segment", () => {
    const route: Route = { page: "relisten", episode, view: "player", showKey: "netflix:80209013" };
    const path = routeToPath(route);
    expect(path).toBe("/relisten/show/netflix%3A80209013/episode/Go%20Live%20Your%20Way%2FS01E15");
    expect(parsePath(path)).toEqual({
      page: "relisten",
      pendingEpisode: { id: episode.id, view: "player", showKey: "netflix:80209013" },
    });
  });

  it("encodes the synthesis/takes drill-downs, and episodes opened without a show", () => {
    expect(routeToPath({ page: "relisten", episode, view: "synthesis" })).toBe(
      "/relisten/episode/Go%20Live%20Your%20Way%2FS01E15/synthesis",
    );
    expect(parsePath("/relisten/episode/x/takes")).toEqual({
      page: "relisten",
      pendingEpisode: { id: "x", view: "takes" },
    });
    // A pending route renders back to the same path (reload is idempotent).
    const pending: Route = { page: "relisten", pendingEpisode: { id: "a/b", view: "synthesis", showKey: "k" } };
    expect(parsePath(routeToPath(pending))).toEqual(pending);
  });

  it("gives a default tab no URL of its own — one screen, one history entry", () => {
    expect(routeToPath({ page: "stats", tab: "time" })).toBe("/stats");
    expect(routeToPath({ page: "media", tab: "shows" })).toBe("/media");
    expect(parsePath("/stats/time")).toEqual({ page: "stats" });
    expect(parsePath("/media/shows")).toEqual({ page: "media" });
    // Browse only exists under words.
    expect(parsePath("/stats/time/browse")).toEqual({ page: "stats" });
  });

  it("falls back to the landing page for anything unrecognised", () => {
    for (const path of ["/", "", "/nope", "/relisten/show", "/relisten/episode", "/%E0%A4%A"]) {
      expect(parsePath(path)).toEqual({ page: "relisten" });
    }
    expect(parsePath("/stats/bogus")).toEqual({ page: "stats" });
    expect(parsePath("/media/bogus")).toEqual({ page: "media" });
    expect(parsePath("/relisten/episode/x/bogus")).toEqual({
      page: "relisten",
      pendingEpisode: { id: "x", view: "player" },
    });
  });

  it("backs out of a pending episode to its show, or the grid", () => {
    expect(backTarget({ page: "relisten", pendingEpisode: { id: "x", view: "player", showKey: "s" } })).toEqual({
      page: "relisten",
      showKey: "s",
    });
    expect(backTarget({ page: "relisten", pendingEpisode: { id: "x", view: "player" } })).toEqual({
      page: "relisten",
    });
  });
});

describe("resolvePendingEpisode", () => {
  it("finds the episode by id and keeps the view and show", () => {
    expect(resolvePendingEpisode([episode], { id: episode.id, view: "synthesis", showKey: "s" })).toEqual({
      page: "relisten",
      episode,
      view: "synthesis",
      showKey: "s",
    });
  });

  it("is null when the episode is gone", () => {
    expect(resolvePendingEpisode([episode], { id: "deleted", view: "player" })).toBeNull();
  });
});

describe("pendingOutcome", () => {
  const pending = { id: "deleted", view: "player" as const, showKey: "s" };

  it("declares an episode gone only when every library source answered", () => {
    expect(pendingOutcome({ episodes: [episode], complete: true }, pending)).toEqual({ kind: "gone" });
  });

  it("treats absence from an INCOMPLETE listing as unavailable — the URL must survive", () => {
    // A restored tab on a flaky network: Drive failed to list. Bouncing to
    // the show would throw away the very place the URL exists to keep.
    expect(pendingOutcome({ episodes: [], complete: false }, pending)).toEqual({ kind: "unavailable" });
  });

  it("still opens a found episode from a partial listing", () => {
    expect(pendingOutcome({ episodes: [episode], complete: false }, { id: episode.id, view: "player" })).toEqual({
      kind: "found",
      route: { page: "relisten", episode, view: "player" },
    });
  });
});

/** A minimal browser: one tab's session history plus popstate, enough to
 *  drive the navigation module the way Chrome does. */
function fakeBrowser(initialPath: string) {
  const entries: { state: unknown; path: string }[] = [{ state: null, path: initialPath }];
  let index = 0;
  const popListeners: (() => void)[] = [];
  const fireLater = () => queueMicrotask(() => popListeners.forEach((l) => l()));
  const history = {
    get state() {
      return entries[index].state;
    },
    get length() {
      return entries.length;
    },
    pushState(state: unknown, _t: string, path: string) {
      entries.splice(index + 1);
      entries.push({ state, path });
      index++;
    },
    replaceState(state: unknown, _t: string, path: string) {
      entries[index] = { state, path };
    },
    back() {
      if (index > 0) {
        index--;
        fireLater();
      }
    },
    forward() {
      if (index < entries.length - 1) {
        index++;
        fireLater();
      }
    },
  };
  const window = {
    location: {
      get pathname() {
        return entries[index].path.split(/[?#]/)[0];
      },
      get search() {
        const m = /\?[^#]*/.exec(entries[index].path);
        return m ? m[0] : "";
      },
      get hash() {
        const m = /#.*/.exec(entries[index].path);
        return m ? m[0] : "";
      },
    },
    addEventListener(type: string, l: () => void) {
      if (type === "popstate") popListeners.push(l);
    },
  };
  return { window, history, entries: () => entries.map((e) => e.path), index: () => index };
}

async function loadWithBrowser(path: string) {
  vi.resetModules();
  const b = fakeBrowser(path);
  vi.stubGlobal("window", b.window);
  vi.stubGlobal("history", b.history);
  const nav = await import("./navigation");
  return { nav, b };
}

describe("the route store in a browser", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("starts on the screen the URL names — a restored tab keeps its place", async () => {
    const { nav } = await loadWithBrowser("/stats/words");
    expect(nav.getRoute()).toEqual({ page: "stats", tab: "words" });
  });

  it("canonicalises the boot URL in place, keeping query and fragment", async () => {
    const root = await loadWithBrowser("/");
    expect(root.b.entries()).toEqual(["/relisten"]);
    const time = await loadWithBrowser("/stats/time?x=1#y");
    expect(time.b.entries()).toEqual(["/stats?x=1#y"]);
    expect(time.nav.getRoute()).toEqual({ page: "stats" });
  });

  it("leaves an address that isn't the app's alone (e.g. the /qa/ harness)", async () => {
    const { b } = await loadWithBrowser("/qa/");
    expect(b.entries()).toEqual(["/qa/"]);
  });

  it("a default tab adds no history entry: /stats and its time tab are one screen", async () => {
    const { nav, b } = await loadWithBrowser("/stats");
    nav.navigate({ page: "stats", tab: "time" });
    expect(b.entries()).toEqual(["/stats"]);
  });

  it("restores an episode URL as a pending episode", async () => {
    const { nav } = await loadWithBrowser("/relisten/show/s1/episode/Go%20Live%20Your%20Way%2FS01E15");
    expect(nav.getRoute()).toEqual({
      page: "relisten",
      pendingEpisode: { id: "Go Live Your Way/S01E15", view: "player", showKey: "s1" },
    });
  });

  it("pushes a history entry per screen, and replace corrects in place", async () => {
    const { nav, b } = await loadWithBrowser("/relisten");
    nav.navigate({ page: "relisten", showKey: "s1" });
    nav.navigate({ page: "relisten", episode, view: "player", showKey: "s1" });
    expect(b.entries()).toEqual([
      "/relisten",
      "/relisten/show/s1",
      "/relisten/show/s1/episode/Go%20Live%20Your%20Way%2FS01E15",
    ]);
    nav.navigate({ page: "relisten", showKey: "s1" }, { replace: true });
    expect(b.entries()).toHaveLength(3);
    // Navigating to where we already are adds nothing.
    nav.navigate({ page: "relisten", showKey: "s1" });
    expect(b.entries()).toHaveLength(3);
  });

  it("browser back (the phone's back gesture) follows the URL", async () => {
    const { nav, b } = await loadWithBrowser("/relisten");
    nav.navigate({ page: "relisten", showKey: "s1" });
    nav.navigate({ page: "relisten", episode, view: "player", showKey: "s1" });
    b.history.back();
    await Promise.resolve();
    expect(nav.getRoute()).toEqual({ page: "relisten", showKey: "s1" });
    // Forward again lands straight in the player: the episode is known.
    b.history.forward();
    await Promise.resolve();
    expect(nav.getRoute()).toEqual({ page: "relisten", episode, view: "player", showKey: "s1" });
  });

  it("the app's back button IS browser back when the entry beneath is the target", async () => {
    const { nav, b } = await loadWithBrowser("/relisten");
    nav.navigate({ page: "relisten", showKey: "s1" });
    nav.navigate({ page: "relisten", episode, view: "player", showKey: "s1" });
    nav.navigate({ page: "relisten", episode, view: "synthesis", showKey: "s1" });
    nav.goBack();
    // In memory at once — the player keeps its episode object…
    expect(nav.getRoute()).toEqual({ page: "relisten", episode, view: "player", showKey: "s1" });
    await Promise.resolve();
    // …and history moved back rather than growing.
    expect(b.index()).toBe(2);
    expect(nav.getRoute()).toEqual({ page: "relisten", episode, view: "player", showKey: "s1" });
  });

  it("back from a deep link with nothing beneath replaces, so history doesn't grow", async () => {
    const { nav, b } = await loadWithBrowser("/relisten/show/s1/episode/x");
    nav.navigate({ page: "relisten", episode: { ...episode, id: "x" } as LibraryEpisode, view: "player", showKey: "s1" }, {
      replace: true,
    });
    nav.goBack();
    expect(nav.getRoute()).toEqual({ page: "relisten", showKey: "s1" });
    expect(b.entries()).toEqual(["/relisten/show/s1"]);
  });

  it("resetRoute (sign-out) returns to the landing page without a new entry", async () => {
    const { nav, b } = await loadWithBrowser("/settings");
    nav.resetRoute();
    expect(nav.getRoute()).toEqual({ page: "relisten" });
    expect(b.entries()).toEqual(["/relisten"]);
  });
});

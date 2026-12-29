import { episode, SHOW_KEY, S, E } from "./navigation.testFixtures";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  backTarget,
  getRoute,
  navigate,
  parsePath,
  routeToPath,
} from "./navigation";

/** A minimal browser: one tab's session history plus popstate, enough to
 *  drive the navigation module the way Chrome does. */
function fakeBrowser(initialPath: string) {
  const entries: { state: unknown; path: string }[] = [
    { state: null, path: initialPath },
  ];
  let index = 0;
  const popListeners: (() => void)[] = [];
  const fireLater = () =>
    queueMicrotask(() => popListeners.forEach((l) => l()));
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
    replaceState(state: unknown, _t: string, path = entries[index].path) {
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
      get href() {
        return entries[index].path;
      },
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
  return {
    window,
    history,
    entries: () => entries.map((e) => e.path),
    index: () => index,
  };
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
  it("restores search on Back and hides it on Forward", async () => {
    const { nav, b } = await loadWithBrowser("/home");
    const saved = {
      scope: "alice",
      query: "private phrase",
      filter: "Lines",
      limit: 25,
      scroll: 140,
    };
    nav.openSearchResult(saved);
    expect(nav.showingSearchResult("alice")).toBe(true);
    expect(JSON.stringify(b.history.state)).not.toContain(saved.query);
    b.history.back();
    await Promise.resolve();
    expect(nav.restoredSearch("bob")).toBeUndefined();
    expect(nav.restoredSearch("alice")).toEqual(saved);
    b.history.forward();
    await Promise.resolve();
    expect(nav.showingSearchResult("alice")).toBe(true);
    expect(nav.restoredSearch("alice")).toBeUndefined();
    b.history.back();
    await Promise.resolve();
    nav.dismissSearch("alice");
    b.history.forward();
    await Promise.resolve();
    expect(nav.showingSearchResult("alice")).toBe(false);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it(
    "starts on the screen the URL names " + "— a restored tab keeps its place",
    async () => {
      const { nav } = await loadWithBrowser("/stats/words");
      expect(nav.getRoute()).toEqual({ page: "stats", tab: "words" });
    },
  );

  it(
    "canonicalises the boot URL in place, " + "keeping query and fragment",
    async () => {
      const root = await loadWithBrowser("/");
      expect(root.b.entries()).toEqual(["/home"]);
      expect(parsePath("/home")).toEqual({ page: "home" });
      const time = await loadWithBrowser("/stats/time?x=1#y");
      expect(time.b.entries()).toEqual(["/stats?x=1#y"]);
      expect(time.nav.getRoute()).toEqual({ page: "stats" });
    },
  );

  it(
    "leaves an address that isn't the " + "app's alone (e.g. the /qa/ harness)",
    async () => {
      const { b } = await loadWithBrowser("/qa/");
      expect(b.entries()).toEqual(["/qa/"]);
    },
  );

  it(
    "a default tab adds no history entry: " +
      "/stats and its time tab are one screen",
    async () => {
      const { nav, b } = await loadWithBrowser("/stats");
      nav.navigate({ page: "stats", tab: "time" });
      expect(b.entries()).toEqual(["/stats"]);
    },
  );

  it(
    "returns from privacy to the " + "same book and retains its entry page",
    async () => {
      const { nav } = await loadWithBrowser("/home");
      const bookId = "11111111-1111-4111-8111-111111111111";
      nav.navigate({ page: "reading", bookId });
      nav.navigate({ page: "settings", privacy: true });
      nav.goBack();
      expect(nav.getRoute()).toMatchObject({ page: "reading", bookId });
      nav.goBack();
      expect(nav.getRoute()).toEqual({ page: "home" });
    },
  );

  it.each(["/home", "/stats/saved"])(
    "returns to %s from the reader",
    async (path) => {
      const { nav } = await loadWithBrowser(path);
      nav.navigate({
        page: "reading",
        bookId: "11111111-1111-4111-8111-111111111111",
      });
      expect(nav.readerOrigin()).toBe(path);
      nav.goBack();
      expect(nav.routeToPath(nav.getRoute())).toBe(path);
    },
  );

  it("returns to the original show when the study mode changes", async () => {
    const { nav, b } = await loadWithBrowser("/relisten");
    expect(nav.PAGES.map((id) => nav.PAGE_LABELS[id])).toEqual([
      "Home",
      "Library",
      "Review",
      "Stats",
      "Settings",
    ]);
    nav.navigate({ page: "relisten", showKey: SHOW_KEY });
    nav.navigate({
      page: "reading",
      showKey: SHOW_KEY,
      bookId: "11111111-1111-4111-8111-111111111111",
    });
    nav.goBack();
    expect(nav.getRoute()).toEqual({ page: "relisten", showKey: SHOW_KEY });
    expect(b.entries()).toHaveLength(3);
    nav.goBack();
    expect(nav.getRoute()).toEqual({ page: "relisten" });
  });

  it("restores a show/episode URL as pending tokens", async () => {
    const { nav } = await loadWithBrowser(`/relisten/show/${S}/episode/${E}`);
    expect(nav.getRoute()).toEqual({
      page: "relisten",
      pendingEpisode: { token: E, view: "player", showToken: S },
    });
  });

  it(
    "pushes a history entry per drill-down, " + "and replace corrects in place",
    async () => {
      const { nav, b } = await loadWithBrowser("/relisten");
      nav.navigate({ page: "relisten", showKey: SHOW_KEY });
      nav.navigate({
        page: "relisten",
        episode,
        view: "player",
        showKey: SHOW_KEY,
      });
      expect(b.entries()).toEqual([
        "/relisten",
        `/relisten/show/${S}`,
        `/relisten/show/${S}/episode/${E}`,
      ]);
      nav.navigate({ page: "relisten", showKey: SHOW_KEY }, { replace: true });
      expect(b.entries()).toHaveLength(3);
      // Navigating to where we already are adds nothing.
      nav.navigate({ page: "relisten", showKey: SHOW_KEY });
      expect(b.entries()).toHaveLength(3);
    },
  );

  it(
    "tab switches replace — Back " + "never walks through visited tabs",
    async () => {
      const { nav, b } = await loadWithBrowser("/relisten");
      nav.navigate({ page: "stats" }, { replace: true });
      nav.navigate({ page: "stats", tab: "words" }, { replace: true });
      nav.navigate({ page: "media" }, { replace: true });
      expect(b.entries()).toEqual(["/media"]);
    },
  );

  it(
    "browser back (the phone's back gesture) follows the URL, " +
      "back to known data",
    async () => {
      const { nav, b } = await loadWithBrowser("/relisten");
      nav.navigate({ page: "relisten", showKey: SHOW_KEY });
      nav.navigate({
        page: "relisten",
        episode,
        view: "player",
        showKey: SHOW_KEY,
      });
      b.history.back();
      await Promise.resolve();
      // The token resolves from this session's memory — no library round trip.
      expect(nav.getRoute()).toEqual({ page: "relisten", showKey: SHOW_KEY });
      b.history.forward();
      await Promise.resolve();
      expect(nav.getRoute()).toEqual({
        page: "relisten",
        episode,
        view: "player",
        showKey: SHOW_KEY,
      });
    },
  );

  it(
    "the app's back button IS browser back " +
      "when the entry beneath is the target",
    async () => {
      const { nav, b } = await loadWithBrowser("/relisten");
      nav.navigate({ page: "relisten", showKey: SHOW_KEY });
      nav.navigate({
        page: "relisten",
        episode,
        view: "player",
        showKey: SHOW_KEY,
      });
      nav.navigate({
        page: "relisten",
        episode,
        view: "synthesis",
        showKey: SHOW_KEY,
      });
      nav.goBack();
      // In memory at once — the player keeps its episode object…
      expect(nav.getRoute()).toEqual({
        page: "relisten",
        episode,
        view: "player",
        showKey: SHOW_KEY,
      });
      await Promise.resolve();
      // …and history moved back rather than growing.
      expect(b.index()).toBe(2);
      expect(nav.getRoute()).toEqual({
        page: "relisten",
        episode,
        view: "player",
        showKey: SHOW_KEY,
      });
    },
  );

  it(
    "back from a deep link with nothing beneath replaces, " +
      "so history doesn't grow",
    async () => {
      const { nav, b } = await loadWithBrowser(
        `/relisten/show/${S}/episode/${E}`,
      );
      nav.navigate(
        { page: "relisten", episode, view: "player", showKey: SHOW_KEY },
        { replace: true },
      );
      nav.goBack();
      expect(nav.getRoute()).toEqual({ page: "relisten", showKey: SHOW_KEY });
      expect(b.entries()).toEqual([`/relisten/show/${S}`]);
    },
  );

  it(
    "forgets what it opened on sign-out: the " +
      "next user's back stack resolves nothing",
    async () => {
      const { nav, b } = await loadWithBrowser("/relisten");
      nav.navigate({ page: "relisten", showKey: SHOW_KEY });
      nav.resetRoute();
      b.history.back();
      await Promise.resolve();
      b.history.forward();
      await Promise.resolve();
      expect(nav.getRoute()).toEqual({ page: "relisten" });
    },
  );

  it(
    "resetRoute (sign-out) returns to the " +
      "landing page without a new entry",
    async () => {
      const { nav, b } = await loadWithBrowser("/settings");
      nav.resetRoute();
      expect(nav.getRoute()).toEqual({ page: "relisten" });
      expect(b.entries()).toEqual(["/relisten"]);
    },
  );
});

it("preserves episode continuation through Synthesis and history", () => {
  const episodeQueue = [episode, { ...episode, id: "next" }];
  const route = {
    page: "relisten",
    view: "synthesis",
    episode,
    episodeQueue,
  } as const;
  navigate(route);
  expect(backTarget(route)).toMatchObject({ view: "player", episodeQueue });
  navigate(parsePath(routeToPath({ ...route, view: "player" })));
  expect(getRoute()).toMatchObject({ view: "player", episodeQueue });
});

it("round trips the reader privacy destination", () => {
  const route = { page: "settings", privacy: true } as const;
  expect(routeToPath(route)).toBe("/settings/privacy");
  expect(parsePath("/settings/privacy")).toEqual(route);
  expect(backTarget(route)).toEqual({ page: "settings" });
});

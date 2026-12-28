import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  backTarget,
  episodeNeighbors,
  getRoute,
  goBack,
  isEpisodeView,
  isReadingDocument,
  navigate,
  PAGE_LABELS,
  PAGES,
  episodeToken,
  isDriveFileToken,
  parsePath,
  redactRoutePath,
  resetRoute,
  routeToPath,
  setRouteSalt,
  showToken,
  subscribeRoute,
  type Route,
} from "./navigation";
import { candidateShowKeys, pendingOutcome } from "./episodeRoute";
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
  it("restores each review section and returns to the review menu", () => {
    for (const section of ["episodes", "flashcards", "immersion", "chat"]) {
      const path = "/review/" + section;
      const route = parsePath(path);
      expect(routeToPath(route)).toBe(path);
      expect(backTarget(route)).toEqual({ page: "review" });
    }
    expect(parsePath("/review/unknown")).toEqual({ page: "review" });
  });
  it("has no target at the shows grid", () => {
    expect(backTarget({ page: "relisten" })).toBeNull();
  });

  it("returns from a show's episodes to the shows grid", () => {
    expect(
      backTarget({ page: "relisten", showKey: "netflix:80209013" }),
    ).toEqual({
      page: "relisten",
    });
  });

  it("returns from the player to the show it came from", () => {
    expect(
      backTarget({
        page: "relisten",
        episode,
        view: "player",
        showKey: "netflix:80209013",
      }),
    ).toEqual({ page: "relisten", showKey: "netflix:80209013" });
  });

  it("falls back to the grid when the player was opened without a show", () => {
    // e.g. followed from a Stats link rather than drilled into.
    expect(backTarget({ page: "relisten", episode, view: "player" })).toEqual({
      page: "relisten",
    });
  });

  it("returns from synthesis to the PLAYER, not the list", () => {
    // Synthesis is an overlay on a still-mounted, still-playing player.
    // Sending it back to the list would tear the audio down mid-sentence.
    expect(
      backTarget({
        page: "relisten",
        episode,
        view: "synthesis",
        showKey: "s1",
      }),
    ).toEqual({ page: "relisten", episode, view: "player", showKey: "s1" });
  });

  it("keeps neighboring episodes when closing synthesis", () => {
    const episodeQueue = [episode];
    expect(
      backTarget({
        page: "relisten",
        episode,
        view: "synthesis",
        showKey: "s1",
        episodeQueue,
      }),
    ).toEqual({
      page: "relisten",
      episode,
      view: "player",
      showKey: "s1",
      episodeQueue,
    });
  });

  it("returns from takes to the show, not the player", () => {
    // Takes is a sibling of the player, not an overlay on it.
    expect(
      backTarget({ page: "relisten", episode, view: "takes", showKey: "s1" }),
    ).toEqual({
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
    expect(isEpisodeView({ page: "relisten", episode, view: "player" })).toBe(
      true,
    );
    expect(isEpisodeView({ page: "relisten" })).toBe(false);
    expect(isEpisodeView({ page: "relisten", showKey: "s1" })).toBe(false);
    expect(isEpisodeView({ page: "stats" })).toBe(false);
  });
});

describe("isReadingDocument", () => {
  it("reserves playback chrome only for an open reading document", () => {
    expect(
      isReadingDocument({ page: "reading", bookId: "antihero-s01e01" }),
    ).toBe(true);
    expect(isReadingDocument({ page: "reading" })).toBe(false);
    expect(isReadingDocument({ page: "reading", shows: true })).toBe(false);
    expect(isReadingDocument({ page: "relisten" })).toBe(false);
  });
});

describe("episodeNeighbors", () => {
  const older = { ...episode, id: "Go Live Your Way/S01E14", title: "S01E14" };
  const newer = { ...episode, id: "Go Live Your Way/S01E16", title: "S01E16" };

  it("steps through the playback queue in season and episode order", () => {
    expect(episodeNeighbors([older, episode, newer], episode)).toEqual({
      index: 1,
      total: 3,
      previous: older,
      next: newer,
    });
  });

  it(
    "matches both id and source so a synced copy cannot select the wrong " +
      "row",
    () => {
      const driveCopy = { ...episode, source: "drive" as const };
      expect(episodeNeighbors([driveCopy, newer], episode)).toBeNull();
    },
  );

  it("reports queue boundaries without wrapping into the wrong episode", () => {
    expect(episodeNeighbors([older, episode, newer], older)).toEqual({
      index: 0,
      total: 3,
      previous: undefined,
      next: episode,
    });
    expect(episodeNeighbors([older, episode, newer], newer)).toEqual({
      index: 2,
      total: 3,
      previous: episode,
      next: undefined,
    });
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
    expect(getRoute()).toEqual({
      page: "relisten",
      episode,
      view: "player",
      showKey: "s1",
    });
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
  it("keeps Media links but hides the tab", () => {
    expect(PAGES).not.toContain("media");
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

const SHOW_KEY = "Go Live Your Way";
const S = showToken(SHOW_KEY);
const E = episodeToken(episode);

describe("URLs (routeToPath / parsePath)", () => {
  it(
    "a Reading show's title never reaches its URL, and analytics sees only " +
      "placeholders",
    () => {
      const book = "11111111-1111-4111-8111-111111111111";
      const path = routeToPath({
        page: "reading",
        shows: true,
        showKey: "My Private Show",
      });
      expect(path).toMatch(/^\/reading\/shows\/[0-9a-f]{16}$/);
      expect(routeToPath({ page: "reading", shows: true })).toBe(
        "/reading/shows",
      );
      expect(parsePath("/reading/shows")).toEqual({
        page: "reading",
        shows: true,
      });
      const token = path.split("/")[3];
      expect(parsePath(path)).toEqual({
        page: "reading",
        shows: true,
        pendingShow: token,
      });
      expect(parsePath(`${path}/${book}`)).toEqual({
        page: "reading",
        shows: true,
        pendingShow: token,
        bookId: book,
      });
      expect(routeToPath(parsePath(`${path}/${book}`))).toBe(`${path}/${book}`);
      expect(redactRoutePath(path)).toBe("/reading/shows/:show");
      expect(redactRoutePath(`${path}/${book}`)).toBe(
        "/reading/shows/:show/:book",
      );
      expect(parsePath("/reading/shows/My%20Private%20Show")).toEqual({
        page: "reading",
        shows: true,
      });
    },
  );

  it(
    "a malformed Reading book id is the Reading library, and never reaches " +
      "analytics",
    () => {
      expect(parsePath("/reading/My%20Private%20Book")).toEqual({
        page: "reading",
      });
      expect(redactRoutePath("/reading")).toBe("/reading");
      expect(
        redactRoutePath("/reading/11111111-1111-4111-8111-111111111111"),
      ).toBe("/reading/:book");
      expect(redactRoutePath("/reading/My%20Private%20Book")).toBe("/reading");
    },
  );

  it("maps every fixed screen to its own path and back", () => {
    const cases: [Route, string][] = [
      [{ page: "relisten" }, "/relisten"],
      [{ page: "reading" }, "/reading"],
      [
        { page: "reading", bookId: "11111111-1111-4111-8111-111111111111" },
        "/reading/11111111-1111-4111-8111-111111111111",
      ],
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

  it(
    "never puts a show key or episode " + "id in the URL — only opaque tokens",
    () => {
      // Show keys and ids carry TITLES; a URL lands in browser history, Chrome
      // Sync and the next user's back stack.
      const path = routeToPath({
        page: "relisten",
        episode,
        view: "player",
        showKey: SHOW_KEY,
      });
      expect(path).toBe(`/relisten/show/${S}/episode/${E}`);
      expect(path).toMatch(
        /^\/relisten\/show\/[0-9a-f]{16}\/episode\/[0-9a-f]{16}$/,
      );
      expect(path).not.toMatch(/Go|Live|S01E15/);
      expect(routeToPath({ page: "relisten", showKey: SHOW_KEY })).toBe(
        `/relisten/show/${S}`,
      );
    },
  );

  it(
    "parses tokens back as PENDING routes " + "(resolved against the library)",
    () => {
      expect(parsePath(`/relisten/show/${S}`)).toEqual({
        page: "relisten",
        pendingShow: S,
      });
      expect(parsePath(`/relisten/show/${S}/episode/${E}/synthesis`)).toEqual({
        page: "relisten",
        pendingEpisode: { token: E, view: "synthesis", showToken: S },
      });
      expect(parsePath(`/relisten/episode/${E}/takes`)).toEqual({
        page: "relisten",
        pendingEpisode: { token: E, view: "takes" },
      });
      // A pending route renders back to the same path (reload is idempotent).
      const pending: Route = {
        page: "relisten",
        pendingEpisode: { token: E, view: "synthesis", showToken: S },
      };
      expect(parsePath(routeToPath(pending))).toEqual(pending);
    },
  );

  it(
    "salts tokens per user: stable for one user, " +
      "different for another, not reversible from a public id",
    () => {
      try {
        setRouteSalt("user-a");
        const a1 = showToken("netflix:80209013");
        // stable across the user's devices
        expect(showToken("netflix:80209013")).toBe(a1);
        setRouteSalt("user-b");
        expect(showToken("netflix:80209013")).not.toBe(a1);
        setRouteSalt("");
        // the unsalted catalogue guess misses
        expect(showToken("netflix:80209013")).not.toBe(a1);
      } finally {
        setRouteSalt("");
      }
    },
  );

  it(
    "without a Drive file id, " +
      "an episode token hashes its DURABLE identity: a daemon row and a " +
      "Drive row of it share one",
    () => {
      const local = { ...episode, captureId: "cap-9" } as LibraryEpisode;
      const driveCopy = {
        ...episode,
        id: "Go Live Your Way/S01E15 (1)",
        captureId: "cap-9",
        source: "drive",
      } as unknown as LibraryEpisode;
      expect(episodeToken(local)).toBe(episodeToken(driveCopy));
      expect(episodeToken(local)).not.toBe(episodeToken(episode));
    },
  );

  it(
    "a Drive episode's URL carries its audio file's Drive id — opaque, " +
      "and resolvable without the library",
    () => {
      const driveEp = {
        ...episode,
        // title/catalogue-bearing: must never reach a URL
        captureId: "netflix_80209013",
        source: "drive",
        drive: { audioFileId: "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456" },
      } as unknown as LibraryEpisode;
      expect(episodeToken(driveEp)).toBe("1AbCdEfGhIjKlMnOpQrStUvWxYz0123456");
      const path = routeToPath({
        page: "relisten",
        episode: driveEp,
        view: "player",
        showKey: SHOW_KEY,
      });
      expect(path).toBe(
        `/relisten/show/${S}/episode/1AbCdEfGhIjKlMnOpQrStUvWxYz0123456`,
      );
      expect(path).not.toContain("80209013");
      expect(parsePath(path)).toMatchObject({
        pendingEpisode: {
          token: "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456",
          view: "player",
          showToken: S,
        },
      });
    },
  );

  it("a daemon-only episode (no Drive copy) keeps a hashed token", () => {
    const local = {
      ...episode,
      captureId: "netflix_80209013",
    } as LibraryEpisode;
    expect(episodeToken(local)).toMatch(/^[0-9a-f]{16}$/);
  });

  it(
    "parses old hashed episode links, " + "and rejects tokens that are neither",
    () => {
      expect(parsePath(`/relisten/episode/${E}`)).toMatchObject({
        pendingEpisode: { token: E },
      });
      expect(isDriveFileToken(E)).toBe(false);
      expect(isDriveFileToken("1AbCdEfGhIjKlMnOpQrStUvWxYz0123456")).toBe(true);
      for (const bad of [
        "short",
        "has space in it here!!",
        "a/b",
        "x".repeat(200),
      ]) {
        expect(
          parsePath(`/relisten/episode/${encodeURIComponent(bad)}`),
        ).toEqual({ page: "relisten" });
      }
    },
  );

  it(
    "gives a default tab no URL of its own — one screen, " +
      "one history entry",
    () => {
      expect(routeToPath({ page: "stats", tab: "time" })).toBe("/stats");
      expect(routeToPath({ page: "media", tab: "shows" })).toBe("/media");
      expect(parsePath("/stats/time")).toEqual({ page: "stats" });
      expect(parsePath("/media/shows")).toEqual({ page: "media" });
      expect(parsePath("/stats/time/browse")).toEqual({ page: "stats" });
    },
  );

  it(
    "falls back to the landing page for anything unrecognised, " +
      "including a malformed token",
    () => {
      for (const path of [
        "/nope",
        "/relisten/show",
        "/relisten/episode",
        "/relisten/show/Go%20Live",
        `/relisten/show/${S}x`,
      ]) {
        expect(parsePath(path)).toEqual({ page: "relisten" });
      }
      // A good show token with a bad episode token: the show.
      expect(parsePath(`/relisten/show/${S}/episode/nope`)).toEqual({
        page: "relisten",
        pendingShow: S,
      });
      expect(parsePath("/stats/bogus")).toEqual({ page: "stats" });
      expect(parsePath("/media/bogus")).toEqual({ page: "media" });
      expect(parsePath(`/relisten/episode/${E}/bogus`)).toEqual({
        page: "relisten",
        pendingEpisode: { token: E, view: "player" },
      });
    },
  );

  it(
    "backs out of a pending episode to its (pending) show, " + "or the grid",
    () => {
      expect(
        backTarget({
          page: "relisten",
          pendingEpisode: { token: E, view: "player", showToken: S },
        }),
      ).toEqual({
        page: "relisten",
        pendingShow: S,
      });
      expect(
        backTarget({
          page: "relisten",
          pendingEpisode: { token: E, view: "player" },
        }),
      ).toEqual({ page: "relisten" });
      expect(backTarget({ page: "relisten", pendingShow: S })).toEqual({
        page: "relisten",
      });
    },
  );
});

describe("pendingOutcome", () => {
  const withShow = { ...episode, show: SHOW_KEY } as LibraryEpisode;
  const listing = (
    complete: boolean,
    episodes: LibraryEpisode[] = [withShow],
  ) => ({ episodes, complete });

  it("resolves an episode token, its view, and its show token", () => {
    const showKey = [...candidateShowKeys([withShow])][0];
    expect(
      pendingOutcome(listing(true), {
        page: "relisten",
        pendingEpisode: {
          token: episodeToken(withShow),
          view: "synthesis",
          showToken: showToken(showKey),
        },
      }),
    ).toEqual({
      kind: "found",
      route: {
        page: "relisten",
        episode: withShow,
        view: "synthesis",
        showKey,
      },
    });
  });

  it("resolves a show token, including a single-episode card's key", () => {
    const flat = {
      ...episode,
      id: "loose-capture",
      show: null,
    } as unknown as LibraryEpisode;
    const keys = candidateShowKeys([withShow, flat]);
    expect(keys.has("episode:loose-capture")).toBe(true);
    for (const key of keys) {
      expect(
        pendingOutcome(listing(true, [withShow, flat]), {
          page: "relisten",
          pendingShow: showToken(key),
        }),
      ).toEqual({
        kind: "found",
        route: { page: "relisten", showKey: key },
      });
    }
  });

  it("opens a saved single-episode URL after legacy episodes group", () => {
    const legacy = {
      ...episode,
      id: "flat",
      title: "Series-S01E04-ja-Netflix",
      show: null,
      showId: null,
    } as LibraryEpisode;
    for (const key of ["episode:flat", "legacy-show:series"]) {
      expect(
        pendingOutcome(listing(true, [legacy]), {
          page: "relisten",
          pendingShow: showToken(key),
        }),
      ).toEqual({ kind: "found", route: { page: "relisten", showKey: key } });
    }
  });

  it("declares something gone only when every library source answered", () => {
    const pending = {
      page: "relisten" as const,
      pendingEpisode: { token: "0".repeat(16), view: "player" as const },
    };
    expect(pendingOutcome(listing(true), pending)).toEqual({ kind: "gone" });
    expect(
      pendingOutcome(listing(true), {
        page: "relisten",
        pendingShow: "0".repeat(16),
      }),
    ).toEqual({ kind: "gone" });
  });

  it(
    "treats absence from an INCOMPLETE listing " +
      "as unavailable — the URL must survive",
    () => {
      // A restored tab on a flaky network: Drive failed to list. Bouncing to
      // the show would throw away the very place the URL exists to keep.
      const pending = {
        page: "relisten" as const,
        pendingEpisode: { token: "0".repeat(16), view: "player" as const },
      };
      expect(pendingOutcome(listing(false, []), pending)).toEqual({
        kind: "unavailable",
      });
    },
  );

  describe("an episode reached by either of its tokens (PR #84 review)", () => {
    // One capture, two copies: the daemon's and Drive's. Links made before
    // 0.76.9 — or on a device with only the daemon copy — carry the hashed
    // durable identity; links to the Drive copy carry its Drive id.
    const DRIVE_ID = "1AbCdEfGhIjKlMnOpQrStUvWxYz0123456";
    const daemonCopy = { ...withShow, captureId: "cap-77" } as LibraryEpisode;
    const driveCopy = {
      ...withShow,
      id: "Go Live Your Way/S01E15 (drive)",
      captureId: "cap-77",
      source: "drive",
      drive: { audioFileId: DRIVE_ID },
    } as unknown as LibraryEpisode;
    const open = (eps: LibraryEpisode[], token: string) =>
      pendingOutcome(listing(true, eps), {
        page: "relisten",
        pendingEpisode: { token, view: "player" },
      });

    it(
      "a hashed link still resolves when " +
        "the listing returns the Drive copy",
      () => {
        const hashed = episodeToken(daemonCopy);
        expect(hashed).toMatch(/^[0-9a-f]{16}$/);
        // what the link would say today
        expect(episodeToken(driveCopy)).toBe(DRIVE_ID);
        // Was { kind: "gone" } — and the resolver navigated away 1.2 s later.
        expect(open([driveCopy], hashed)).toMatchObject({
          kind: "found",
          route: { episode: driveCopy },
        });
      },
    );

    it("a Drive-id link still resolves through the full listing", () => {
      expect(open([driveCopy], DRIVE_ID)).toMatchObject({
        kind: "found",
        route: { episode: driveCopy },
      });
    });

    it(
      "tokens are still per-user, " + "and an unrelated episode is still gone",
      () => {
        const hashed = episodeToken(daemonCopy);
        setRouteSalt("someone-else");
        try {
          expect(open([driveCopy], hashed)).toEqual({ kind: "gone" });
        } finally {
          setRouteSalt("");
        }
        expect(open([driveCopy], "0".repeat(16))).toEqual({ kind: "gone" });
      },
    );
  });

  it(
    "still opens a found episode from a partial " +
      "listing; an unknown show token just drops the show",
    () => {
      expect(
        pendingOutcome(listing(false), {
          page: "relisten",
          pendingEpisode: {
            token: episodeToken(withShow),
            view: "player",
            showToken: "f".repeat(16),
          },
        }),
      ).toEqual({
        kind: "found",
        route: { page: "relisten", episode: withShow, view: "player" },
      });
    },
  );
});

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

import { episode, SHOW_KEY, S, E } from "./navigation.testFixtures";
import { describe, expect, it } from "vitest";
import {
  backTarget,
  episodeToken,
  isDriveFileToken,
  parsePath,
  redactRoutePath,
  routeToPath,
  setRouteSalt,
  showToken,
  type Route,
} from "./navigation";
import { candidateShowKeys, pendingOutcome } from "./episodeRoute";
import type { LibraryEpisode } from "./driveLibrary";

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

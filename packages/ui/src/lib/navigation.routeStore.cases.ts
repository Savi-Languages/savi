import { episode } from "./navigation.testFixtures";
import { describe, expect, it, vi } from "vitest";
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
  parsePath,
  resetRoute,
  routeToPath,
  subscribeRoute,
  type Route,
} from "./navigation";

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

  it("returns to More from settings and Library from direct downloads", () => {
    expect(backTarget({ page: "settings" })).toEqual({
      page: "settings",
      more: true,
    });
    expect(backTarget({ page: "settings", drive: true })).toEqual({
      page: "settings",
    });
    expect(backTarget({ page: "settings", background: true })).toEqual({
      page: "settings",
    });
    expect(backTarget({ page: "reading", downloads: true })).toEqual({
      page: "relisten",
    });
  });

  it("has no target on the other four pages", () => {
    for (const route of [
      { page: "review" },
      { page: "media" },
      { page: "stats" },
      { page: "settings", more: true },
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

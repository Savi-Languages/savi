import { describe, expect, it } from "vitest";
import {
  buildShowLibrary,
  needsDesktopForRelisten,
  singleEpisodeId,
} from "./showLibrary";
import { filterShows, librarySearchKey } from "./librarySearch";
import type { LibraryEpisode } from "./driveLibrary";

function ep(over: Partial<LibraryEpisode> & { id: string }): LibraryEpisode {
  return {
    title: over.id.split("/").pop() ?? over.id,
    show: null,
    showId: null,
    lang: "es",
    createdAtMs: 1_000,
    captureId: null,
    source: "daemon",
    ...over,
  } as LibraryEpisode;
}

describe("buildShowLibrary", () => {
  it("finds a standalone capture by its displayed episode number", () => {
    const capture = ep({ id: "flat-4", title: "S02E04" });
    const library = [capture, ep({ id: "Other/S01E01" })];
    const { shows } = buildShowLibrary(library);
    for (const word of ["S02E04", "Season 2", "Episode ４"]) {
      const hits = filterShows(shows, library, librarySearchKey(word));
      expect(hits.map((item) => item.cover.id)).toEqual([capture.id]);
    }
  });

  it("groups legacy episode filenames and preserves ambiguous titles", () => {
    const first = ep({ id: "flat-1", title: "Spider-Man-S01E01-Netflix-ja" });
    const fourth = ep({
      id: "Unknown Show/flat-4",
      title: "Spider-Man-S01E04-Japanese-Netflix.srt",
    });
    const other = ep({ id: "Spider-Man-S01E05-NetFlix-and-Chill" });
    const film = ep({ id: "Spider-Man - Netflix" });
    const { shows } = buildShowLibrary([first, fourth, other, film]);
    expect(shows.map((s) => [s.label, s.episodeCount])).toEqual([
      ["Spider-Man", 2],
      ["Spider-Man - Netflix", 1],
      ["Spider-Man-S01E05-NetFlix-and-Chill", 1],
    ]);
  });

  it("prefers identified shows and keeps ambiguous adaptations apart", () => {
    const legacy = ep({ id: "x", title: "Series_S01E01_Netflix_en" });
    const series = ep({ id: "y", showId: "platform:A", show: "Series" });
    const another = ep({ id: "z", showId: "platform:B", show: "Series" });
    expect(buildShowLibrary([legacy, series]).shows).toMatchObject([
      { key: "platform:A", label: "Series", episodeCount: 2 },
    ]);
    expect(buildShowLibrary([legacy, series, another]).shows).toHaveLength(3);
    const titled = { ...legacy, show: "Original Title" };
    expect(buildShowLibrary([titled]).shows[0].label).toBe("Original Title");
  });

  it("groups series episodes into one card, as before", () => {
    const { shows } = buildShowLibrary([
      ep({
        id: "GO! Vive a tu manera/S02E15 Episodio 15",
        show: "GO! Vive a tu manera",
      }),
      ep({
        id: "GO! Vive a tu manera/S02E14 Episodio 14",
        show: "GO! Vive a tu manera",
      }),
    ]);
    expect(shows).toHaveLength(1);
    expect(shows[0].episodeCount).toBe(2);
  });

  it(
    "turns a film (Unknown Show folder) " + "into its own single-episode card",
    () => {
      // A movie capture has no series name, so the daemon files it under the
      // "Unknown Show" placeholder — which must read as a first-class card
      // titled by the film, not a loose episode.
      const movie = ep({
        id: "Unknown Show/Estación Rocafort",
        createdAtMs: 9_000,
      });
      const { shows } = buildShowLibrary([
        movie,
        ep({
          id: "GO! Vive a tu manera/S02E15 Episodio 15",
          show: "GO! Vive a tu manera",
        }),
      ]);

      expect(shows).toHaveLength(2);
      // Newest first — the movie is newer than the series episode.
      expect(shows[0]).toMatchObject({
        key: "episode:Unknown Show/Estación Rocafort",
        label: "Estación Rocafort",
        episodeCount: 1,
        newestAtMs: 9_000,
      });
      expect(shows[0].cover.id).toBe(movie.id);
    },
  );

  it("turns a flat legacy id into a card too", () => {
    const { shows } = buildShowLibrary([ep({ id: "some-old-flat-capture" })]);
    expect(shows).toHaveLength(1);
    expect(shows[0].key).toBe("episode:some-old-flat-capture");
    expect(shows[0].episodeCount).toBe(1);
  });
});

describe("needsDesktopForRelisten", () => {
  it("does NOT send a Drive-synced web user to the desktop", () => {
    // The regression this exists for: RelistenPage short-circuited on
    // `unwired` alone, so the web app said "open Savi on the desktop" while
    // holding a Drive-synced library it could already play — useShowLibrary
    // merges the synced half in without a daemon, and resolveAudioUrl serves a
    // drive-sourced episode without one.
    expect(needsDesktopForRelisten(true, true)).toBe(false);
  });

  it("sends a web user with no sync to the desktop", () => {
    expect(needsDesktopForRelisten(true, false)).toBe(true);
  });

  it(
    "never sends a user WITH a daemon " + "to the desktop they are already on",
    () => {
      expect(needsDesktopForRelisten(false, false)).toBe(false);
      expect(needsDesktopForRelisten(false, true)).toBe(false);
    },
  );
});

describe("singleEpisodeId", () => {
  it("round-trips the synthetic single-episode key", () => {
    expect(singleEpisodeId("episode:Unknown Show/Estación Rocafort")).toBe(
      "Unknown Show/Estación Rocafort",
    );
    expect(singleEpisodeId("GO! Vive a tu manera")).toBeUndefined();
    expect(singleEpisodeId("")).toBeUndefined();
    expect(singleEpisodeId(undefined)).toBeUndefined();
  });
});

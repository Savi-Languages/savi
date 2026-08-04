import { describe, expect, it } from "vitest";
import { buildShowLibrary, singleEpisodeId } from "./showLibrary";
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
  it("groups series episodes into one card, as before", () => {
    const { shows } = buildShowLibrary([
      ep({ id: "GO! Vive a tu manera/S02E15 Episodio 15", show: "GO! Vive a tu manera" }),
      ep({ id: "GO! Vive a tu manera/S02E14 Episodio 14", show: "GO! Vive a tu manera" }),
    ]);
    expect(shows).toHaveLength(1);
    expect(shows[0].episodeCount).toBe(2);
  });

  it("turns a film (Unknown Show folder) into its own single-episode card", () => {
    // A movie capture has no series name, so the daemon files it under the
    // "Unknown Show" placeholder — which must read as a first-class card
    // titled by the film, not a loose episode.
    const movie = ep({ id: "Unknown Show/Estación Rocafort", createdAtMs: 9_000 });
    const { shows } = buildShowLibrary([
      movie,
      ep({ id: "GO! Vive a tu manera/S02E15 Episodio 15", show: "GO! Vive a tu manera" }),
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
  });

  it("turns a flat legacy id into a card too", () => {
    const { shows } = buildShowLibrary([ep({ id: "some-old-flat-capture" })]);
    expect(shows).toHaveLength(1);
    expect(shows[0].key).toBe("episode:some-old-flat-capture");
    expect(shows[0].episodeCount).toBe(1);
  });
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

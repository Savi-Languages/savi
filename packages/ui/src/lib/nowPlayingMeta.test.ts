import { describe, expect, it } from "vitest";
import { nowPlayingMeta } from "./nowPlayingMeta";

describe("nowPlayingMeta", () => {
  it("titles from the sidecar when loaded, the episode until then", () => {
    expect(
      nowPlayingMeta({
        episodeTitle: "S01E03.mp3",
        sidecarTitle: "Lights Out",
      }).title,
    ).toBe("Lights Out");
    expect(
      nowPlayingMeta({ episodeTitle: "S01E03.mp3", sidecarTitle: null }).title,
    ).toBe("S01E03.mp3");
  });

  it("puts the show on the artist line, the app name only as fallback", () => {
    expect(
      nowPlayingMeta({ episodeTitle: "e", show: "Letters" }).artist,
    ).toBe("Letters");
    expect(
      nowPlayingMeta({ episodeTitle: "e", show: null }).artist,
    ).toBe("savi");
    // A whitespace-only show name is no show name.
    expect(
      nowPlayingMeta({ episodeTitle: "e", show: "  " }).artist,
    ).toBe("savi");
  });

  it("prefers the episode's own thumbnail over show-level TMDB art", () => {
    const meta = nowPlayingMeta({
      episodeTitle: "e",
      thumbUrl: "https://i.ytimg.com/vi/synthetic01/hqdefault.jpg",
      posterUrl: "https://image.tmdb.org/poster.jpg",
      backdropUrl: "https://image.tmdb.org/backdrop.jpg",
    });
    expect(meta.artwork).toEqual([
      {
        src: "https://i.ytimg.com/vi/synthetic01/hqdefault.jpg",
        sizes: "480x360",
        type: "image/jpeg",
      },
    ]);
  });

  it("prefers a poster to a backdrop for the lock-screen tile", () => {
    expect(
      nowPlayingMeta({
        episodeTitle: "e",
        posterUrl: "https://image.tmdb.org/poster.jpg",
        backdropUrl: "https://image.tmdb.org/backdrop.jpg",
      }).artwork,
    ).toEqual([{ src: "https://image.tmdb.org/poster.jpg" }]);
    expect(
      nowPlayingMeta({
        episodeTitle: "e",
        backdropUrl: "https://image.tmdb.org/backdrop.jpg",
      }).artwork,
    ).toEqual([{ src: "https://image.tmdb.org/backdrop.jpg" }]);
  });

  it("sends no artwork rather than a broken URL when nothing resolved", () => {
    expect(nowPlayingMeta({ episodeTitle: "e" }).artwork).toEqual([]);
  });
});

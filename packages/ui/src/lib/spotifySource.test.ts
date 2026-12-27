import { describe, it, expect } from "vitest";
import { reviewSourceLink, hasReviewTiming } from "./spotifySource";
const id = "1234567890123456789012";
describe("Spotify review sources", () => {
  it(
    "links to canonical song without pretending Spotify supports song " +
      "timestamp links",
    () => {
      expect(
        reviewSourceLink({
          episodeId: `spotify:track:${id}`,
          lineStartMs: 3200,
        }),
      ).toEqual({
        url: `https://open.spotify.com/track/${id}`,
        label: "Open song in Spotify",
      });
    },
  );
  it(
    "uses the native episode timestamp " + "link only for a real timed line",
    () => {
      expect(
        reviewSourceLink({
          episodeId: `spotify:episode:${id}`,
          lineStartMs: 3250,
        })?.url,
      ).toBe(`https://open.spotify.com/episode/${id}?t=3`);
      expect(
        reviewSourceLink({
          episodeId: `spotify:episode:${id}`,
          lineStartMs: 0,
          textTiming: "untimed",
        })?.url,
      ).toBe(`https://open.spotify.com/episode/${id}`);
    },
  );
  it(
    "rejects malformed identities and distinguishes untimed text from " +
      "legacy timed cards",
    () => {
      expect(
        reviewSourceLink({
          episodeId: "spotify:episode:../../../bad",
          lineStartMs: 0,
        }),
      ).toBeNull();
      expect(hasReviewTiming({})).toBe(true);
      expect(hasReviewTiming({ lineStartMs: 0, lineEndMs: 0 })).toBe(false);
      expect(hasReviewTiming({ lineStartMs: 0, lineEndMs: 750 })).toBe(true);
      expect(hasReviewTiming({ textTiming: "untimed" })).toBe(false);
    },
  );
});

import { describe, expect, it } from "vitest";
import { episodeTargetsPath, seasonTargetsPath } from "./targets";

const episode = {
  mediaType: "tv" as const,
  tmdbId: 1,
  season: 0,
  episode: 2,
  title: "Special",
};

describe("target profile languages", () => {
  it.each([
    ["ja-JP", "ja"],
    [" JA_jp ", "ja"],
    ["ja", "ja"],
    ["es-MX", "es"],
    ["a&b", "a%26b"],
  ])("requests the same profile for %s as its feedback", (lang, tag) => {
    expect(episodeTargetsPath(episode, lang)).toBe(
      `/v2/episodes/1/0/2/targets?lang=${tag}`,
    );
    expect(seasonTargetsPath(1, 0, lang)).toBe(
      `/v2/shows/1/season/0/targets?lang=${tag}`,
    );
  });
});

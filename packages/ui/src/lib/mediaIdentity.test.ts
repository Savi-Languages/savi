import { describe, expect, it } from "vitest";
import {
  parseMediaTitle,
  mediaKey,
  identitySettingKey,
  readIdentity,
  saveIdentity,
  resolveIdentity,
} from "./mediaIdentity";

describe("media identity", () => {
  it(
    "parses anchored locale labels without " +
      "splitting colons inside a title",
    () => {
      expect(
        parseMediaTitle("Show: Another Name: Season 2: Episode 9"),
      ).toEqual({
        title: "Show: Another Name",
        season: 2,
        episode: 9,
        episodeTitle: undefined,
      });
      expect(
        parseMediaTitle("ライオンの隠れ家: シーズン1: エピソード９").episode,
      ).toBe(9);
      expect(parseMediaTitle("Serie: Temporada 1: Episodio 9").season).toBe(1);
      expect(parseMediaTitle("Dark/S01E02 Lies")).toMatchObject({
        title: "Dark",
        season: 1,
        episode: 2,
      });
    },
  );
  it("preserves named episodes and ambiguous titles for resolution", () => {
    expect(parseMediaTitle("Dark: Season 1: Lies")).toMatchObject({
      title: "Dark",
      season: 1,
      episodeTitle: "Lies",
    });
    expect(parseMediaTitle("2001: A Space Odyssey")).toEqual({
      title: "2001: A Space Odyssey",
    });
    expect(parseMediaTitle("Show: Staffel 1: Folge 2").season).toBeUndefined();
  });
  it(
    "separates media namespaces and " + "persists mappings under bounded keys",
    async () => {
      expect(mediaKey({ mediaType: "movie", tmdbId: 1 })).not.toBe(
        mediaKey({ mediaType: "tv", tmdbId: 1, season: 1, episode: 1 }),
      );
      const key = await identitySettingKey("netflix:123");
      expect(key).toMatch(/^mediaIdentity\.[a-f0-9]{48}$/);
      expect(key.length).toBeLessThanOrEqual(64);
      const identity = {
        mediaType: "tv" as const,
        tmdbId: 1,
        season: 1,
        episode: 2,
        title: "Dark",
        runtimeMinutes: 51,
      };
      const writes: any[] = [];
      await saveIdentity(
        {
          putSetting: async (...args: any[]) => {
            writes.push(args);
            return { value: args[1], version: 1, updatedAtMs: 1 };
          },
        } as any,
        "netflix:123",
        identity,
      );
      const settings = {
        mediaIdentity: {
          version: 1,
          updatedAtMs: 1,
          value: { [key.split(".")[1]]: writes[0][1] },
        },
      };
      expect(await readIdentity(settings, "netflix:123")).toEqual(identity);
      expect(await readIdentity(settings, "netflix:124")).toBeNull();
    },
  );
  it(
    "requires a unique exact title " + "and verifies the episode exists",
    async () => {
      const api = {
        getJson: async (url: string) =>
          url.includes("search")
            ? {
                results: [
                  { tmdbId: 1, title: "Dark" },
                  { tmdbId: 2, title: "Dark Matter" },
                ],
              }
            : {
                show: { title: "Dark" },
                season: {
                  episodes: [
                    { episodeNumber: 2, name: "Lies", runtimeMinutes: 51 },
                  ],
                },
              },
      };
      expect(
        await resolveIdentity(api as any, "Dark: Season 1: Lies"),
      ).toMatchObject({ tmdbId: 1, season: 1, episode: 2, runtimeMinutes: 51 });
      expect(
        await resolveIdentity(api as any, "Dark: Season 1: Episode 9"),
      ).toBeNull();
      const ambiguous = {
        getJson: async () => ({
          results: [
            { tmdbId: 1, title: "Dark" },
            { tmdbId: 2, title: "Dark" },
          ],
        }),
      };
      expect(
        await resolveIdentity(ambiguous as any, "Dark: Season 1: Episode 2"),
      ).toBeNull();
    },
  );
});

it("uses the winning mapping returned by roaming settings", async () => {
  const proposed = { mediaType: "movie" as const, tmdbId: 1, title: "Film" };
  const winner = { ...proposed, tmdbId: 2 };
  const api = {
    putSetting: async () => ({
      value: { schema: 1, source: "netflix:123", identity: winner },
      version: 2,
      updatedAtMs: 2,
    }),
  };
  expect(await saveIdentity(api, "netflix:123", proposed)).toEqual(winner);
});

it("parses Netflix compact season and episode labels", () => {
  expect(parseMediaTitle("Dark/S1:E2 Secrets")).toMatchObject({
    title: "Dark",
    season: 1,
    episode: 2,
  });
});

it("recognizes Netflix episode labels when the season is omitted", () => {
  expect(
    parseMediaTitle("Who Saw the Peacock Dance in the Jungle?: Episode 9"),
  ).toMatchObject({
    title: "Who Saw the Peacock Dance in the Jungle?",
    episode: 9,
  });
  expect(parseMediaTitle("Tokyo Swindlers: Episode#01")).toMatchObject({
    title: "Tokyo Swindlers",
    episode: 1,
  });
});

it(
  "infers an omitted season only for " + "a verified single-season show",
  async () => {
    const api = {
      getJson: async (url: string) => {
        if (url.includes("search")) {
          expect(url).toContain("/shows/search");
          return { results: [{ tmdbId: 1, title: "Light of My Lion" }] };
        }
        return {
          show: { title: "Light of My Lion", seasonCount: 1 },
          season: { episodes: [{ episodeNumber: 9, runtimeMinutes: 46 }] },
        };
      },
    };
    expect(
      await resolveIdentity(api as any, "Light of My Lion: Episode 9"),
    ).toMatchObject({
      mediaType: "tv",
      season: 1,
      episode: 9,
      runtimeMinutes: 46,
    });
    const multi = {
      getJson: async (url: string) =>
        url.includes("search")
          ? { results: [{ tmdbId: 1, title: "Show" }] }
          : {
              show: { title: "Show", seasonCount: 2 },
              season: { episodes: [{ episodeNumber: 9, runtimeMinutes: 40 }] },
            },
    };
    expect(await resolveIdentity(multi as any, "Show: Episode 9")).toBeNull();
  },
);

import { describe, expect, it } from "vitest";
import { createNetflixResolver } from "./netflixResolver";

const show = (title = "Sample Show", extra = {}) => ({
  show: {
    title,
    aliases: [],
    seasonCount: 1,
    seasons: [
      {
        seasonNumber: 1,
        name: "Season 1",
        airDate: "2020-01-01",
        episodeCount: 12,
      },
    ],
    ...extra,
  },
  season: {
    episodes: [{ episodeNumber: 2, name: "A New Start!", runtimeMinutes: 42 }],
  },
});
function fixture(results: any[], details: Record<string, any>) {
  const calls: string[] = [];
  return {
    calls,
    api: {
      getJson: async <T>(path: string): Promise<T> => {
        calls.push(path);
        if (path.includes("/shows/search")) return { results } as T;
        if (path.includes("search?type=movie")) return { results: [] } as T;
        if (!(path in details)) throw new Error(`Unexpected lookup ${path}`);
        return details[path] as T;
      },
    },
  };
}
const hit = { tmdbId: 1, title: "Sample Show", year: 2020 };

describe("Netflix catalog resolver", () => {
  it(
    "resolves catalog aliases and punctuation without changing the CSV " +
      "title",
    async () => {
      const f = fixture([hit], {
        "/v2/shows/1/season/1": show("Sample Show", {
          aliases: ["Another: Name"],
        }),
      });
      expect(
        await createNetflixResolver(f.api)(
          "Another: Name: Season 1: Episode 2",
          "2025-01-01",
        ),
      ).toMatchObject({ tmdbId: 1, season: 1, episode: 2 });
    },
  );
  it(
    "finds named episodes with no season label and shares requests across " +
      "rows",
    async () => {
      const f = fixture([hit], { "/v2/shows/1/season/1": show() });
      const resolve = createNetflixResolver(f.api);
      expect(
        await resolve("Sample Show: A New Start", "2025-01-01"),
      ).toMatchObject({ episode: 2 });
      await resolve("Sample Show: Episode 2", "2025-01-01");
      expect(f.calls.filter((p) => p === "/v2/shows/1/season/1")).toHaveLength(
        1,
      );
    },
  );
  it(
    "uses verified arc names without treating them as part of the series " +
      "title",
    async () => {
      const seasons = [
        { seasonNumber: 1, name: "Season 1" },
        { seasonNumber: 3, name: "Forest Arc" },
      ];
      const f = fixture([hit], {
        "/v2/shows/1/season/1": show("Sample Show", { seasons }),
        "/v2/shows/1/season/3": show(),
      });
      expect(
        await createNetflixResolver(f.api)(
          "Sample Show: Forest Arc: A New Start",
          "2025-01-01",
        ),
      ).toMatchObject({ season: 3, episode: 2 });
    },
  );
  it("never picks the first result among multiple versions", async () => {
    const f = fixture([hit, { ...hit, tmdbId: 2 }], {
      "/v2/shows/1/season/1": show(),
      "/v2/shows/2/season/1": show(),
    });
    expect(
      await createNetflixResolver(f.api)(
        "Sample Show: Episode 2",
        "2025-01-01",
      ),
    ).toBeNull();
  });
  it(
    "keeps seasonless episode numbers " + "ambiguous across aired seasons",
    async () => {
      const f = fixture([hit], {
        "/v2/shows/1/season/1": show("Sample Show", {
          seasonCount: 2,
          seasons: [{ seasonNumber: 1 }, { seasonNumber: 2 }],
        }),
      });
      expect(
        await createNetflixResolver(f.api)(
          "Sample Show: Episode 2",
          "2025-01-01",
        ),
      ).toBeNull();
    },
  );
  it("ignores a season that had not aired on the viewing date", async () => {
    const f = fixture([hit], {
      "/v2/shows/1/season/1": show("Sample Show", {
        seasonCount: 2,
        seasons: [
          { seasonNumber: 1, airDate: "2020-01-01" },
          { seasonNumber: 2, airDate: "2026-01-01" },
        ],
      }),
    });
    expect(
      await createNetflixResolver(f.api)(
        "Sample Show: Episode 2",
        "2025-01-01",
      ),
    ).toMatchObject({ season: 1 });
    expect(
      await createNetflixResolver(f.api)(
        "Sample Show: Episode 2",
        "2027-01-01",
      ),
    ).toBeNull();
  });
  it(
    "does not silently turn a missing " + "Netflix season into a special",
    async () => {
      const f = fixture([hit], {
        "/v2/shows/1/season/1": show("Sample Show", {
          seasons: [
            { seasonNumber: 0, name: "Specials" },
            { seasonNumber: 1, name: "Season 1" },
          ],
        }),
      });
      expect(
        await createNetflixResolver(f.api)(
          "Sample Show: Season 2: Episode 1",
          "2025-01-01",
        ),
      ).toBeNull();
    },
  );
  it(
    "uses an explicit release year and " +
      "rejects unrelated search suggestions",
    async () => {
      const f = fixture([hit, { ...hit, tmdbId: 2, year: 2010 }], {
        "/v2/shows/1/season/1": show(),
      });
      expect(
        await createNetflixResolver(f.api)(
          "Sample Show (2020): Episode 2",
          "2025-01-01",
        ),
      ).toMatchObject({ tmdbId: 1 });
      const unrelated = fixture([hit], { "/v2/shows/1/season/1": show() });
      expect(
        await createNetflixResolver(unrelated.api)(
          "Other Show: Episode 2",
          "2025-01-01",
        ),
      ).toBeNull();
    },
  );
  it("fails closed when a candidate cannot be verified", async () => {
    const f = fixture([hit, { ...hit, tmdbId: 2 }], {
      "/v2/shows/1/season/1": show(),
    });
    await expect(
      createNetflixResolver(f.api)("Sample Show: Episode 2", "2025-01-01"),
    ).rejects.toThrow();
  });
});

it(
  "preserves exact matching when the server has not shipped catalog fields " +
    "yet",
  async () => {
    const f = fixture([hit], {
      "/v2/shows/1/season/1": {
        show: { title: "Sample Show", seasonCount: 3 },
        season: { episodes: [] },
      },
      "/v2/shows/1/season/2": {
        show: { title: "Sample Show", seasonCount: 3 },
        season: { episodes: [{ episodeNumber: 2, runtimeMinutes: 42 }] },
      },
    });
    expect(
      await createNetflixResolver(f.api)(
        "Sample Show: Season 2: Episode 2",
        "2025-01-01",
      ),
    ).toMatchObject({ season: 2, episode: 2 });
  },
);

it(
  "does not resolve an episode that " + "had not aired on the viewing date",
  async () => {
    const detail = show();
    const f = fixture([hit], {
      "/v2/shows/1/season/1": {
        ...detail,
        season: {
          episodes: [{ ...detail.season.episodes[0], airDate: "2026-01-01" }],
        },
      },
    });
    expect(
      await createNetflixResolver(f.api)(
        "Sample Show: Season 1: Episode 2",
        "2025-01-01",
      ),
    ).toBeNull();
  },
);

it(
  "keeps a named episode ambiguous " + "when two seasons use the same name",
  async () => {
    const f = fixture([hit], {
      "/v2/shows/1/season/1": show("Sample Show", {
        seasons: [{ seasonNumber: 1 }, { seasonNumber: 2 }],
      }),
      "/v2/shows/1/season/2": show(),
    });
    expect(
      await createNetflixResolver(f.api)(
        "Sample Show: A New Start",
        "2025-01-01",
      ),
    ).toBeNull();
  },
);

it(
  "does not discard a multi-season version and falsely select its " +
    "single-season remake",
  async () => {
    const f = fixture([hit, { ...hit, tmdbId: 2 }], {
      "/v2/shows/1/season/1": show("Sample Show", {
        seasons: [{ seasonNumber: 1 }, { seasonNumber: 2 }],
      }),
      "/v2/shows/2/season/1": show(),
    });
    expect(
      await createNetflixResolver(f.api)(
        "Sample Show: Episode 2",
        "2025-01-01",
      ),
    ).toBeNull();
  },
);

it(
  "reuses a confirmed series choice " + "but still verifies each new episode",
  async () => {
    const f = fixture([hit, { ...hit, tmdbId: 2 }], {
      "/v2/shows/1/season/1": show(),
    });
    const confirmed = [
      {
        title: "Sample Show: Episode 1",
        identity: {
          mediaType: "tv" as const,
          tmdbId: 1,
          title: "Sample Show",
          season: 1,
          episode: 1,
        },
      },
    ];
    const resolve = createNetflixResolver(f.api, confirmed);
    expect(await resolve("Sample Show: Episode 2", "2025-01-01")).toMatchObject(
      {
        tmdbId: 1,
        episode: 2,
      },
    );
    expect(await resolve("Sample Show: Episode 99", "2025-01-01")).toBeNull();
  },
);

it.each(["Season 2 -The Return-", "Sample Show II", "Sample Show 2"])(
  "handles the explicit catalog season label %s",
  async (label) => {
    const f = fixture([hit], {
      "/v2/shows/1/season/1": show("Sample Show", {
        seasons: [
          { seasonNumber: 1, name: "Season 1" },
          { seasonNumber: 2, name: "Season 2" },
        ],
      }),
      "/v2/shows/1/season/2": show(),
    });
    expect(
      await createNetflixResolver(f.api)(
        `Sample Show: ${label}: Episode 2`,
        "2025-01-01",
      ),
    ).toMatchObject({ season: 2 });
  },
);

it(
  "ignores a definitive catalog 404, " + "but not a transient failure",
  async () => {
    const f = fixture([hit, { ...hit, tmdbId: 2 }], {
      "/v2/shows/1/season/1": show(),
    });
    const api = {
      getJson: async <T>(path: string): Promise<T> => {
        if (path.includes("/shows/2/"))
          throw Object.assign(new Error("Not found"), { status: 404 });
        return f.api.getJson<T>(path);
      },
    };
    expect(
      await createNetflixResolver(api)("Sample Show: Episode 2", "2025-01-01"),
    ).toMatchObject({ tmdbId: 1 });
  },
);

it(
  "preserves colons inside named episodes when a season is labeled by an " +
    "arc",
  async () => {
    const f = fixture([hit], {
      "/v2/shows/1/season/1": {
        ...show("Sample Show", {
          seasons: [{ seasonNumber: 1, name: "Forest Arc" }],
        }),
        season: {
          episodes: [
            {
              episodeNumber: 2,
              name: "A New Start: Daybreak",
              runtimeMinutes: 42,
            },
          ],
        },
      },
    });
    expect(
      await createNetflixResolver(f.api)(
        "Sample Show: Forest Arc: A New Start: Daybreak",
        "2025-01-01",
      ),
    ).toMatchObject({ episode: 2 });
  },
);

it(
  "recognizes a catalog arc after a " + "comma-separated Netflix prefix",
  async () => {
    const f = fixture([hit], {
      "/v2/shows/1/season/1": show("Sample Show", {
        seasons: [{ seasonNumber: 1, name: "Forest Arc" }],
      }),
    });
    expect(
      await createNetflixResolver(f.api)(
        "Sample Show: Hero Name, Forest Arc: A New Start",
        "2025-01-01",
      ),
    ).toMatchObject({ episode: 2 });
  },
);

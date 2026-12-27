import { expect, it, vi } from "vitest";
import {
  createNetflixAi,
  validateNetflixSuggestions,
  type NetflixCandidate,
  type NetflixResearch,
} from "./netflixAi";
import type { NetflixShowGroup } from "./netflixPreview";
const group: NetflixShowGroup = {
  key: "tv:1",
  title: "Sample",
  mediaType: "tv",
  ready: 0,
  imported: 0,
  queued: 0,
  skipped: 0,
  needsReview: 1,
  entries: [
    {
      index: 7,
      value: {
        row: {
          title: "Sample: Season 2: Hometown",
          date: "2025-01-01",
          ordinal: 0,
          line: 2,
        },
        identity: null,
        status: "needs-match",
      },
    },
  ],
};
const candidate: NetflixCandidate = {
  key: "tv:1:S2E1",
  identity: {
    mediaType: "tv",
    tmdbId: 1,
    title: "Sample",
    season: 2,
    episode: 1,
    runtimeMinutes: 24,
  },
  episodeTitle: "Home",
  airDate: "2024-01-01",
};
const quote = "Sample Season 2 Episode 1: Hometown (Home).";
const evidence = [{ url: "https://source.test/guide", quote }];
const research: NetflixResearch = {
  text: "Summary is not evidence.",
  sources: [
    { url: evidence[0].url, title: "Sample official guide", content: quote },
  ],
};
const match = {
  record: 7,
  candidate: candidate.key,
  reason: "Source establishes the translated name.",
  evidence,
  evidenceId: 0,
};
const verdict = {
  record: 7,
  candidate: candidate.key,
  supported: true,
  completeRecord: true,
  versionEstablished: true,
  conflict: false,
};
const getJson = vi.fn(async (path: string) =>
  path.includes("search")
    ? { results: [{ tmdbId: 1, title: "Sample" }] }
    : {
        show: { title: "Sample", seasons: [{ seasonNumber: 2 }] },
        season: {
          episodes: [
            {
              episodeNumber: 1,
              name: "Home",
              runtimeMinutes: 24,
              airDate: "2024-01-01",
            },
          ],
        },
      },
);
function backend(
  options: { verdicts?: unknown; noContent?: boolean; proposal?: unknown } = {},
) {
  const postJson = vi.fn(async (path: string, body: any) => {
    expect(JSON.stringify(body)).not.toContain("2025-01-01");
    if (path.endsWith("/research"))
      return {
        ...research,
        sources: options.noContent
          ? research.sources.map(({ url, title }) => ({ url, title }))
          : research.sources,
        truncated: false,
      };
    expect(body.messages[1].content).not.toContain(research.text);
    const checking = body.messages[0].content.startsWith("Audit proposed");
    if (checking) {
      expect(body.messages[1].content).not.toContain(match.reason);
      expect(body.messages[1].content).not.toContain(research.text);
    }
    return {
      text: JSON.stringify(
        checking
          ? { verdicts: options.verdicts ?? [verdict] }
          : (options.proposal ?? { matches: [match] }),
      ),
      truncated: false,
    };
  });
  return { getJson, postJson };
}
it(
  "takes runtimes from the catalog, never from the model, and attaches " +
    "source excerpts",
  () => {
    const r = validateNetflixSuggestions(
      { matches: [{ ...match, runtimeMinutes: 999 }] },
      group,
      [candidate],
      research,
    );
    expect(r[0]).toMatchObject({
      identity: { runtimeMinutes: 24 },
      evidence,
      sources: research.sources,
    });
  },
);
it.each([
  { matches: [{ ...match, candidate: "invented" }] },
  { matches: [{ ...match, record: 999 }] },
  { matches: [match, match] },
  { matches: "bad" },
])("rejects malformed model output", (value) =>
  expect(() =>
    validateNetflixSuggestions(value, group, [candidate], research),
  ).toThrow(),
);
it("rejects future episodes", () =>
  expect(() =>
    validateNetflixSuggestions(
      { matches: [match] },
      group,
      [{ ...candidate, airDate: "2026-01-01" }],
      research,
    ),
  ).toThrow());
it("accepts explicit unknown and withholds unsupported citations", () => {
  expect(
    validateNetflixSuggestions(
      { matches: [{ record: 7, candidate: null }] },
      group,
      [candidate],
      research,
    ),
  ).toEqual([]);
  expect(
    validateNetflixSuggestions(
      { matches: [{ ...match, evidence: [] }] },
      group,
      [candidate],
      research,
    ),
  ).toEqual([]);
  expect(
    validateNetflixSuggestions({ matches: [match] }, group, [candidate], {
      ...research,
      sources: [],
    }),
  ).toEqual([]);
});
it("rejects conflicting repeated-title choices", () => {
  const repeated = {
    ...group,
    entries: [...group.entries, { ...group.entries[0], index: 8 }],
  };
  const other = {
    ...candidate,
    key: "tv:1:S2E2",
    identity: { ...candidate.identity, episode: 2 },
  };
  expect(() =>
    validateNetflixSuggestions(
      { matches: [match, { ...match, record: 8, candidate: other.key }] },
      repeated,
      [candidate, other],
      research,
    ),
  ).toThrow(/conflicting/);
});
it("does not let research choose between remakes for numbered records", () => {
  const numbered = {
    ...group,
    entries: [
      {
        ...group.entries[0],
        value: {
          ...group.entries[0].value,
          row: { ...group.entries[0].value.row, title: "Sample: Episode 1" },
        },
      },
    ],
  };
  const remake = {
    ...candidate,
    key: "tv:2:S1E1",
    identity: { ...candidate.identity, tmdbId: 2, season: 1 },
  };
  expect(() =>
    validateNetflixSuggestions(
      { matches: [match] },
      numbered,
      [candidate, remake],
      research,
    ),
  ).toThrow();
});
it(
  "researches named aliases, checks excerpts independently, and caches all " +
    "successful stages",
  async () => {
    const api = backend(),
      suggest = createNetflixAi(api as any);
    expect((await suggest(group)).suggestions).toHaveLength(1);
    await suggest(group);
    expect(api.postJson).toHaveBeenCalledTimes(3);
    expect(api.postJson.mock.calls[0][0]).toBe("/v2/ai/research");
  },
);
it(
  "never falls back to ungrounded chat when the server provides links " +
    "without excerpts",
  async () => {
    const api = backend({ noContent: true });
    const r = await createNetflixAi(api as any)(group);
    expect(r.suggestions).toEqual([]);
    expect(r.unresolved).toBe(1);
    expect(api.postJson).toHaveBeenCalledTimes(1);
  },
);
it.each([
  { ...verdict, supported: false },
  { ...verdict, completeRecord: false },
  { ...verdict, versionEstablished: false },
  { ...verdict, conflict: true },
  { ...verdict, supported: "true" },
])("withholds a proposal that fails independent evidence review", async (v) => {
  const result = await createNetflixAi(backend({ verdicts: [v] }) as any)(
    group,
  );
  expect(result.suggestions).toEqual([]);
  expect(result.unresolved).toBe(1);
});
it("rejects changed or duplicate verifier results", async () => {
  for (const verdicts of [
    [{ ...verdict, candidate: "tv:1:S2E99" }],
    [verdict, verdict],
  ]) {
    await expect(
      createNetflixAi(backend({ verdicts }) as any)(group),
    ).rejects.toThrow(/evidence check/);
  }
});
it(
  "does not call the verifier when " + "source checks reject the proposal",
  async () => {
    const api = backend({
      proposal: {
        matches: [
          {
            ...match,
            evidenceId: 999,
            evidence: [
              {
                ...evidence[0],
                quote:
                  "Sample Season 2 Episode 1 Hometown: a fabricated quotation.",
              },
            ],
          },
        ],
      },
    });
    expect((await createNetflixAi(api as any)(group)).suggestions).toEqual([]);
    expect(api.postJson).toHaveBeenCalledTimes(2);
  },
);
it(
  "retries failed or truncated checks, " + "reusing only successful research",
  async () => {
    const api = backend();
    const original = api.postJson.getMockImplementation()!;
    let first = true;
    api.postJson.mockImplementation(async (path, body) => {
      if (body.messages[0].content.startsWith("Audit proposed") && first) {
        first = false;
        return { text: "{}", truncated: true };
      }
      return original(path, body);
    });
    const suggest = createNetflixAi(api as any);
    await expect(suggest(group)).rejects.toThrow(/incomplete/);
    expect((await suggest(group)).suggestions).toHaveLength(1);
    expect(
      api.postJson.mock.calls.filter((c) => c[0].endsWith("/research")),
    ).toHaveLength(1);
  },
);
it("discards incomplete research and retries it", async () => {
  const api = backend();
  const original = api.postJson.getMockImplementation()!;
  let first = true;
  api.postJson.mockImplementation(async (path, body) => {
    if (path.endsWith("/research") && first) {
      first = false;
      return { ...research, truncated: true };
    }
    return original(path, body);
  });
  const suggest = createNetflixAi(api as any);
  await expect(suggest(group)).rejects.toThrow(/Research was incomplete/);
  expect((await suggest(group)).suggestions).toHaveLength(1);
  expect(
    api.postJson.mock.calls.filter((c) => c[0].endsWith("/research")),
  ).toHaveLength(2);
});
it("rejects malformed verifier JSON without caching it", async () => {
  const api = backend();
  const original = api.postJson.getMockImplementation()!;
  let first = true;
  api.postJson.mockImplementation(async (path, body) => {
    if (body.messages[0].content.startsWith("Audit proposed") && first) {
      first = false;
      return { text: "not JSON", truncated: false };
    }
    return original(path, body);
  });
  const suggest = createNetflixAi(api as any);
  await expect(suggest(group)).rejects.toThrow(/invalid JSON/);
  expect((await suggest(group)).suggestions).toHaveLength(1);
});
it(
  "retains research for a split special " +
    "without suggesting one catalog part",
  async () => {
    const numbered = {
      ...group,
      entries: [
        {
          ...group.entries[0],
          value: {
            ...group.entries[0].value,
            row: {
              ...group.entries[0].value.row,
              title: "Sample: Season 3: Episode 1",
            },
          },
        },
      ],
    };
    const special = {
      ...candidate,
      key: "tv:1:S0E1",
      identity: { ...candidate.identity, season: 0 },
    };
    const split =
      "Sample Netflix S3E1 combines TMDB S0E1 Part 1 and S0E2 Part 2.";
    const result = validateNetflixSuggestions(
      {
        matches: [
          {
            ...match,
            candidate: special.key,
            evidence: [{ url: evidence[0].url, quote: split }],
          },
        ],
      },
      numbered,
      [special],
      { text: split, sources: [{ ...research.sources[0], content: split }] },
    );
    expect(result).toEqual([]);
  },
);
it(
  "permits explicit source-supported whole-record renumbering as a review " +
    "proposal",
  () => {
    const numbered = {
      ...group,
      entries: [
        {
          ...group.entries[0],
          value: {
            ...group.entries[0].value,
            row: {
              ...group.entries[0].value.row,
              title: "Sample: Season 3: Episode 1",
            },
          },
        },
      ],
    };
    const special = {
      ...candidate,
      key: "tv:1:S0E1",
      identity: { ...candidate.identity, season: 0 },
    };
    const text =
      "Sample Netflix S3E1 corresponds to TMDB S0E1, the complete Reunion " +
      "special.";
    expect(
      validateNetflixSuggestions(
        {
          matches: [
            {
              ...match,
              candidate: special.key,
              evidence: [{ url: evidence[0].url, quote: text }],
            },
          ],
        },
        numbered,
        [special],
        { text: "", sources: [{ ...research.sources[0], content: text }] },
      )[0].numberingChanged,
    ).toBe(true);
  },
);
it(
  "supports film subtitle retrieval but still requires a sourced version " +
    "and reviewer confirmation",
  async () => {
    const movieGroup = {
      ...group,
      title: "Sample Film - A Subtitle -",
      mediaType: "movie" as const,
      entries: [
        {
          ...group.entries[0],
          value: {
            ...group.entries[0].value,
            row: {
              ...group.entries[0].value.row,
              title: "Sample Film - A Subtitle -",
            },
          },
        },
      ],
    };
    const getJson = vi.fn(async (path: string) =>
      path.includes("q=Sample%20Film%20-")
        ? { results: [] }
        : path.includes("search")
          ? { results: [{ tmdbId: 9, title: "Sample Film" }] }
          : { title: "Sample Film", year: 2024, runtimeMinutes: 100 },
    );
    const quote =
      "Sample Film - A Subtitle - (2024), also known as Sample Film.";
    const postJson = vi.fn(async (path: string, body: any) =>
      path.endsWith("/research")
        ? {
            text: "",
            sources: [
              { url: "https://source.test", title: "Film", content: quote },
            ],
            truncated: false,
          }
        : {
            text: JSON.stringify(
              body.messages[0].content.startsWith("Audit proposed")
                ? { verdicts: [{ ...verdict, candidate: "movie:9" }] }
                : {
                    matches: [
                      {
                        ...match,
                        candidate: "movie:9",
                        evidence: [{ url: "https://source.test", quote }],
                      },
                    ],
                  },
            ),
            truncated: false,
          },
    );
    const r = await createNetflixAi({ getJson, postJson } as any)(movieGroup);
    expect(r.suggestions[0].identity).toMatchObject({
      mediaType: "movie",
      tmdbId: 9,
      runtimeMinutes: 100,
    });
    expect(getJson).toHaveBeenCalledWith(
      "/v2/media/search?type=movie&q=Sample%20Film",
    );
  },
);
it(
  "carries an extracted table alias " +
    "through proposal and independent review",
  async () => {
    const row = '| 25 | 1 | "Hometown" / "Home" |';
    const table = {
      text: "An unsupported generated explanation.",
      sources: [
        {
          url: evidence[0].url,
          title: "Sample season 2",
          content: "| No. overall | No. in season | Title |\n" + row,
        },
      ],
    };
    const api = backend();
    const original = api.postJson.getMockImplementation()!;
    api.postJson.mockImplementation(async (path, body) => {
      if (path.endsWith("/research")) return { ...table, truncated: false };
      expect(body.messages[1].content).not.toContain(table.text);
      if (!body.messages[0].content.startsWith("Audit proposed"))
        expect(
          JSON.parse(body.messages[1].content).evidenceOptions[0],
        ).toMatchObject({
          record: 7,
          candidate: candidate.key,
          evidence: [{ quote: row }],
        });
      return original(path, body);
    });
    const result = await createNetflixAi(api as any)(group);
    expect(result.suggestions[0].evidence).toEqual([
      { url: evidence[0].url, quote: row },
    ]);
    expect(api.postJson).toHaveBeenCalledTimes(3);
  },
);

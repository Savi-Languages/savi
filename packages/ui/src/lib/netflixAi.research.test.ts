import {
  match,
  group,
  candidate,
  research,
  evidence,
  backend,
  verdict,
} from "./netflixAi.testFixtures";
import { expect, it, vi } from "vitest";
import { createNetflixAi, validateNetflixSuggestions } from "./netflixAi";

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

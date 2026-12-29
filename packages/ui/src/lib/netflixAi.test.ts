import {
  match,
  group,
  candidate,
  research,
  evidence,
  backend,
  verdict,
} from "./netflixAi.testFixtures";
import { expect, it } from "vitest";
import { createNetflixAi, validateNetflixSuggestions } from "./netflixAi";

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

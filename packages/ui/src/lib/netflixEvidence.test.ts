import { expect, it } from "vitest";
import { sourceEvidence, sourcePassages } from "./netflixEvidence";
import type { NetflixCandidate } from "./netflixAi";

const makeCandidate = (
  title: string,
  season: number,
  episode: number,
  episodeTitle: string,
): NetflixCandidate => ({
  key: `tv:1:S${season}E${episode}`,
  identity: {
    mediaType: "tv",
    tmdbId: 1,
    title,
    season,
    episode,
    runtimeMinutes: 24,
  },
  episodeTitle,
});
const check = (
  raw: string,
  candidate: NetflixCandidate,
  quote: string,
  content = quote,
) =>
  sourceEvidence(
    raw,
    candidate,
    [{ url: "https://www.netflix.com/title/123", quote }],
    {
      text: "An AI report is not source evidence.",
      sources: [
        {
          url: "https://www.netflix.com/title/123",
          title: candidate.identity.title,
          content,
        },
      ],
    },
  );

it.each([
  [
    "Hell's Paradise: Season 1: Shade and Light",
    "Hell's Paradise",
    1,
    3,
    "Weakness and Strength",
    "Hell's Paradise Season 1 Episode 10: Shade and Light (Yin and Yang).",
  ],
  [
    "VINLAND SAGA: Season 2: The First Measure",
    "Vinland Saga",
    2,
    1,
    "Slave",
    "Vinland Saga Season 2 Episode 18: The First Measure (The First Method).",
  ],
  [
    "VINLAND SAGA: Season 2: Cause",
    "Vinland Saga",
    2,
    3,
    "Snake",
    "Vinland Saga Season 2 Episode 16: Cause (Great Purpose).",
  ],
])(
  "rejects the audited false mapping for %s",
  (raw, title, s, e, ep, quote) => {
    expect(check(raw, makeCandidate(title, s, e, ep), quote)).toEqual([]);
  },
);
it("accepts a supported alias without hardcoding any show or alias", () => {
  const quote =
    "A Future Show Season 4 Episode 9: Across the Sea (Beyond the Ocean).";
  expect(
    check(
      "A Future Show: Season 4: Across the Sea",
      makeCandidate("A Future Show", 4, 9, "Beyond the Ocean"),
      quote,
    ),
  ).toHaveLength(1);
});
it(
  "rejects a fabricated quote even if it appears in the generated research " +
    "summary",
  () => {
    const c = makeCandidate("Sample", 2, 18, "Home");
    expect(
      sourceEvidence(
        "Sample: Season 2: Hometown",
        c,
        [{ url: "https://source.test", quote: "Sample S2E18 Hometown Home" }],
        {
          text: "Sample S2E18 Hometown Home",
          sources: [
            {
              url: "https://source.test",
              title: "Sample",
              content: "A general description of the series.",
            },
          ],
        },
      ),
    ).toEqual([]);
  },
);
it("rejects citation URLs without returned source content", () => {
  expect(
    sourceEvidence(
      "Sample: Season 2: Hometown",
      makeCandidate("Sample", 2, 18, "Home"),
      [{ url: "https://source.test", quote: "Sample S2E18 Hometown Home" }],
      {
        text: "Sample S2E18 Hometown Home",
        sources: [{ url: "https://source.test", title: "Sample" }],
      },
    ),
  ).toEqual([]);
});
it(
  "rejects a multi-episode excerpt used to claim an unrelated " +
    "correspondence",
  () => {
    const quote = "Sample S2E1 Slave. Sample S2E18 The First Measure.";
    expect(
      check(
        "Sample: Season 2: The First Measure",
        makeCandidate("Sample", 2, 1, "Slave"),
        quote,
      ),
    ).toEqual([]);
  },
);
it(
  "does not accept a thematically similar " + "description as an episode alias",
  () => {
    expect(
      check(
        "Sample: Season 2: Cause",
        makeCandidate("Sample", 2, 3, "Snake"),
        "Sample S2E3 Snake. The cause of his hardship becomes apparent.",
      ),
    ).toEqual([]);
  },
);
it("does not transfer a source to a different series", () => {
  const c = makeCandidate("Sample", 2, 18, "Home");
  expect(
    sourceEvidence(
      "Sample: Season 2: Hometown",
      c,
      [{ url: "https://source.test", quote: "Other Show S2E18 Hometown Home" }],
      {
        text: "",
        sources: [
          {
            url: "https://source.test",
            title: "Other Show",
            content: "Other Show S2E18 Hometown Home",
          },
        ],
      },
    ),
  ).toEqual([]);
});

it(
  "reads an alias from a labeled episode " +
    "table on a season-specific source",
  () => {
    const quote =
      '| 42 | 18 | "The First Measure" / "The First Method" | May 9, 2023 |';
    const research = {
      text: "",
      sources: [
        {
          url: "https://source.test",
          title: "Vinland Saga season 2",
          content:
            "| No. overall | No. in season | Title | Original release date " +
            "|\n" +
            quote,
        },
      ],
    };
    const proof = [{ url: "https://source.test", quote }];
    expect(
      sourceEvidence(
        "Vinland Saga: Season 2: The First Measure",
        makeCandidate("Vinland Saga", 2, 18, "The First Method"),
        proof,
        research,
      ),
    ).toHaveLength(1);
    expect(
      sourceEvidence(
        "Vinland Saga: Season 2: The First Measure",
        makeCandidate("Vinland Saga", 2, 42, "The First Method"),
        proof,
        research,
      ),
    ).toEqual([]);
    expect(
      sourceEvidence(
        "Vinland Saga: Season 1: The First Measure",
        makeCandidate("Vinland Saga", 1, 18, "The First Method"),
        proof,
        research,
      ),
    ).toEqual([]);
  },
);
it(
  "does not guess table column meaning " + "or season from unlabeled numbers",
  () => {
    const quote = '| 42 | 18 | "The First Measure" / "The First Method" |';
    expect(
      check(
        "Vinland Saga: Season 2: The First Measure",
        makeCandidate("Vinland Saga", 2, 18, "The First Method"),
        quote,
      ),
    ).toEqual([]);
  },
);
it(
  "keeps source episode and season " + "metadata separate from unrelated prose",
  () => {
    const quote = "Episode 18: The First Measure (The First Method).";
    expect(
      sourceEvidence(
        "Vinland Saga: Season 2: The First Measure",
        makeCandidate("Vinland Saga", 2, 18, "The First Method"),
        [{ url: "https://source.test", quote }],
        {
          text: "",
          sources: [
            {
              url: "https://source.test",
              title: "Vinland Saga season 2",
              content: quote,
            },
          ],
        },
      ),
    ).toHaveLength(1);
  },
);

it(
  "extracts exact source passages " + "without model text or synthetic joins",
  () => {
    const content =
      "Guide\n\n| 42 | 18 | The First Measure / The First Method " +
      "|\n[...]\nSeparate entry";
    const r = {
      text: "Fabricated source sentence.",
      sources: [
        { url: "https://source.test", title: "Vinland Saga season 2", content },
      ],
    };
    const passages = sourcePassages(r);
    expect(
      passages.some(
        (p) => p.quote === "| 42 | 18 | The First Measure / The First Method |",
      ),
    ).toBe(true);
    expect(passages.every((p) => content.includes(p.quote))).toBe(true);
    expect(passages.some((p) => p.quote.includes("Fabricated"))).toBe(false);
  },
);

it(
  "does not use another series even when its episode alias and coordinates " +
    "match",
  () => {
    expect(
      check(
        "Unrelated Series: Season 2: Hometown",
        makeCandidate("Sample", 2, 18, "Home"),
        "Sample S2E18 Hometown (Home).",
      ),
    ).toEqual([]);
  },
);
it("supports explicit season-times-episode guide notation", () => {
  expect(
    check(
      "Sample: Season 2: Hometown",
      makeCandidate("Sample", 2, 18, "Home"),
      "Sample Hometown (Home) Episode: 2x18",
    ),
  ).toHaveLength(1);
});

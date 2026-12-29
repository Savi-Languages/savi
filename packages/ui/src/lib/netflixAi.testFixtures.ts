import { expect, vi } from "vitest";
import type { NetflixCandidate, NetflixResearch } from "./netflixAi";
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

export { match, group, candidate, research, evidence, backend, verdict };

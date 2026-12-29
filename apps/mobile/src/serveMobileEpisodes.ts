import type { MobileQaFixture } from "./qaReviewFixture";
import type { MobileQaRequest } from "./qaReviewRequests";
export function serveMobileEpisodes(
  fixture: MobileQaFixture,
  request: MobileQaRequest,
): Response | Promise<Response> | undefined {
  const {
    respond,
    identityKey,
    identity,
    netflixFixtureKey,
    netflixFixtureSource,
    line,
  } = fixture;
  const { path, body } = request;
  if (path === "/v2/words/mark-known") return respond({ ok: true });
  if (path === "/v2/settings")
    return respond({
      settings: {
        saviDailyAdmissions: { value: 20 },
        saviRecordedHistoryComplete: { value: true },
        mediaIdentity: {
          value: {
            [identityKey]: { schema: 1, source: "sample-targets", identity },
            [netflixFixtureKey]: {
              schema: 1,
              source: netflixFixtureSource,
              identity: { ...identity, episode: 1 },
            },
          },
        },
      },
    });
  if (path === "/v2/settings/saviEpisodeDiscoveries")
    fixture.discoveriesEnabled = body.value;
  if (path.startsWith("/v2/settings/"))
    return respond({ value: body.value, updatedAtMs: body.updatedAtMs });
  if (path === "/v2/episodes")
    return respond({
      episodes: [
        {
          id: "sample-ep2",
          title: "S01E02 Episode 2",
          lang: "ja",
          lineCount: 1,
          durationMs: 5000,
          takeCount: 1,
          show: "Antihero",
          createdAtMs: 1,
        },
      ],
    });
  if (path === "/v2/episodes/1/1/2/targets")
    return respond({
      profileHash: "sample",
      deckVersion: "1",
      source: "rules",
      generatedAtMs: 1,
      retryAfterMs: null,
      timing: "approximate-provider-cues",
      targets: [
        {
          lemma: "著しい",
          reading: "いちじるしい",
          gloss: "striking; remarkable; considerable",
          reason: "A useful formal expression in this episode.",
          count: 2,
          firstAtMs: 852000,
          firstCueIndex: 1,
          exampleCue: line,
          band: 1,
          recall: 0,
          score: 1,
          episodesAway: 0,
        },
      ],
    });
  if (path === "/v2/episodes/sample-ep2")
    return respond({
      lines: [{ startMs: 0, endMs: 5000, sourceStartMs: 852000, text: line }],
    });
  if (path === "/v2/episodes/sample-ep2/subtitles")
    return new Response("1\n00:14:12,000 --> 00:14:17,000\n" + line + "\n");
  return undefined;
}

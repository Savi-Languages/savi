import type { ReviewQaFixture } from "./reviewFixture";
import type { ReviewQaRequest } from "./reviewRequests";
export function serveReviewEpisodeMedia(
  fixture: ReviewQaFixture,
  request: ReviewQaRequest,
): Response | Promise<Response> | undefined {
  const {
    readingsQa,
    flashcardLibrary,
    fixtureCardCount,
    respond,
    flashcardCue,
    coastMirror,
    meanings,
    continuousQa,
    continuousEpisodes,
    coastReview,
    line,
  } = fixture;
  const { path, url } = request;
  if (flashcardLibrary) {
    const episodes = Array.from({ length: fixtureCardCount }, (_, i) => ({
      id: "flashcard-" + (i + 1),
      title:
        request.surface === "episodes" && i === 0
          ? "A very long title ".repeat(6)
          : "Recording " + (i + 1),
      lang: "ja",
      lineCount: 1,
      durationMs: 5000,
      takeCount: 1,
      createdAtMs: 1,
      show: "Flashcard samples",
    }));
    if (path === "/v2/episodes") {
      const id = url.searchParams.get("id");
      return respond({
        episodes: id ? episodes.filter((e) => e.id === id) : episodes,
      });
    }
    const episode = episodes.find((e) => path === "/v2/episodes/" + e.id);
    if (episode)
      return respond({
        ...episode,
        source: "sample",
        spans: [],
        lines: [flashcardCue(episode)],
      });
    if (/^\/v2\/review\/[^/]+\/session$/.test(path))
      return respond({
        backlogSize: episodes.length,
        throughputPerDay: 2,
        generatedAt: 1,
        cards: episodes.map((e, i) => ({
          lemma: readingsQa
            ? "明日"
            : coastMirror && i === 0
              ? "鏡"
              : meanings && i === 0
                ? "かける"
                : "単語" + (i + 1),
          direction: url.searchParams.get("mode") ?? "comprehension",
          urgency: 1,
          senses: (readingsQa
            ? ["tomorrow"]
            : coastMirror && i === 0
              ? ["mirror"]
              : meanings && i === 0
                ? [
                    "to make a phone call",
                    "to hang or suspend something",
                    "to spend time, money, or effort on something",
                  ]
                : ["word"]
          ).map((gloss) => ({
            senseKey: gloss,
            gloss,
            generated: false,
            urgency: 1,
            retrievability: 0,
          })),
          contexts: [
            {
              source: "episode:" + e.id + ":line:0",
              surface: readingsQa
                ? "明日"
                : coastMirror && i === 0
                  ? "鏡"
                  : meanings && i === 0
                    ? "かけた"
                    : "単語",
              atMs: 1,
            },
          ],
        })),
      });
  }
  if (path === "/v2/episodes" || path === "/v2/library/recent-episodes")
    return respond({
      episodes: continuousQa
        ? continuousEpisodes.map(({ source, ...episode }) => episode)
        : new URLSearchParams(location.search).has("discover")
          ? [
              {
                id: "sample-ep2",
                title: coastReview ? "夕暮れの灯台" : "S01E02 Episode 2",
                lang: "ja",
                lineCount: 1,
                durationMs: 5000,
                takeCount: 1,
                show: coastReview ? "" : "Antihero",
                createdAtMs: 1,
              },
            ]
          : [],
      next: null,
    }); // Exercise the honest unavailable-audio state.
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
  if (path === "/v2/episodes/sample-ep2/annotated")
    return respond({
      lang: "ja",
      lines: [
        {
          index: 0,
          tokens: [
            { text: "弁護士の信用と" },
            { text: "秩序", lemma: "秩序", reading: "ちつじょ" },
            { text: "を" },
          ],
        },
        {
          index: 1,
          tokens: [
            { text: "著しく", lemma: "著しい" },
            { text: "低下させたんだぞ。" },
          ],
        },
      ],
    });
  if (path === "/v2/episodes/sample-ep2/synthesis")
    return respond({ new: [], wordBox: [] });
  if (path === "/v2/episodes/sample-preview/annotated")
    return respond({ lang: "ja", lines: [] });
  if (path === "/v2/episodes/sample-preview/synthesis")
    return respond({
      episodeId: "sample-preview",
      lang: "ja",
      knownTokens: 0,
      reportableTokens: 0,
      new: [],
      wordBox: [],
    });
  if (
    path === "/v2/episodes/sample-ep2" ||
    path === "/v2/episodes/sample-preview"
  )
    return respond({
      title: path.endsWith("sample-preview")
        ? "Synthetic preview"
        : "S01E02 Episode 2",
      source: "sample",
      lang: "ja",
      show: "Antihero",
      spans: [],
      lines: request.playerLines(request.timerFixture, request.passageFixture),
    });
  if (/^\/v2\/episodes\/sample-ep[13]$/.test(path)) {
    const number = path.endsWith("1") ? 1 : 3;
    return respond({
      title: `S01E0${number} Episode ${number}`,
      source: "sample",
      lang: "ja",
      show: "Antihero",
      spans: [],
      lines: request.playerLines(false),
    });
  }
  if (path === "/v2/episodes/sample-current")
    return respond({
      title: "The episode that stays",
      source: "sample",
      lang: "ja",
      show: "Antihero",
      spans: [],
      lines: Array.from({ length: 25 }, (_, index) => ({
        index,
        startMs: index * 1200,
        endMs: (index + 1) * 1200,
        sourceStartMs: index * 1200,
        text: index === 10 ? line : `字幕 ${index + 1}`,
      })),
    });
  if (path.startsWith("/v2/episodes/continuous-")) {
    const id = decodeURIComponent(path.slice("/v2/episodes/".length));
    const episode = continuousEpisodes.find((candidate) => candidate.id === id);
    return respond({
      title: episode?.title ?? "Continuous playback fixture",
      source: "sample",
      lang: "ja",
      show: episode?.show ?? "Fixture",
      spans: [],
      lines: [
        { index: 0, startMs: 0, endMs: 30000, sourceStartMs: 0, text: line },
      ],
    });
  }
  if (path === "/v2/episodes/sample-ep2/subtitles")
    return new Response("1\n00:14:12,000 --> 00:14:17,000\n" + line + "\n");
  return undefined;
}

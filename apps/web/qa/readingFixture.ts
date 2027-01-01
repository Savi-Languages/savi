import listenStory from "./studio-android/listen.json";
import {
  emptyReadingProgress,
  type ReadingRecord,
} from "../../../packages/ui/src/lib/reading";
import type { TakeSummary } from "@ui/lib/types";
import { createReadingEpisodeFixtures } from "./readingEpisodeFixtures";
export function createReadingQaFixture() {
  const episodes = createReadingEpisodeFixtures();
  const { fixtureOptions, wordDialog, showEpisodes } = episodes;
  const { showSidecar, savedRecording } = episodes;
  const ID = "11111111-1111-4111-8111-111111111111";
  const coastHome = fixtureOptions.has("coastHome");
  const coastListen = coastHome || fixtureOptions.has("coastListen");
  const makeRecord = (): ReadingRecord => ({
    document: {
      id: ID,
      title: coastListen ? "夕暮れの灯台" : "雨上がりの散歩",
      author: coastListen ? "森 直人" : "Soak · Original QA fixture",
      lang: fixtureOptions.get("bookLanguage") ?? "ja",
      sentences: coastListen
        ? listenStory
        : [
            {
              text: "雨が止んだ。",
              startMs: 0,
              endMs: 3000,
              words: [
                { text: "雨", reading: "あめ", startMs: 0, endMs: 1000 },
                { text: "が", startMs: 1000, endMs: 1500 },
                {
                  text: "止んだ",
                  reading: "やんだ",
                  startMs: 1500,
                  endMs: 2700,
                },
              ],
            },
            {
              text: "猫が静かな道を歩いている。",
              startMs: 4000,
              endMs: 7000,
              words: [
                { text: "猫", reading: "ねこ", startMs: 4000, endMs: 5000 },
              ],
            },
            ...Array.from({ length: 58 }, (_, i) => ({
              text: `木の葉に、小さな水の玉が光っていた。私はゆっくり歩いて、朝の空気を吸い込んだ。${i + 1}`,
            })),
          ],
    },
    progress: coastListen
      ? { ...emptyReadingProgress(), bookmarks: [1, 3] }
      : emptyReadingProgress(),
    version: 1,
    updatedAtMs: 1,
  });
  let records: ReadingRecord[] = JSON.parse(
    localStorage.getItem("savi.qa.reading.remote") ?? "null",
  ) ?? [makeRecord()];
  if (coastHome && records.length === 1) {
    const first = records[0];
    if (fixtureOptions.has("longSavedTitle"))
      first.document.title =
        "夕暮れの灯台と遠くの海を眺めながら歩いた長い夏の思い出";
    first.document.author = "海辺の手紙 · S1 E1";
    first.progress = {
      ...first.progress,
      sentence: 1,
      audioMs: 4000,
      startedAtMs: 10,
      lastReadAtMs: 20,
    };
    first.document.sentences.push({
      text: "また明日、ここで会おう。",
      startMs: 37000,
      endMs: 42000,
    });
    for (const [index, title, author, text, endMs] of [
      [
        2,
        "北へ向かう列車",
        "海辺の手紙 · S1 E2",
        "列車の窓から、雪の降る町が見えた。",
        9000,
      ],
      [
        3,
        "朝の市場",
        "町の声 · S1 E1",
        "朝の市場には、みかんの香りが広がっていた。",
        10000,
      ],
    ] as const) {
      records.push({
        document: {
          id: ID.slice(0, -1) + index,
          title,
          author,
          lang: "ja",
          sentences: [{ text, startMs: 0, endMs }],
        },
        progress: emptyReadingProgress(),
        version: 1,
        updatedAtMs: 10 - index,
      });
    }
  }
  if (fixtureOptions.has("coastEpisodeProgress")) {
    const episode = showEpisodes[0];
    records[0].document.source = {
      kind: "episode",
      episodeId: episode.id,
      episodeKey: episode.captureId + ":" + episode.lang,
      captureId: episode.captureId,
      showTitle: episode.show,
      showKey: episode.showId,
      adapterVersion: 1,
      transcriptHash: "1".repeat(64),
      sidecarHash: "2".repeat(64),
      audioMd5: null,
      transcriptScope: "raw-track",
      audioCoverage: "complete",
    };
  }
  if (fixtureOptions.has("findBookOffline")) {
    for (const index of [39, 54])
      records[0].document.sentences[index] = { text: "鉛筆を持つ。" };
  }
  if (fixtureOptions.has("coastReader")) {
    const first = records[0];
    first.progress = {
      ...first.progress,
      sentence: 1,
      audioMs: 4000,
      startedAtMs: 10,
      lastReadAtMs: 20,
      bookmarks: [],
    };
  }
  const dialogSentence = fixtureOptions.has("clippedDictionaryHit")
    ? "雨。何と言うのでしょう？"
    : fixtureOptions.has("legacyRuby")
      ? "雨あめが止んだ。雨。"
      : "雨が止んだ。雨。";
  if (wordDialog && !coastHome) {
    records[0].document.sentences = [
      { text: "Opening credits." },
      { text: "猫。", startMs: 0, endMs: 1000 },
      { text: dialogSentence, startMs: 2000, endMs: 3500 },
    ];
    if (fixtureOptions.has("cloudCard")) {
      records[0].document.sentences.push({
        text: "道がぬれています。",
        startMs: 4000,
        endMs: 5500,
      });
    }
    if (fixtureOptions.has("longTranscript")) {
      for (let n = 1; n <= 120; n++) {
        records[0].document.sentences.push({
          text: n % 2 ? "猫。" : "雨が止んだ。雨。",
          startMs: 4000 * n,
          endMs: 4000 * n + 1500,
        });
      }
    }
    if (fixtureOptions.has("longMoment")) {
      const repeated = "灯台の光が見えた。" + "Harbour".repeat(9);
      records[0].document.sentences[1].text = repeated;
      records[0].document.sentences[2].text = repeated;
    }
  }
  if (fixtureOptions.has("expression") && records[0]?.document.id === ID) {
    records[0].document.sentences[0] = {
      text: "屋根裏の散歩者。",
      startMs: 0,
      endMs: 3000,
      words: [
        { text: "屋根", reading: "やね", startMs: 0, endMs: 1000 },
        { text: "裏", reading: "うら", startMs: 1000, endMs: 1500 },
      ],
    };
  }
  const providerKeys = fixtureOptions.has("coastAccount")
    ? ["anthropic", "openai", "openrouter", "gemini", "groq", "cerebras"].map(
        (provider, i) => ({
          provider,
          id: "provider-" + i,
          key: "••••2308",
          masked: true,
          label: null,
          model: null,
          createdAtMs: 100 - i,
          exhaustedUntilMs: 0,
        }),
      )
    : [];
  let settings: Record<
    string,
    {
      value: unknown;
      updatedAtMs: number;
      version?: number;
    }
  > = JSON.parse(localStorage.getItem("savi.qa.reading.settings") ?? "{}");
  const items: unknown[] = [];
  const wordHistory = fixtureOptions.has("wordHistory");
  const firstEncounter = Date.UTC(2025, 4, 14, 12);
  if (fixtureOptions.has("videoStudy")) {
    // Three confirmed actions on the second occurrence of the same cue.
    const episode = showEpisodes[0];
    const cue = showSidecar.lines[1];
    const removed = fixtureOptions.has("removedCue");
    for (const [focus, state, feedback] of [
      ["言葉", "bookmark", null],
      ["同じ", "scheduled", null],
      ["一度", "bookmark", "already_known"],
    ] as const) {
      const bookmark = {
        id: "video-" + focus,
        lang: "ja",
        show: episode.show,
        episodeId: removed ? "removed-source" : episode.captureId,
        episodeTitle: removed ? "Deleted private recording" : episode.title,
        lineText: removed ? "Deleted private example" : cue.text,
        lineStartMs: cue.sourceStartMs,
        lineEndMs: cue.sourceStartMs + cue.endMs - cue.startMs,
        focus,
        meaning: wordHistory && focus === "同じ" ? "same" : "",
        state: "bookmark",
        reason: "Saved while watching",
        kind: "bookmark",
        bookmarked: true,
        dismissed: false,
        createdAtMs: wordHistory ? firstEncounter + 60000 : 1000,
      };
      items.push(bookmark);
      if (wordHistory && focus === "同じ") {
        const doc = records[0].document;
        const text = "同じ場所で待つ。";
        doc.sentences[1] = { text, startMs: 4000, endMs: 9000 };
        items.push(
          {
            ...bookmark,
            id: "early",
            kind: "hover",
            lineStartMs: 10000,
            lineEndMs: 13000,
            createdAtMs: firstEncounter,
          },
          {
            ...bookmark,
            id: "book",
            episodeId: "reading:" + ID + ":1",
            episodeTitle: doc.title,
            lineText: text,
            lineStartMs: 4000,
            lineEndMs: 9000,
            createdAtMs: firstEncounter + 90000,
          },
        );
      }
      // A legacy target and an explicit bookmark can share a source.
      // Listening alone does not put vocabulary in review.
      items.push({
        ...bookmark,
        id: "target-" + focus,
        kind: "learn",
        learningKind: focus === "言葉" ? "listening" : "vocabulary",
        state: focus === "言葉" ? "scheduled" : state,
        feedback,
        dismissed: !!feedback,
        createdAtMs: 900,
      });
    }
  }
  const knownFixtureWords = new Set<string>();
  if (fixtureOptions.has("searchItems")) {
    if (fixtureOptions.has("savedOrigin")) {
      records[0].progress.audioMs = 0;
      records[0].progress.sentence = 0;
    }
    const cue = showSidecar.lines[1];
    const item = {
      id: "search-word",
      episodeId: coastHome ? "reading:" + ID + ":1" : showEpisodes[0].id,
      lineStartMs: coastHome ? 4000 : cue.sourceStartMs,
      lineEndMs: coastHome ? 9000 : cue.sourceStartMs + cue.endMs - cue.startMs,
      episodeTitle: coastHome ? "夕暮れの灯台" : showEpisodes[0].title,
      lang: "ja",
      focus: "鏡",
      meaning: "mirror",
      lineText: coastHome ? records[0].document.sentences[1].text : cue.text,
      state: "bookmark",
      kind: "bookmark",
      createdAtMs: Date.now(),
    };
    if (savedRecording) {
      items.push({
        ...item,
        id: "replaced-recording",
        focus: "古い",
        lineText: "古い字幕のようだった。",
      });
    }
    if (coastHome && fixtureOptions.has("coastSaved")) {
      item.meaning = "かがみ · mirror";
      const story = records[0].document.sentences;
      const words = [
        ["灯台", "とうだい · lighthouse"],
        ["砂浜", "すなはま · sandy beach"],
        ["合図", "あいず · signal"],
        ["銀色", "ぎんいろ · silver"],
        ["海", "うみ · sea"],
        ["夕暮れ", "ゆうぐれ · dusk"],
        ["丘", "おか · hill"],
        ["父", "ちち · father"],
      ];
      words.forEach(([focus, meaning], i) => {
        const n = story.findIndex((line) => line.text.includes(focus));
        if (n < 0) throw new Error("Missing fixture word " + focus);
        items.push({
          ...item,
          id: "saved-" + i,
          episodeId: "reading:" + ID + ":" + n,
          lineStartMs: story[n].startMs,
          lineEndMs: story[n].endMs,
          lineText: story[n].text,
          focus,
          meaning,
          createdAtMs: item.createdAtMs - i - 1,
        });
      });
    }
    if (fixtureOptions.has("duplicateSave")) {
      const phrase = {
        ...item,
        id: "saved-phrase",
        focus: "海の鏡",
        meaning: "sea mirror",
        reason: "Saved phrase",
      };
      items.push(phrase, {
        ...phrase,
        id: "prior-phrase",
        reason: "",
        kind: "learn",
        state: "scheduled",
        show: "Distant shore",
      });
      items.push({
        ...item,
        id: "prior-study",
        kind: "learn",
        state: "scheduled",
        show: "Old Harbour",
      });
    }
    items.push(item, {
      ...item,
      id: "different-language",
      lang: "fr",
      focus: "miroir",
    });
  }
  let failBookmark = fixtureOptions.has("failBookmarkOnce");
  let failQuestion = fixtureOptions.has("failQuestionOnce");
  let failDictionaryOnce = fixtureOptions.get("failDictionary") === "once";
  let failReadingOnce = fixtureOptions.get("failReading") === "once";
  let conflictOnce = fixtureOptions.has("conflictProgressOnce");
  const capturePreview = fixtureOptions.has("captureSelection");
  let captures: TakeSummary[] = [1, 2, 3].map((n) => ({
    takeId: "take-" + n,
    createdAtMs: Date.UTC(2026, 0, n),
    durationMs: [34000, 42000, 25000][n - 1],
    coveredRanges: [[[0, 34000]], [[22000, 42000]], [[5000, 25000]]][n - 1] as [
      number,
      number,
    ][],
    enabled: n !== 3,
  }));
  let failRebuild = fixtureOptions.has("failRebuildOnce");
  const dictionarySamples: Record<
    string,
    { reading: string; gloss: string; pos: string }
  > = {
    鏡: { reading: "かがみ", gloss: "mirror", pos: "noun" },
    丘: { reading: "おか", gloss: "hill", pos: "noun" },
    灯台: { reading: "とうだい", gloss: "lighthouse", pos: "noun" },
    銀色: { reading: "ぎんいろ", gloss: "silver", pos: "noun" },
    銀色の鏡: {
      reading: "ぎんいろのかがみ",
      gloss: "a silver mirror",
      pos: "phrase",
    },
    夕暮れ: { reading: "ゆうぐれ", gloss: "dusk", pos: "noun" },
    海: { reading: "うみ", gloss: "sea", pos: "noun" },
    雨: { reading: "あめ", gloss: "rain", pos: "noun" },
    止む: { reading: "やむ", gloss: "to stop", pos: "verb" },
    で: { reading: "で", gloss: "at the location of", pos: "particle" },
    猫: { reading: "ねこ", gloss: "cat", pos: "noun" },
    ありがとう: {
      reading: "ありがとう",
      gloss: "thank you",
      pos: "expression",
    },
  };
  const respond = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  const localDictionary = import.meta.env.VITE_READING_DICTIONARY === "local";
  async function localStudy(path: string, body: unknown = {}) {
    return fetch("/__qa/reading-study", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path, body }),
    });
  }
  const tokenCache = new Map<string, Promise<unknown[]>>();
  function previewTokens(text: string): Promise<unknown[]> {
    if (!tokenCache.has(text)) {
      tokenCache.set(
        text,
        localStudy("/v2/tokenize", { lang: "ja", text })
          .then(async (response) => {
            if (!response.ok) throw Error("Local tokenizer unavailable");
            const result = await response.json();
            return result.tokens;
          })
          .catch((error) => {
            tokenCache.delete(text);
            throw error;
          }),
      );
    }
    return tokenCache.get(text)!;
  }
  let forecastSaved = true;
  const forecast = {
    id: "coast",
    lang: "ja",
    tmdbId: 81,
    mediaType: "tv",
    seasonNumber: 1,
    title: "夕暮れの灯台",
    posterUrl: null,
    rating: 8.2,
    genres: ["Drama"],
    episodeCount: 5,
    totalRuntimeMinutes: 125,
    knownRatio: 0.91,
    gainPerHour: 7.2,
    gainedCount: 15,
    seededCount: 2,
    wordsPerMinute: 118,
    speakingMs: 100000,
    tokenCount: 197,
    reviewsPerDay: 16,
    viewMinutesPerDay: 30,
    watchGlossed: true,
    simDays: 5,
    createdAtMs: 1000,
    distributionAvailable: true,
    gainBands: [
      { band: 1, label: "1–1000", count: 5 },
      { band: 3, label: "2001–3000", count: 10 },
    ],
    gainOffList: 0,
    gainSupersenses: [],
  };
  let driveLinked = false;
  let drivePending = false;
  return {
    ...episodes,
    wordHistory,
    firstEncounter,
    ID,
    coastHome,
    coastListen,
    records,
    capturePreview,
    captures,
    respond,
    forecastSaved,
    forecast,
    driveLinked,
    drivePending,
    failRebuild,
    dialogSentence,
    settings,
    failReadingOnce,
    localDictionary,
    previewTokens,
    conflictOnce,
    failDictionaryOnce,
    localStudy,
    dictionarySamples,
    failQuestion,
    providerKeys,
    knownFixtureWords,
    items,
    failBookmark,
  };
}
export type ReadingQaFixture = ReturnType<typeof createReadingQaFixture>;

import { installFixtureVoice } from "./syntheticVoice";
import { loadAudioSync } from "@ui/lib/audioSyncSettings";
import { practiceScene } from "./practiceScene";
import listenStory from "./studio-android/listen.json";
import { configureReadingTranscription } from "@ui/lib/readingImportMedia";
// Synthetic QA surface only. Its API cannot reach personal Savi or AI services.
import { configureFileExport } from "../../../packages/ui/src/lib/fileExport";
import { configureAnkiFileExport } from "@ui/lib/ankiFileExport";
import { sampleAudio } from "./sampleAudio";
import { createRoot } from "react-dom/client";
import { useState } from "react";
import "../src/index.css";
import { api, daemonApi, drive, positions } from "@ui/lib/instances";
import { useRoute, goBack } from "../../../packages/ui/src/lib/navigation";
import { readingReviewItem } from "@ui/lib/readingStudy";
import { ReadingAnkiQueue } from "@ui/lib/readingLocalTools";
import { ReadingRepository } from "@ui/lib/readingRepository";
import {
  emptyReadingProgress,
  readingSummary,
  type ReadingRecord,
} from "../../../packages/ui/src/lib/reading";
import { resetAppLang } from "@ui/lib/appLang";
import SaviApp from "@ui/App";
import { navigate } from "@ui/lib/navigation";
import ReadingPage, { useReadingLibraryState } from "@ui/views/ReadingPage";
import ReaderView from "../../../packages/ui/src/views/ReaderView";
import PlayerView from "@ui/views/PlayerView";
import SynthesisView from "@ui/views/SynthesisView";
import TakesView from "@ui/views/TakesView";
import type { TakeSummary } from "@ui/lib/types";
import AppShell from "../../../packages/ui/src/views/AppShell";
// SPA navigation changes the address while the fixture is still running.
const fixtureOptions = new URLSearchParams(location.search);
if (fixtureOptions.has("vocabulary")) installFixtureVoice();
if (fixtureOptions.has("httpAudio")) {
  // Let Vite resolve the same clip in development and release QA builds.
  // The speech clip ends before the second passage starts at four seconds.
  const audioUrl =
    fixtureOptions.get("httpAudio") === "long"
      ? new URL("../../mobile/public/qa-audio.m4a", import.meta.url).href
      : new URL("../../mobile/public/qa-speech-ja.m4a", import.meta.url).href;
  const original = URL.createObjectURL.bind(URL);
  URL.createObjectURL = (blob) =>
    blob instanceof Blob && blob.type.startsWith("audio/")
      ? audioUrl
      : original(blob);
}
const wordDialog = fixtureOptions.get("wordDialog");
if (fixtureOptions.has("transcriptionPreview")) {
  configureReadingTranscription({
    models: [{ id: "fixture", label: "Fixture only" }],
    description: "Isolated fixture",
    transcribe: async () => {
      if (fixtureOptions.has("holdTranscript")) {
        await new Promise<void>((resolve) =>
          window.addEventListener("qa:finish-transcription", () => resolve(), {
            once: true,
          }),
        );
      }
      return {
        id: crypto.randomUUID(),
        lang: "ja",
        title: "Transcript",
        author: "",
        sentences: [{ text: "雨です。", startMs: 0, endMs: 1000 }],
      };
    },
  });
}
if (fixtureOptions.get("failFileExport") === "once") {
  configureFileExport(async () => {
    configureFileExport(null);
    throw new Error("Could not open the save sheet. Try exporting again.");
  });
}
if (fixtureOptions.has("ankiFilePreview")) {
  configureAnkiFileExport(async (payload) => {
    window.dispatchEvent(
      new CustomEvent("savi.qa.anki-file", { detail: payload }),
    );
  });
}
const showFixture = fixtureOptions.has("shows");
const showLanguage = fixtureOptions.get("showLanguage") ?? "ja";
let rejectScenePool = fixtureOptions.has("rejectScenePool");
const practiceFixture = fixtureOptions.has("practice");
const showEpisodes = [1, 2, 10].map((n) => ({
  id: `QA Show/S01E${String(n).padStart(2, "0")}`,
  title: practiceFixture
    ? n === 1
      ? "海辺の喫茶店"
      : n === 2
        ? "朝の市場"
        : "星空の下で"
    : `S01E${String(n).padStart(2, "0")} · A walk after rain`,
  show: practiceFixture ? "町の声" : "QA Show",
  showId: "qa-show",
  captureId: `qa-capture-${n}`,
  lang: showLanguage,
  lineCount: 2,
  durationMs: 12000,
  takeCount: 1,
}));
if (fixtureOptions.has("coastShelf")) {
  const names = ["海辺の手紙", "町の声", "市場の日本語"];
  const titles = [
    "夕暮れの灯台",
    "北へ向かう列車",
    "星空の下で",
    "朝の市場",
    "町の音",
    "朝の挨拶",
    "新鮮な果物",
    "みかん",
  ];
  const base = showEpisodes[0];
  showEpisodes.splice(
    0,
    showEpisodes.length,
    ...titles.map((part, i) => {
      const show = names[Math.floor(i / 3)];
      const title = "S1E" + ((i % 3) + 1) + " · " + part;
      return {
        ...base,
        id: show + "/" + title,
        title,
        show,
        showId: show,
        captureId: "qa-coast-" + i,
        createdAtMs: 200 - i,
        durationMs: i ? 9000 : 42000,
      };
    }),
  );
}
if (fixtureOptions.has("looseRecording")) {
  showEpisodes.push({
    ...showEpisodes[0],
    id: "starlight",
    show: "",
    showId: "",
    title: "星空の下で",
    captureId: "star-2",
    durationMs: 8000,
  });
}
const soundCues = fixtureOptions.has("soundCues");
const cueText = (n: number) =>
  fixtureOptions.has("repeatCue") && (n === 0 || n === 2)
    ? "同じ言葉をもう一度。"
    : practiceFixture
      ? n === 0
        ? "「今日は何にしますか。」"
        : "「紅茶をお願いします。」"
      : soundCues && n === 2
        ? "（エンジン音）"
        : `第${n + 1}節。雨が止んだ。猫が静かな道を歩いている。`;
const showSidecar = {
  title: fixtureOptions.has("legacyPosition") ? "夕暮れの灯台" : "QA episode",
  source: "fixture",
  lang: "ja",
  spans: [],
  lines: [
    {
      index: 0,
      text: cueText(0),
      sourceStartMs: 10000,
      startMs: 0,
      endMs: 3000,
    },
    {
      index: 2,
      text: cueText(2),
      sourceStartMs: 18000,
      startMs: 4000,
      endMs: 7000,
    },
    ...(soundCues
      ? [
          {
            index: 3,
            text: cueText(3),
            sourceStartMs: 22000,
            startMs: 9000,
            endMs: 11000,
          },
        ]
      : []),
  ],
};
const showSubtitles =
  "WEBVTT\n\n" +
  Array.from({ length: 60 }, (_, i) => {
    const time = (t: number) =>
      `00:${String(Math.floor(t / 60)).padStart(2, "0")}:` +
      `${String(t % 60).padStart(2, "0")}.000`;
    return `${time(10 + i * 4)} --> ${time(13 + i * 4)}\n${cueText(i)}`;
  }).join("\n\n");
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
              { text: "止んだ", reading: "やんだ", startMs: 1500, endMs: 2700 },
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
let settings: Record<string, { value: unknown; updatedAtMs: number }> =
  JSON.parse(localStorage.getItem("savi.qa.reading.settings") ?? "{}");
const items: unknown[] = [];
const knownFixtureWords = new Set<string>();
if (fixtureOptions.has("searchItems")) {
  if (fixtureOptions.has("savedOrigin")) {
    records[0].progress.audioMs = 0;
    records[0].progress.sentence = 0;
  }
  const item = {
    id: "search-word",
    episodeId: coastHome ? "reading:" + ID + ":1" : "qa-episode",
    lineStartMs: 4000,
    lineEndMs: 9000,
    episodeTitle: "夕暮れの灯台",
    lang: "ja",
    focus: "鏡",
    meaning: "mirror",
    lineText: coastHome
      ? records[0].document.sentences[1].text
      : "海は鏡のようだった。",
    state: "bookmark",
    kind: "bookmark",
    createdAtMs: Date.now(),
  };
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
  ありがとう: { reading: "ありがとう", gloss: "thank you", pos: "expression" },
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
export const sampleFetch: typeof fetch = async (input, init) => {
  if (
    fixtureOptions.has("studyOffline") &&
    /\/v2\/(dict|ai\/translate|ai\/chat|review\/card)/.test(String(input))
  )
    return new Response(JSON.stringify({ error: "Study services offline" }), {
      status: 503,
      headers: { "content-type": "application/json" },
    });
  const url = new URL(String(input), location.origin),
    path = url.pathname,
    body = typeof init?.body === "string" ? JSON.parse(init.body) : {},
    method = init?.method ?? "GET";
  if (fixtureOptions.has("coastHistory")) {
    if (path === "/v2/history/sessions") return respond({ sessions: [] });
    if (path === "/v2/shows/search") {
      const title = "海辺の手紙";
      const show = { title, tmdbId: 81, mediaType: "tv" };
      return respond({
        results: url.searchParams.get("query") === title ? [show] : [],
      });
    }
    if (path === "/v2/shows/81/season/1") {
      const episodes = [1, 2].map((episodeNumber) => ({
        episodeNumber,
        name: episodeNumber === 1 ? "夕暮れの灯台" : "朝の市場",
        runtimeMinutes: 24,
      }));
      const show = { title: "海辺の手紙", seasonCount: 1 };
      return respond({ show, season: { episodes } });
    }
  }
  if (fixtureOptions.has("coastForecast")) {
    if (path === "/v2/media/simulations")
      return respond({ simulations: forecastSaved ? [forecast] : [] });
    if (path === "/v2/media/simulations/coast") {
      if (method === "DELETE") forecastSaved = false;
      return respond(method === "DELETE" ? { ok: true } : forecast);
    }
    if (path.endsWith("/targets"))
      return respond({ topWords: [], episodes: [] });
    if (path === "/v2/media/search") return respond({ results: [forecast] });
    if (path === "/v2/media/tv/81/season/1")
      return respond({
        show: { ...forecast, seasonCount: 1 },
        season: {
          seasonNumber: 1,
          episodes: [1, 2, 3, 4, 5].map((n) => ({
            episodeNumber: n,
            runtimeMinutes: n === 1 ? null : 25,
            name: "Episode " + n,
          })),
        },
      });
    if (
      path === "/v2/media/subtitles" ||
      path === "/v2/media/parse-subtitles"
    ) {
      if (body.episodeNumber === 2 && path === "/v2/media/subtitles")
        return respond({ error: "Missing subtitles" }, 404);
      return respond({
        episodeNumber: body.episodeNumber,
        tokenCount: 197,
        speakingMs: 100000,
        cueCount: 14,
        lemmaCounts: [{ lemma: "鏡", count: 1 }],
        subtitleFileName: "coast.srt",
        source: path.endsWith("parse-subtitles") ? "upload" : "opensubtitles",
      });
    }
    if (path === "/v2/media/simulate") {
      await new Promise((resolve) => setTimeout(resolve, 2500));
      if (body.episodes?.length !== 5)
        return respond({ error: "Incomplete" }, 400);
      forecastSaved = true;
      return respond(forecast);
    }
  }
  if (fixtureOptions.has("coastDrive")) {
    if (path === "/v2/drive/status")
      return respond({
        connected: driveLinked,
        pendingConfirmation: drivePending,
        googleEmail: "alex@example.test",
      });
    if (path === "/v2/drive/oauth/start") {
      drivePending = true;
      return respond({ authUrl: "https://example.test/consent" });
    }
    if (path === "/v2/drive/confirm") {
      drivePending = false;
      driveLinked = true;
      return respond({ ok: true, googleEmail: "alex@example.test" });
    }
    if (path === "/v2/drive" && method === "DELETE") {
      driveLinked = false;
      return respond({ ok: true });
    }
  }
  if (
    fixtureOptions.get("failReading") === "offline" &&
    (path === "/v2/reading" || path.startsWith("/v2/reading/"))
  )
    throw new TypeError("Reading fixture is offline");
  if (fixtureOptions.has("library") && path.endsWith("/distribution")) {
    const gains = (url.searchParams.get("gainsFrom") ?? "")
      .split(",")
      .map((from, i) => ({
        fromMs: Number(from),
        known: [1, 4, 5, 6][i],
        wordBox: [2, 8, 15, 21][i],
        new: [4, 33, 82, 151][i],
      }));
    const bands = [3, 2, 1, 0, 0, 0, 0, 0].map((known, i) => {
      const newCount = [70, 38, 20, 10, 9, 4, 0, 0][i];
      const wordBox = [9, 5, 4, 2, 1, 0, 0, 0][i];
      return {
        band: i + 1,
        label:
          (i * 1000 + 1).toLocaleString() +
          "–" +
          ((i + 1) * 1000).toLocaleString(),
        startRank: i * 1000 + 1,
        endRank: (i + 1) * 1000 + 1,
        total: 1000,
        known,
        wordBox,
        new: newCount,
        untracked: 1000 - known - wordBox - newCount,
      };
    });
    return respond({
      summary: { known: 6, wordBox: 21, new: 151, tracked: 178, gains },
      bands,
      offList: {
        band: 0,
        label: "Other",
        startRank: 0,
        endRank: 0,
        total: 0,
        untracked: 0,
        known: 0,
        new: 0,
        wordBox: 0,
      },
      supersenses: [
        {
          domain: "noun.location",
          label: "Places",
          known: 3,
          wordBox: 8,
          new: 70,
        },
        {
          domain: "noun.object",
          label: "Objects",
          known: 3,
          wordBox: 13,
          new: 81,
        },
      ],
    });
  }
  if (fixtureOptions.has("library") && path === "/v2/stats/personal") {
    const query = url.searchParams;
    return respond({
      lang: query.get("lang"),
      fromMs: Number(query.get("fromMs")),
      toMs: Number(query.get("toMs")),
      measuredMs: 840000,
      known: 38,
      saved: 7,
      due: 3,
    });
  }
  if (fixtureOptions.has("library") && path === "/v2/stats/engagement") {
    const buckets = [12, 25, 8, 31, 17, 20, 14]
      .flatMap((minutes, index) =>
        ["listen", "watch", "flashcard"].map((kind, slot) => ({
          kind,
          bucketStartMs: Date.now() - (6 - index) * 86400000,
          engagedMs: minutes * [30000, 20000, 10000][slot],
        })),
      )
      .filter((b) => b.bucketStartMs >= Number(url.searchParams.get("fromMs")));
    const total = (kind: string) =>
      buckets
        .filter((b) => b.kind === kind)
        .reduce((n, b) => n + b.engagedMs, 0);
    return respond({
      buckets,
      bucketMs: 3600000,
      topSources: [],
      totals: {
        flashcardMs: total("flashcard"),
        chatMs: 0,
        watchMs: total("watch"),
        relistenMs: 0,
        listenMs: total("listen"),
        ambientMs: 0,
      },
    });
  }
  if (fixtureOptions.has("library") && path === "/v2/review/ja/overview")
    return respond({ backlogSize: 15 });
  if (capturePreview && path.includes("/takes")) {
    if (path.endsWith("/takes") && method === "GET")
      return respond({
        libraryId: "qa",
        episodeMaxMs: Math.max(0, ...captures.map((t) => t.durationMs)),
        takes: captures,
      });
    if (path.endsWith("/takes/select") && method === "POST") {
      if (failRebuild) {
        failRebuild = false;
        return respond({ error: "Fixture rebuild unavailable" }, 503);
      }
      captures = (body.order as string[]).map((id) => ({
        ...captures.find((take) => take.takeId === id)!,
        enabled: body.enabled[id],
      }));
      return respond({ ok: true, totalLines: 2, keptDurationMs: 12000 });
    }
    if (method === "DELETE") {
      captures = captures.filter((t) => !path.endsWith("/" + t.takeId));
      return respond({ ok: true, totalLines: 2, keptDurationMs: 12000 });
    }
  }
  if (
    wordDialog &&
    url.origin === location.origin &&
    url.pathname.endsWith("/apps/mobile/public/qa-speech-ja.m4a")
  )
    return fetch(url);
  if (wordDialog && path.startsWith("/v2/episodes/")) {
    if (fixtureOptions.has("report")) {
      const words = [
        ["丘", "おか", 0],
        ["灯台", "とうだい", 0],
        ["銀色", "ぎんいろ", 1],
        ["砂浜", "すなはま", 2],
        ["合図", "あいず", 2],
        ["明かり", "あかり", 3],
        ["海", "うみ", 1],
        ["鏡", "かがみ", 1],
        ["夕暮れ", "ゆうぐれ", 0],
      ] as const;
      if (path.endsWith("/synthesis")) {
        const entries = words.map(([lemma, reading, index]) => ({
          lemma,
          reading,
          lineIndexes: [index],
          occurrences: 1,
          pos: "noun",
        }));
        return respond({
          lang: "ja",
          episodeId: showEpisodes[0].id,
          reportableTokens: 105,
          knownTokens: 4,
          wordBox: entries.slice(0, 8),
          new: entries.slice(8),
        });
      }
      if (path.endsWith("/annotated")) return respond({ lines: [] });
      if (path.endsWith("/recap") && method === "POST") {
        return respond({ words: words.slice(1).map(([word]) => word) });
      }
      if (path.endsWith("/recap/audio")) return respond({}, 404);
    }
    if (path.endsWith("/subtitles"))
      return new Response(
        "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nOpening credits.\n\n" +
          "00:00:10.000 --> 00:00:11.000\n猫。\n\n" +
          "00:00:12.000 --> 00:00:13.500\n" +
          (fixtureOptions.has("legacyRuby")
            ? "<ruby>雨<rt>あめ</rt></ruby>が止んだ。雨。"
            : dialogSentence) +
          (fixtureOptions.has("cloudCard") || fixtureOptions.has("legacyRuby")
            ? "\n\n00:00:14.000 --> 00:00:15.500\n道がぬれています。"
            : ""),
      );
    if (path.split("/").length === 4)
      return respond({
        ...showSidecar,
        lines: records[0].document.sentences.flatMap((s, i) =>
          s.startMs === undefined
            ? []
            : [{ ...s, index: i, sourceStartMs: 10_000 + s.startMs }],
        ),
      });
    return respond({}, 404);
  }
  if (path === "/v2/library/recent-episodes") {
    if (fixtureOptions.has("pagedShows")) {
      const page = Number(url.searchParams.get("after") ?? 0);
      const data = document.body.dataset;
      data.showPages = (data.showPages ?? "") + page;
      if (fixtureOptions.has("failPage") && data.showPages === "012") {
        return respond({}, 503);
      }
      // One long season, a mixed page, then two pages of four shows each.
      const perShow = [24, 2, 6, 6, 3][page];
      const first = [1, 2, 14, 18, 22][page];
      const episodes = Array.from({ length: 24 }, (_, i) => {
        const show = "Series " + (first + Math.floor(i / perShow));
        const title = "S01E" + String(i + 1).padStart(2, "0");
        return {
          ...showEpisodes[0],
          id: show + "/" + title,
          show,
          title,
          showId: show,
          captureId: "capture-" + page + "-" + i,
          createdAtMs: 1000 - (page * 24 + i),
        };
      });
      return respond({ episodes, next: page < 4 ? String(page + 1) : null });
    }
    return respond({
      episodes: showFixture && showLanguage === "ja" ? showEpisodes : [],
      next: null,
    });
  }
  if (path === "/v2/episodes") {
    if (fixtureOptions.has("libraryOffline")) throw Error("Library offline");
    if (fixtureOptions.has("longShelf")) {
      const episodes = Array.from({ length: 36 }, (_, i) => {
        const show = "Series " + String(i + 1).padStart(2, "0");
        return Array.from({ length: i === 32 ? 24 : 1 }, (_, j) => {
          const title = "S01E" + String(j + 1).padStart(2, "0");
          return {
            ...showEpisodes[0],
            show,
            title,
            showId: show,
            id: show + "/" + title,
            captureId: "series-" + i + "-" + j,
          };
        });
      }).flat();
      return respond({ episodes });
    }
    return respond({ episodes: showFixture ? showEpisodes : [] });
  }
  if (showFixture && path.startsWith("/v2/episodes/")) {
    if (fixtureOptions.has("libraryOffline")) throw Error("Library offline");
    if (path.split("/").length === 4) return respond(showSidecar);
    if (path.endsWith("/subtitles")) {
      const track = fixtureOptions.has("updatedTrack")
        ? showSubtitles
            .replace("雨", "<ruby>雨<rt>あめ</rt></ruby>")
            .replace(
              "00:00:22.000 -->",
              "00:00:21.000 --> 00:00:21.900\n" +
                "空を見た。\n\n00:00:22.000 -->",
            )
        : showSubtitles;
      return new Response(track);
    }
    if (path.endsWith("/sync-manifest"))
      return respond({
        capturing: false,
        files: [{ kind: "audio", md5: "a".repeat(32) }],
      });
  }
  if (fixtureOptions.has("alignmentRecovery")) {
    if (path === "/v2/reading/tools")
      return respond({ alignment: true, anki: false });
    if (path === "/v2/reading/align" && method === "POST") {
      const ids: string[] = JSON.parse(
        sessionStorage.getItem("savi.qa.alignment-starts") ?? "[]",
      );
      ids.push(body.id);
      sessionStorage.setItem("savi.qa.alignment-starts", JSON.stringify(ids));
      if (ids.length === 1)
        return respond(
          {
            error:
              "Another audiobook is still aligning on this computer. Try " +
              "again later.",
          },
          429,
        );
      return respond({
        state: "done",
        message: "QA alignment complete",
        result: {
          sentences: body.sentences.map((text: string, i: number) => ({
            text,
            startMs: i * 1000,
            endMs: (i + 1) * 1000,
          })),
          aligned: body.sentences.length,
          total: body.sentences.length,
        },
      });
    }
    if (path.startsWith("/v2/reading/align/"))
      return respond({ error: "Alignment job not found" }, 404);
  }
  if (path === "/v2/reading/tools")
    return respond({ alignment: false, anki: false });
  if (path === "/v2/reading/anki")
    return respond(
      { error: "AnkiConnect is unavailable in this isolated QA preview." },
      503,
    );
  if (path === "/v2/settings") return respond({ settings });
  if (fixtureOptions.has("vocabulary") && path === "/v2/events") {
    const batches = JSON.parse(sessionStorage.getItem("qa.events") ?? "[]");
    batches.push(body);
    sessionStorage.setItem("qa.events", JSON.stringify(batches));
    const stored =
      (body.encounters?.length ?? 0) +
      (body.reviews?.length ?? 0) +
      (body.actions?.length ?? 0) +
      (body.sessions?.length ?? 0);
    return respond({ stored, maxSeq: batches.length });
  }
  if (
    fixtureOptions.has("library") &&
    path === "/v2/words/ja/list" &&
    !fixtureOptions.has("vocabulary")
  ) {
    const query = url.searchParams;
    const offset = Number(query.get("offset") ?? 0);
    const limit = Number(query.get("limit") ?? 20);
    const lemmas =
      "灯台 銀色 丘 駅 明かり 砂浜 合図 鏡 夕暮れ 海 雨 猫 学校 道 食事 空 風 夜 星 夢 春 雪 親 旅 森 日 水".split(
        " ",
      );
    const all = Array.from({ length: 178 }, (_, i) => ({
      lemma: lemmas[i] ?? String.fromCodePoint(0x4e00 + i),
      bucket: i < 6 ? "known" : i < 27 ? "word_box" : "new",
      exposures: 4,
      exposureDays: 2,
      lastSeenMs: Date.now() - i * 2000,
      proficiency: 0.44 + i / 400,
      stability: i < 6 ? 25 : 9,
      difficulty: 4,
      retrievability:
        [0.44, 0.48, 0.49, 0.49, 0.51, 0.52, 0.52, 0.53][i] ?? 0.6,
      urgency: 0.68,
      dueAtMs: Date.now() - 60000,
    })).filter(
      (w) =>
        (!query.has("bucket") || w.bucket === query.get("bucket")) &&
        w.lemma.includes(query.get("q") ?? ""),
    );
    if (query.get("sort") === "alpha")
      all.sort((a, b) => a.lemma.localeCompare(b.lemma, "ja"));
    return respond({
      words: all.slice(offset, offset + limit),
      total: all.length,
      offset,
      limit,
      generatedAt: Date.now(),
    });
  }
  if (fixtureOptions.has("vocabulary") && path === "/v2/words/ja/list") {
    return respond({
      words: [],
      total: 0,
      limit: 200,
      offset: 0,
      generatedAt: Date.now(),
    });
  }
  if (fixtureOptions.has("vocabulary") && path === "/v2/words/ja/buckets") {
    return respond({ buckets: { 学校: "known" } });
  }
  if (practiceFixture && path === "/v2/chat/sessions/s1/turns") {
    return respond({});
  }
  if (practiceFixture && path === "/v2/ai/chat" && body.label === "debrief") {
    return respond({
      text: JSON.stringify({
        summary: "You responded politely with はい、お願いします。",
        notes: [],
      }),
    });
  }
  if (practiceFixture && path === "/v2/chat/sessions") {
    return respond({ sessions: [practiceScene] });
  }
  if (practiceFixture && path === "/v2/chat/sessions/s1") {
    return respond(practiceScene);
  }
  if (
    (practiceFixture || fixtureOptions.has("vocabulary")) &&
    path === "/v2/review/ja/session"
  ) {
    if (practiceFixture && rejectScenePool) {
      rejectScenePool = false;
      return respond({}, 400);
    }
    return respond({
      cards: ["学校", "食事"].map((lemma, i) => ({
        lemma,
        direction: "comprehension",
        urgency: 1,
        exploration: i === 1,
        senses: [
          {
            senseKey: "1",
            gloss: i ? "meal" : "school",
            generated: false,
            urgency: 1,
            retrievability: 0.9,
          },
        ],
      })),
      backlogSize: 2,
      throughputPerDay: 2,
      generatedAt: Date.now(),
    });
  }
  if (path.startsWith("/v2/settings/") && method === "PUT") {
    const key = decodeURIComponent(path.split("/").pop()!);
    settings[key] = body;
    localStorage.setItem("savi.qa.reading.settings", JSON.stringify(settings));
    return respond(body);
  }
  if (path === "/v2/reading" && method === "GET" && failReadingOnce) {
    failReadingOnce = false;
    return new Response(null, { status: 404 });
  }
  if (
    fixtureOptions.get("failReading") === "missing" &&
    (path === "/v2/reading" || path.startsWith("/v2/reading/"))
  )
    return new Response(null, { status: 404 });
  if (path === "/v2/reading" && method === "GET") {
    if (document.documentElement.dataset.qaDenyLibrary === "true")
      return respond({ error: "Please sign in to view your books." }, 403);
    if (fixtureOptions.has("holdLibrary")) {
      document.documentElement.dataset.qaHoldingLibrary = "true";
      await new Promise<void>((resolve) =>
        window.addEventListener("qa-release-library", () => resolve(), {
          once: true,
        }),
      );
    }
    return respond({
      books: records.map(readingSummary),
      capabilities: fixtureOptions.has("oldReadingServer")
        ? []
        : ["episode-reading-v1"],
    });
  }
  if (path === "/v2/reading" && method === "POST") {
    const old = records.find((r) => r.document.id === body.id);
    if (old) return respond(old);
    const r = {
      document: body,
      progress: emptyReadingProgress(),
      version: 1,
      updatedAtMs: Date.now(),
    };
    records.push(r);
    localStorage.setItem("savi.qa.reading.remote", JSON.stringify(records));
    return respond(r, 201);
  }
  if (path.startsWith("/v2/reading/")) {
    const id = path.split("/")[3];
    const record = records.find((r) => r.document.id === id);
    if (!record) return respond({ error: "Not found" }, 404);
    if (path.endsWith("/evidence")) {
      if (fixtureOptions.has("evidenceOffline"))
        return respond({ error: "Word analysis offline" }, 503);
      const offset = Number(url.searchParams.get("offset")),
        count = Number(url.searchParams.get("count"));
      if (localDictionary) {
        return respond({
          sentences: await Promise.all(
            record.document.sentences
              .slice(offset, offset + count)
              .map(async (s, i) => ({
                index: offset + i,
                tokens: await previewTokens(s.text),
              })),
          ),
          baseline: "preview_no_learning_history",
          ankiObservedAtMs: null,
        });
      }
      return respond({
        sentences: record.document.sentences
          .slice(offset, offset + count)
          .map((s, i) => ({
            index: offset + i,
            tokens:
              fixtureOptions.has("colorStates") && offset + i === 0
                ? [
                    {
                      text: "雨",
                      lemma: "雨",
                      reading: "あめ",
                      status: "known",
                      reportable: true,
                    },
                    {
                      text: "が",
                      lemma: "が",
                      status: "encountered",
                      reportable: false,
                    },
                    {
                      text: "止んだ",
                      lemma: "止む",
                      reading: "やんだ",
                      status: "studied",
                      reportable: true,
                    },
                    { text: "。" },
                  ]
                : s.words?.length
                  ? [
                      {
                        text: s.words[0].text,
                        lemma: s.words[0].text,
                        reading: s.words[0].reading,
                        status: "known",
                        reportable: true,
                      },
                      { text: s.text.slice(s.words[0].text.length) },
                    ]
                  : [{ text: s.text }],
          })),
        baseline: "recorded_history_complete",
        ankiObservedAtMs: Date.now(),
      });
    }
    if (method === "PUT") {
      if (conflictOnce) {
        conflictOnce = false;
        record.version++;
        record.progress = { ...record.progress, sentence: 7, bookmarks: [7] };
        localStorage.setItem("savi.qa.reading.remote", JSON.stringify(records));
        sessionStorage.setItem("qa.cloud-version", String(record.version));
      }
      if (body.expectedVersion !== record.version)
        return respond(
          {
            error: "Progress changed on another device. Reload before saving.",
          },
          409,
        );
      record.progress = body.progress;
      record.version++;
      record.updatedAtMs = Date.now();
      localStorage.setItem("savi.qa.reading.remote", JSON.stringify(records));
    }
    if (url.searchParams.get("compact") === "true") {
      const { progress, updatedAtMs, version } = record;
      return respond({ progress, updatedAtMs, version });
    }
    return respond(record);
  }
  if (path.startsWith("/v2/dict/")) {
    if (failDictionaryOnce) {
      failDictionaryOnce = false;
      return respond({ error: "QA dictionary temporarily unavailable" }, 503);
    }
    if (fixtureOptions.get("emptyDictionary") === "1")
      return respond({ entries: [] });
    if (localDictionary) return localStudy(path);
    const term = decodeURIComponent(path.split("/").pop()!);
    const sample = dictionarySamples[term];
    if (!sample)
      return respond(
        {
          error:
            "This test preview has a limited sample dictionary. Use the " +
            "reading preview with its local dictionary for other words.",
        },
        503,
      );
    return respond({
      lang: "ja",
      term,
      entries: sample
        ? [
            {
              kanji: [term],
              readings: [sample.reading],
              senses: [{ pos: [sample.pos], glosses: [sample.gloss] }],
            },
          ]
        : [],
    });
  }
  if (path === "/v2/review/card") {
    if (fixtureOptions.has("legacyCloud")) return respond({}, 404);
    if (fixtureOptions.has("cardUnavailable")) {
      return respond({}, body.promptOnly && body.defaultPrompt ? 404 : 503);
    }
    if (localDictionary) return localStudy(path, body);
    const sample = dictionarySamples[body.term ?? ""];
    if (body.promptOnly && body.defaultPrompt) {
      if (failDictionaryOnce) {
        failDictionaryOnce = false;
        return respond({ error: "QA dictionary temporarily unavailable" }, 503);
      }
      if (fixtureOptions.get("emptyDictionary") === "1") {
        return respond({ html: "<p>No entries</p>", source: "savi" });
      }
      if (!sample) {
        return respond(
          { error: "This preview has a limited sample dictionary." },
          503,
        );
      }
    }
    const detailSample =
      body.term === "雨"
        ? '<div class="section"><div class="section-title">Kanji</div><p>雨 ' +
          "· あめ / ウ · rain</p><p>Original QA mnemonic: drops of rain under " +
          'a cloud.</p></div><div class="section"><div ' +
          'class="section-title">Examples</div><p>雨が降っています。</p><p>It is ' +
          "raining.</p></div>"
        : "";
    return respond({
      html: sample
        ? `<div class="reading">${sample.reading}</div><div ` +
          `class="section"><div class="section-title">Dictionary</div>` +
          `<div class="sense"><span class="pos">${sample.pos}</span>` +
          `<span class="gloss">${sample.gloss}</span>` +
          `</div></div>${detailSample}`
        : "<p>QA preview: no dictionary sample or live AI service for this " +
          "word.</p>",
      enriched: body.enrich === true,
      source: "savi",
      media: {},
      prompt: "Synthetic prompt",
      instructions: "",
    });
  }
  if (path === "/v2/ai/chat" && body.label?.startsWith("reader-")) {
    if (
      body.label === "reader-question" &&
      fixtureOptions.has("pendingQuestion")
    ) {
      await new Promise<void>((done) => {
        window.addEventListener("qa:finish-answer", () => done(), {
          once: true,
        });
        document.body.dataset.pendingQuestion = "yes";
      });
      document.body.dataset.pendingQuestion = "done";
      if (failQuestion) {
        failQuestion = false;
        return respond({ error: "Fixture answer unavailable" }, 500);
      }
    }
    const input = JSON.parse(body.messages.at(-1).content);
    if (
      fixtureOptions.has("pendingTranslation") &&
      body.label !== "reader-question"
    ) {
      document.body.dataset.selectionTranslation =
        input.sentenceTranslation ?? "";
    }
    const text =
      body.label === "reader-question"
        ? JSON.stringify({
            scope: "passage",
            quote: "雨",
            answer: "Read it as ame.",
          })
        : body.label === "reader-phrase"
          ? input.selected === "雨"
            ? "rain"
            : input.selected === "でしょう" &&
                fixtureOptions.has("clippedDictionaryHit")
              ? "It softens the question to “I wonder”."
              : input.selected === "木の葉"
                ? "tree leaves\r\n\r\n \r\n\r\n"
                : input.selected
          : body.label === "reader-fragment"
            ? "This span crosses a word boundary."
            : input.sentence === "雨が止んだ。"
              ? "The rain stopped."
              : "The rain stopped, then rain again.";
    return respond({
      text:
        body.label === "reader-phrase"
          ? JSON.stringify({ meaning: text })
          : body.label === "reader-fragment"
            ? JSON.stringify({
                meaning: fixtureOptions.has("clippedDictionaryHit")
                  ? "I wonder what it is called."
                  : input.selected,
                fragment: text,
              })
            : text,
      truncated: false,
      provider: "fixture",
      model: "qa",
    });
  }
  if (path === "/v2/ai/chat" && body.label === "word-study") {
    const input = JSON.parse(body.messages.at(-1).content);
    const following = input.context.split("[SELECTED LINE]\n")[1];
    return respond({
      text: JSON.stringify({
        explanation: "雨 is the subject of this sentence.",
        evidence: following?.trim().split("\n")[0] || input.sentence,
        examples: [
          {
            japanese: "大雨です。",
            reading: "おおあめです。",
            english: "It is raining heavily.",
          },
        ],
      }),
      truncated: false,
      provider: "fixture",
    });
  }
  if (path === "/v2/ai/translate") {
    if (fixtureOptions.has("legacyRuby"))
      document.body.dataset.translationContext = body.context;
    if (fixtureOptions.has("pendingTranslation")) {
      const state = document.body.dataset;
      state.translationRequests = String(
        Number(state.translationRequests ?? 0) + 1,
      );
      await new Promise<void>((resolve) =>
        window.addEventListener("qa:finish-translation", () => resolve(), {
          once: true,
        }),
      );
    }
    const translations: Record<string, string> = {
      "夕暮れになると、父はいつも丘の上の灯台へ向かった。":
        "At dusk, my father always headed for the lighthouse on the hill.",
      "そこから見える海は、まるで銀色の鏡のようだった。":
        "From there, the sea looked just like a silver mirror.",
      銀色の鏡: "a silver mirror",
      "木の葉に、小さな水の玉が光っていた。私はゆっくり歩いて、朝の空気を吸い込んだ。1":
        "Tiny drops of water glistened on the leaves. " +
        "I walked slowly, breathing in the morning air.",
      "雨が止んだ。": "The rain stopped.",
      "雨が止んだ。雨。": "The rain stopped, then rain again.",
      "雨あめが止んだ。雨。": "The rain stopped, then rain again.",
      雨: "rain",
      "ありがとうございます！ よろしくお願いします":
        "Thank you! I look forward to working with you.",
    };
    const translation = translations[body.text];
    return translation
      ? respond({ text: translation, provider: "fixture" })
      : respond(
          {
            error:
              "QA preview: no translation sample for this passage. Live AI " +
              "is disabled.",
          },
          503,
        );
  }
  if (path === "/v2/api-keys" && method === "GET")
    return respond({ keys: providerKeys });
  if (path === "/v2/api-keys" && method === "POST" && providerKeys.length) {
    const added = {
      ...providerKeys[0],
      id: "new",
      createdAtMs: 105,
      provider: body.provider,
      key: "••••4573",
    };
    providerKeys.unshift(added);
    return respond(added);
  }
  if (
    practiceFixture &&
    path === "/v2/watch-review/scene" &&
    method === "POST"
  ) {
    return respond({
      model: "Practice fixture",
      answer: {
        sourceIds: body.task === "search" ? [body.lines[0].id] : [],
        explanation:
          body.task === "search"
            ? "Use お願いします to make a polite request."
            : "",
        prompt: body.task === "prompt" ? "Order a cup of tea." : "",
        feedback:
          body.task === "feedback"
            ? "For a polite request, try 紅茶をお願いします。"
            : "",
        alternatives: [],
      },
    });
  }
  if (
    path === "/v2/watch-review/vocabulary" &&
    fixtureOptions.has("colorStates")
  )
    return respond({
      revision: knownFixtureWords.size,
      entries: Object.fromEntries(
        Array.from(knownFixtureWords, (word) => [word, "known"]),
      ),
    });
  if (path === "/v2/watch-review" && method === "GET")
    return respond({ items });
  if (path === "/v2/watch-review" && method === "POST") {
    if (failBookmark) {
      failBookmark = false;
      return respond({ error: "Fixture bookmark outage" }, 503);
    }
    if (wordDialog)
      sessionStorage.setItem("qa.saved-word", JSON.stringify(body));
    const item = { ...body, id: "fixture-saved", state: "bookmark" };
    items.push(item);
    return respond(item);
  }
  if (path.startsWith("/v2/watch-review/") && method === "PUT") {
    if (["save_bookmark", "remove_bookmark"].includes(body.rating)) {
      if (failBookmark) {
        failBookmark = false;
        return respond({ error: "Fixture bookmark outage" }, 503);
      }
      const row = items.find(
        (v) => (v as { id: string }).id === path.split("/").at(-1),
      ) as { bookmarked?: boolean } | undefined;
      if (!row) return respond({ error: "Unknown bookmark" }, 404);
      row.bookmarked = body.rating === "save_bookmark";
      return respond(row);
    }
    const item = items.at(-1) as { focus?: string } | undefined;
    if (fixtureOptions.has("colorStates") && body.rating === "already_known") {
      if (item?.focus) knownFixtureWords.add(item.focus);
      return respond({ ...item, feedback: "already_known", state: "bookmark" });
    }
    return respond({ ...item, state: "scheduled" });
  }
  if (path === "/v2/ambient/self-audio") return respond({ ok: true });
  throw Error(`Unexpected synthetic API call: ${method} ${path}`);
};
api.setBaseUrl(location.origin);
api.setToken("dev:reading-qa");
resetAppLang("reading-qa", location.origin);
if (fixtureOptions.has("legacyPosition")) {
  positions.setUser("reading-qa");
  localStorage.setItem("savi.pos:" + showEpisodes[0].id, "6000");
}
api.setFetchFn(sampleFetch);
daemonApi.setBaseUrl(
  fixtureOptions.has("legacyCloud") || fixtureOptions.has("cloudCard")
    ? ""
    : location.origin,
);
daemonApi.setFetchFn(sampleFetch);
function App() {
  const route = useRoute();
  const [scrollPositions] = useState(() => new Map<string, number>());
  const [reportOpen, setReportOpen] = useState(false);
  const [choosingCapture, setChoosingCapture] = useState(false);
  const readingLibrary = useReadingLibraryState(route.page === "reading");
  if (wordDialog === "episode") {
    const episode = {
      ...showEpisodes[0],
      source: "daemon" as const,
      title: coastHome ? records[0].document.title : showEpisodes[0].title,
      takeCount: capturePreview ? captures.length : showEpisodes[0].takeCount,
    };
    if (reportOpen) {
      return (
        <SynthesisView episode={episode} onBack={() => setReportOpen(false)} />
      );
    }
    if (choosingCapture)
      return (
        <TakesView episode={episode} onBack={() => setChoosingCapture(false)} />
      );
    return (
      <PlayerView
        episode={episode}
        onEnded={() => sessionStorage.setItem("qa.episode-ended", "1")}
        onBack={goBack}
        onSynthesis={() => setReportOpen(true)}
        onTakes={capturePreview ? () => setChoosingCapture(true) : undefined}
      />
    );
  }
  if (fixtureOptions.has("coastAccount"))
    return (
      <SaviApp
        accountId="reading-qa"
        listening={
          fixtureOptions.has("coastDesktop")
            ? {
                enabled: false,
                busy: false,
                error: "",
                change: (enabled) =>
                  sessionStorage.setItem("qa.listen", String(enabled)),
              }
            : undefined
        }
        email="alex@example.test"
        openExternal={() => sessionStorage.setItem("qa.browser", "yes")}
        onSignOut={() => sessionStorage.setItem("qa.signedOut", "yes")}
      />
    );
  if (showFixture || fixtureOptions.has("library"))
    return <SaviApp accountId="reading-qa" />;
  return route.page === "reading" && route.bookId ? (
    <ReaderView
      id={route.bookId}
      fromShow={!!(route.showKey || route.pendingShow)}
      onBack={goBack}
    />
  ) : (
    <AppShell
      route={route.page === "reading" ? route : { page: "reading" }}
      scrollPositions={scrollPositions}
    >
      {/* Standalone harness exercises imports even while hidden in SaviApp. */}
      <ReadingPage {...readingLibrary} allowBookImport />
    </AppShell>
  );
}
if (showFixture || wordDialog) {
  const audio = fixtureOptions.has("slowAudio")
    ? new URL("../../mobile/public/qa-audio.m4a", import.meta.url).href
    : URL.createObjectURL(sampleAudio(12));
  daemonApi.audioUrl = () => audio;
  if (fixtureOptions.has("report")) {
    const media = new URL("../../mobile/public/qa-audio.m4a", import.meta.url)
      .href;
    daemonApi.recapAudioUrl = () => media;
    const raw = daemonApi.fetchRaw.bind(daemonApi);
    daemonApi.fetchRaw = async (url, init) =>
      url === media && init?.method === "HEAD"
        ? new Response(null, { status: 404 })
        : raw(url, init);
  }
  if (capturePreview) daemonApi.takeAudioUrl = () => audio;
}
if (
  showFixture &&
  location.pathname.startsWith("/qa/") &&
  !fixtureOptions.has("library")
) {
  navigate({ page: "reading" }, { replace: true });
}
if (fixtureOptions.has("coastDrive")) {
  drive.checkFolderPath = async (path) =>
    path === "Soak" ? "available" : "missing";
  drive.ensureFolderPath = async (path) => "fixture-folder:" + path;
  drive.listSaviFiles = async () =>
    (["audio", "sidecar"] as const).map((kind) => ({
      id: kind,
      name: "episode." + kind,
      md5Checksum: "a".repeat(32),
      appProperties: {
        saviCaptureId: "one",
        saviEpisodeId: "one",
        saviType: kind,
      },
    }));
  void loadAudioSync(api);
}
// A saved link can still reach Discover while its tab is hidden.
if (fixtureOptions.has("savedPicks")) {
  navigate({ page: "media", picks: true }, { replace: true });
}
if (fixtureOptions.has("missingEpisode")) {
  void loadAudioSync(api);
  navigate(
    {
      page: "relisten",
      pendingEpisode: { token: "0123456789abcdef", view: "player" },
    },
    { replace: true },
  );
}
const repository = new ReadingRepository();
void repository
  .setAudio(ID, sampleAudio(coastHome ? 42 : coastListen ? 37 : 12))
  .then(async () => {
    if (fixtureOptions.has("repeatCue")) {
      const { ReadingStudyCache } = await import("@ui/lib/readingStudyCache");
      await new ReadingStudyCache(repository).saveDictionary("ja", "言葉", {
        lang: "ja",
        term: "言葉",
        entries: [
          {
            kanji: ["言葉"],
            readings: ["ことば"],
            senses: [{ pos: [], glosses: ["word", "expression"] }],
          },
        ],
      });
    }
    if (fixtureOptions.has("restoreV3Translation")) {
      const key = `account:${repository.scope}:reading-study-v1:translations`;
      const rows =
        await repository.cache.get<Array<{ key: string; value: string }>>(key);
      if (!rows?.length) throw Error("Expected a saved sentence");
      await repository.cache.put(
        key,
        rows.map((row) => ({
          key: row.key.replace(
            "contextual-translation-v4",
            "contextual-translation-v3",
          ),
          value: "Previous device translation.",
        })),
      );
    }
    // Older installs can already have an export queued when the app updates.
    if (fixtureOptions.has("pendingAnki")) {
      const item = readingReviewItem(records[0].document, 0, {
        text: "雨",
        lemma: "雨",
      });
      await new ReadingAnkiQueue(repository).prepare(
        item,
        "savi",
        "word",
        undefined,
        "あめ",
      );
    }
  })
  .then(async () => {
    const root = createRoot(document.getElementById("root")!);
    if (fixtureOptions.has("coastDevice")) {
      const { default: Device } =
        await import("../../mobile/src/NativeCapturePanel");
      const { speechModels } = await import("../../mobile/src/speechModels");
      configureReadingTranscription({
        models: [...speechModels],
        description: "Audio stays on this device.",
        async transcribe() {
          throw Error("No speech engine in the device preview.");
        },
      });
      root.render(
        fixtureOptions.has("library") ? (
          <SaviApp
            accountId="reading-qa"
            mobile
            mobileCapture={(entry) => <Device owner="qa" entry={entry} />}
          />
        ) : (
          <Device owner="qa" />
        ),
      );
    } else root.render(<App />);
  });

import { configureReadingTranscription } from "@ui/lib/readingImportMedia";
// Synthetic QA surface only. Its API cannot reach personal Savi or AI services.
import { configureFileExport } from "../../../packages/ui/src/lib/fileExport";
import { configureAnkiFileExport } from "@ui/lib/ankiFileExport";
import { sampleAudio } from "./sampleAudio";
import { createRoot } from "react-dom/client";
import { useState } from "react";
import "../src/index.css";
import { api, daemonApi } from "../../../packages/ui/src/lib/instances";
import { useRoute, goBack } from "../../../packages/ui/src/lib/navigation";
import { readingReviewItem } from "@ui/lib/readingStudy";
import { ReadingAnkiQueue } from "@ui/lib/readingLocalTools";
import { ReadingRepository } from "@ui/lib/readingRepository";
import {
  emptyReadingProgress,
  readingSummary,
  type ReadingRecord,
} from "../../../packages/ui/src/lib/reading";
import SaviApp from "@ui/App";
import { navigate } from "@ui/lib/navigation";
import ReadingPage, { useReadingLibraryState } from "@ui/views/ReadingPage";
import ReaderView from "../../../packages/ui/src/views/ReaderView";
import PlayerView from "@ui/views/PlayerView";
import TakesView from "@ui/views/TakesView";
import type { TakeSummary } from "@ui/lib/types";
import AppShell from "../../../packages/ui/src/views/AppShell";
// SPA navigation changes the address while the fixture is still running.
const fixtureOptions = new URLSearchParams(location.search);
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
    transcribe: async () => ({
      id: crypto.randomUUID(),
      lang: "ja",
      title: "Transcript",
      author: "",
      sentences: [{ text: "雨です。", startMs: 0, endMs: 1000 }],
    }),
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
const showEpisodes = [1, 2, 10].map((n) => ({
  id: `QA Show/S01E${String(n).padStart(2, "0")}`,
  title: `S01E${String(n).padStart(2, "0")} · A walk after rain`,
  show: "QA Show",
  showId: "qa-show",
  captureId: `qa-capture-${n}`,
  lang: showLanguage,
  lineCount: 2,
  durationMs: 12000,
  takeCount: 1,
}));
const soundCues = fixtureOptions.has("soundCues");
const cueText = (n: number) =>
  soundCues && n === 2
    ? "（エンジン音）"
    : `第${n + 1}節。雨が止んだ。猫が静かな道を歩いている。`;
const showSidecar = {
  title: "QA episode",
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
const makeRecord = (): ReadingRecord => ({
  document: {
    id: ID,
    title: "雨上がりの散歩",
    author: "Savi · Original QA fixture",
    lang: fixtureOptions.get("bookLanguage") ?? "ja",
    sentences: [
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
        words: [{ text: "猫", reading: "ねこ", startMs: 4000, endMs: 5000 }],
      },
      ...Array.from({ length: 58 }, (_, i) => ({
        text: `木の葉に、小さな水の玉が光っていた。私はゆっくり歩いて、朝の空気を吸い込んだ。${i + 1}`,
      })),
    ],
  },
  progress: emptyReadingProgress(),
  version: 1,
  updatedAtMs: 1,
});
let records: ReadingRecord[] = JSON.parse(
  localStorage.getItem("savi.qa.reading.remote") ?? "null",
) ?? [makeRecord()];
const dialogSentence = fixtureOptions.has("clippedDictionaryHit")
  ? "雨。何と言うのでしょう？"
  : fixtureOptions.has("legacyRuby")
    ? "雨あめが止んだ。雨。"
    : "雨が止んだ。雨。";
if (wordDialog) {
  records[0].document.sentences = [
    { text: "Opening credits." },
    { text: "猫。", startMs: 0, endMs: 1000 },
    { text: dialogSentence, startMs: 2000, endMs: 3500 },
  ];
  if (fixtureOptions.has("cloudCard")) {
    records[0].document.sentences.push({
      text: "道がぬれています。", startMs: 4000, endMs: 5500,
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
let settings: Record<string, { value: unknown; updatedAtMs: number }> =
  JSON.parse(localStorage.getItem("savi.qa.reading.settings") ?? "{}");
const items: unknown[] = [];
let failBookmark = fixtureOptions.has("failBookmarkOnce");
let failQuestion = fixtureOptions.has("failQuestionOnce");
let failDictionaryOnce = fixtureOptions.get("failDictionary") === "once";
let failReadingOnce = fixtureOptions.get("failReading") === "once";
let conflictOnce = fixtureOptions.has("conflictProgressOnce");
const capturePreview = fixtureOptions.has("captureSelection");
let captures: TakeSummary[] = [1, 2, 3].map((n) => ({
  takeId: "take-" + n,
  createdAtMs: Date.UTC(2026, 0, n),
  durationMs: n * 4000,
  coveredRanges: [[0, n * 4000]],
  enabled: n !== 3,
}));
let failRebuild = fixtureOptions.has("failRebuildOnce");
const dictionarySamples: Record<
  string,
  { reading: string; gloss: string; pos: string }
> = {
  雨: { reading: "あめ", gloss: "rain", pos: "noun" },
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
  if (
    fixtureOptions.get("failReading") === "offline" &&
    (path === "/v2/reading" || path.startsWith("/v2/reading/"))
  ) throw new TypeError("Reading fixture is offline");
  if (capturePreview && path.includes("/takes")) {
    if (path.endsWith("/takes") && method === "GET")
      return respond({ libraryId: "qa", episodeMaxMs: 12000, takes: captures });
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
            .replace("00:00:22.000 -->", "00:00:21.000 --> 00:00:21.900\n" +
              "空を見た。\n\n00:00:22.000 -->")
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
    const stored = (body.encounters?.length ?? 0) + (body.reviews?.length ?? 0);
    return respond({ stored, maxSeq: batches.length });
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
  if (fixtureOptions.has("vocabulary") && path === "/v2/review/ja/session") {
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
            tokens: s.words?.length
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
    if (fixtureOptions.has("cardUnavailable")) return respond({}, 404);
    if (localDictionary) return localStudy(path, body);
    const sample = dictionarySamples[body.term ?? ""];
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
          `<div class="sense"><span class="gloss">${sample.gloss}</span>` +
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
  if (path.startsWith("/v2/watch-review/") && method === "PUT")
    return respond({
      ...(items[items.length - 1] as object),
      state: "scheduled",
    });
  if (path === "/v2/ambient/self-audio") return respond({ ok: true });
  throw Error(`Unexpected synthetic API call: ${method} ${path}`);
};
api.setBaseUrl(location.origin);
api.setToken("dev:reading-qa");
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
  const [choosingCapture, setChoosingCapture] = useState(false);
  const readingLibrary = useReadingLibraryState(route.page === "reading");
  if (wordDialog === "episode") {
    const episode = {
      ...showEpisodes[0],
      source: "daemon" as const,
      takeCount: capturePreview ? captures.length : showEpisodes[0].takeCount,
    };
    if (choosingCapture)
      return (
        <TakesView episode={episode} onBack={() => setChoosingCapture(false)} />
      );
    return (
      <PlayerView
        episode={episode}
        onEnded={() => sessionStorage.setItem("qa.episode-ended", "1")}
        onBack={goBack}
        onSynthesis={goBack}
        onTakes={capturePreview ? () => setChoosingCapture(true) : undefined}
      />
    );
  }
  if (showFixture || fixtureOptions.has("library")) return <SaviApp />;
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
  if (capturePreview) daemonApi.takeAudioUrl = () => audio;
}
if (showFixture && location.pathname.startsWith("/qa/") &&
    !fixtureOptions.has("library")) {
  navigate({ page: "reading" }, { replace: true });
}
const repository = new ReadingRepository();
void repository
  .setAudio(ID, sampleAudio(12))
  .then(async () => {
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
  .then(() => createRoot(document.getElementById("root")!).render(<App />));

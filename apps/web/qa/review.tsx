// Development-only entry: real shared components, in-memory sample API
// responses. Never imports App/AuthGate, calls AI, or writes the learner's
// actual history.
import type { NetflixPreviewRow } from "@savi/ui";
import { NetflixImportPreview, NetflixImportSection } from "@savi/ui";
import { createRoot } from "react-dom/client";
import { useState } from "react";
import "../src/index.css";
import AppShell from "../../../packages/ui/src/views/AppShell";
import * as shelf from "../../../packages/ui/src/lib/reviewEpisodeShelf";
import WatchingReview from "../../../packages/ui/src/views/WatchingReview";
import ReviewPage from "../../../packages/ui/src/views/ReviewPage";
import PlayerView from "../../../packages/ui/src/views/PlayerView";
import EpisodeList from "../../../packages/ui/src/views/EpisodeList";
import ConsentScreen from "../../../packages/ui/src/auth/ConsentScreen";
import type { LibraryEpisode } from "../../../packages/ui/src/lib/driveLibrary";
import {
  api,
  daemonApi,
  positions,
} from "../../../packages/ui/src/lib/instances";
import { sampleAudio } from "./sampleAudio";
import type { WatchReviewItem } from "../../../packages/ui/src/lib/watchReview";
import TargetWordsPanel from "../../../packages/ui/src/views/TargetWordsPanel";
import ChatComposer from "../../../packages/ui/src/views/chat/ChatComposer";
import SceneDebrief from "../../../packages/ui/src/views/chat/SceneDebrief";
import type { SceneState } from "../../../packages/ui/src/lib/chat/types";
import { identitySettingKey } from "../../../packages/ui/src/lib/mediaIdentity";

const spotifyQa =
  new URLSearchParams(location.search).get("surface") === "spotify";
const line = "弁護士の信用と秩序を\n著しく低下させたんだぞ";
const base: WatchReviewItem = {
  id: "sample-1",
  lang: "ja",
  episodeId: "sample-ep2",
  show: "Antihero",
  episodeTitle: "S01E02 Episode 2",
  lineStartMs: 852000,
  lineEndMs: 857000,
  lineText: line,
  focus: "著しい",
  meaning:
    "Marked, striking, considerable; here, significantly undermining trust " +
    "and order.",
  reason: "A useful expression in the dialogue you paused over.",
  kind: "hover",
  createdAtMs: 1,
  dueAtMs: 1,
  dismissed: false,
  state: "scheduled",
  context: ["君たちのしたことは", line, "…ですよね？"],
};
let discoveriesEnabled = new URLSearchParams(location.search).has(
  "enabledDiscoveries",
);
let discoveryUsed = 0;
let items = [
  base,
  { ...base, id: "sample-2", focus: "秩序" },
  {
    ...base,
    id: "sample-long",
    episodeId: "sample-long-episode",
    show:
      "A show with a very long title that should still fit on a small " +
      "phone",
    episodeTitle:
      "The unexpectedly long episode title — an investigation with many " +
      "questions",
    focus: "国際連合教育科学文化機関",
  },
];
const translationCase = new URLSearchParams(location.search).get(
  "reviewTranslation",
);
let translationCalls = 0;
if (translationCase) {
  items = [
    { ...base, meaning: "" },
    {
      ...base,
      id: "sample-2",
      focus: "",
      meaning: "",
      lineText: "本当ですか？",
      context: ["そうなんです。"],
    },
  ];
}
const legacyReview = new URLSearchParams(location.search).has("legacyReview");
const largeShelf = new URLSearchParams(location.search).has("largeShelf");
const flashcardLibrary = new URLSearchParams(location.search).has(
  "flashcardLibrary",
);
const meanings = new URLSearchParams(location.search).has("cardMeanings");
if (largeShelf) {
  items = Array.from({ length: 42 }, (_, i) => ({
    ...base,
    id: "show-" + i,
    episodeId: "show-" + i,
    show: "Show " + i,
    episodeTitle: "Pilot",
  }));
  for (let i = 0; i < 56; i++) {
    items.push({
      ...base,
      id: "saved-" + i,
      kind: "bookmark",
      state: "bookmark",
      episodeId: i % 2 ? "reading:book:" + i : "netflix:2",
      episodeTitle: i % 2 ? "Antihero S01E02" : "S01E02 Episode 2",
      lineStartMs: i * 3000,
      lineEndMs: i * 3000 + 1500,
      lineText: "Saved cue " + i,
      focus: "",
    });
  }
}
if (spotifyQa)
  items = [
    {
      ...base,
      id: "spotify-untimed",
      episodeId: "spotify:track:1234567890123456789012",
      show: "Synthetic artist",
      episodeTitle: "Synthetic song",
      textTiming: "untimed",
      lineStartMs: 0,
      lineEndMs: 0,
    },
    {
      ...base,
      id: "spotify-podcast",
      episodeId: "spotify:episode:abcdefghijklmnopqrstuv",
      show: "Synthetic podcast",
      episodeTitle: "Synthetic episode",
      textTiming: "timed",
    },
  ];
const canvas = document.createElement("canvas");
canvas.width = 1600;
canvas.height = 900;
const ctx = canvas.getContext("2d")!;
ctx.fillStyle = "#254653";
ctx.fillRect(0, 0, 1600, 900);
ctx.fillStyle = "#d8ecf4";
ctx.font = "64px sans-serif";
ctx.fillText("Sample scene · mobile layout test", 100, 450);
const shot = canvas.toDataURL("image/jpeg");
const html = `\
<div class="reading">いちじるしい</div><div class="pitch">Dictionary pitch \
information</div>
<div class="section"><div class="section-title">Kanji</div><div \
class="kanji-block"><span class="kanji-char">著</span><span \
class="kanji-meaning">renowned</span><div class="kanji-reading-row">音<div \
class="kanji-reading-chips">チョ</div></div><p class="kanji-story"><span \
class="kanji-story-src">RTK</span>Sample mnemonic text to check wrapping and \
spacing.</p></div></div>
<div class="section"><div class="section-title">読み方</div><div \
class="furigana"><ruby>弁護士<rt>べんごし</rt></ruby>の<ruby>信用<rt>しんよう</rt></ruby>と<ru\
by>秩序<rt>ちつじょ</rt></ruby>を<br/><ruby>著<rt>いちじる</rt></ruby>しく<ruby>低下<rt>ていか</rt\
></ruby>させたんだぞ</div></div>
<div class="section"><div class="section-title">Meaning</div><p>A noticeable \
or considerable change, often used in formal descriptions.</p></div>
<div class="section"><div class="section-title">Examples</div><div \
class="example"><p class="example-jp">技術は著しく進歩した。</p><p \
class="example-reading">ぎじゅつはいちじるしくしんぽした。</p><p class="example-en">Technology \
advanced considerably.</p></div></div>
<div class="section"><div class="section-title">In Context</div><p \
class="ctx-translation">You significantly undermined the trust and order of \
the legal profession.</p><div class="ctx-block"><span class="ctx-label">Word \
in context</span><p>著しく intensifies the accusation. The speaker stresses how \
serious the damage is.</p></div><div class="ctx-block"><span \
class="ctx-label">Scene &amp; subtext</span><p>This sample explanation checks \
long English text wrapping inside a narrow review card.</p></div></div>`;
const prompt =
  "You are a Japanese language card generator.\nWord: 著しい\nSubtitle: " +
  line +
  "\nOutput ONLY JSON with the protected fields.\n" +
  "Additional sample context for the read-only prompt.\n".repeat(12);
// The browser test releases the mock after checking the pending UI. A slow
// screenshot must not race a fixed transcription delay.
const heldTranscript = new URLSearchParams(location.search).has(
  "holdTranscript",
)
  ? new Promise<void>((resolve) => {
      window.addEventListener("qa:transcript-ready", () => resolve(), {
        once: true,
      });
    })
  : null;
const respond = (body: unknown, status = 200) =>
  Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    }),
  );
const identity = {
  mediaType: "tv" as const,
  tmdbId: 1,
  title: "Antihero",
  season: 1,
  episode: 2,
  runtimeMinutes: 54,
};
const identityKey = (await identitySettingKey("sample-targets")).split(".")[1];
const morningReview = new Date().setHours(8, 0, 0, 0);
let preparingPages = Number(
  new URLSearchParams(location.search).get("preparing"),
);
const sampleFetch: typeof fetch = async (input, init) => {
  const url = new URL(String(input), location.origin);
  const path = url.pathname;
  const slowSetup = new URLSearchParams(location.search).has("slowSetup");
  if (slowSetup && (path === "/v2/settings" || init?.method === "HEAD"))
    await new Promise((resolve) => setTimeout(resolve, 900));
  if (largeShelf)
    window.dispatchEvent(
      new CustomEvent("qa:review-request", { detail: path + url.search }),
    );
  const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
  if (path === "/v2/words/ja/buckets")
    return respond({
      buckets: { 今日: "known", 信用: "known", 秩序: "word_box" },
    });
  if (path === "/v2/words/ja/list")
    return respond({ words: [], total: 0, limit: 100, offset: 0 });
  if (path === "/v2/words/mark-known") {
    document.body.dataset.confirmedWord = body.lemma;
    return respond({ ok: true });
  }
  if (path === "/v2/events" && body.actions?.[0]?.kind === "marked_known") {
    document.body.dataset.confirmedWord = body.actions[0].lemma;
    return respond({ stored: body.actions.length, maxSeq: 1 });
  }
  if (path === "/v2/events/heard") {
    window.dispatchEvent(new CustomEvent("qa:heard-cue", { detail: body }));
    return respond({ lemmas: 1 });
  }
  if (/^\/v2\/review\/[^/]+\/overview$/.test(path)) {
    const start = Number(url.searchParams.get("reviewedSinceMs"));
    return respond({
      histogram: [
        { binMin: 0, binMax: 0.5, count: 5 },
        { binMin: 0.5, binMax: 1, count: 2 },
      ],
      reviewedSince:
        start <= morningReview && morningReview <= Date.now() ? 2 : 0,
      backlogSize: 2,
      throughputPerDay: 2,
      throughputIsDefault: false,
      generatedAt: Date.now(),
    });
  }
  if (path === "/v2/settings")
    return respond({
      settings: {
        ...(slowSetup ? { review: { value: { sessionSize: 12 } } } : {}),
        saviDailyAdmissions: { value: 20 },
        saviEpisodeDiscoveries: { value: discoveriesEnabled },
        saviRecordedHistoryComplete: { value: true },
        mediaIdentity: {
          value: {
            [identityKey]: { schema: 1, source: "sample-targets", identity },
          },
        },
      },
    });
  // Scene practice: a transcript that takes long enough to SEE the wait,
  // and a debrief reply that is not usable.
  if (
    path === "/v2/ai/translate" &&
    body.mode === "sentence" &&
    body.text !== "本当ですか？"
  ) {
    document.body.dataset.sentenceTranslation = JSON.stringify(body);
    return respond({ text: "Full sentence in context.", provider: "fixture" });
  }
  if (path === "/v2/ai/translate" && translationCase) {
    const call = ++translationCalls;
    document.body.dataset.reviewTranslation = JSON.stringify(body);
    if (call === 1 && translationCase === "hold")
      await new Promise((resolve) =>
        window.addEventListener("qa:release-translation", resolve, {
          once: true,
        }),
      );
    if (call === 1 && translationCase === "retry") return respond({}, 503);
    document.body.dataset.reviewTranslationDone = String(call);
    return respond({
      text: body.mode === "sentence" ? "Is that true?" : "striking",
      provider: "fixture",
    });
  }
  if (path === "/v2/ai/transcribe") {
    await (heldTranscript ?? new Promise((r) => setTimeout(r, 1500)));
    return respond({ text: "Quiero comprar un martillo", provider: "qa" });
  }
  if (path === "/v2/ai/chat")
    return respond({
      text: "I'm sorry, I can't help with that.",
      truncated: false,
      provider: "qa",
      model: "qa",
    });
  if (path === "/v2/settings/saviEpisodeDiscoveries")
    discoveriesEnabled = body.value;
  if (path.startsWith("/v2/settings/"))
    return respond({ value: body.value, updatedAtMs: body.updatedAtMs });
  if (flashcardLibrary) {
    const episodes = Array.from({ length: 30 }, (_, i) => ({
      id: "flashcard-" + (i + 1),
      title:
        surface === "episodes" && i === 0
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
        lines: [
          {
            index: 0,
            startMs: 0,
            endMs: 1200,
            sourceStartMs: 0,
            text:
              meanings && episode === episodes[0]
                ? "出かける前に、祖母に電話をかけた。"
                : episode.title + " example.",
          },
        ],
      });
    if (/^\/v2\/review\/[^/]+\/session$/.test(path))
      return respond({
        backlogSize: 30,
        throughputPerDay: 2,
        generatedAt: 1,
        cards: episodes.map((e, i) => ({
          lemma: meanings && i === 0 ? "かける" : "単語" + (i + 1),
          direction: url.searchParams.get("mode") ?? "comprehension",
          urgency: 1,
          senses: (meanings && i === 0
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
              surface: meanings && i === 0 ? "かけた" : "単語",
              atMs: 1,
            },
          ],
        })),
      });
  }
  if (path === "/v2/episodes" || path === "/v2/library/recent-episodes")
    return respond({
      next: null,
      episodes: new URLSearchParams(location.search).has("discover")
        ? [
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
          ]
        : [],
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
  if (path === "/v2/episodes/sample-ep2")
    return respond({
      title: "S01E02 Episode 2",
      source: "sample",
      lang: "ja",
      show: "Antihero",
      spans: [],
      lines: [
        {
          index: 0,
          startMs: 0,
          endMs: 5000,
          sourceStartMs: 852000,
          text: line,
        },
        ...(new URLSearchParams(location.search).has("cueEffects")
          ? [
              {
                index: 2,
                startMs: 5200,
                endMs: 7200,
                sourceStartMs: 857200,
                text: "（エンジン音）",
              },
            ]
          : []),
        ...(new URLSearchParams(location.search).has("cueGaps")
          ? [
              {
                index: 1,
                startMs: 8400,
                endMs: 11000,
                sourceStartMs: 860400,
                text: "本当ですか？",
              },
            ]
          : []),
        ...(new URLSearchParams(location.search).has("grouped")
          ? [
              {
                index: 1,
                startMs: 5100,
                endMs: 7000,
                sourceStartMs: 857100,
                text: "本当ですか？",
              },
            ]
          : []),
        ...(new URLSearchParams(location.search).has("longPlayer")
          ? Array.from({ length: 900 }, (_, n) => ({
              index: 10 + n,
              startMs: 16000 + 4000 * n,
              endMs: 19000 + 4000 * n,
              sourceStartMs: 868000 + 4000 * n,
              text: `第${n + 1}節。弁護士の信用と秩序を守ります。`,
            }))
          : []),
      ],
    });
  if (path === "/v2/episodes/sample-ep2/subtitles")
    return new Response("1\n00:14:12,000 --> 00:14:17,000\n" + line + "\n");
  if (path === "/v2/watch-review/discover") {
    if (init?.method === "POST") {
      await new Promise((resolve) => setTimeout(resolve, 2500));
      discoveryUsed = 1;
      items = [
        ...items,
        {
          ...base,
          id: "discovery-sample",
          kind: "discovery",
          focus: "信用",
        },
      ];
      return respond({
        status: "complete",
        added: 1,
        summary: "One useful gap found; no need to fill the allowance.",
        picks: [
          {
            id: "discovery-sample",
            rank: 1,
            focus: "信用",
            reason: "Useful when discussing trust in people and institutions.",
            frequency: [
              {
                lemma: "信用",
                episodeCount: 3,
                priorExposureDays: 2,
                dictionary: { common: true, newspaperRankBand: [1001, 1500] },
              },
            ],
          },
        ],
      });
    }
    return respond({
      enabled: discoveriesEnabled,
      used: discoveryUsed,
      limit: 10,
      remaining: 10 - discoveryUsed,
      resetsAtMs: Date.now() + 86400000,
    });
  }
  if (path === "/v2/watch-review/episodes") {
    if (legacyReview) return respond({}, 404);
    if (preparingPages > 0) {
      preparingPages--;
      return respond({ preparing: true, episodes: [], items: [], next: null });
    }
    const params = url.searchParams;
    return respond(
      shelf.legacyShelfPage(
        items,
        {
          lang: params.get("lang") ?? "ja",
          all: params.get("all") === "true",
          shows: params.get("shows") === "true",
          q: params.get("q") ?? "",
          show: params.get("show") ?? undefined,
          episode: params.get("episode") ?? undefined,
          after: params.get("after") ?? undefined,
          ids: JSON.parse(params.get("ids") ?? "null") ?? undefined,
          limit: Number(params.get("limit") ?? 12),
        },
        Date.now(),
      ),
    );
  }
  if (path === "/v2/watch-review/activity") return respond({ aiDecisions: [] });
  if (
    path === "/v2/watch-review" &&
    init?.method === "POST" &&
    body.reason === "Saved while listening"
  ) {
    document.body.dataset.savedSuggestion = JSON.stringify(body);
    return respond({ ...body, id: "suggestion" });
  }
  if (path === "/v2/watch-review") {
    if (new URLSearchParams(location.search).has("holdSaved"))
      await new Promise((resolve) =>
        window.addEventListener("qa:release-saved", resolve, { once: true }),
      );
    return respond({ items, savePausedHovers: true });
  }
  if (path.endsWith("/screenshot")) return respond({ dataUrl: shot });
  if (path === "/v2/review/card") {
    if (new URLSearchParams(location.search).get("ai") === "slow") {
      if (!body.enrich && !body.promptOnly)
        return respond({
          html: '<div class="reading">いちじるしい</div>',
          media: {},
          enriched: false,
          source: "savi",
        });
      if (body.enrich)
        await new Promise((resolve) => setTimeout(resolve, 15000));
    }
    return respond({
      html,
      media: {},
      enriched: true,
      source: "savi",
      prompt,
      instructions: body.instructions ?? "",
      promptStatus: body.promptOnly ? "prepared" : "sent",
    });
  }
  if (path === "/v2/tokenize")
    return respond({
      tokens: [
        "弁護士",
        "の",
        "信用",
        "と",
        "秩序",
        "を",
        "\n",
        "著しく",
        "低下",
        "させた",
        "んだぞ",
      ].map((text) => ({
        text,
        lemma: text === "著しく" ? "著しい" : text,
        reading: text === "秩序" ? "ちつじょ" : null,
      })),
    });
  if (path.startsWith("/v2/dict/"))
    return respond({
      kanji: [
        {
          kanji: "秩",
          keyword: "regularity",
          on: ["チツ"],
          kun: [],
          components: ["wheat", "lose"],
          communityStory: "A sample RTK memory aid, shown only when expanded.",
        },
        {
          kanji: "序",
          keyword: "preface",
          on: ["ジョ"],
          kun: [],
          components: ["cave", "beforehand"],
        },
      ],
      entries: [
        {
          readings: ["ちつじょ"],
          senses: [
            {
              glosses: [
                "order",
                "discipline",
                "regularity",
                "system",
                "method",
              ],
              pos: ["noun"],
            },
          ],
        },
      ],
    });
  if (path.endsWith("/targets")) {
    const added = body.targets.map((t: { focus: string }, i: number) => ({
      ...base,
      id: `added-${i}`,
      focus: t.focus,
    }));
    items = [...items, ...added];
    return respond({ items: added });
  }
  if (path.startsWith("/v2/watch-review/") && init?.method === "PUT") {
    const old = items.find((i) => path.endsWith("/" + i.id));
    if (old) {
      const updated = {
        ...old,
        feedback:
          body.rating === "already_known" ? "already_known" : old.feedback,
        dueAtMs: Date.now() + 600000,
      };
      items = items.map((i) =>
        i.id === old.id ? (updated as WatchReviewItem) : i,
      );
      return respond(updated);
    }
  }
  throw new Error(`Unexpected QA API call: ${init?.method ?? "GET"} ${path}`);
};
api.setBaseUrl(location.origin);
daemonApi.setBaseUrl(location.origin);
api.setToken("dev:mobile-qa");
api.setFetchFn(sampleFetch);
daemonApi.setFetchFn(sampleFetch);
function ImportPreviewSample() {
  const [rows, setRows] = useState<NetflixPreviewRow[]>(
    [1, 2].map((n) => ({
      row: {
        title: `Antihero: Season 1: Episode ${n}`,
        date: "2026-09-01",
        ordinal: 0,
        line: n + 1,
      },
      identity: { ...identity, episode: n, runtimeMinutes: null },
      status: "needs-runtime",
    })),
  );
  return (
    <NetflixImportPreview
      rows={rows}
      busy={false}
      onMatch={() => {}}
      onRuntime={(index, minutes) =>
        setRows((old) =>
          old.map((r, i) =>
            i === index
              ? {
                  ...r,
                  status: "ready",
                  identity: { ...r.identity!, runtimeMinutes: minutes },
                }
              : r,
          ),
        )
      }
      onRuntimeBatch={(indices, minutes) =>
        setRows((old) =>
          old.map((r, i) =>
            indices.includes(i)
              ? {
                  ...r,
                  status: "ready",
                  identity: { ...r.identity!, runtimeMinutes: minutes },
                }
              : r,
          ),
        )
      }
      onSkip={(index, skip) =>
        setRows((old) => old.map((r, i) => (i === index ? { ...r, skip } : r)))
      }
      onOverrideCapture={() => {}}
    />
  );
}
const surface = new URLSearchParams(location.search).get("surface");
if (surface === "player") {
  positions.setUser("mobile-qa");
  const audio = URL.createObjectURL(sampleAudio(30));
  daemonApi.audioUrl = () => audio;
}

/** The scene from the bug report: ended, words met, nothing produced. */
const debriefScene = {
  id: "qa-scene",
  lang: "es",
  brief: {
    title: "Buying Tools for a DIY House",
    goal:
      "You purchase the necessary tools and materials to start building a " +
      "simple wooden frame.",
    setting: "",
    opening: "",
    cast: [],
    beats: [],
    targets: [],
    lexicon: ["clavar", "herramienta", "precio"],
  },
  transcript: [],
  coverage: {
    lexicon: ["clavar", "herramienta", "precio"],
    surfaced: { clavar: "npc", herramienta: "npc", precio: "npc" },
  },
} as unknown as SceneState;
const playerEpisode: LibraryEpisode = {
  id: "sample-ep2",
  title: "S01E02 Episode 2",
  lang: "ja",
  lineCount: 1,
  durationMs: 5000,
  takeCount: 2,
  show: "Antihero",
  createdAtMs: 1,
  source: "daemon",
};
createRoot(document.getElementById("root")!).render(
  surface === "consent" ? (
    <ConsentScreen onDecline={() => location.reload()} />
  ) : surface === "player" ? (
    <PlayerView
      episode={playerEpisode}
      onBack={() => location.reload()}
      onSynthesis={() => {}}
      onTakes={() => {}}
    />
  ) : (
    <AppShell
      route={{
        page:
          surface === "episodes"
            ? "relisten"
            : surface === "import"
              ? "settings"
              : "review",
      }}
    >
      {surface === "episodes" ? (
        <EpisodeList onOpen={() => {}} onOpenTakes={() => {}} />
      ) : surface === "menu" ? (
        <ReviewPage />
      ) : surface === "import" ? (
        <div className="mx-auto flex max-w-4xl flex-col gap-4 p-3">
          <NetflixImportSection />
          <ImportPreviewSample />
        </div>
      ) : surface === "composer" ? (
        <div className="mx-auto max-w-4xl p-3">
          <ChatComposer
            lang="es"
            busy={false}
            sttAvailable
            speakByDefault
            onAct={() => {}}
            onAskHow={() => {}}
            onSttUnavailable={() => {}}
          />
        </div>
      ) : surface === "debrief" ? (
        <div className="mx-auto max-w-4xl p-3">
          <SceneDebrief
            scene={debriefScene}
            ending={{ outcome: "abandoned" }}
            targetLangName="Spanish"
            narrationLangName="English"
            busy={false}
            onKeepGoing={() => {}}
            onNewScene={() => {}}
          />
        </div>
      ) : surface === "targets" ? (
        <div className="mx-auto max-w-4xl p-3">
          <TargetWordsPanel
            source="sample-targets"
            title="Antihero: Season 1: Episode 2"
            lang="ja"
          />
        </div>
      ) : (
        <WatchingReview onBack={() => location.reload()} />
      )}
    </AppShell>
  ),
);

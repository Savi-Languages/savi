// Development-only entry: real shared components, in-memory sample API
// responses. Never imports App/AuthGate, calls AI, or writes the learner's
// actual history.
import type { NetflixPreviewRow } from "@savi/ui";
import { NetflixImportPreview, NetflixImportSection } from "@savi/ui";
import { createRoot } from "react-dom/client";
import { useState } from "react";
import "../src/index.css";
import AppShell from "../../../packages/ui/src/views/AppShell";
import WatchingReview from "../../../packages/ui/src/views/WatchingReview";
import ReviewPage from "../../../packages/ui/src/views/ReviewPage";
import PlayerView from "../../../packages/ui/src/views/PlayerView";
import SynthesisView from "../../../packages/ui/src/views/SynthesisView";
import { PlaybackHandoff } from "../../../packages/ui/src/lib/playbackHandoff";
import { navigate } from "../../../packages/ui/src/lib/navigation";
import SaviApp from "../../../packages/ui/src/App";
import {
  episodeKey,
  type LibraryEpisode,
} from "../../../packages/ui/src/lib/driveLibrary";
import {
  api,
  daemonApi,
  positions,
} from "../../../packages/ui/src/lib/instances";
import { setNowPlaying } from "../../../packages/ui/src/lib/nowPlaying";
import type { WatchReviewItem } from "../../../packages/ui/src/lib/watchReview";
import TargetWordsPanel from "../../../packages/ui/src/views/TargetWordsPanel";
import ChatComposer from "../../../packages/ui/src/views/chat/ChatComposer";
import SceneDebrief from "../../../packages/ui/src/views/chat/SceneDebrief";
import type { SceneState } from "../../../packages/ui/src/lib/chat/types";
import { identitySettingKey } from "../../../packages/ui/src/lib/mediaIdentity";
import { configureHostAudio } from "../../../packages/ui/src/lib/audioSource";

const spotifyQa =
  new URLSearchParams(location.search).get("surface") === "spotify";
const continuousQa =
  new URLSearchParams(location.search).get("surface") === "continuous-audio";
const line = "弁護士の信用と秩序を\n著しく低下させたんだぞ";
const playerSentence = "弁護士の信用と秩序を著しく低下させたんだぞ。";
const playerTranslation =
  "You significantly undermined the trust and order of the legal profession.";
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
let discoveriesEnabled = false;
let discoveryUsed = 0;
const qaActivity = { heard: [] as unknown[], sessions: [] as unknown[] };
(window as Window & { __saviQaActivity?: typeof qaActivity }).__saviQaActivity =
  qaActivity;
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
if (spotifyQa)
  items = [
    {
      ...base,
      id: "spotify/untimed:1",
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
const continuousEpisodes: LibraryEpisode[] = [
  {
    id: "continuous-one-1",
    title: "S01E01 First",
    lang: "ja",
    lineCount: 1,
    durationMs: 30261,
    takeCount: 1,
    show: "First show",
    showId: "show-one",
    createdAtMs: 10,
    source: "daemon",
  },
  {
    id: "continuous-one-2",
    title: "S01E02 Finale",
    lang: "ja",
    lineCount: 1,
    durationMs: 30261,
    takeCount: 1,
    show: "First show",
    showId: "show-one",
    createdAtMs: 30,
    source: "daemon",
  },
  {
    id: "continuous-two-1",
    title: "S01E01 Next show",
    lang: "ja",
    lineCount: 1,
    durationMs: 30261,
    takeCount: 1,
    show: "Second show",
    showId: "show-two",
    createdAtMs: 20,
    source: "daemon",
  },
];
const identityKey = (await identitySettingKey("sample-targets")).split(".")[1];
const pipelineQa = new URLSearchParams(location.search).has("pipeline");
const nativeFetch = globalThis.fetch.bind(globalThis);
const sampleFetch: typeof fetch = async (input, init) => {
  const path = new URL(String(input), location.origin).pathname;
  const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
  if (path === "/v2/episodes/sample-ep2/takes/select") {
    return respond({ totalLines: 2 });
  }
  if (path === "/v2/episodes/sample-ep2/takes") {
    return respond({
      libraryId: "sample-ep2",
      episodeMaxMs: 5000,
      takes: [1, 2].map((n) => ({
        takeId: "take-" + n,
        createdAtMs: n,
        enabled: true,
        durationMs: 5000,
        coveredRanges: [[0, 5000]],
      })),
    });
  }
  if (
    pipelineQa &&
    (path.startsWith("/v2/watch-review") || path.startsWith("/v2/settings"))
  )
    return nativeFetch(path, init);
  // There is no remote history. Exercise the local checkpoint on reload.
  if (path.startsWith("/v2/playback-positions/"))
    return respond(init?.method === "PUT" ? body : null);
  if (path === "/v2/settings")
    return respond({
      settings: {
        saviDailyAdmissions: { value: 20 },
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
  if (path === "/v2/ai/transcribe") {
    await new Promise((r) => setTimeout(r, 1500));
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
  if (path === "/v2/episodes")
    return respond({
      episodes: continuousQa
        ? continuousEpisodes.map(({ source, ...episode }) => episode)
        : new URLSearchParams(location.search).has("discover")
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
      lines: playerLines(timerFixture),
    });
  if (/^\/v2\/episodes\/sample-ep[13]$/.test(path)) {
    const number = path.endsWith("1") ? 1 : 3;
    return respond({
      title: `S01E0${number} Episode ${number}`,
      source: "sample",
      lang: "ja",
      show: "Antihero",
      spans: [],
      lines: [
        {
          index: 0,
          startMs: 0,
          endMs: 600,
          sourceStartMs: 852000,
          text: "弁護士の信用と秩序を",
        },
        {
          index: 1,
          startMs: 600,
          endMs: 1200,
          sourceStartMs: 852600,
          text: "著しく低下させたんだぞ。",
        },
      ],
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
  if (path === "/v2/watch-review/discover") {
    if (init?.method === "POST") {
      await new Promise((resolve) => setTimeout(resolve, 2500));
      discoveryUsed = 1;
      items.push({
        ...base,
        id: "discovery-sample",
        kind: "discovery",
        focus: "信用",
      });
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
  if (path === "/v2/watch-review")
    return respond({ items, savePausedHovers: true });
  if (path === "/v2/events/heard" || path === "/v2/events/heard-once") {
    const headers = new Headers(init?.headers);
    if (
      surface === "current-audio" &&
      (headers.get("authorization") !== "Bearer " + qaSession ||
        headers.has("x-savi-account"))
    ) {
      return respond({ error: "Unauthenticated playback" }, 401);
    }
    qaActivity.heard.push(body);
    return respond({ ok: true, eventId: body.eventId });
  }
  if (path === "/v2/events") {
    qaActivity.sessions.push(
      ...(Array.isArray(body.sessions) ? body.sessions : []),
    );
    return respond({ accepted: 1 });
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
  if (path === "/v2/ai/translate")
    return respond({
      text:
        body.text === playerSentence ? playerTranslation : "Sample translation",
    });
  if (decodeURIComponent(path) === "/v2/dict/ja/著しい")
    return respond({
      kanji: [],
      entries: [
        {
          kanji: ["著しい"],
          readings: ["いちじるしい"],
          senses: [{ glosses: ["remarkable"], pos: ["adj-i"] }],
        },
      ],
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
          kanji: ["秩序"],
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
    const parent = spotifyQa
      ? items.find(
          ({ id }) =>
            path === `/v2/watch-review/${encodeURIComponent(id)}/targets`,
        )
      : base;
    if (!parent) return respond({ error: "Unknown review card" }, 404);
    const added = body.targets.map((t: { focus: string }, i: number) => ({
      ...parent,
      id: spotifyQa ? `${parent.id}/target:${i}` : `added-${i}`,
      focus: t.focus,
      ...(spotifyQa ? { kind: "learn", meaning: "" } : {}),
    }));
    items.push(...added);
    return respond({ items: added });
  }
  if (path.startsWith("/v2/watch-review/") && init?.method === "PUT") {
    const old = items.find(
      ({ id }) => path === `/v2/watch-review/${encodeURIComponent(id)}`,
    );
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
// This fixture bypasses desktop trust provisioning. Issue the same session
// to both clients so that a queued listen has to pass the real owner gate.
const qaClaims = {
  sub: "qa-account",
  exp: Math.floor(Date.now() / 1000) + 3600,
};
const qaSession = `x.${btoa(JSON.stringify(qaClaims))}.x`;
api.setToken(pipelineQa ? "dev:review-qa" : qaSession);
daemonApi.setAccountToken(qaSession);
// The fixture bypasses AuthGate, which selects the signed-in storage scope.
positions.setUser(pipelineQa ? "review-qa" : "qa-account");
api.setFetchFn(sampleFetch);
daemonApi.setFetchFn(sampleFetch);
const playerAudioUrl = new URL(
  "../../mobile/public/qa-audio.m4a",
  import.meta.url,
).href;
// The API and host sidecar must agree on line starts for keyboard seeks.
function playerLines(timer: boolean) {
  return [
    {
      index: 0,
      startMs: 0,
      endMs: 600,
      sourceStartMs: 852000,
      text: "弁護士の信用と秩序を",
    },
    timer
      ? {
          index: 1,
          startMs: 8000,
          endMs: 13000,
          sourceStartMs: 860000,
          text: "次の行です。",
        }
      : {
          index: 1,
          startMs: 600,
          endMs: 1200,
          sourceStartMs: 852600,
          text: "著しく低下させたんだぞ。",
        },
  ];
}
configureHostAudio({
  audio: async (episode) => ({
    url: `${playerAudioUrl}?episode=${encodeURIComponent(episode.id)}`,
  }),
  sidecar: async (episode) => ({
    title: episode.title,
    source: "sample",
    lang: "ja",
    spans: [],
    lines:
      episode.id === "sample-current"
        ? Array.from({ length: 25 }, (_, index) => ({
            index,
            startMs: index * 1200,
            endMs: (index + 1) * 1200,
            sourceStartMs: index * 1200,
            text: index === 10 ? line : `字幕 ${index + 1}`,
          }))
        : episode.id.startsWith("continuous-")
          ? [
              {
                index: 0,
                startMs: 0,
                endMs: 30000,
                sourceStartMs: 0,
                text: line,
              },
            ]
          : playerLines(
              timerFixture &&
                (episode.id === "sample-ep2" ||
                  episode.id === "sample-preview"),
            ),
  }),
});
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
const params = new URLSearchParams(location.search);
const surface = params.get("surface");
const port = Number(params.get("timer-fixture"));
const timerFixture = surface === "player" && port > 0 && port < 65536;
if (timerFixture) {
  // The timer spec serves PCM directly for native WebKit media requests.
  daemonApi.audioUrl = () => `http://127.0.0.1:${port}/timer.wav`;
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
  lineCount: 2,
  durationMs: timerFixture ? 30000 : 5000,
  takeCount: 2,
  show: "Antihero",
  createdAtMs: 1,
  source: "daemon",
};
const playerEpisodes: LibraryEpisode[] = [1, 2, 3].map((number) => ({
  ...playerEpisode,
  id: `sample-ep${number}`,
  title: `S01E0${number} Episode ${number}`,
  createdAtMs: number,
}));
function PlayerSample() {
  const [index, setIndex] = useState(1);
  const episode = playerEpisodes[index];
  return (
    <PlayerView
      key={episode.id}
      episode={episode}
      onBack={() => location.reload()}
      onSynthesis={() => {}}
      onTakes={() => {}}
      episodeNavigation={{
        position: index + 1,
        total: playerEpisodes.length,
        previous:
          index > 0
            ? {
                label: playerEpisodes[index - 1].title,
                open: () => setIndex(index - 1),
              }
            : undefined,
        next:
          index < playerEpisodes.length - 1
            ? {
                label: playerEpisodes[index + 1].title,
                open: () => setIndex(index + 1),
              }
            : undefined,
      }}
    />
  );
}
function ReaderPlayerOwnershipSample() {
  return (
    <div className="screen">
      <PlayerView
        episode={playerEpisode}
        minimized
        hideCompactControls
        onBack={() => {}}
        onSynthesis={() => {}}
      />
      <main className="transcript">Reading document owns this surface.</main>
      <footer className="reading-audio-bar" data-testid="reading-audio-owner">
        Reading playback
      </footer>
    </div>
  );
}

const previewEpisode = {
  ...playerEpisode,
  id: "sample-preview",
  title: "Synthetic preview",
};

function TakeoverSample() {
  const [handoff] = useState(() => new PlaybackHandoff());
  const [view, setView] = useState<"first" | "preview" | "report" | "second">(
    "first",
  );
  return (
    <div className="app">
      {view === "first" && (
        <button onClick={() => setView("preview")}>Open preview</button>
      )}
      {view !== "second" && (
        <PlayerView
          key="first"
          episode={playerEpisode}
          minimized={view !== "first"}
          handoff={handoff}
          onBack={() => {}}
          onExpand={() => setView("first")}
          onSynthesis={() => {}}
        />
      )}
      {view !== "first" && (
        <PlayerView
          key="second"
          episode={previewEpisode}
          preview={view !== "second"}
          covered={view === "report"}
          footerInset={view === "preview"}
          handoff={handoff}
          onBack={() => setView("first")}
          onSynthesis={() => setView("report")}
          onPlayRequest={() => setView("second")}
        />
      )}
      {view === "report" && (
        <SynthesisView
          episode={previewEpisode}
          onBack={() => setView("preview")}
          playerMinimized
          handoff={handoff}
        />
      )}
    </div>
  );
}

const currentEpisode: LibraryEpisode = {
  ...playerEpisode,
  id: "sample-current",
  title: "The episode that stays",
  durationMs: 30261,
  takeCount: 1,
};
const currentAudioSeed = new URLSearchParams(location.search).get("seed");
if (surface === "current-audio" && currentAudioSeed !== null) {
  setNowPlaying("qa-account", currentEpisode, {
    showKey: "sample-show",
    episodeQueue: [currentEpisode],
  });
  positions.save(
    episodeKey(currentEpisode),
    currentAudioSeed === "1" ? 12500 : 0,
    currentEpisode.durationMs,
    { localOnly: true },
  );
  // Reproduce mobile startup: the durable owner is already known while the
  // ambient API token can still change. Player resume must stay pinned to the
  // App account instead of switching storage namespaces underneath it.
  // Only the initial resume case races startup. The separate tracking
  // case plays after sign-in completes and must persist under qa-account.
  if (currentAudioSeed === "1") {
    api.setToken(`x.${btoa(JSON.stringify({ sub: "startup-token-race" }))}.x`);
  }
}
if (
  surface === "continuous-audio" &&
  new URLSearchParams(location.search).has("seed")
) {
  // Deliberately seed the old show-only queue. App must upgrade it from the
  // live library before this finale ends, then cross into the next show.
  setNowPlaying("qa-account", continuousEpisodes[1], {
    showKey: "show-one",
    episodeQueue: continuousEpisodes.slice(0, 2),
  });
}
if (surface === "takes") {
  navigate(
    { page: "relisten", episode: playerEpisode, view: "player" },
    { replace: true },
  );
}
createRoot(document.getElementById("root")!).render(
  surface === "current-audio" ||
    surface === "continuous-audio" ||
    surface === "takes" ? (
    <SaviApp accountId="qa-account" />
  ) : surface === "reader-player-ownership" ? (
    <ReaderPlayerOwnershipSample />
  ) : surface === "player" ? (
    params.has("takeover") ? (
      <TakeoverSample />
    ) : (
      <PlayerSample />
    )
  ) : (
    <AppShell route={{ page: surface === "import" ? "settings" : "review" }}>
      {surface === "menu" ? (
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

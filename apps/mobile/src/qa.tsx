import modernAnkiCollectionUrl from "../qa/fixtures/anki-modern.colpkg?url";
import NativeAnkiImportDialog from "./NativeAnkiImportDialog";
import { ankiDroid, nativeAnkiEvidence } from "./nativeAnkiEvidence";
import {
  configureAnkiKnowledgeReader,
  refreshAnkiKnowledge,
  resetAnkiKnowledgeStatus,
  type KnowledgeSnapshot,
} from "../../../packages/ui/src/lib/ankiKnowledge";
configureAnkiKnowledgeReader(nativeAnkiEvidence);
let qaAnkiSnapshot: KnowledgeSnapshot | null = null;
import { setAppLang } from "../../../packages/ui/src/lib/appLang";
import NativeCapturePanel from "./NativeCapturePanel";
import { capture, captureAvailable } from "./nativeCapture";
import { configureReadingTranscription } from "@ui/lib/readingImportMedia";
import { nativeTranscription } from "./nativeTranscription";
configureReadingTranscription(nativeTranscription);
import { configureAnkiFileExport } from "@ui/lib/ankiFileExport";
import { nativeAnkiExport } from "./nativeAnkiExport";
configureAnkiFileExport(nativeAnkiExport);
import ReviewView from "../../../packages/ui/src/views/ReviewView";
import { configureRecapHost } from "../../../packages/ui/src/lib/recapSource";
import PlayerView from "../../../packages/ui/src/views/PlayerView";
import SynthesisView from "../../../packages/ui/src/views/SynthesisView";
import type { LibraryEpisode } from "../../../packages/ui/src/lib/driveLibrary";
import { configureFileExport } from "../../../packages/ui/src/lib/fileExport";
import { nativeFileExport } from "./nativeFileExport";
configureFileExport(nativeFileExport);
import { configureSpeechHost } from "../../../packages/ui/src/lib/speech";
import { nativeSpeech } from "./nativeSpeech";
configureSpeechHost(nativeSpeech);
// Development-only entry: real shared components, in-memory sample API
// responses. Never imports App/AuthGate, calls AI, or writes the learner's
// actual history.
import { createRoot } from "react-dom/client";
import { useState, useEffect } from "react";
import "./style.css";
import { registerPlugin, Capacitor } from "@capacitor/core";
import { materializeAudio } from "./materializeAudio";
import { nativeAudio } from "./nativeAudio";
import { installNativeListening } from "./nativeListening";
import { configurePlaybackElement } from "../../../packages/ui/src/lib/playbackElement";
import { configureReadingAudioStorage } from "../../../packages/ui/src/lib/readingRepository";
import { mobileReadingAudioStorage } from "./readingAudioStorage";
configurePlaybackElement(nativeAudio);
configureReadingAudioStorage(mobileReadingAudioStorage);
import { configureHostAudio } from "../../../packages/ui/src/lib/audioSource";
import { sessionStorage } from "./sessionStorage";
import { Filesystem, Directory, Encoding } from "@capacitor/filesystem";
import { FileTransfer } from "@capacitor/file-transfer";
import AppShell from "../../../packages/ui/src/views/AppShell";
import WatchingReview from "../../../packages/ui/src/views/WatchingReview";
import { api, daemonApi, queue } from "../../../packages/ui/src/lib/instances";
import type { WatchReviewItem } from "../../../packages/ui/src/lib/watchReview";
import NetflixImportSection from "@ui/views/NetflixImportSection";
import NetflixImportPreview from "@ui/views/NetflixImportPreview";
import TargetWordsPanel from "../../../packages/ui/src/views/TargetWordsPanel";
import { identitySettingKey } from "../../../packages/ui/src/lib/mediaIdentity";
import type { EngagementSessionPayload } from "@ui/lib/types";
import type { NetflixPreviewRow } from "@ui/lib/netflixPreview";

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
let discoveriesEnabled = false;
let discoveryUsed = 0;
let items: WatchReviewItem[] = [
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
try {
  const saved = JSON.parse(localStorage.getItem("native-qa-items") ?? "null");
  if (Array.isArray(saved)) items = saved;
} catch {}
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
const identityKey = (await identitySettingKey("sample-targets")).split(".")[1];
const netflixFixtureSource = "netflix-title:Antihero: Season 1: Episode 1";
const netflixFixtureKey = (
  await identitySettingKey(netflixFixtureSource)
).split(".")[1];
const qaImportedSessions = new Map<string, EngagementSessionPayload>();
const sampleFetch: typeof fetch = async (input, init) => {
  const path = new URL(String(input), location.origin).pathname;
  if (path === "/qa-audio.m4a") {
    const local = (globalThis as typeof globalThis & { CapacitorWebFetch?: typeof fetch }).CapacitorWebFetch ?? fetch;
    return local.call(globalThis, input, init);
  }
  const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
  if(path==='/v2/watch-review/knowledge'){
    if(init?.method==='PUT'){qaAnkiSnapshot=body;return respond({saved:true});}
    return respond(qaAnkiSnapshot?{available:true,observedAtMs:qaAnkiSnapshot.observedAtMs,entries:qaAnkiSnapshot.entries.length}:{available:false});
  }
  if(path==='/v2/study/episode'&&body.episodeId==='anki-evidence')return respond({annotated:{lang:'ja',lines:body.lines.map((line:{index:number;text:string})=>({index:line.index,tokens:[{text:line.text,lemma:line.text.includes('秩序')?'秩序':line.text.includes('雨')?'雨':null}]}))},synthesis:{}});
  if(path==='/v2/study/episode')return respond({
    annotated:{lang:'ja',lines:[
      {index:0,flagLemmas:['秩序'],tokens:[{text:'弁護士の信用と',lemma:null},{text:'秩序',lemma:'秩序',reading:'ちつじょ',bucket:'word_box'},{text:'を',lemma:null}]},
      {index:1,flagLemmas:[],tokens:[{text:'著しく低下させたんだぞ。',lemma:null}]},
    ]},
    synthesis:{episodeId:'sample-synced',lang:'ja',reportableTokens:2,knownTokens:1,new:[],wordBox:[{lemma:'秩序',reading:'ちつじょ',pos:'noun',bucket:'word_box',occurrences:1,lineIndexes:[0]}]},
  });
  if(path==='/v2/ai/translate') {
    if((window as Window & {__qaTranslationFailure?:boolean}).__qaTranslationFailure)
      return new Response(JSON.stringify({error:"Synthetic translation outage"}),{status:503});
    return respond({text:'You significantly undermined the trust and order of the legal profession.'});
  }
  if(path==='/v2/words/ja/report')return respond({lang:'ja',new:[],wordBox:[]});
  if(path==='/v2/review/ja/session')return respond({cards:[{lemma:'秩序',direction:new URL(String(input),location.origin).searchParams.get('mode')??'comprehension',urgency:1,senses:[{senseKey:'order',gloss:'order; discipline',generated:false,urgency:1,retrievability:0.5}],context:{surface:'秩序',source:'episode:sample-ep2:line:0',atMs:1}}],backlogSize:1,throughputPerDay:1,generatedAt:Date.now()});
  if(path==='/v2/events/heard')return respond({lemmas:1});
  if(path==='/v2/events/flag')return respond({flagged:[{lemma:'秩序',reading:'ちつじょ',bucket:'word_box'}]});
  if(path==='/v2/history/sessions') {
    const params=new URL(String(input),location.origin).searchParams;
    return respond({sessions:[...qaImportedSessions.values()].filter(s=>s.startedAtMs>=Number(params.get('fromMs'))&&s.startedAtMs<Number(params.get('toMs')))});
  }
  if(path==='/v2/events') {
    for(const session of body.sessions??[]) {
      if(!session.source?.startsWith('import:netflix:')) continue;
      if(session.engagedMs<=0||session.engagedMs>300000) throw Error('CSV QA received an invalid runtime chunk');
      qaImportedSessions.set(session.id,session);
    }
    return respond(
      qaAnkiSnapshot
        ? {
            available: true,
            observedAtMs: qaAnkiSnapshot.observedAtMs,
            entries: qaAnkiSnapshot.entries.length,
          }
        : { available: false },
    );
  }
  if (path === "/v2/study/episode" && body.episodeId === "anki-evidence")
    return respond({
      annotated: {
        lang: "ja",
        lines: body.lines.map((line: { index: number; text: string }) => ({
          index: line.index,
          tokens: [
            {
              text: line.text,
              lemma: line.text.includes("秩序")
                ? "秩序"
                : line.text.includes("雨")
                  ? "雨"
                  : null,
            },
          ],
        })),
      },
      synthesis: {},
    });
  if (path === "/v2/study/episode")
    return respond({
      annotated: {
        lang: "ja",
        lines: [
          {
            index: 0,
            flagLemmas: ["秩序"],
            tokens: [
              {
                text: "秩序",
                lemma: "秩序",
                reading: "ちつじょ",
                bucket: "word_box",
              },
              { text: "を守る。", lemma: null },
            ],
          },
        ],
      },
      synthesis: {
        episodeId: "sample-synced",
        lang: "ja",
        reportableTokens: 2,
        knownTokens: 1,
        new: [],
        wordBox: [
          {
            lemma: "秩序",
            reading: "ちつじょ",
            pos: "noun",
            bucket: "word_box",
            occurrences: 1,
            lineIndexes: [0],
          },
        ],
      },
    });
  if (path === "/v2/words/ja/report")
    return respond({ lang: "ja", new: [], wordBox: [] });
  if (path === "/v2/review/ja/session")
    return respond({
      cards: [
        {
          lemma: "秩序",
          direction:
            new URL(String(input), location.origin).searchParams.get("mode") ??
            "comprehension",
          urgency: 1,
          senses: [
            {
              senseKey: "order",
              gloss: "order; discipline",
              generated: false,
              urgency: 1,
              retrievability: 0.5,
            },
          ],
          context: {
            surface: "秩序",
            source: "episode:sample-ep2:line:0",
            atMs: 1,
          },
        },
      ],
      backlogSize: 1,
      throughputPerDay: 1,
      generatedAt: Date.now(),
    });
  if (path === "/v2/events/heard") return respond({ lemmas: 1 });
  if (path === "/v2/events/flag")
    return respond({
      flagged: [{ lemma: "秩序", reading: "ちつじょ", bucket: "word_box" }],
    });
  if (path === "/v2/history/sessions") {
    const params = new URL(String(input), location.origin).searchParams;
    return respond({
      sessions: [...qaImportedSessions.values()].filter(
        (s) =>
          s.startedAtMs >= Number(params.get("fromMs")) &&
          s.startedAtMs < Number(params.get("toMs")),
      ),
    });
  }
  if (path === "/v2/events") {
    for (const session of body.sessions ?? []) {
      if (!session.source?.startsWith("import:netflix:")) continue;
      if (session.engagedMs <= 0 || session.engagedMs > 300000)
        throw Error("CSV QA received an invalid runtime chunk");
      qaImportedSessions.set(session.id, session);
    }
    return respond({
      stored: (body.sessions?.length ?? 0) + (body.actions?.length ?? 0),
      maxSeq: qaImportedSessions.size,
    });
  }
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
    discoveriesEnabled = body.value;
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
  if (path === "/v2/watch-review" && init?.method === "POST") {
    const saved = { ...base, ...body, id: body.id ?? crypto.randomUUID() } as WatchReviewItem;
    items = [...items.filter(item => item.id !== saved.id), saved];
    localStorage.setItem("native-qa-items", JSON.stringify(items));
    return respond(saved);
  }
  if (path === "/v2/watch-review")
    return respond({ items, savePausedHovers: true });
  if (path.endsWith("/screenshot")) return respond({ dataUrl: shot });
  if (path === "/v2/review/card") {
    {
      if (!body.enrich && !body.promptOnly)
        return respond({
          html: '<div class="reading">いちじるしい</div>',
          media: {},
          enriched: false,
          source: "savi",
        });
      if (body.enrich) await new Promise((resolve) => setTimeout(resolve, 700));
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
    const added = body.targets.map((t: { focus: string }, i: number) => ({
      ...base,
      id: `added-${i}`,
      focus: t.focus,
    }));
    items.push(...added);
    return respond({ items: added });
  }
  if (path.startsWith("/v2/watch-review/") && init?.method === "PUT") {
    const old = items.find((i) => decodeURIComponent(path).endsWith("/" + i.id));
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
      localStorage.setItem("native-qa-items", JSON.stringify(items));
      return respond(updated);
    }
  }
  throw new Error(`Unexpected QA API call: ${init?.method ?? "GET"} ${path}`);
};
configureHostAudio({
  audio: async (episode) => {
    if (new URLSearchParams(location.search).has("sleepTimerQA")) {
      const { sleepTimerFixture } = await import("./sleepTimerFixture");
      const url = URL.createObjectURL(sleepTimerFixture());
      return { url, revoke: () => URL.revokeObjectURL(url) };
    }
    const url = new URL("/qa-audio.m4a", location.href);
    // Keep the bytes synthetic but make each episode a distinct media source.
    // The retained native player otherwise sees the same URL and cannot prove
    // that left/right episode navigation reloads audio.
    url.searchParams.set("episode", episode.id);
    return { url: url.href };
  },
  sidecar: async (episode) => ({
    title: episode.title,
    source: "qa",
    lang: "ja",
    spans: [],
    lines: [
      {
        index: 0,
        startMs: 2000,
        endMs: 3300,
        sourceStartMs: 852000,
        text: "弁護士の信用と秩序を",
      },
      {
        index: 1,
        startMs: 3400,
        endMs: 5000,
        sourceStartMs: 853400,
        text: "著しく低下させたんだぞ。",
      },
    ],
  }),
});
api.setBaseUrl(location.origin);
daemonApi.setBaseUrl(location.origin);
api.setToken("dev:mobile-qa");
if (captureAvailable) void capture.selectOwner({ owner: "dev:mobile-qa" });
api.setFetchFn(sampleFetch);
daemonApi.setFetchFn(sampleFetch);
let qaRecapUrl: string | null = null;
configureRecapHost({
  existing: async () =>
    qaRecapUrl ? { url: Capacitor.convertFileSrc(qaRecapUrl) } : null,
  build: async (_episode, segments) => {
    const blobUrl = URL.createObjectURL(
      await (await fetch("/qa-audio.m4a")).blob(),
    );
    const source = await materializeAudio(blobUrl);
    try {
      const media = registerPlugin<{
        buildReel(options: unknown): Promise<{ url: string }>;
      }>("SaviMedia");
      const result = await media.buildReel({ url: source.url, segments });
      if (qaRecapUrl)
        await Filesystem.deleteFile({ path: qaRecapUrl }).catch(() => {});
      qaRecapUrl = result.url;
      return { url: Capacitor.convertFileSrc(result.url) };
    } finally {
      await source.dispose();
      URL.revokeObjectURL(blobUrl);
    }
  },
});
function CaptureChecks() {
  const [captureCheck, setCaptureCheck] = useState("");
  async function iosRecordingFixture() {
    try {
      setCaptureCheck("Preparing original local recording fixture");
      const plugin = registerPlugin<{
        qaFixture(input: { owner: string }): Promise<{ durationMs: number }>;
      }>("SaviCapture");
      const result = await plugin.qaFixture({ owner: "dev:mobile-qa" });
      setCaptureCheck(
        `PASS: original local recording fixture · ${result.durationMs}ms · ` +
          `not a cross-app capture test`,
      );
    } catch (e) {
      setCaptureCheck("FAIL: " + String(e));
    }
  }
  async function startSegmentCapture() {
    try {
      setCaptureCheck("Opening consent for 10-second fixture parts");
      const options = { owner: "dev:mobile-qa", qaPartSeconds: 10 };
      await capture.start(options);
      setCaptureCheck(
        "Started accelerated capture. Play the original background sample, " +
          "then stop after 30 seconds.",
      );
    } catch (e) {
      setCaptureCheck("FAIL: " + String(e));
    }
  }
  async function checkCaptureSegments() {
    try {
      const state = await capture.status({ owner: "dev:mobile-qa" });
      if (state.recording)
        throw Error("Stop capture before checking all parts");
      const latest = state.entries.find((e) => e.sessionId);
      if (!latest) throw Error("No segmented session found");
      const parts = state.entries
        .filter((e) => e.sessionId === latest.sessionId)
        .sort((a, b) => a.partNumber! - b.partNumber!);
      if (parts.length < 3) throw Error("Record at least three parts");
      let total = 0,
        audible = 0;
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i];
        if (part.partNumber !== i + 1) throw Error("Part numbering has a gap");
        const { url } = await capture.audio({
          owner: "dev:mobile-qa",
          id: part.id,
        });
        const data = await (
          await fetch(Capacitor.convertFileSrc(url))
        ).arrayBuffer();
        const wav = new DataView(data),
          bytes = wav.getUint32(40, true);
        if (bytes !== data.byteLength - 44 || bytes > 320000 || !bytes)
          throw Error("Invalid part WAV size");
        if (i < parts.length - 1 && bytes !== 320000)
          throw Error("A completed part is short");
        if (part.durationMs !== Math.floor(bytes / 32))
          throw Error("Part duration does not match PCM");
        let energy = 0;
        for (let n = 44; n < data.byteLength; n += 2)
          energy += Math.pow(wav.getInt16(n, true) / 32768, 2);
        if (Math.sqrt(energy / (bytes / 2)) >= 0.0001) audible++;
        total += bytes / 32;
      }
      if (audible < 2)
        throw Error("At least two parts must contain the original audio");
      setCaptureCheck(
        `PASS: ${parts.length} numbered parts, ${total} ms exact PCM, ` +
          `${audible} audible parts, one session`,
      );
    } catch (e) {
      setCaptureCheck("FAIL: " + String(e));
    }
  }
  async function checkCaptureOwner() {
    try {
      const before = await capture.status({ owner: "dev:mobile-qa" });
      if (!before.recording) throw Error("Start an isolated recording first");
      const previous = before.entries.find((e) => e.state === "recording");
      if (!previous) throw Error("Recording did not start");
      await capture.selectOwner({ owner: "dev:other-capture-qa" });
      const other = await capture.status({ owner: "dev:other-capture-qa" });
      if (other.recording || other.entries.length)
        throw Error("Other account could see a recording");
      let rejected = false;
      try {
        await capture.audio({ owner: "dev:other-capture-qa", id: previous.id });
      } catch {
        rejected = true;
      }
      if (!rejected) throw Error("Other account could open audio");
      await capture.selectOwner({ owner: "dev:mobile-qa" });
      const deadline = Date.now() + 10000;
      while ((await capture.status({ owner: "dev:mobile-qa" })).recording) {
        if (Date.now() > deadline)
          throw Error("Recording did not stop on account change");
        await new Promise((r) => setTimeout(r, 100));
      }
      setCaptureCheck(
        "PASS: account change stopped recording and isolated its audio",
      );
    } catch (e) {
      setCaptureCheck("FAIL: " + String(e));
    } finally {
      await capture.selectOwner({ owner: "dev:mobile-qa" });
    }
  }

  return (
    <section className="p-3 space-y-3 native-checks">
      <p role="status">{captureCheck}</p>
      <button onClick={() => setAppLang("en")}>
        Prepare device capture QA
      </button>
      {Capacitor.getPlatform() === "ios" ? (
        <button onClick={() => void iosRecordingFixture()}>
          Prepare iOS local recording fixture
        </button>
      ) : (
        <button onClick={() => void startSegmentCapture()}>
          Start 10-second capture parts
        </button>
      )}
      <button onClick={() => void checkCaptureSegments()}>
        Verify capture parts
      </button>
      <NativeCapturePanel owner="dev:mobile-qa" />
      <button onClick={() => void checkCaptureOwner()}>
        Check capture account isolation
      </button>
    </section>
  );
}
function NativeChecks() {
  const [speechModelId, setSpeechModelId] = useState("native-tiny");
  const [speechLang, setSpeechLang] = useState<"en" | "ja">("en");
  // Japanese fixture is 3.716s; leave a small margin for decoder rounding.
  const speechClipEndMs = speechLang === "ja" ? 3700 : 10000;
  const [status, setStatus] = useState("");
  const [blobStatus, setBlobStatus] = useState("");
  async function testBlob() {
    const blob = await (await fetch("/qa-audio.m4a")).blob();
    const url = URL.createObjectURL(blob);
    const element = nativeAudio(url, { startMs: 2000, endMs: 5000 });
    const cleanup = () => {
      (element as any).dispose?.();
      URL.revokeObjectURL(url);
    };
    element.addEventListener("loadedmetadata", () => void element.play(), {
      once: true,
    });
    element.addEventListener(
      "ended",
      () => {
        setBlobStatus("PASS: imported audio decoded and clipped");
        cleanup();
      },
      { once: true },
    );
    element.addEventListener(
      "error",
      () => {
        setBlobStatus("FAIL: imported audio: " + (element as any).diagnostic);
        cleanup();
      },
      { once: true },
    );
    element.load();
  }

  async function testRecap() {
    setBlobStatus("Building native recap…");
    const blob = await (await fetch("/qa-fragmented-audio.m4a")).blob();
    const blobUrl = URL.createObjectURL(blob);
    let materialized: Awaited<ReturnType<typeof materializeAudio>> | undefined;
    let resultUrl: string | undefined;
    let player: HTMLAudioElement | undefined;
    try {
      materialized = await materializeAudio(blobUrl);
      const plugin = registerPlugin<{
        buildReel(options: unknown): Promise<{ url: string }>;
      }>("SaviMedia");
      const result = await plugin.buildReel({
        url: materialized.url,
        segments: [
          { startMs: 12500, endMs: 14500 },
          { silenceMs: 400 },
          { startMs: 12500, endMs: 14500 },
        ],
      });
      resultUrl = result.url;
      player = nativeAudio(Capacitor.convertFileSrc(result.url));
      await new Promise<void>((resolve, reject) => {
        const timeout = setTimeout(
          () => reject(Error("Recap timed out")),
          15000,
        );
        player!.addEventListener(
          "loadedmetadata",
          () => {
            if (Math.abs(player!.duration - 4.4) > 0.12) {
              clearTimeout(timeout);
              reject(Error("Recap duration " + player!.duration));
              return;
            }
            void player!.play().catch(reject);
          },
          { once: true },
        );
        player!.addEventListener(
          "ended",
          () => {
            clearTimeout(timeout);
            resolve();
          },
          { once: true },
        );
        player!.addEventListener(
          "error",
          () => {
            clearTimeout(timeout);
            reject(Error("Recap decode"));
          },
          { once: true },
        );
        player!.load();
      });
      setBlobStatus("PASS: native recap exported and played");
    } catch (e) {
      setBlobStatus("FAIL: " + String(e));
    } finally {
      (player as any)?.dispose?.();
      await materialized?.dispose();
      URL.revokeObjectURL(blobUrl);
      if (resultUrl)
        await Filesystem.deleteFile({ path: resultUrl }).catch(() => {});
    }
  }

  async function testRemote() {
    setBlobStatus("Checking native line controls…");
    const audio = nativeAudio(
      new URL("/qa-audio.m4a", location.href).href,
    ) as HTMLAudioElement & {
      id: string;
      setMediaInfo: (info: unknown) => void;
    };
    const plugin = registerPlugin<{
      next(o: { id: string }): Promise<void>;
      previous(o: { id: string }): Promise<void>;
    }>("SaviPlayback");
    const wait = async (position: number) => {
      // Setters update optimistically; let the native decoder finish its seek.
      await new Promise((r) => setTimeout(r, 200));
      for (let n = 0; n < 80; n++) {
        if (audio.readyState && Math.abs(audio.currentTime - position) < 0.15)
          return;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw Error("Expected " + position + ", got " + audio.currentTime);
    };
    try {
      audio.setMediaInfo({
        title: "QA line navigation",
        lineStartsMs: [1000, 3000, 7000],
      });
      audio.load();
      await wait(0);
      audio.currentTime = 1;
      await wait(1);
      await plugin.next({ id: audio.id });
      await wait(3);
      audio.currentTime = 3.3;
      await wait(3.3);
      await plugin.previous({ id: audio.id });
      await wait(1);
      audio.currentTime = 6;
      await wait(6);
      await plugin.previous({ id: audio.id });
      await wait(3);
      setBlobStatus("PASS: native line controls and seeking");
    } catch (error) {
      setBlobStatus("FAIL: " + String(error));
    } finally {
      (audio as any).dispose?.();
    }
  }
  async function testSpeech() {
    setBlobStatus("Checking installed speech…");
    const plugin = registerPlugin<{
      voices(): Promise<{ voices: { lang: string }[] }>;
      speak(options: { text: string; lang: string }): Promise<void>;
    }>("SaviSpeech");
    try {
      const result = await plugin.voices();
      const voice = result.voices.find((v) => v.lang.startsWith("en"));
      if (!voice) {
        setBlobStatus("UNAVAILABLE: no installed English voice");
        return;
      }
      await plugin.speak({
        text: "Savi native speech test.",
        lang: voice.lang,
      });
      setBlobStatus("PASS: native installed voice spoken");
    } catch (error) {
      setBlobStatus("FAIL: " + String(error));
    }
  }
  async function testFragmented() {
    setBlobStatus("Checking fragmented capture…");
    const blob = await (await fetch("/qa-fragmented-audio.m4a")).blob();
    const url = URL.createObjectURL(blob);
    const element = nativeAudio(url, { startMs: 12500, endMs: 14500 });
    let started = false,
      phase = 0;
    const cleanup = () => {
      (element as any).dispose?.();
      URL.revokeObjectURL(url);
    };
    element.addEventListener(
      "loadedmetadata",
      () => {
        if (
          Math.abs(element.duration - 30.26) > 0.1 ||
          Math.abs(element.currentTime - 12.5) > 0.05
        ) {
          setBlobStatus("FAIL: fragmented capture duration or seek");
          cleanup();
          return;
        }
        started = true;
        void element.play().catch(() => {
          setBlobStatus("FAIL: fragmented capture play");
          cleanup();
        });
      },
      { once: true },
    );
    element.addEventListener("ended", () => {
      const boundary = phase === 0 ? 14.5 : 23.5;
      if (
        !started ||
        element.currentTime < boundary ||
        element.currentTime > boundary + 0.2
      ) {
        setBlobStatus("FAIL: fragmented capture boundary");
        cleanup();
        return;
      }
      if (phase++ === 0) {
        (element as any).setPlaybackBoundary(23500);
        element.currentTime = 21.5;
        void element.play().catch(() => {
          setBlobStatus("FAIL: fragmented capture replay");
          cleanup();
        });
      } else {
        setBlobStatus("PASS: fragmented capture decoded, sought and clipped");
        cleanup();
      }
    });
    element.addEventListener(
      "error",
      () => {
        setBlobStatus(
          "FAIL: fragmented capture: " + (element as any).diagnostic,
        );
        cleanup();
      },
      { once: true },
    );
    element.load();
  }

  const [audio] = useState(() =>
    nativeAudio(new URL("/qa-audio.m4a", location.href).href, {
      startMs: 2000,
      endMs: 5000,
    }),
  );
  const [position, setPosition] = useState(0);
  const [backgroundAudio] = useState(() =>
    nativeAudio(new URL("/qa-audio.m4a", location.href).href, {
      startMs: 0,
      endMs: 30000,
      resumeOwner: "mobile-qa",
      resumeEpisodeId: "native-background-sleep",
    }),
  );
  const [backgroundPosition, setBackgroundPosition] = useState(0);
  useEffect(() => {
    const update = () => setBackgroundPosition(backgroundAudio.currentTime);
    backgroundAudio.addEventListener("timeupdate", update);
    return () => {
      (backgroundAudio as any).dispose?.();
    };
  }, [backgroundAudio]);
  useEffect(() => {
    const update = () => setPosition(audio.currentTime);
    audio.addEventListener("timeupdate", update);
    return () => {
      audio.removeEventListener("timeupdate", update);
      (audio as any).dispose?.();
    };
  }, [audio]);
  async function playNative() {
    audio.addEventListener("loadedmetadata", () => void audio.play(), {
      once: true,
    });
    audio.load();
  }
  async function check() {
    try {
      await sessionStorage.setItem("qa-probe", "synthetic-session");
      if ((await sessionStorage.getItem("qa-probe")) !== "synthetic-session")
        throw Error("Credential round trip");
      await sessionStorage.removeItem("qa-probe");
      if ((await sessionStorage.getItem("qa-probe")) !== null)
        throw Error("Credential removal");
      await Filesystem.writeFile({
        path: "qa-probe.txt",
        directory: Directory.Cache,
        encoding: Encoding.UTF8,
        data: "synthetic-file",
      });
      const read = await Filesystem.readFile({
        path: "qa-probe.txt",
        directory: Directory.Cache,
        encoding: Encoding.UTF8,
      });
      if (read.data !== "synthetic-file") throw Error("Native file round trip");
      await Filesystem.deleteFile({
        path: "qa-probe.txt",
        directory: Directory.Cache,
      });
      const r = await fetch("https://savi.tianxiaocao.com/v2/health");
      if (!r.ok) throw Error("Native HTTPS");
      const target = await Filesystem.getUri({
        path: "qa-transfer.json",
        directory: Directory.Cache,
      });
      await FileTransfer.downloadFile({
        url: "https://savi.tianxiaocao.com/v2/health",
        path: target.uri,
      });
      const saved = await Filesystem.readFile({
        path: target.uri,
        encoding: Encoding.UTF8,
      });
      if (String(saved.data).trim() !== "ok")
        throw Error("Native file transfer returned unexpected bytes");
      await Filesystem.deleteFile({ path: target.uri });
      setStatus("PASS: secure storage, native files, HTTPS");
    } catch (e) {
      setStatus("FAIL: " + String(e));
    }
  }
  return (
    <div className="p-3 space-y-3 native-checks">
      <h1>Native verification</h1>
      <label className="block">
        QA speech model
        <select
          className="block min-h-11 w-full"
          value={speechModelId}
          onChange={(e) => setSpeechModelId(e.target.value)}
        >
          {nativeTranscription.models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
      </label>
      <label className="block">
        QA speech language
        <select
          className="block min-h-11 w-full"
          value={speechLang}
          onChange={(e) => setSpeechLang(e.target.value as "en" | "ja")}
        >
          <option value="en">English</option>
          <option value="ja">Japanese</option>
        </select>
      </label>
      <button
        onClick={() =>
          void (async () => {
            const blob = await (await fetch(modernAnkiCollectionUrl)).blob();
            await nativeFileExport({
              filename: "Savi-QA-collection.colpkg",
              mime: "application/octet-stream",
              blob,
            });
          })().catch((e) => setBlobStatus(String(e)))
        }
      >
        Save Anki collection QA fixture
      </button>
      {Capacitor.getPlatform() === "ios" && (
        <button
          onClick={() =>
            void (async () => {
              resetAnkiKnowledgeStatus();
              const status = await refreshAnkiKnowledge("ja", { force: true });
              if (status.state !== "ready")
                throw Error(status.note ?? "Import failed");
              setBlobStatus(
                `PASS: ${status.entries} imported Anki evidence entries ` +
                  `saved only to QA memory`,
              );
            })().catch((e) => setBlobStatus(String(e)))
          }
        >
          Import Anki evidence
        </button>
      )}
      {captureAvailable && <CaptureChecks />}
      <button
        onClick={() => {
          location.href = "/?readingQA=1&expression=1&studyOffline=1";
        }}
      >
        Open offline dictionary QA
      </button>
      <button onClick={() => void testBlob()}>Test imported audio</button>
      <button onClick={() => void testFragmented()}>
        Test fragmented capture
      </button>
      <button onClick={testRecap}>Test native recap export</button>
      {Capacitor.getPlatform() === "android" && (
        <>
          <button
            onClick={() =>
              void (async () => {
                setBlobStatus("Reading isolated AnkiDroid QA collection…");
                const before = await ankiDroid.read();
                resetAnkiKnowledgeStatus();
                const status = await refreshAnkiKnowledge("ja", {
                  force: true,
                });
                if (status.state !== "ready")
                  throw Error(status.note ?? "Anki evidence refresh failed");
                const after = await ankiDroid.read();
                if (
                  JSON.stringify(before.notes) !== JSON.stringify(after.notes)
                )
                  throw Error("Anki collection changed during the read");
                const cards = before.notes.flatMap((n) => n.cards);
                if (!qaAnkiSnapshot?.entries.length || !cards.length)
                  throw Error("Isolated Japanese Anki QA fixture is missing");
                setBlobStatus(
                  `PASS: AnkiDroid ${before.notes.length} notes, ` +
                    `${cards.length} cards unchanged; ` +
                    `${qaAnkiSnapshot.entries.length} evidence entries ` +
                    `saved only to QA memory`,
                );
              })().catch((e) => setBlobStatus("FAIL: " + String(e)))
            }
          >
            Test AnkiDroid evidence
          </button>
        </>
      )}
      <button
        onClick={() =>
          void nativeAnkiExport({
            key: "fixture-only",
            deck: "Savi QA",
            front: "秩序を守る。",
            back: "Keep order.",
            reading: "ちつじょ",
          }).catch((e) => setBlobStatus(String(e)))
        }
      >
        Test Anki deck export
      </button>
      <button
        onClick={() =>
          void (async () => {
            setBlobStatus("Transcribing original QA speech locally…");
            const { readingClip } =
              await import("../../../packages/ui/src/lib/readingLocalTools");
            const blob = await (
              await fetch(
                speechLang === "ja" ? "/qa-speech-ja.m4a" : "/qa-audio.m4a",
              )
            ).blob();
            const data = await readingClip(blob, 0, speechClipEndMs);
            await Filesystem.writeFile({
              path: "transcription-qa.wav",
              directory: Directory.Cache,
              data,
            });
            const file = new File(
              [Uint8Array.from(atob(data), (c) => c.charCodeAt(0))],
              "original-speech.wav",
              { type: "audio/wav" },
            );
            const result = await nativeTranscription.transcribe(
              file,
              speechLang,
              speechModelId,
              setBlobStatus,
              new AbortController().signal,
            );
            setBlobStatus(
              "Local transcript: [" +
                speechModelId +
                "] [" +
                speechLang +
                "] " +
                result.sentences.map((s) => s.text).join(" "),
            );
          })().catch((e) => setBlobStatus(String(e)))
        }
      >
        Test on-device transcription
      </button>
      <button
        onClick={() =>
          void (async () => {
            const { ReadingRepository } =
              await import("../../../packages/ui/src/lib/readingRepository");
            const { readingClip } =
              await import("../../../packages/ui/src/lib/readingLocalTools");
            const data = await readingClip(
              await (
                await fetch(
                  speechLang === "ja" ? "/qa-speech-ja.m4a" : "/qa-audio.m4a",
                )
              ).blob(),
              0,
              speechClipEndMs,
            );
            const repository = new ReadingRepository(
              `${location.origin}|dev:reading-qa`,
            );
            await repository.cache.put(
              `account:${repository.scope}:import-draft`,
              {
                text: null,
                audio: {
                  name: `Original ${speechLang} speech.wav`,
                  type: "audio/wav",
                  bytes: Uint8Array.from(atob(data), (c) => c.charCodeAt(0))
                    .buffer,
                },
                title: "Original speech transcription",
                author: "Savi QA",
                model: speechModelId,
                align: false,
              },
            );
            const { setAppLang } =
              await import("../../../packages/ui/src/lib/appLang");
            setAppLang(speechLang);
            setBlobStatus(
              "Transcription import prepared. Open Reading, then Add a book.",
            );
          })().catch((e) => setBlobStatus(String(e)))
        }
      >
        Prepare transcription import
      </button>
      <button
        onClick={() =>
          void (async () => {
            const blob = await (await fetch("/qa-audio.m4a")).blob();
            const controller = new AbortController();
            let timer: ReturnType<typeof setTimeout> | undefined;
            let inferenceStart = 0;
            try {
              await nativeTranscription.transcribe(
                new File([blob], "cancel-original.m4a", { type: blob.type }),
                "en",
                speechModelId,
                (status) => {
                  setBlobStatus(status);
                  if (status.startsWith("Transcribing on this device")) {
                    inferenceStart = performance.now();
                    timer = setTimeout(() => controller.abort(), 250);
                  }
                },
                controller.signal,
              );
              throw Error(
                "Inference finished before cancellation was exercised",
              );
            } catch (error) {
              if (
                !controller.signal.aborted ||
                !inferenceStart ||
                performance.now() - inferenceStart > 10000
              )
                throw error;
              setBlobStatus("PASS: native transcription cancelled");
            } finally {
              if (timer) clearTimeout(timer);
            }
          })().catch((e) => setBlobStatus(String(e)))
        }
      >
        Test native transcription cancellation
      </button>
      <button onClick={testRemote}>Test native line controls</button>
      <button onClick={testSpeech}>Test native speech</button>
      <button
        onClick={() =>
          void nativeFileExport({
            filename: "savi-qa-export.json",
            mime: "application/json",
            blob: new Blob(['{"fixture":true}'], { type: "application/json" }),
          }).catch((e) => setBlobStatus(String(e)))
        }
      >
        Test native export
      </button>
      <p role="status">{blobStatus}</p>
      <p>Isolated synthetic QA. No personal account activity.</p>
      <button onClick={() => void check()}>Run native checks</button>
      <p role="status">{status}</p>
      <button onClick={() => void playNative()}>Play native timed clip</button>
      <p aria-label={"Native position: " + position.toFixed(2)}>
        Native position: {position.toFixed(2)}
      </p>
      <button
        onClick={() => {
          backgroundAudio.addEventListener(
            "loadedmetadata",
            () => void backgroundAudio.play(),
            { once: true },
          );
          backgroundAudio.load();
        }}
      >
        Play background sample
      </button>
      <p aria-label={"Background position: " + backgroundPosition.toFixed(1)}>
        Background position: {backgroundPosition.toFixed(1)}
      </p>
      <button onClick={() => backgroundAudio.load()}>
        Load saved background sample
      </button>
      <button
        onClick={() => {
          (backgroundAudio as any).setPlaybackBoundary(12000);
          backgroundAudio.addEventListener(
            "loadedmetadata",
            () => void backgroundAudio.play(),
            { once: true },
          );
          backgroundAudio.load();
        }}
      >
        Play bounded background sample
      </button>
      <button
        onClick={() => {
          (backgroundAudio as any).setPlaybackBoundary(null);
          backgroundAudio.addEventListener(
            "loadedmetadata",
            () => {
              (backgroundAudio as any).setSleepDeadline(Date.now() + 10000);
              void backgroundAudio.play();
            },
            { once: true },
          );
          backgroundAudio.load();
        }}
      >
        Play sleep sample
      </button>
      <button onClick={() => backgroundAudio.pause()}>
        Pause background sample
      </button>
      <audio
        controls
        src="/qa-audio.m4a"
        onTimeUpdate={(e) => {
          if (e.currentTarget.currentTime > 2)
            setStatus("PASS: native media advanced beyond 2 seconds");
        }}
      />
      <button
        onClick={() => {
          localStorage.removeItem("native-qa-items");
          location.reload();
        }}
      >
        Reset synthetic review
      </button>
    </div>
  );
}
function ImportHistoryCheck() {
  const [status, setStatus] = useState("");
  return (
    <>
      <button
        className="min-h-11"
        onClick={() =>
          void (async () => {
            await queue.drain(api, daemonApi);
            const sessions = [...qaImportedSessions.values()];
            const minutes =
              sessions.reduce((n, s) => n + s.engagedMs, 0) / 60000;
            setStatus(
              (sessions.length === 11 && minutes === 54 ? "PASS" : "FAIL") +
                `: ${minutes} imported minutes in ${sessions.length} ` +
                `unique chunks; QA memory only.`,
            );
          })().catch((e) => setStatus(String(e)))
        }
      >
        Check imported runtime
      </button>
      <p role="status">{status}</p>
    </>
  );
}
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
const sampleEpisodes=[1,2,3].map(number=>({id:`sample-synced-${number}`,title:`S01E0${number} Episode ${number}`,lang:'ja',source:'drive',lineCount:2,durationMs:30000,takeCount:1,captureId:`qa-only-${number}`,drive:{audioFileId:'qa-only',sidecarFileId:'qa-only'}} as LibraryEpisode));
function PlayerSample(){
 const [accountReady,setAccountReady]=useState(false);
 useEffect(()=>{void import('./playbackAccount').then(m=>m.selectPlaybackAccount('mobile-qa')).then(()=>setAccountReady(true));},[]);
 useEffect(()=>{if(accountReady)return installNativeListening('mobile-qa');},[accountReady]);
 const [synthesis,setSynthesis]=useState(false);
 const [index,setIndex]=useState(1);
 const [autoPlay,setAutoPlay]=useState(false);
 const episode=sampleEpisodes[index];
 const nextEpisode=index<sampleEpisodes.length-1?sampleEpisodes[index+1]:undefined;
 if(!accountReady)return <p>Preparing isolated playback…</p>;
 return synthesis?<SynthesisView episode={episode} onBack={()=>setSynthesis(false)}/>:<PlayerView
   key={episode.id}
   episode={episode}
   accountId="mobile-qa"
   nextEpisode={nextEpisode}
   autoPlay={autoPlay}
   onEnded={nextEpisode?()=>{setAutoPlay(true);setIndex(index+1);}:undefined}
   onBack={()=>location.reload()}
   onSynthesis={()=>setSynthesis(true)}
   episodeNavigation={{
     position:index+1,
     total:sampleEpisodes.length,
     previous:index>0?{label:sampleEpisodes[index-1].title,open:()=>setIndex(index-1)}:undefined,
     next:index<sampleEpisodes.length-1?{label:sampleEpisodes[index+1].title,open:()=>setIndex(index+1)}:undefined,
   }}
 />;
}
function QAShell() {
  const [tab, setTab] = useState(
    new URLSearchParams(location.search).has("sleepTimerQA")
      ? "player"
      : "review",
  );
  return (
    <>
      <div className="qa-toolbar">
        <strong>Savi QA</strong>
        <button
          aria-label="Open Stats display QA"
          onClick={() => {
            location.href = "/?statsQA=1";
          }}
        >
          stats
        </button>
        <button
          onClick={() => {
            location.href = "/?downloadsQA=1";
          }}
        >
          downloads
        </button>
        <button
          aria-label="Open reading QA"
          onClick={() => {
            location.href = "/?readingQA=1";
          }}
        >
          reading
        </button>
        {[
          "review",
          "native",
          "capture",
          "import",
          "targets",
          "player",
          "SRS",
        ].map((t) => (
          <button key={t} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
      </div>
      {tab === "player" ? <div className="app"><PlayerSample/></div> : <AppShell route={{ page: "review" }}>
        {tab === "capture" ? <CaptureChecks/> : tab === "SRS" ? <ReviewView embedded/> : tab === "native" ? (
          <NativeChecks />
        ) : tab === "import" ? (
          <div className="p-3">
            <NetflixImportSection />
            <ImportHistoryCheck />
            <ImportPreviewSample />
          </div>
        ) : tab === "targets" ? (
          <TargetWordsPanel
            source="sample-targets"
            title="Sample show"
            lang="ja"
          />
        ) : (
          <WatchingReview onBack={() => location.reload()} />
        )}
      </AppShell>}
    </>
  );
}
createRoot(document.getElementById("root")!).render(
  <>
    <NativeAnkiImportDialog owner="dev:mobile-qa" />
    <QAShell />
  </>,
);

import { configureSpeechHost } from "@ui/lib/speech";
import { readingLine } from "./reviewReadings";
import { ReadingRepository } from "@ui/lib/readingRepository";
import { historyCache } from "@ui/lib/wordHistory";
import { queue, api, daemonApi } from "@ui/lib/instances";
import type { LibraryEpisode } from "../../../packages/ui/src/lib/driveLibrary";
import type { WatchReviewItem } from "../../../packages/ui/src/lib/watchReview";
import { identitySettingKey } from "../../../packages/ui/src/lib/mediaIdentity";
export async function createReviewQaFixture() {
  const spotifyQa =
    new URLSearchParams(location.search).get("surface") === "spotify";
  const continuousQa =
    new URLSearchParams(location.search).get("surface") === "continuous-audio";
  const readingsQa = new URLSearchParams(location.search).has("readingChanges");
  const line = readingsQa
    ? readingLine
    : "弁護士の信用と秩序を\n著しく低下させたんだぞ";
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
    focus: readingsQa ? "明日" : "著しい",
    meaning: readingsQa
      ? "tomorrow"
      : "Marked, striking, considerable; here, significantly " +
        "undermining trust and order.",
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
  const qaActivity = { heard: [] as unknown[], sessions: [] as unknown[] };
  (
    window as Window & { __saviQaActivity?: typeof qaActivity }
  ).__saviQaActivity = qaActivity;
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
  const decisionPreview = new URLSearchParams(location.search).has("decisions");
  const changes: Record<string, { value: unknown }> = {};
  if (decisionPreview)
    items = [
      {
        ...base,
        id: "hover-sea",
        show: "海辺の手紙",
        episodeTitle: "夕暮れの灯台",
        lineText: "小さな窓を開けると、潮の香りがした。",
        focus: "潮",
        meaning: "しお · tide",
        lineStartMs: 26000,
        lineEndMs: 30000,
        state: "candidate",
        reason: "A word in a recorded line with little prior exposure.",
      },
      {
        ...base,
        id: "hover-mirror",
        show: "海辺の手紙",
        episodeTitle:
          "夕暮れの灯台 · Reflections on a quiet evening by the sea " +
          "and the letters we found at the lighthouse",
        lineText: "そこから見える海は、まるで銀色の鏡のようだった。",
        focus: "鏡",
        meaning: "かがみ · mirror",
        state: "scheduled",
        reason: "The meaning is clear in this short sentence.",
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
  const coastReview = new URLSearchParams(location.search).has("coastReview");
  const coastMirror = new URLSearchParams(location.search).has("coastMirror");
  const singleCard = new URLSearchParams(location.search).has("singleCard");
  const replayGrade = new URLSearchParams(location.search).has("replayGrade");
  if (replayGrade) {
    Object.assign(window, {
      gradeQueue: {
        pending: async () => [...(await queue.pendingEpisodeGrades())],
        drain: () => queue.drain(api, daemonApi),
      },
    });
  }
  if (singleCard) items = [base];
  if (new URLSearchParams(location.search).has("listeningCheck")) {
    items = [{ ...base, learningKind: "listening" }];
    configureSpeechHost({
      available: () => true,
      ready: () => true,
      prime: () => {},
      voices: () => [{ lang: "ja-JP", name: "Fixture", localService: true }],
      subscribe: () => () => {},
      speak: async (_text, _lang, start) => {
        start?.();
        document.body.dataset.voiceStarted = "yes";
      },
      cancel: () => {},
    });
    Object.assign(window, {
      async lineChecks() {
        const repo = new ReadingRepository();
        const cache = historyCache(repo.cache, repo.scope, base.lang);
        return (await cache.load(base.focus)) ?? [];
      },
    });
  }
  const fixtureCardCount = singleCard ? 1 : coastReview ? 15 : 30;
  if (coastReview) {
    items = Array.from({ length: fixtureCardCount }, (_, i) => {
      const show = i < 10 ? "海辺の手紙" : i < 13 ? "町の声" : "市場の日本語";
      const episode = (i % (i < 13 ? 3 : 2)) + 1;
      return {
        ...base,
        id: "study-" + i,
        episodeId: show + "/" + episode,
        show,
        episodeTitle: "S01E0" + episode,
        lineStartMs: i * 3000,
        lineEndMs: i * 3000 + 1500,
      };
    });
  }
  const flashcardLibrary = new URLSearchParams(location.search).has(
    "flashcardLibrary",
  );
  const meanings = new URLSearchParams(location.search).has("cardMeanings");

  function flashcardCue(episode: { id: string; title: string }) {
    const first = episode.id === "flashcard-1";
    return {
      index: 0,
      startMs: 0,
      endMs: 1200,
      sourceStartMs: 0,
      text:
        readingsQa && first
          ? readingLine
          : coastMirror && first
            ? "そこから見える海は、まるで銀色の鏡のようだった。"
            : meanings && first
              ? "出かける前に、祖母に電話をかけた。"
              : episode.title + " example.",
    };
  }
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
  const mirrorCard = `
<div class="reading">かがみ</div>
<div class="section"><div class="section-title">Dictionary</div>
<div class="sense"><span class="gloss">a reflection of something</span></div>
</div>
<div class="section"><div class="section-title">Kanji</div>
<div class="kanji-block"><span class="kanji-char">鏡</span>
<div class="kanji-story"><span class="kanji-story-src">RTK</span>
金 on the left means metal. Picture your reflection in polished metal.</div>
</div></div>`;
  const phoneCard = `
<div class="reading">かける</div>
<div class="section">
  <div class="section-title">Meaning</div>
  <p>電話をかける means to make a phone call.</p>
</div>
<div class="section">
  <div class="section-title">Kanji</div>
  <div class="kanji-block">
    <span class="kanji-char">掛</span>
    <span class="kanji-meaning">hang, put on</span>
    <p>掛ける is usually written in kana in 電話をかける.</p>
  </div>
</div>
<div class="section">
  <div class="section-title">Examples</div>
  <p>明日また電話をかけます。 I’ll call again tomorrow.</p>
</div>`;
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
  const identityKey = (await identitySettingKey("sample-targets")).split(
    ".",
  )[1];
  if (new URLSearchParams(location.search).has("knownSubtitle")) {
    const known: WatchReviewItem = {
      ...base,
      id: "known-first",
      kind: "bookmark",
      feedback: "already_known",
      state: "bookmark",
      focus: "海",
      meaning: "sea",
      show: "A walk",
      episodeTitle: "A walk along the coast in the early morning",
      lineText: "海だ。",
      lineStartMs: 18000,
      lineEndMs: 20000,
      bookmarked: false,
    };
    items = [
      known,
      {
        ...known,
        id: "known-second",
        lineStartMs: 30000,
        lineEndMs: 32000,
        admittedAtMs: 100,
        bookmarked: true,
      },
      {
        ...known,
        id: "known-phrase",
        focus: "海辺を散歩する",
        meaning: "walk by the sea",
        reason: "Saved phrase",
        lineText: "海辺を散歩する。",
        lineStartMs: 42000,
        lineEndMs: 45000,
      },
    ].filter((row) => row.id !== sessionStorage.getItem("qa.undo-known"));
  }
  const pipelineQa = new URLSearchParams(location.search).has("pipeline");
  const nativeFetch = globalThis.fetch.bind(globalThis);
  const morningReview = new Date().setHours(8, 0, 0, 0);
  let preparingPages = Number(
    new URLSearchParams(location.search).get("preparing"),
  );
  return {
    readingsQa,
    replayGrade,
    singleCard,
    largeShelf,
    identity,
    line,
    continuousEpisodes,
    pipelineQa,
    flashcardLibrary,
    flashcardCue,
    respond,
    nativeFetch,
    morningReview,
    coastReview,
    fixtureCardCount,
    decisionPreview,
    discoveriesEnabled,
    changes,
    identityKey,
    playerSentence,
    playerTranslation,
    translationCase,
    translationCalls,
    heldTranscript,
    coastMirror,
    meanings,
    continuousQa,
    discoveryUsed,
    items,
    base,
    qaActivity,
    legacyReview,
    preparingPages,
    shot,
    mirrorCard,
    phoneCard,
    html,
    prompt,
    spotifyQa,
  };
}
export type ReviewQaFixture = Awaited<ReturnType<typeof createReviewQaFixture>>;

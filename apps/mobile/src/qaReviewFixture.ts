import type { KnowledgeSnapshot } from "@ui/lib/ankiKnowledge";
import type { WatchReviewItem } from "../../../packages/ui/src/lib/watchReview";
import { identitySettingKey } from "../../../packages/ui/src/lib/mediaIdentity";
import type { EngagementSessionPayload } from "@ui/lib/types";
export const mobileAnkiFixture = { snapshot: null as KnowledgeSnapshot | null };
export async function createMobileQaFixture() {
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
  } catch {
    // Invalid local QA data falls back to the built-in examples.
  }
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
  const identityKey = (await identitySettingKey("sample-targets")).split(
    ".",
  )[1];
  const netflixFixtureSource = "netflix-title:Antihero: Season 1: Episode 1";
  const netflixFixtureKey = (
    await identitySettingKey(netflixFixtureSource)
  ).split(".")[1];
  const qaImportedSessions = new Map<string, EngagementSessionPayload>();
  return {
    identity,
    qaImportedSessions,
    base,
    respond,
    identityKey,
    netflixFixtureKey,
    netflixFixtureSource,
    discoveriesEnabled,
    line,
    discoveryUsed,
    items,
    shot,
    html,
    prompt,
  };
}
export type MobileQaFixture = Awaited<ReturnType<typeof createMobileQaFixture>>;

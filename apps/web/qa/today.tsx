// Development-only synthetic account. All API traffic is answered in memory.
import { createRoot } from "react-dom/client";
import "../src/index.css";
import ReviewPage from "../../../packages/ui/src/views/ReviewPage";
import { api, daemonApi } from "../../../packages/ui/src/lib/instances";
import { setAppLang } from "../../../packages/ui/src/lib/appLang";
import type { WatchReviewItem } from "../../../packages/ui/src/lib/watchReview";

const params = new URLSearchParams(location.search);
const calls: { path: string; method: string; body: unknown }[] = [];
Object.assign(window, { todayQaCalls: calls });
const base: WatchReviewItem = {
  id: "qa-moment", lang: "ja", episodeId: "qa-episode", show: "Synthetic show",
  episodeTitle: "Episode with a long title to check narrow screens",
  lineStartMs: 1000, lineEndMs: 2000, lineText: "もう帰らなきゃ。", focus: "帰る",
  meaning: "to go home; to return", reason: "Saved dialogue", kind: "learn",
  state: "scheduled", dueAtMs: 1, createdAtMs: 1, dismissed: false,
  ...(params.has("listening") ? { learningKind: "listening" as const } : {}),
};
const respond = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
let lostReply = params.has("lostReply");
let failAI = params.has("failAI");
let failMeaning = params.has("failMeaning");
let savedExplanation = false;
const known = new Set<string>();
const removed = new Set<string>();
const sampleFetch: typeof fetch = async (input, init) => {
  const url = new URL(String(input), location.origin), path = url.pathname;
  const method = init?.method ?? "GET";
  const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
  calls.push({ path, method, body });
  if (path === "/v2/ai/chat") {
    if (failMeaning) { failMeaning = false; return respond({ error: "Synthetic translation failure" }, 503); }
    return respond({ text: JSON.stringify({ translation: "I have to go home now." }) });
  }
  if (path === "/v2/review/ja/session") return respond({ cards: [{
    lemma: "秩序", direction: url.searchParams.get("mode"), exploration: true, urgency: 1,
    senses: [{ senseKey: "order", gloss: "order; regularity", generated: false, urgency: 1, retrievability: .4 }],
  }] });
  if (path === "/v2/words/ja/buckets") return respond({ buckets: Object.fromEntries([...known].map(lemma => [lemma, "known"])) });
  if (path === "/v2/watch-review") return respond({ items: [{ ...base, ...(removed.has(base.id) ? { feedback: "already_known" } : {}) }, { ...base, id: "bookmark", state: "bookmark" }] });
  if (path === "/v2/watch-review/qa-moment" && method === "PUT") {
    if (lostReply) { lostReply = false; throw Error("Synthetic lost reply"); }
    if (body?.rating === "already_known") { removed.add(base.id); if (base.learningKind !== "listening") known.add(base.focus); }
    return respond({ ...base, dueAtMs: Date.now() + 86400000 });
  }
  if (path === "/v2/tokenize") return respond({ tokens: body.text === base.lineText
    ? [{ text: "もう" }, { text: "帰ら", lemma: "帰る", reading: "かえら" }, { text: "なきゃ" }, { text: "。" }]
    : [{ text: body.text }] });
  if (path.startsWith("/v2/dict/ja/")) return respond({ entries: [{ readings: ["かえる"], senses: [{ pos: ["verb"], glosses: ["return home"] }] }],
    kanji: [{ kanji: "帰", keyword: "homecoming", on: ["キ"], kun: ["かえ.る"], components: ["broom", "cloth"], communityStory: "A sample RTK memory aid." }],
  });
  if (path === "/v2/review/card") {
    if (body.enrich && failAI) { failAI = false; return respond({ error: "Synthetic AI failure" }, 503); }
    if (body.enrich) savedExplanation = true;
    return respond({ source: "savi", enriched: savedExplanation, media: {},
      html: '<div class="reading">かえる</div><div class="section"><div class="section-title">Meaning</div><p>Dictionary definition of returning home, with additional context to exercise wrapping on narrow screens.</p></div><div class="section"><div class="section-title">読み方</div><p class="furigana">もう<span class="furigana-target"><ruby>帰<rt>かえ</rt></ruby>ら</span>なきゃ。</p></div>'
        + (savedExplanation ? '<div class="section"><div class="section-title">In Context</div><p>In this scene, the speaker realizes it is time to go home.</p></div>' : ''),
    });
  }
  if (path === "/v2/episodes") return respond({ episodes: params.has("catalog") ? [
    { id: "qa-episode", title: "S01E02 Episode 2", show: "Synthetic show", showId: "show-a", lang: "ja" },
    { id: "qa-episode-copy", title: "S01E02 Episode 2", show: "Synthetic show", showId: "show-a", lang: "ja" },
    { id: "qa-ten", title: "S01E10 Episode 10", show: "Synthetic show", showId: "show-a", lang: "ja" },
    { id: "qa-one", title: "S01E01 Episode 1", show: "Synthetic show", showId: "show-a", lang: "ja" },
    { id: "other-one", title: "S01E01", show: "Another show with a very long name for narrow screens", showId: "show-b", lang: "ja" },
  ] : params.has("audio") ? [{ id: "qa-episode", title: "Episode 1", show: "Synthetic show", lang: "ja", durationMs: 60_000 }] : [] });
  if (params.has("audio") && path === "/v2/episodes/qa-episode") return respond({ lines: [
    { index: 0, sourceStartMs: 1000, startMs: 5000, endMs: 7000, text: base.lineText },
  ] });
  if (params.has("audio") && path.includes("/audio")) return fetch("/qa-fixture-audio", { headers: init?.headers });
  if (path === "/v2/settings") return respond({ settings: {} });
  if (path === "/v2/events") { for (const action of body?.actions ?? []) if (action.kind === "marked_known") known.add(action.lemma); return respond({ accepted: 1 }); }
  if (path === "/v2/review/rate") return respond({ accepted: 1 });
  if (path === "/v2/review/ja/overview") return respond({ total: 0, due: 0, histogram: [] });
  return respond({ error: `Unexpected synthetic API call: ${method} ${path}` }, 404);
};
api.setBaseUrl(location.origin);
api.setToken("dev:today-qa");
api.setFetchFn(sampleFetch);
daemonApi.setBaseUrl(location.origin);
daemonApi.setFetchFn(sampleFetch);
setAppLang("ja");
createRoot(document.getElementById("root")!).render(<ReviewPage />);

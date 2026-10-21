import { accountSubject } from "./accountSubject";
import { api, drainSoon, queue } from "./instances";
import { buildRatePayload } from "./reviewSession";
import { watchReviewRequest, type WatchReviewItem } from "./watchReview";
import { wordReviewKey, type TodayPrompt } from "./todayReview";
import type { ReviewCard, ReviewDirection, ReviewRatePayload } from "./types";
import type { RichReviewCard } from "./reviewCard";
import { immersionLibrary } from "./immersion";
import { mergeLibrary, type LibraryEpisode } from "./driveLibrary";
import { nativeEpisodeDownloads, withSavedEpisodes } from "./episodeDownloads";
import { notifyKnowledgeChanged } from "./knowledgeChanges";

function actionId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  // LAN HTTP still has getRandomValues. The server requires an actual UUID.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const h = [...bytes].map(b => b.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function todayScope(): string {
  try { return JSON.stringify([api.baseUrl, accountSubject(api.token)]); }
  catch { return ""; }
}
export function assertTodayScope(scope: string): void {
  if (!scope || todayScope() !== scope) throw Error("Your account changed. Reopen Today to continue.");
}
export interface TodayPool {
  cards: ReviewCard[];
  items: WatchReviewItem[];
  pendingWords: Set<string>;
  knownWords: Set<string>;
  warnings: string[];
  library: LibraryEpisode[];
  loadingSources: string[];
}
export async function loadToday(scope: string, lang: string, direction: ReviewDirection, onProgress?: (pool: TodayPool) => void, size = 20): Promise<TodayPool> {
  assertTodayScope(scope);
  let cards: ReviewCard[] = [], items: WatchReviewItem[] = [], library: LibraryEpisode[] = [];
  let pendingWords = new Set<string>();
  let knownWords = new Set<string>();
  let knowledgeReady = false;
  let wordsReady = false, episodesReady = false;
  const warnings: string[] = [];
  const loading = new Set(["Vocabulary", "Recording details", ...(direction === "production" ? [] : ["Episode reviews"])]);
  const snapshot = (): TodayPool => ({ cards, items, library, pendingWords, knownWords, warnings: [...warnings], loadingSources: [...loading] });
  const publish = () => { if (knowledgeReady && todayScope() === scope) onProgress?.(snapshot()); };
  const knowledge = (async () => {
    const pending = await queue.pendingKnownWords(lang);
    assertTodayScope(scope);
    const acknowledged = await api.wordsBuckets(lang);
    assertTodayScope(scope);
    knownWords = new Set([...pending, ...Object.entries(acknowledged.buckets).filter(([, bucket]) => bucket === "known").map(([lemma]) => lemma)]);
    knowledgeReady = true;
    if (wordsReady || episodesReady) publish();
  })();
  // Capture pending writes before asking the server. Anything already removed
  // from the outbox was acknowledged before this subsequent session request.
  const vocabulary = (async () => {
    const pending = await queue.pendingReviews();
    assertTodayScope(scope);
    // Missing labels are generated sequentially by the existing endpoint.
    // Prefetching 100 for a 20-card session can exceed its request deadline.
    const words = await api.getReviewSession(lang, size, direction);
    cards = words.cards;
    pendingWords = new Set(pending.map(({ review: r }) => wordReviewKey(r.lang, r.lemma, r.direction, r.senseKey)));
    wordsReady = true;
    // The legacy production scheduler includes known words. Replenish only
    // when those occupy this batch, in small bounded requests; ordinary
    // comprehension must not return to the slow 100-card prefetch path.
    await knowledge;
    let requested = size;
    for (let attempt = 0; attempt < 3; attempt++) {
      const excluded = cards.filter(c => knownWords.has(c.lemma)).length;
      if (!excluded || cards.length - excluded >= size || cards.length < requested) break;
      const next = Math.min(100, requested + Math.min(size, excluded));
      if (next <= requested) break;
      try {
        const extra = await api.getReviewSession(lang, next, direction);
        assertTodayScope(scope);
        cards = extra.cards; requested = next;
      } catch { break; }
    }
    if (cards.some(c => knownWords.has(c.lemma)) && cards.filter(c => !knownWords.has(c.lemma)).length < size)
      warnings.push("Known words were excluded from this batch. More review items may exist; try a larger starting-card count.");
  })().catch(() => { warnings.push("Vocabulary reviews could not load. Retry to include them."); })
    .finally(() => { loading.delete("Vocabulary"); publish(); });
  const episodes = direction === "production" ? Promise.resolve() :
    watchReviewRequest<{ items: WatchReviewItem[] }>().then(result => { items = result.items; episodesReady = true; })
      .catch(() => { warnings.push("Episode reviews could not load. Retry to include them."); })
      .finally(() => { loading.delete("Episode reviews"); publish(); });
  // Audio metadata must never hold the review batch hostage. It can improve
  // episode aliases after the first source appears, without changing a session
  // that the learner has already started.
  void Promise.all([
    immersionLibrary({ prepareReview: false }),
    (nativeEpisodeDownloads()?.list?.() ?? Promise.resolve([])).catch(() => {
      warnings.push("Saved recordings are unavailable. The show list may be incomplete."); return [];
    }),
  ]).then(([result, saved]) => {
    warnings.push(...result.warnings.map(w => `${w} The show list may be incomplete.`));
    library = mergeLibrary(result.episodes.filter(ep => ep.source === "daemon"),
      withSavedEpisodes(result.episodes.flatMap(ep => ep.drive ? [ep.drive] : []), saved));
  })
    .catch(() => { warnings.push("Recording details are unavailable. Some episode aliases may be separate."); })
    .finally(() => { loading.delete("Recording details"); publish(); });
  await Promise.all([knowledge, vocabulary, episodes]);
  assertTodayScope(scope);
  if (!wordsReady && !episodesReady) throw Error("Today could not load. Check your connection and retry.");
  return snapshot();
}

export interface TodayRemoval { scope: string; prompt: TodayPrompt; actionId: string; atMs: number }
export function prepareTodayRemoval(scope: string, prompt: TodayPrompt): TodayRemoval {
  assertTodayScope(scope);
  return { scope, prompt, actionId: actionId(), atMs: Date.now() };
}
export async function saveTodayRemoval(removal: TodayRemoval): Promise<"queued" | "saved"> {
  const { scope, prompt, actionId: id, atMs } = removal;
  assertTodayScope(scope);
  if (prompt.owner === "episode") {
    await watchReviewRequest(`/${encodeURIComponent(prompt.item.id)}`, "PUT", { rating: "already_known", actionId: id });
    assertTodayScope(scope);
    return "saved";
  }
  await queue.enqueue("flaggedWords", { account: accountSubject(api.token), actions: [{
    id, kind: "marked_known", lang: prompt.lang, lemma: prompt.card.lemma, pos: null, intervalDays: null,
    source: "review:today", occurredAtMs: atMs, createdAtMs: atMs,
  }] }, { id, ts: atMs });
  drainSoon();
  notifyKnowledgeChanged();
  return "queued";
}

export interface TodayGrade {
  scope: string;
  prompt: TodayPrompt;
  rating: number;
  actionId: string;
  payload?: ReviewRatePayload;
}
/** Create exactly once per attempt; retries reuse both IDs and the original grade. */
export function prepareTodayGrade(scope: string, prompt: TodayPrompt, rating: number): TodayGrade {
  assertTodayScope(scope);
  if (![1, 2, 3, 4].includes(rating)) throw Error("Choose a valid grade.");
  const id = actionId();
  return {
    scope, prompt, rating, actionId: id,
    ...(prompt.owner === "word" ? { payload: buildRatePayload({
      lemma: prompt.card.lemma, direction: prompt.card.direction,
      senseKey: prompt.sense.senseKey, gloss: prompt.sense.gloss, rating,
      selection: prompt.card.exploration ? "exploration" : "urgency",
    }, prompt.lang, Date.now(), id, actionId()) } : {}),
  };
}
export async function saveTodayGrade(grade: TodayGrade): Promise<"queued" | "saved" | "superseded"> {
  assertTodayScope(grade.scope);
  if (grade.prompt.owner === "word") {
    if (!grade.payload) throw Error("Missing vocabulary grade.");
    await queue.enqueue("review", grade.payload, { id: grade.actionId, ts: grade.payload.review.occurredAtMs });
    drainSoon();
    return "queued";
  }
  const pending = { itemId: grade.prompt.item.id, rating: grade.rating, actionId: grade.actionId,
    dueAtMs: grade.prompt.item.dueAtMs, reviews: grade.prompt.item.schedule?.reviews ?? 0 };
  const existing = pendingTodayEpisode(grade.scope);
  if (existing && JSON.stringify(existing) !== JSON.stringify(pending))
    throw Error("Resolve the previous episode grade before grading another item.");
  // Persist the tiny receipt intent before sending. No transcript or credential
  // is stored. A lost reply/reload must not turn one attempt into two grades.
  localStorage.setItem(pendingKey(grade.scope), JSON.stringify(pending));
  return await retryTodayEpisode(grade.scope);
}

interface PendingEpisodeGrade { itemId: string; rating: number; actionId: string; dueAtMs: number; reviews: number }
function pendingKey(scope: string) { return `savi.today.pending:${scope}`; }
export function pendingTodayEpisode(scope: string): PendingEpisodeGrade | null {
  const raw = localStorage.getItem(pendingKey(scope));
  if (!raw) return null;
  const value = JSON.parse(raw);
  if (typeof value?.itemId !== "string" || typeof value?.actionId !== "string" || ![1, 2, 3, 4].includes(value.rating)
    || !Number.isFinite(value.dueAtMs) || !Number.isFinite(value.reviews))
    throw Error("The pending grade could not be read. Your review history is unchanged.");
  return value;
}
export async function retryTodayEpisode(scope: string): Promise<"saved" | "superseded"> {
  assertTodayScope(scope);
  const pending = pendingTodayEpisode(scope);
  if (!pending) return "superseded";
  const { items } = await watchReviewRequest<{ items: WatchReviewItem[] }>();
  assertTodayScope(scope);
  const item = items.find(i => i.id === pending.itemId);
  // A confirmed receipt or a newer grade in another review path supersedes
  // this attempt. Never replay it on top of a changed schedule.
  if (!item || item.dismissed || item.feedback === "already_known" || (item.state ?? "scheduled") !== "scheduled"
    || item.dueAtMs !== pending.dueAtMs || (item.schedule?.reviews ?? 0) !== pending.reviews) {
    discardTodayEpisode(scope);
    return "superseded";
  }
  await watchReviewRequest(`/${encodeURIComponent(pending.itemId)}`, "PUT", {
    rating: ["", "again", "hard", "good", "easy"][pending.rating], actionId: pending.actionId,
  });
  // The old account owns this receipt even if sign-out happened in flight.
  const saved = localStorage.getItem(pendingKey(scope));
  if (saved === JSON.stringify(pending)) localStorage.removeItem(pendingKey(scope));
  return "saved";
}
export function discardTodayEpisode(scope: string): void {
  assertTodayScope(scope);
  localStorage.removeItem(pendingKey(scope));
}

/** Cloud Savi content only: never the desktop endpoint that searches Anki. */
export async function loadTodayDetails(scope: string, prompt: TodayPrompt, line: string, originSource?: string, enrich = false): Promise<RichReviewCard> {
  assertTodayScope(scope);
  const result = await api.postJson<RichReviewCard>("/v2/review/card", {
    lang: prompt.lang, term: prompt.target, lineText: line, enrich,
    episodeId: prompt.owner === "episode" ? prompt.item.episodeId : originSource ?? prompt.context?.source ?? "review:word",
    context: prompt.owner === "episode" ? prompt.item.context ?? [] : [],
  });
  assertTodayScope(scope);
  if (result.source !== "savi") throw Error("Savi details are unavailable.");
  return result;
}

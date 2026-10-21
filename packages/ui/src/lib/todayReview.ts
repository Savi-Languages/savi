import { captureIdOf, parseLineRef } from "./encounterLine";
import { contextsOf, RELEARN_GAP } from "./reviewSession";
import { isWatchReviewReady, type WatchReviewItem } from "./watchReview";
import type { ReviewCard, ReviewCardContext, ReviewDirection, ReviewSense } from "./types";
import type { LibraryEpisode } from "./driveLibrary";

interface Prompt {
  id: string;
  lang: string;
  target: string;
  answer: string;
}
export type TodayPrompt =
  | (Prompt & { owner: "word"; card: ReviewCard; sense: ReviewSense; context?: ReviewCardContext;
      originContexts?: ReviewCardContext[];
      recallSenses?: ReviewSense[]; continueRevealed?: boolean; relearning?: boolean })
  | (Prompt & { owner: "episode"; item: WatchReviewItem });

export function wordReviewKey(lang: string, lemma: string, direction: ReviewDirection, sense: string): string {
  return JSON.stringify([lang, lemma, direction, sense]);
}
export function episodeKey(id: string, library: readonly LibraryEpisode[] = []): string {
  return library.find(e => e.id === id || e.captureId === id || e.captureId === captureIdOf(id))?.id ?? id;
}
export function contextEpisode(context: ReviewCardContext, library: readonly LibraryEpisode[] = []): string | undefined {
  const ref = parseLineRef(context.source);
  const id = ref?.kind === "library" ? ref.episodeId : ref?.platformId;
  return id ? episodeKey(id, library) : undefined;
}
export function todayEpisodes(cards: ReviewCard[], items: WatchReviewItem[], lang: string, library: readonly LibraryEpisode[] = []) {
  const episodes = new Map<string, string>();
  for (const card of cards) for (const context of contextsOf(card)) {
    const id = contextEpisode(context, library);
    if (id) episodes.set(id, id);
  }
  for (const item of items) if (item.lang === lang) {
    episodes.set(episodeKey(item.episodeId, library), [item.show, item.episodeTitle].filter(Boolean).join(" · ") || item.episodeId);
  }
  return [...episodes].map(([id, label]) => ({ id, label })).sort((a, b) => a.label.localeCompare(b.label));
}

/** Presentation only. Never invent, merge, or modify a scheduling identity. */
export function composeToday(cards: ReviewCard[], items: WatchReviewItem[], options: {
  lang: string; now: number; limit: number; episodeId?: string; pendingWords?: ReadonlySet<string>; knownWords?: ReadonlySet<string>; library?: readonly LibraryEpisode[];
}): TodayPrompt[] {
  const { lang, now, episodeId, pendingWords } = options;
  const seen = new Set<string>();
  const library = options.library ?? [];
  const words: TodayPrompt[][] = [];
  for (const card of cards) {
    if (options.knownWords?.has(card.lemma)) continue;
    // An episode-restricted sample is not the scheduler's unbiased sample.
    if (episodeId && card.exploration) continue;
    const originContexts = contextsOf(card).filter(c => !episodeId || contextEpisode(c, library) === episodeId);
    const context = originContexts[0];
    if (episodeId && !context) continue;
    const group: Extract<TodayPrompt, { owner: "word" }>[] = [];
    for (const sense of card.senses) {
      const key = wordReviewKey(lang, card.lemma, card.direction, sense.senseKey);
      if (seen.has(key) || pendingWords?.has(key)) continue;
      seen.add(key);
      group.push({ owner: "word", id: `word:${key}`, lang, target: card.lemma, answer: sense.gloss, card, sense, context, originContexts });
    }
    // One recall, then per-sense grades. Never re-hide a sibling answer that
    // the learner has just seen or ask an ambiguous hidden-sense question.
    if (card.direction === "comprehension") {
      const recallSenses = group.map(p => p.sense);
      group.forEach((p, index) => { p.recallSenses = recallSenses; p.continueRevealed = index > 0; });
      if (group.length) words.push(group);
    } else words.push(...group.map(p => [p]));
  }
  // Legacy known-focus behaviour is deliberately scoped, matching episode review.
  const known = new Set(items.filter(i => i.lang === lang && i.feedback === "already_known" && !i.learningPoint && i.learningKind !== "listening")
    .map(i => i.focus.trim()).filter(Boolean));
  const episodes: TodayPrompt[] = items
    .filter(i => i.lang === lang && isWatchReviewReady(i, now) && (!episodeId || episodeKey(i.episodeId, library) === episodeId)
      && (i.learningKind === "listening" || !options.knownWords?.has(i.learningPoint?.term ?? i.focus.trim()))
      && (i.learningPoint || i.learningKind === "listening" || !known.has(i.focus.trim())))
    .sort((a, b) => a.dueAtMs - b.dueAtMs || a.createdAtMs - b.createdAtMs)
    .flatMap(item => {
      const id = `episode:${item.id}`;
      if (seen.has(id)) return [];
      seen.add(id);
      return [{ owner: "episode" as const, id, lang, target: item.focus, answer: item.meaning, item }];
    });
  const limit = Math.max(0, Math.min(100, Math.floor(options.limit)));
  const wordQuota = Math.min(words.length, limit - Math.min(episodes.length, Math.ceil(limit / 2)));
  const ranked = words.filter(g => g[0].owner === "word" && !g[0].card.exploration);
  const exploration = words.filter(g => g[0].owner === "word" && g[0].card.exploration);
  // The server puts exploration last. Reserve its share before truncation so
  // a short Today session does not silently discard the calibration sample.
  const exploreCount = Math.min(exploration.length, Math.round(wordQuota * .1));
  const selectedWords = ranked.slice(0, wordQuota - exploreCount);
  selectedWords.push(...exploration.slice(0, wordQuota - selectedWords.length));
  selectedWords.push(...ranked.filter(g => !selectedWords.includes(g)).slice(0, wordQuota - selectedWords.length));
  const selectedEpisodes = episodes.slice(0, limit - selectedWords.length);
  const mixed: TodayPrompt[][] = [];
  for (let i = 0; i < Math.max(selectedWords.length, selectedEpisodes.length); i++) {
    if (selectedEpisodes[i]) mixed.push([selectedEpisodes[i]]);
    if (selectedWords[i]) mixed.push(selectedWords[i]);
  }
  // A revealed answer must not prime another owner's grade in this batch.
  // Defer matching targets, without merging or grading their histories.
  const targets = new Set<string>();
  return mixed.filter(group => {
    const prompt = group[0];
    const keys = [prompt.target, ...(prompt.owner === "episode" && prompt.item.learningPoint
      ? [prompt.item.learningPoint.term, ...prompt.item.learningPoint.forms] : [])]
      .map(s => s.normalize("NFKC").trim().toLocaleLowerCase(prompt.lang)).filter(Boolean);
    if (keys.some(key => targets.has(key))) return false;
    keys.forEach(key => targets.add(key));
    return true;
  }).flat();
}

function knownTarget(prompt: TodayPrompt): string | undefined {
  return prompt.owner === "word" ? prompt.card.lemma : prompt.item.learningKind === "listening" ? undefined
    : prompt.item.learningPoint?.term ?? prompt.item.focus.trim();
}

/** Keep completed attempts intact; retire every future occurrence of this target. */
export function removeTodayTarget(prompts: TodayPrompt[], pos: number): TodayPrompt[] {
  const removed = prompts[pos];
  const target = knownTarget(removed);
  return prompts.filter((p, index) => index <= pos || (target ? p.lang !== removed.lang || knownTarget(p) !== target : p.id !== removed.id));
}

/** Preserve the vocabulary reviewer's Again loop, with a fresh graded attempt. */
export function repeatTodayWord(prompts: TodayPrompt[], pos: number, rating: number): TodayPrompt[] {
  const prompt = prompts[pos];
  if (rating !== 1 || prompt?.owner !== "word" || prompts.slice(pos + 1).some(p => p.id === prompt.id)) return prompts;
  const next = [...prompts];
  const existing = next.findIndex((p, index) => index > pos && p.owner === "word" && p.relearning && !p.continueRevealed
    && p.card.lemma === prompt.card.lemma && p.card.direction === prompt.card.direction);
  if (existing >= 0 && prompt.card.direction === "comprehension") {
    let end = existing + 1;
    while (end < next.length && next[end].owner === "word" && (next[end] as Extract<TodayPrompt, { owner: "word" }>).continueRevealed) end++;
    const group = [...next.slice(existing, end), { ...prompt, relearning: true }] as Extract<TodayPrompt, { owner: "word" }>[];
    const recallSenses = group.map(p => p.sense);
    next.splice(existing, end - existing, ...group.map((p, index) => ({ ...p, recallSenses, continueRevealed: index > 0 })));
    return next;
  }
  let target = Math.min(pos + 1 + RELEARN_GAP, next.length);
  // Do not insert a repeat inside another word's revealed sibling grades.
  while (target < next.length && next[target].owner === "word" && (next[target] as Extract<TodayPrompt, { owner: "word" }>).continueRevealed) target++;
  next.splice(target, 0, { ...prompt, continueRevealed: false, recallSenses: [prompt.sense], relearning: true });
  return next;
}

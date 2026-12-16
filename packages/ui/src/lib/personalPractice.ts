import type { ReviewCard } from "./types";
import type { WordEvidence } from "./wordKnowledge";

type Lookup = (word: string) => WordEvidence | undefined;

export function relevance(data: WordEvidence | undefined, now: number) {
  const heard = data?.listening;
  if (!heard?.sight) return 0;
  const shows = heard.shows?.length ?? 0;
  const episodes = heard.episodes?.length ?? 0;
  const days = Math.max(0, now - heard.sight) / 86_400_000;
  return Math.min(9, shows * 2 + episodes) * 0.5 ** (days / 60);
}

// Keep the scheduler's selection, exploration slots and strong differences
// in expected gain. Among close calls favor words from actual listening.
export function personalPractice(
  cards: ReviewCard[],
  read: Lookup,
  now: number,
) {
  const pool = cards
    .filter((c) => !c.exploration)
    .map((card) => {
      const gain = card.comprehensionGain ?? card.urgency;
      const value = relevance(read(card.lemma), now);
      return { card, value, score: gain + (Math.abs(gain) * value) / 45 };
    });
  if (!pool.some((entry) => entry.value > 0)) return cards;
  pool.sort((a, b) => b.score - a.score);
  let next = 0;
  return cards.map((c) => (c.exploration ? c : pool[next++].card));
}

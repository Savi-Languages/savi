import { evidenceReader, learnerKey } from "./localEvidence";
import { estimateWord } from "./wordKnowledge";
import type { Placement } from "./placement";
import {
  calibrated,
  readCalibration,
  scoreForecast,
  type Forecast,
} from "./calibration";
import type { ReviewCard } from "./types";

// Snapshot everything at session start. No answers from this sitting
// participate in a forecast, even for words that come up again.
export function reviewForecast(
  cards: ReviewCard[],
  placement?: Placement,
  ranks?: ReadonlyMap<string, number>,
) {
  const owner = learnerKey();
  const read = evidenceReader();
  const now = Date.now();
  const stats = readCalibration();
  const pending = new Map<ReviewCard, Forecast>();
  const used = new Set<string>();
  for (const card of cards) {
    const channel = card.direction === "production" ? "production" : "reading";
    const word = card.lemma.normalize("NFKC").trim();
    const key = channel + ":" + word;
    if (!owner || used.has(key)) continue;
    used.add(key);
    const rank = ranks?.get(word);
    const estimate = estimateWord(
      {
        word,
        evidence: read(word),
        placement,
        now,
        band: rank === undefined ? undefined : Math.floor(rank / 1000),
        memory: card.senses[0]?.retrievability,
      },
      channel,
    );
    const raw = estimate.probability;
    if (raw === null) continue;
    pending.set(card, {
      channel,
      raw,
      holdout: !!card.exploration,
      adjusted: calibrated(estimate, channel, stats).probability!,
    });
  }
  // Invoked only on commit of the first sense. Undo discards the callback.
  function commit(card: ReviewCard, rating: number) {
    const prediction = pending.get(card);
    if (!prediction) return;
    pending.delete(card);
    scoreForecast(owner, prediction, rating !== 1);
  }
  return {
    commit,
    prediction: (card: ReviewCard) => pending.get(card)?.adjusted,
  };
}

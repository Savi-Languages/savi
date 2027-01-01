import type { Bucket, WordListRow } from "./types";
import { estimateLevel, recognition, type Placement } from "./placement";

export type Channel = "reading" | "listening" | "production";
export type Signal =
  | "exposure"
  | "lookup"
  | "episodeHit"
  | "episodeHard"
  | "episodeMiss"
  | "again"
  | "hard"
  | "good"
  | "easy";

const day = 86_400_000;
const grades: Partial<Record<Signal, number>> = {
  again: 0,
  hard: 0.65,
  good: 1,
  easy: 1,
};
export interface Evidence {
  // Discounted success and failure counts for independent retrieval.
  hit: number;
  miss: number;
  at: number;
  // Weak evidence is capped separately and can never confer mastery.
  hint: number;
  sight: number;
  test: number;
  last: string;
  // Optional for older evidence. A hard or missed review cancels the hit.
  lastHitAt?: number;
  episodes?: number[];
  shows?: number[];
}
export type WordEvidence = Partial<Record<Channel, Evidence>>;

export function updateEvidence(
  old: Evidence | undefined,
  signal: Signal,
  at: number,
  id = "",
): Evidence {
  const e: Evidence = old ?? {
    hit: 0,
    miss: 0,
    at: 0,
    hint: 0,
    sight: 0,
    test: 0,
    last: "",
  };
  if ((id && id === e.last) || at < e.at) return e;
  const age = (at - e.at) / day;
  const weight = 0.5 ** (age / 90);
  const grade = grades[signal];
  if (grade === undefined) {
    if (
      signal === "exposure" &&
      e.sight &&
      Math.floor(at / day) === Math.floor(e.sight / day)
    )
      return e;
    const delta = {
      exposure: 0.1,
      lookup: -0.38,
      episodeHit: 0.4,
      episodeHard: 0.4,
      episodeMiss: -0.55,
    }[signal as Exclude<Signal, "again" | "hard" | "good" | "easy">];
    return {
      ...e,
      at,
      hit: e.hit * weight,
      miss: e.miss * weight,
      hint: Math.max(-1.6, Math.min(1.6, e.hint * 0.5 ** (age / 21) + delta)),
      sight: signal === "exposure" ? at : e.sight,
      lastHitAt:
        signal === "exposure"
          ? e.lastHitAt
          : signal === "episodeHit"
            ? at
            : undefined,
      last: id || e.last,
    };
  }
  // Repeated retries just after an answer are correlated.
  const credit = e.test ? Math.min(1, Math.max(0.03, (at - e.test) / day)) : 1;
  return {
    ...e,
    at,
    test: at,
    lastHitAt: grade === 1 ? at : undefined,
    last: id,
    hit: e.hit * weight + grade * credit,
    miss: e.miss * weight + (1 - grade) * credit,
    hint: e.hint * 0.5 ** (age / 21) * (1 - 0.5 * credit),
  };
}

export interface EstimateInput {
  word: string;
  band?: number;
  placement?: Placement;
  state?: Bucket;
  row?: WordListRow;
  // Scheduler memory for this specific direction, when reviewing.
  memory?: number;
  evidence?: WordEvidence;
  now: number;
}

export type Confidence = "low" | "medium" | "high";
export type Estimate = { probability: number | null; confidence: Confidence };

// A shrinkage estimate. Pseudo-counts are deliberately weak priors,
// not observations, and have no authority over explicit word actions.
export function estimateWord(input: EstimateInput, channel: Channel): Estimate {
  const { word, band, placement, row, now } = input;
  const state = input.state ?? row?.bucket;
  const e = input.evidence?.[channel];
  const reading = channel === "reading";
  const answers = reading ? placement?.answers : undefined;
  const tested = answers?.find((a) => a.word === word && a.result !== "skip");
  const level =
    answers && band !== undefined
      ? estimateLevel(answers.filter((a) => a.word !== word)).mean
      : undefined;
  const prior =
    level !== undefined && band !== undefined ? recognition(level, band) : 0.5;
  const known = state === "known" && reading;
  const recall = input.memory ?? (reading ? row?.retrievability : null);
  const measured =
    typeof recall === "number" &&
    Number.isFinite(recall) &&
    recall >= 0 &&
    recall <= 1 &&
    (input.memory !== undefined ||
      (row?.stability != null && row.stability > 0));
  if (!e && !known && !tested && !measured && level === undefined)
    return { probability: null, confidence: "low" };
  let total = 2,
    yes = 2 * prior;
  const add = (value: number, n: number) => {
    yes += value * n;
    total += n;
  };
  if (known) add(0.98, 10);
  if (tested) add(tested.result === "hit" ? 0.85 : 0.1, 2);
  // FSRS can briefly report 100% after a single passive encounter.
  // Weight the memory by its durability, not just recent contact.
  if (measured) {
    add(recall, row ? Math.min(3, (row.stability ?? 0) / 7) : 2);
  }
  let tests = 0;
  if (e) {
    const days = Math.max(0, (now - e.at) / day);
    const weight = 0.5 ** (days / 90);
    tests = (e.hit + e.miss) * weight;
    total += 4 * tests;
    yes += 4 * e.hit * weight;
    add(e.hint > 0 ? 1 : 0, Math.abs(e.hint) * 0.5 ** (days / 21));
  }
  return {
    probability: Math.max(0.01, Math.min(0.99, yes / total)),
    confidence: tests >= 4 ? "high" : tests >= 1.5 || known ? "medium" : "low",
  };
}

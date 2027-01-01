import type { Evidence } from "./wordHistory";

export const goals = {
  plan: "Make plans",
  help: "Ask for help",
};

export type SpeakingGoal = keyof typeof goals;
export type PracticeAction = "start" | "prompted" | "independent" | "forget";

export type SpeakingRecord = {
  id: string;
  at: number;
  sourceAt: number;
  goal: SpeakingGoal;
  pending: boolean;
  prompted: number;
  independent: number;
};
export type SpeakingWord = {
  term: string;
  seen: number;
  practice?: SpeakingRecord;
};

const day = 86_400_000;
const exposures = new Set(["reading", "listening", "lookup", "encounter"]);

// Match the actual prompt, including unspaced Japanese text. In English
// "train" is not a hint for "rain". Treat the target as literal text.
export function showsWord(prompt: string, term: string) {
  const text = prompt.normalize("NFKC").toLowerCase();
  const word = term.normalize("NFKC").trim().toLowerCase();
  if (!word) return false;
  if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(word))
    return text.includes(word);
  let at = text.indexOf(word);
  while (at !== -1) {
    if (
      !/[\p{L}\p{N}\p{M}]$/u.test(text.slice(0, at)) &&
      !/^[\p{L}\p{N}\p{M}]/u.test(text.slice(at + word.length))
    )
      return true;
    at = text.indexOf(word, at + 1);
  }
  return false;
}

export function recentExposure(
  events: Evidence[],
  through: number | undefined,
  now: number,
) {
  return events.find(
    (event) =>
      exposures.has(event.kind) &&
      event.at > (through ?? 0) &&
      event.at <= now &&
      now - event.at <= 30 * day,
  )?.at;
}

export function readyForRecall(word: SpeakingWord, now: number) {
  return !!word.practice && now - Math.max(word.seen, word.practice.at) >= day;
}

export function nextSpeakingRecord(
  word: SpeakingWord,
  goal: SpeakingGoal,
  action: PracticeAction,
  now: number,
): SpeakingRecord | undefined {
  if (action === "forget") return;
  const prior = word.practice;
  if (
    (action === "start" &&
      (!readyForRecall(word, now) || goal !== prior?.goal)) ||
    (action === "independent" &&
      (!prior?.pending ||
        goal !== prior.goal ||
        prior.sourceAt !== word.seen)) ||
    (prior && prior.at > now)
  )
    throw Error("Reopen practice to check this word.");
  // A later scene reserves the word for this attempt. A skipped turn
  // neither records a use nor makes a revealed word an immediate blind test.
  return {
    id: crypto.randomUUID(),
    at: now,
    sourceAt: word.seen,
    goal,
    pending: action === "start",
    prompted: (prior?.prompted ?? 0) + Number(action === "prompted"),
    independent: (prior?.independent ?? 0) + Number(action === "independent"),
  };
}

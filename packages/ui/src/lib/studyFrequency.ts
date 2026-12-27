import frequency from "../../../../crates/savi-core/data/frequency-ja.txt?raw";
import { japaneseWord } from "./ankiKnowledgeSnapshot";
import type { WordsBuckets } from "./types";

// Only compatibility variants are merged. Similar readings do not imply
// identical meanings. Preserve the original rank for attribution and Stats.
export function studyForm(raw: string) {
  const word = japaneseWord(raw);
  if (word.length < 2 || word.length > 7) return "";
  if (/^(日間|時間目|分間|年間|週間|ヶ月|か月|世紀)$/u.test(word)) return "";
  return /[\p{Script=Han}ァ-ヺ]/u.test(word) ? word : "";
}

export function frequencyIndex(text: string) {
  const ranks = new Map<string, number>();
  const groups: string[][] = [];
  for (const [i, raw] of text.trim().split(/\r?\n/).entries()) {
    const word = studyForm(raw);
    const band = Math.floor(i / 1000);
    groups[band] ??= [];
    if (word && !ranks.has(word)) {
      groups[band].push(word);
      ranks.set(word, i);
    }
  }
  return { ranks, groups };
}

export const { ranks, groups } = frequencyIndex(frequency);

export function normalizedBuckets({ buckets }: WordsBuckets) {
  const words = new Map<string, WordsBuckets["buckets"][string]>();
  for (const [raw, state] of Object.entries(buckets)) {
    const word = raw.normalize("NFKC").trim();
    const previous = words.get(word);
    if (
      !previous ||
      state === "known" ||
      (state === "word_box" && previous === "new")
    )
      words.set(word, state);
  }
  return words;
}

export function studyCoverage(words: ReturnType<typeof normalizedBuckets>) {
  return groups.map((group, band) => {
    const known = group.filter((w) => words.get(w) === "known").length;
    const total = group.length;
    return { band, total, known, goal: Math.ceil(total * 0.65) };
  });
}

export function targetBand(words: ReturnType<typeof normalizedBuckets>) {
  return (
    studyCoverage(words).find((row) => row.known < row.goal)?.band ??
    groups.length - 1
  );
}

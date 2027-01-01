import { matchesLanguage } from "./languageTag";
import { evidenceReader } from "./localEvidence";
import { passageWords } from "./vocabularyEvidence";
import { estimateWord } from "./wordKnowledge";

export const modes = ["listening", "reading"] as const;
export type Mode = (typeof modes)[number];
type Scores = Record<Mode, number | null>;

export function measureLine(
  text: string,
  now: number,
  lang: string,
  evidence = evidenceReader(),
) {
  const words = matchesLanguage(lang, "ja") ? passageWords(text) : [];
  const terms = words.map((word) => {
    const facts = evidence(word);
    const score = (mode: Mode) => {
      const e = facts?.[mode];
      if (
        !e ||
        e.at > now ||
        e.test > now ||
        e.sight > now ||
        !(e.hit + e.miss > 0 || e.hint)
      )
        return null;
      return estimateWord({ word, now, evidence: facts }, mode).probability;
    };
    return {
      word,
      listening: score("listening"),
      reading: score("reading"),
      facts,
    };
  });
  const mean = (mode: Mode) => {
    // A changed set of measured words cannot support a comparison.
    if (!terms.length || terms.some((t) => t[mode] === null)) return null;
    const total = terms.reduce((n, term) => n + (term[mode] ?? 0), 0);
    return Math.round((10000 * total) / terms.length);
  };
  return { terms, listening: mean("listening"), reading: mean("reading") };
}
export type Measurement = ReturnType<typeof measureLine>;

export function freezeWords(
  lines: Measurement[],
  digest: string,
  seen: boolean,
) {
  return {
    digest,
    scores: lines.map(({ terms }) =>
      terms.map(({ listening, reading }) => ({
        listening:
          seen || listening === null ? null : Math.round(listening * 10000),
        reading: seen || reading === null ? null : Math.round(reading * 10000),
      })),
    ),
  };
}
export type FirstWords = ReturnType<typeof freezeWords>;

export const estimateInRange = (n: number | null) =>
  n === null || (Number.isInteger(n) && n >= 0 && n <= 10000);

// Anchored to the winning first measurement. No terms, titles or paths.
export function wordBaseline(
  cache: string,
  baseline: string,
  expected?: FirstWords,
): Scores[][] | "changed" | undefined {
  if (!expected) return;
  try {
    const raw = localStorage.getItem(cache);
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (saved?.baseline !== baseline) return;
    if (saved.digest !== expected.digest) return "changed";
    if (
      !Array.isArray(saved.scores) ||
      saved.scores.length !== expected.scores.length ||
      !expected.scores.every((terms, i) => {
        const line = saved.scores[i];
        return (
          Array.isArray(line) &&
          line.length === terms.length &&
          line.every((pair) =>
            modes.every((mode) => estimateInRange(pair?.[mode])),
          )
        );
      })
    )
      return;
    return saved.scores;
  } catch {
    // The optional device copy cannot block the synchronized line results.
    return;
  }
}

export function recognition(
  line: Measurement,
  before: Scores[] | undefined,
  anchor: number,
  mode: Mode,
) {
  if (!before) return [];
  return line.terms.flatMap((term, i) => {
    const was = before[i]?.[mode];
    const now = term[mode];
    const e = term.facts?.[mode];
    // Exposure and delayed decay alone cannot establish a new recognition.
    if (
      was == null ||
      now === null ||
      !e?.lastHitAt ||
      e.lastHitAt <= anchor ||
      Math.round(was / 100) >= 50 ||
      Math.round(100 * now) <= 50
    )
      return [];
    return [term.word];
  });
}

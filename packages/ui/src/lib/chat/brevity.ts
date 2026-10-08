// The brevity gate.
//
// The aviation sim's failure mode is a GM that writes a paragraph where four
// words would do, and its only defence is prose ("if you've written more than
// ~40 words, cut it"). Asking is not a mechanism: it drifts long over a
// session, exactly when the learner is most tired of reading.
//
// So brevity is enforced in three ordered layers, and the prompt rule is the
// LAST of them:
//   1. `measure` rejects an over-budget reply and the caller retries once with
//      a stricter instruction;
//   2. `truncateAtSentence` guarantees the budget regardless;
//   3. the prompt asks nicely.
//
// There used to be a layer above these — a tight `maxTokens` that made a
// monologue "physically impossible". It is gone, because it never worked the
// way that claim assumed. On a reasoning model `max_tokens` bounds thinking
// AND answer, so a tight ceiling does not shorten a reply; it deletes it
// outright whenever the model thinks for longer than usual (measured in the
// field: an empty answer about one turn in five). Only the layers that
// MEASURE the reply are model-independent, and they are the ones that hold.

/** The scripts that have no inter-word spaces, so a word count is
 *  meaningless for them and characters are counted instead. */
const CJK_SCRIPT_NAMES = ["Han", "Hiragana", "Katakana", "Hangul"];
const CJK_CLASS = `[${CJK_SCRIPT_NAMES.map((n) => `\\p{Script=${n}}`).join(
  "",
)}]`;
const CJK_SCRIPTS_G = new RegExp(CJK_CLASS, "gu");

const CJK_LANGS = new Set(["ja", "zh", "ko", "yue"]);

export interface BeatBudget {
  maxSentences: number;
  /** For space-delimited languages. */
  maxWords: number;
  /** For CJK, where a whole paragraph is one "word". 50 English words is
   *  roughly 100 Japanese characters — dramatically denser per character, so
   *  the two limits are not convertible and both are stated. */
  maxCjkChars: number;
}

export const BEAT_BUDGET: BeatBudget = {
  maxSentences: 2,
  maxWords: 50,
  maxCjkChars: 100,
};

export interface Measure {
  /** Words for a space-delimited language, characters for CJK. */
  units: number;
  sentences: number;
  /** Which limit `units` should be read against. */
  unit: "words" | "chars";
}

function isCjk(lang: string): boolean {
  return CJK_LANGS.has(lang.split(/[-_]/)[0].toLowerCase());
}

/** Split into sentences.
 *
 *  Two rules, because the two writing systems give different evidence:
 *
 *  - **CJK** has no inter-word spaces, so a terminator is the ONLY boundary
 *    signal and `。` always ends a sentence.
 *  - **Space-delimited** text splits on `.!?` followed by whitespace, EXCEPT
 *    when the dot is part of an ellipsis — a `.` preceded by another `.` is
 *    never a boundary, which keeps "Bueno... no sé." one sentence. Matching on
 *    the ellipsis itself rather than on "is the next word lowercase" matters:
 *    the latter also swallows a real boundary before any lowercase-initial
 *    sentence.
 *
 *  Spanish opening `¿`/`¡` are not terminators; only their closing partners
 *  are, which the ASCII set already covers. */
export function sentencesOf(text: string, lang = "en"): string[] {
  const t = text.trim();
  if (t === "") return [];
  const pattern = isCjk(lang)
    ? /(?<=[。！？]+["'\u201d\u2019)\]]?)/u
    : /(?<=(?<!\.)[.!?]["'\u201d\u2019)\]]?)(?=\s)/u;
  return t
    .split(pattern)
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

export function measure(text: string, lang: string): Measure {
  const sentences = sentencesOf(text, lang).length;
  if (isCjk(lang)) {
    // Count only script characters: spaces and punctuation are not effort.
    const units = (text.match(CJK_SCRIPTS_G) ?? []).length;
    return { units, sentences, unit: "chars" };
  }
  const units = text.trim() === "" ? 0 : text.trim().split(/\s+/u).length;
  return { units, sentences, unit: "words" };
}

export function limitFor(
  lang: string,
  budget: BeatBudget = BEAT_BUDGET,
): number {
  return isCjk(lang) ? budget.maxCjkChars : budget.maxWords;
}

export function withinBudget(
  text: string,
  lang: string,
  budget: BeatBudget = BEAT_BUDGET,
): boolean {
  const m = measure(text, lang);
  return (
    m.units <= limitFor(lang, budget) && m.sentences <= budget.maxSentences
  );
}

export interface Truncation {
  text: string;
  /** Something was dropped — worth a log line, since a beat that keeps
   *  hitting this means the prompt is losing, not the model. */
  truncated: boolean;
}

/** Cut to the budget on a SENTENCE boundary, never mid-word.
 *
 *  A fragment ending "and then the officer—" reads as a bug to the learner and
 *  as an unfinished thought to the next turn's model. If even the FIRST
 *  sentence is over budget it is kept whole anyway: one long sentence is a
 *  worse-than-ideal beat, where half a sentence is a broken one. */
export function truncateAtSentence(
  text: string,
  lang: string,
  budget: BeatBudget = BEAT_BUDGET,
): Truncation {
  if (withinBudget(text, lang, budget))
    return { text: text.trim(), truncated: false };

  const limit = limitFor(lang, budget);
  const sentences = sentencesOf(text, lang);
  const kept: string[] = [];
  for (const s of sentences) {
    if (kept.length >= budget.maxSentences) break;
    const next = [...kept, s].join(" ");
    if (kept.length > 0 && measure(next, lang).units > limit) break;
    kept.push(s);
  }
  const out = (
    kept.length > 0 ? kept.join(" ") : (sentences[0] ?? text)
  ).trim();
  return { text: out, truncated: out !== text.trim() };
}

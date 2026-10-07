// Is this line too hard, and which words should carry a label?
//
// Both answers come out of the same `/v2/gloss` response the scene already
// makes for its labels, so difficulty control costs no extra round trip. The
// server returns a per-word `proficiency` (recall probability) and a `skip`
// reason, which is everything needed.
//
// The thresholds are the learner's, under Settings → Advanced. Defaults match
// the glossing threshold the rest of the app already uses, so a word that
// would be glossed while watching is a word that counts as unknown here.

import type { GlossWord } from "../types";

export interface DifficultyThresholds {
  /** Below this recall probability, a word counts as not-known. */
  recall: number;
  /** Above this fraction of unknown content words, ask for a simpler line. */
  unknownRatio: number;
  /** Show a label on every word below `recall`, unprompted. */
  autoGloss: boolean;
}

export const DEFAULT_THRESHOLDS: DifficultyThresholds = {
  recall: 0.8,
  unknownRatio: 0.4,
  autoGloss: false,
};

/** Words that count toward the difficulty of a line.
 *
 *  Function words, unanalyzable tokens and whole-line analyzer failures are
 *  excluded. Without that a line of proper nouns ("¿Señor García?") reads as
 *  100% unknown and would trigger an endless simplify loop on a line that is
 *  not hard at all. */
export function contentWords(words: GlossWord[]): GlossWord[] {
  return words.filter(
    (w) =>
      w.skip !== "function-word" &&
      w.skip !== "untokenized" &&
      w.skip !== "no-analyzer",
  );
}

export function unknownWords(words: GlossWord[], recall: number): GlossWord[] {
  return contentWords(words).filter(
    (w) => w.skip !== "known" && (w.proficiency ?? 0) < recall,
  );
}

/** Fraction of content words this learner probably cannot recall. `0` for a
 *  line with no content words — nothing to be confused by. */
export function unknownRatio(words: GlossWord[], recall: number): number {
  const content = contentWords(words);
  if (content.length === 0) return 0;
  return unknownWords(words, recall).length / content.length;
}

/** A line short enough that its ratio is noise.
 *
 *  "¿Cómo?" is one content word; one unknown makes it 100%, which says
 *  nothing about whether the scene is pitched too high. Below this, never
 *  regenerate. */
export const MIN_WORDS_TO_JUDGE = 4;

export function tooHard(words: GlossWord[], t: DifficultyThresholds): boolean {
  const content = contentWords(words);
  if (content.length < MIN_WORDS_TO_JUDGE) return false;
  return unknownRatio(words, t.recall) > t.unknownRatio;
}

/** Labels to render unprompted. Empty unless the learner asked for them —
 *  tapping is the on-demand control, and a line pre-labelled everywhere is a
 *  translation, not a scene. */
export function glossesToShow(
  words: GlossWord[],
  t: DifficultyThresholds,
): GlossWord[] {
  if (!t.autoGloss) return [];
  return unknownWords(words, t.recall).filter((w) => (w.gloss ?? "") !== "");
}

import type { AnnotatedToken } from "./types";

/**
 * CSS class for a token's word-status color, or `undefined` for tokens that
 * shouldn't be colored (function words, punctuation — no lemma).
 *
 * Content words you already know are dimmed (`w-known`); words you're learning
 * are amber (`w-learning`); everything else with a lemma — `new` or an unseen
 * word with no events yet — is highlighted (`w-new`) as something to mine.
 */
export function wordClass(token: AnnotatedToken): string | undefined {
  if (!token.lemma) return undefined;
  if (token.bucket === "known") return "w-known";
  if (token.bucket === "word_box") return "w-learning";
  return "w-new";
}

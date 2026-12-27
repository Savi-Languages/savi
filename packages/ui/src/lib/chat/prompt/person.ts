// The learner is "you", never "the player".
//
// A scene is something you are IN. "The player must complete the paperwork"
// describes a character in a game somebody else is playing — it puts the
// learner outside the situation the whole feature exists to put them inside,
// and it is the sentence the planner reaches for by default because the prompt
// itself has to call them something.
//
// Prompt-and-repair, like the beat contract: the rule is stated, and what
// comes back is fixed anyway. Unlike a beat's shape, no retry — this is
// cosmetic, the planner is one call per scene, and spending a round trip on a
// pronoun would be paid on every scene to fix something a substitution
// already fixes.
//
// **English only, and deliberately.** Scaffolding is written in the learner's
// own language, which is English for both builders today. A French narration
// would say "le joueur", and catching that would mean a phrase list per
// language — six lists that drift, the same trap `shape.ts` refuses for speech
// verbs. The prompt rule covers those; this covers the one we can verify.

/** Third-person mentions of the learner, with the word that follows.
 *
 *  The trailing group is what makes the agreement fix SAFE: the only verb
 *  rewritten is the one directly attached to the subject being replaced. An
 *  earlier version ran the fix over the whole string, which would happily
 *  de-inflect a word after a "you" that had been there all along. */
const THE_PLAYER = /\b(the|The|THE)\s+player(s)?\b([ \t]+([A-Za-z']+))?/g;

/** Verbs that are wrong after "you" once the subject has changed, and what
 *  they should be. Irregulars only — the regular case is one rule below. */
const IRREGULAR: Record<string, string> = {
  is: "are",
  was: "were",
  has: "have",
  does: "do",
  "isn't": "aren't",
  "wasn't": "weren't",
  "hasn't": "haven't",
  "doesn't": "don't",
};

/** Does this text talk about the learner in the third person? */
export function mentionsThePlayer(text: string): boolean {
  THE_PLAYER.lastIndex = 0;
  return THE_PLAYER.test(text);
}

/**
 * Rewrite third-person mentions of the learner into second person.
 *
 * The substitution is the easy half; agreement is the half that goes wrong.
 * "The player needs to sign up" becomes "You needs to sign up" unless the verb
 * that followed the old subject is de-inflected too — so an irregular map
 * handles `is/was/has/does`, and a single regular rule strips the third-person
 * `-s` from the word immediately after. Only immediately after: a verb further
 * along agrees with something else, and reaching for it would start rewriting
 * sentences rather than fixing one.
 */
export function toSecondPerson(text: string): string {
  return text.replace(
    THE_PLAYER,
    (
      _m,
      article: string,
      _plural: string | undefined,
      tail: string | undefined,
      next: string | undefined,
    ) => {
      // Sentence-initial "The" keeps its capital as "You".
      const you = article === "the" ? "you" : "You";
      if (tail === undefined || next === undefined) return you;
      return `${you} ${deconjugate(next)}`;
    },
  );
}

/** The third-person form of a verb, back in the second person.
 *
 *  Anything that is not recognisably an inflected verb is returned untouched:
 *  the word after the subject is often not a verb at all ("hands the player a
 *  form", "the player always arrives"), and a wrong edit here is worse than
 *  the "the player" it was fixing. */
function deconjugate(word: string): string {
  const fixed = IRREGULAR[word.toLowerCase()];
  if (fixed) return matchCase(word, fixed);
  // Regular third-person singular: "needs" → "need". Excluded: anything
  // ending "ss" or "us" ("you pass", "you focus" are already correct), and a
  // short list of words that end in s without being verbs.
  if (
    word.length > 3 &&
    word.endsWith("s") &&
    !word.endsWith("ss") &&
    !word.endsWith("us") &&
    !NOT_A_VERB.has(word.toLowerCase())
  ) {
    return word.slice(0, -1);
  }
  return word;
}

/** Words that follow "you" and end in `s` without being an inflected verb. */
const NOT_A_VERB = new Set([
  "always",
  "perhaps",
  "sometimes",
  "yourself",
  "yours",
  "was",
  "his",
  "hers",
  "its",
  "this",
  "thus",
  "plus",
  "less",
]);

function matchCase(from: string, to: string): string {
  return from[0] === from[0]?.toUpperCase()
    ? to[0].toUpperCase() + to.slice(1)
    : to;
}

/** The prompt rule. Stated as the rewrite, because "address the player
 *  directly" is the kind of instruction a model agrees with and then writes
 *  "the player must" anyway. */
export const SECOND_PERSON_RULE =
  `Write to the learner as "you", never "the ` +
  `player" and never their name. "You need to renew your card", not "The ` +
  `player needs to renew their card". They are IN this situation, not ` +
  `reading about someone who is.`;

/** The rule for what language the scaffolding is written in.
 *
 *  The title and the goal are chrome — they sit in the page header and the
 *  scene list, outside the fiction — so they follow the narration language
 *  rather than the target one. That is the learner's own language unless they
 *  have deliberately turned on target-language narration, in which case they
 *  asked for this too. */
export function scaffoldLanguageRule(narrationLangName: string): string {
  return (
    `The title, the goal and the opening are written in ` +
    `${narrationLangName}, and ONLY ${narrationLangName} — never in the ` +
    `language being learned, and never a mix of the two. They are what the ` +
    `learner reads before the scene starts.`
  );
}

/**
 * Rewrite a stage direction from the PLAYER's perspective into a CHARACTER's.
 *
 * Every narrator line and every other character's gesture is written to the
 * learner: "you" is the player, and a character is a name. That is right for
 * the learner and wrong for the character reading the same text. A model told
 * "you are Martín" and then shown a log where Martín is "he" and "you" is
 * someone else — *"Martín sits up, gripping your wrist"*, *"Rosa moves toward
 * Martín, but he sits up"* — has been handed two contradictory identities,
 * and it resolved them the obvious way: asked to help get "him" to the car,
 * Martín's spawn answered as the helper. Observed live, and structural.
 *
 * Two substitutions, in this order, because the second would otherwise eat
 * the first's output:
 *   1. the player's "you"/"your" → "the player"/"the player's";
 *   2. the character's own name → "you"/"your", with the same one-word
 *      agreement fix `toSecondPerson` uses.
 *
 * A dangling "he" after a rewritten name stays; the anchor is what matters.
 * English only, like everything else in this file, for the same reason.
 */
export function toCharacterPerspective(text: string, selfName: string): string {
  let out = text
    .replace(/\b(Y|y)ourself\b/g, (_m, y: string) =>
      y === "Y" ? "Themselves" : "themselves",
    )
    .replace(/\b(Y|y)ours?\b/g, (_m, y: string) =>
      y === "Y" ? "The player's" : "the player's",
    )
    .replace(/\b(Y|y)ou\b/g, (_m, y: string) =>
      y === "Y" ? "The player" : "the player",
    );

  const name = selfName.trim();
  if (name.length < 2) return out;
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Possessive first: "Martín's shoulder" → "your shoulder".
  out = out.replace(
    new RegExp(`(?<!\\p{L})${esc}['’]s(?!\\p{L})`, "gu"),
    (_m, off: number, s: string) => (sentenceInitial(s, off) ? "Your" : "your"),
  );
  // Then the bare name, de-inflecting the verb directly after it.
  out = out.replace(
    new RegExp(`(?<!\\p{L})${esc}(?!\\p{L})(?:([ \\t]+)([A-Za-z']+))?`, "gu"),
    (
      _m: string,
      gap: string | undefined,
      next: string | undefined,
      off: number,
      s: string,
    ) => {
      const you = sentenceInitial(s, off) ? "You" : "you";
      return next === undefined ? you : `${you}${gap}${deconjugate(next)}`;
    },
  );
  return out;
}

function sentenceInitial(s: string, offset: number): boolean {
  return offset === 0 || /[.!?]\s+$/.test(s.slice(0, offset));
}

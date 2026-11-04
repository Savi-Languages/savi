// Which of the scene's words have actually turned up.
//
// The planner picks vocabulary; this is what checks it arrived, and it is why
// the loop can STEER rather than hope. The match is by LEMMA, not surface,
// which is the whole reason it runs off `/v2/gloss`: the client cannot know
// that "facturé" is `facturar`, and a surface-keyed check would report every
// conjugated appearance as a miss. That exact bug — a surface-keyed client
// against a lemma-keyed set — is what SV-40 was written to fix for glossing,
// and it would be just as wrong here.
//
// What the scene holds itself to changed twice on this branch, and the second
// change is the one to understand. It began as a COMMITMENT: six lemmas, chosen
// before a line of dialogue existed, all of which had to land before the
// scene could end. Three at a time went to each character as "work these in
// if they fit" — picked blind against a line the model was about to write
// anyway, so they either did not fit (skipped; 0/6) or were forced. Then
// briefly a QUOTA: any N hits from a wider register. And then the founder's
// question: why commit to a number at all?
//
// There is no good answer. So the scene now holds a LEXICON and nothing else:
// every due word the planner judged could plausibly come up in the situation
// it invented — twenty or thirty, scene-coherent by construction, because the
// planner is the one thing that saw both the pool and the situation. Characters
// get it as a register to prefer, never a list to work through, and a word gets
// used because it fit the line they were already writing. The counter is a
// plain count of what landed. There is no denominator, because the scene owes
// nobody a number; and there is no word-based ending, because a register is
// not a debt. The scene runs until the learner ends it, re-planning itself
// whenever it needs to KEEP GOING — a goal resolved, or the register used up
// — never in order to stop.

import type { GlossWord } from "../types";
import type { Coverage, SceneBrief } from "./types";

function lower(words: readonly string[]): string[] {
  return [
    ...new Set(
      words.map((w) => w.trim().toLowerCase()).filter((w) => w !== ""),
    ),
  ];
}

export function startCoverage(brief: SceneBrief): Coverage {
  // Targets first: they are the words the planner wrote beats around, and
  // order is what the prompt reads as priority.
  return { lexicon: lower([...brief.targets, ...brief.lexicon]), surfaced: {} };
}

/** Record which lexicon lemmas appear in a glossed line.
 *
 *  `player` outranks `npc` and can overwrite it: being shown a word and
 *  reaching for it yourself are different achievements, and the debrief should
 *  say which happened. The reverse never overwrites. */
export function noteSurfaced(
  cov: Coverage,
  words: GlossWord[],
  who: "npc" | "player",
): Coverage {
  const known = new Set(cov.lexicon);
  const surfaced = { ...cov.surfaced };
  for (const w of words) {
    const lemma = (w.lemma ?? w.word).toLowerCase();
    if (!known.has(lemma)) continue;
    if (who === "player" || !(lemma in surfaced)) surfaced[lemma] = who;
  }
  return { ...cov, surfaced };
}

/** Lexicon words that have not come up, in priority order. */
export function remaining(cov: Coverage): string[] {
  return cov.lexicon.filter((l) => !(l in cov.surfaced));
}

export function covered(cov: Coverage): string[] {
  return cov.lexicon.filter((l) => l in cov.surfaced);
}

/** The register has been used up: there was one, and every word in it has
 *  come up. One of the two reasons the scene re-plans — the characters would
 *  otherwise be playing on with nothing to offer. A scene that never had a
 *  lexicon is not exhausted; it has nothing to run out of. */
export function exhausted(cov: Coverage): boolean {
  return cov.lexicon.length > 0 && remaining(cov).length === 0;
}

/** How much of the lexicon to put in front of a character.
 *
 *  This was THREE, and the reasoning — "a character handed eight words writes
 *  a vocabulary list with quotation marks around it" — was true of a
 *  checklist and is not true of a register. "Work these in" is an obligation
 *  per word and gets more contrived with every word added; "prefer these when
 *  you reach for a word" is a style, and gets BETTER with more, because the
 *  chance that one fits the line the model was already writing goes up. The
 *  failure modes are asymmetric too: a bad word in a checklist gets forced in,
 *  a bad word in a register gets ignored.
 *
 *  Thirty bare lemmas is ~70 tokens. The real cap on how many land in one
 *  line is the difficulty gate, not this. */
export const OFFERED_LIMIT = 30;

/** The words to offer at the next beat.
 *
 *  This beat's own pull first, since that is what the scene was designed
 *  around, then everything else still outstanding, in the lexicon's own
 *  (priority) order. Words already used are dropped, so the list narrows as
 *  the scene lands them. */
export function steerFor(
  cov: Coverage,
  beatIndex: number,
  brief: SceneBrief,
): string[] {
  const missing = new Set(remaining(cov));
  const fromBeat = lower(brief.beats[beatIndex]?.pull ?? []).filter((p) =>
    missing.has(p),
  );
  const rest = remaining(cov).filter((l) => !fromBeat.includes(l));
  return [...fromBeat, ...rest].slice(0, OFFERED_LIMIT);
}

/**
 * Carry coverage across a re-plan.
 *
 * A continued scene is the SAME scene: what the learner already produced stays
 * produced, and the counter does not reset to zero as though the last twenty
 * turns had not happened. `continueScene` used to adopt the new brief's
 * coverage wholesale, which is most of why an extension read as a different
 * situation.
 *
 * The lexicon only ever widens. The new brief's words fit the new goal (or
 * refresh the old one), they are candidates rather than obligations, and a
 * bigger register costs nothing. There used to be a `grow` flag here deciding
 * whether the scene's TARGET could grow; there is no target now, so there is
 * nothing to decide.
 */
export function carryCoverage(
  previous: Coverage,
  nextBrief: SceneBrief,
): Coverage {
  const fresh = startCoverage(nextBrief);
  return {
    lexicon: lower([...previous.lexicon, ...fresh.lexicon]),
    surfaced: { ...previous.surfaced },
  };
}

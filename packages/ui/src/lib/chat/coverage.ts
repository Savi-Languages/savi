// Which of the scene's words have actually turned up.
//
// The planner commits to vocabulary; this is what checks the commitment was
// kept, and it is why the loop can STEER rather than hope. The match is by
// LEMMA, not surface, which is the whole reason it runs off `/v2/gloss`: the
// client cannot know that "facturé" is `facturar`, and a surface-keyed check
// would report every conjugated appearance as a miss. That exact bug — a
// surface-keyed client against a lemma-keyed set — is what SV-40 was written
// to fix for glossing, and it would be just as wrong here.
//
// What the commitment IS changed (0.62.0). It was a list: six specific lemmas,
// chosen before a line of dialogue existed, every one of which had to land.
// Three of them were handed to each character as "work these in if they fit"
// — picked blind against a line the model was about to write anyway, so they
// either did not fit (ignored, count stays at 0/6) or were forced (a line
// bent around a word). The founder's diagnosis, and the right one.
//
// Now it is a LEXICON and a QUOTA. The planner names every due word that
// could plausibly come up in the situation it invented — twenty or thirty,
// not six, and all of them scene-coherent by construction because the planner
// is the one thing that saw both the pool and the situation. Characters get
// that as a register to prefer, not a list to work through; a word that fits
// the line they were already writing gets used BECAUSE it fits. The quota is
// how many distinct hits finish the scene, and it is exactly what the old
// commitment's size was: the number of words the planner wrote beats around.
// The count was its honest judgement of how much the scene can carry; the
// membership was a guess. Only the count survives.

import type { GlossWord } from "../types";
import type { Coverage, SceneBrief } from "./types";

function lower(words: readonly string[]): string[] {
  return [...new Set(words.map((w) => w.trim().toLowerCase()).filter((w) => w !== ""))];
}

export function startCoverage(brief: SceneBrief): Coverage {
  // Targets first: they are the words the planner wrote beats around, and
  // order is what the prompt reads as priority.
  const lexicon = lower([...brief.targets, ...brief.lexicon]);
  return { lexicon, quota: quotaFor(brief, lexicon), surfaced: {} };
}

/** How many distinct hits complete the scene.
 *
 *  The number of lemmas the planner committed beats to — the OLD plan's size,
 *  kept; its membership, dropped — bounded by what there is to hit. Zero when
 *  the planner named nothing at all, which `endingCheck` reads as "nothing to
 *  chase, end on the goal". */
function quotaFor(brief: SceneBrief, lexicon: string[]): number {
  return Math.min(lower(brief.targets).length, lexicon.length);
}

/** Record which lexicon lemmas appear in a glossed line.
 *
 *  `player` outranks `npc` and can overwrite it: being shown a word and
 *  reaching for it yourself are different achievements, and the debrief should
 *  say which happened. The reverse never overwrites. */
export function noteSurfaced(cov: Coverage, words: GlossWord[], who: "npc" | "player"): Coverage {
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

/** Fraction of the quota met, in [0,1]. `1` for a scene with no quota —
 *  there is nothing outstanding, so nothing to steer toward. */
export function coverageRatio(cov: Coverage): number {
  if (cov.quota === 0) return 1;
  return Math.min(1, covered(cov).length / cov.quota);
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
export function steerFor(cov: Coverage, beatIndex: number, brief: SceneBrief): string[] {
  const missing = new Set(remaining(cov));
  const fromBeat = lower(brief.beats[beatIndex]?.pull ?? []).filter((p) => missing.has(p));
  const rest = remaining(cov).filter((l) => !fromBeat.includes(l));
  return [...fromBeat, ...rest].slice(0, OFFERED_LIMIT);
}

/** The scene has landed as many words as it set out to. */
export function coverageComplete(cov: Coverage): boolean {
  return cov.quota > 0 && covered(cov).length >= cov.quota;
}

/**
 * Carry coverage across a re-plan.
 *
 * A continued scene is the SAME scene: what the learner already produced stays
 * produced, and the counter does not reset to 0/N as though the last twenty
 * turns had not happened. `continueScene` used to adopt the new brief's
 * coverage wholesale, which is most of why an extension read as a different
 * situation.
 *
 * The lexicon always grows — the new brief's words fit the new goal, they are
 * candidates rather than obligations, and a bigger register costs nothing.
 * What `grow` decides is the QUOTA:
 *
 *  - **true** — the learner asked to keep going. They asked for more scene,
 *    and more scene can carry more words: the new brief's own quota is added.
 *  - **false** — the loop extended the scene by itself, to finish the words
 *    it still owes. The quota stays put, or the exit condition would recede
 *    every time it is approached and the scene would never end.
 */
export function carryCoverage(
  previous: Coverage,
  nextBrief: SceneBrief,
  grow: boolean,
): Coverage {
  const fresh = startCoverage(nextBrief);
  const lexicon = lower([...previous.lexicon, ...fresh.lexicon]);
  const quota = grow ? previous.quota + fresh.quota : previous.quota;
  return { lexicon, quota: Math.min(quota, lexicon.length), surfaced: { ...previous.surfaced } };
}

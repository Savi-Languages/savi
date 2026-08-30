// Which of the scene's planned words have actually turned up.
//
// The planner commits to vocabulary; this is what checks the commitment was
// kept, and it is why the loop can STEER rather than hope. The match is by
// LEMMA, not surface, which is the whole reason it runs off `/v2/gloss`: the
// client cannot know that "facturé" is `facturar`, and a surface-keyed check
// would report every conjugated appearance as a miss. That exact bug — a
// surface-keyed client against a lemma-keyed set — is what SV-40 was written
// to fix for glossing, and it would be just as wrong here.

import type { GlossWord } from "../types";
import type { Coverage, SceneBrief } from "./types";

export function startCoverage(brief: SceneBrief): Coverage {
  return { planned: [...new Set(brief.targets.map((t) => t.toLowerCase()))], surfaced: {} };
}

/** Record which planned lemmas appear in a glossed line.
 *
 *  `player` outranks `npc` and can overwrite it: being shown a word and
 *  reaching for it yourself are different achievements, and the debrief should
 *  say which happened. The reverse never overwrites. */
export function noteSurfaced(cov: Coverage, words: GlossWord[], who: "npc" | "player"): Coverage {
  const planned = new Set(cov.planned);
  const surfaced = { ...cov.surfaced };
  for (const w of words) {
    const lemma = (w.lemma ?? w.word).toLowerCase();
    if (!planned.has(lemma)) continue;
    if (who === "player" || !(lemma in surfaced)) surfaced[lemma] = who;
  }
  return { planned: cov.planned, surfaced };
}

export function remaining(cov: Coverage): string[] {
  return cov.planned.filter((l) => !(l in cov.surfaced));
}

export function covered(cov: Coverage): string[] {
  return cov.planned.filter((l) => l in cov.surfaced);
}

/** Fraction of the plan met, in [0,1]. `1` for a scene that planned nothing —
 *  there is nothing outstanding, so nothing to steer toward. */
export function coverageRatio(cov: Coverage): number {
  if (cov.planned.length === 0) return 1;
  return covered(cov).length / cov.planned.length;
}

/** How many still-missing words to dangle in front of the next beat.
 *
 *  Small on purpose. A character handed eight words to work in writes a
 *  vocabulary list with quotation marks around it; handed two or three, it
 *  writes a line. The beat's own planned pull comes first, since that is what
 *  the scene was designed around, topped up from whatever else is still
 *  outstanding.
 *
 *  Raised 2 → 3 (2026-08-31): scenes were ending at 3/10, and the arithmetic
 *  is most of that. A plan commits words across every beat it writes, a scene
 *  plays fewer beats than were planned, and each beat could nudge two — so
 *  the words in later beats were never reachable. Three is as far as this can
 *  go before the line starts to read as an exercise; the rest of the fix is
 *  the planner committing to fewer words in the first place. */
export const STEER_LIMIT = 3;

export function steerFor(cov: Coverage, beatIndex: number, brief: SceneBrief): string[] {
  const missing = new Set(remaining(cov));
  const fromBeat = (brief.beats[beatIndex]?.pull ?? [])
    .map((p) => p.toLowerCase())
    .filter((p) => missing.has(p));
  const rest = remaining(cov).filter((l) => !fromBeat.includes(l));
  return [...fromBeat, ...rest].slice(0, STEER_LIMIT);
}

/** Everything the scene set out to do is done. */
export function coverageComplete(cov: Coverage): boolean {
  return cov.planned.length > 0 && remaining(cov).length === 0;
}

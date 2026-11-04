// The echo hazard, measured rather than guessed.
//
// A scene deliberately feeds the learner its target words: the planner picks
// them, characters work them into their lines, and the steer nudges the same
// vocabulary forward. So when the learner then uses one, the interesting
// question is whether they REACHED for it or COPIED it off the screen — and
// those are very different evidence about whether they know the word.
//
// The client is the one place that can answer, because it knows exactly what
// it rendered and when. Nothing else in the stack does: the cloud sees a
// posted line, and the model sees its own output. So the split happens here,
// and Level 2 prices the two differently (`chat_spoken` vs `chat_echo`).
//
// Note what this does NOT do: it never drops an encounter. Production counts
// whether or not it was correct and whether or not it was cued — only the
// weight changes.

import type { GlossWord } from "../types";
import type { TranscriptLine } from "./types";
import { PLAYER } from "./types";

/** How long a word stays "on screen" for echo purposes after it was shown.
 *
 *  Not zero, because a learner composing a reply is still looking at the beat
 *  above; not unbounded, because a word met five minutes and six beats ago is
 *  being recalled, not copied. A minute is roughly one exchange. */
export const ECHO_WINDOW_MS = 60_000;

export type ProductionModality = "spoken" | "echo";

export interface VisibleWord {
  lemma: string;
  atMs: number;
}

/** Lemmas the learner could have been reading when they answered.
 *
 *  Built from the NPC and narrator lines the app itself put on screen, plus
 *  any gloss labels it revealed. The learner's own earlier lines are NOT
 *  included: repeating a word you produced yourself last turn is still your
 *  word, not one the app handed you. */
export function visibleLemmas(
  transcript: TranscriptLine[],
  glossed: Record<string, GlossWord[]>,
  revealedGlosses: string[] = [],
): VisibleWord[] {
  const out: VisibleWord[] = [];
  for (const line of transcript) {
    if (line.speaker === PLAYER) continue;
    for (const w of glossed[line.id] ?? []) {
      out.push({ lemma: (w.lemma ?? w.word).toLowerCase(), atMs: line.atMs });
    }
  }
  for (const lemma of revealedGlosses) {
    out.push({ lemma: lemma.toLowerCase(), atMs: Number.POSITIVE_INFINITY });
  }
  return out;
}

/** Was this word on screen when the learner used it? */
export function productionModality(
  lemma: string,
  visible: VisibleWord[],
  nowMs: number,
  windowMs = ECHO_WINDOW_MS,
): ProductionModality {
  const target = lemma.toLowerCase();
  const cued = visible.some(
    (v) =>
      v.lemma === target &&
      (v.atMs === Number.POSITIVE_INFINITY || nowMs - v.atMs <= windowMs),
  );
  return cued ? "echo" : "spoken";
}

/** Split one produced line's words into the two modalities. */
export function splitProduction(
  words: GlossWord[],
  visible: VisibleWord[],
  nowMs: number,
  windowMs = ECHO_WINDOW_MS,
): Record<ProductionModality, GlossWord[]> {
  const out: Record<ProductionModality, GlossWord[]> = { spoken: [], echo: [] };
  for (const w of words) {
    const lemma = (w.lemma ?? w.word).toLowerCase();
    out[productionModality(lemma, visible, nowMs, windowMs)].push(w);
  }
  return out;
}

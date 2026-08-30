// Prompt rules, as composable constants.
//
// Every rule here is a lesson from the aviation sim's SKILL.md, restated for a
// language scene. They live in one file, exported individually, because the
// planner / character / narrator prompts need overlapping subsets and six
// hand-copied paraphrases would drift into six different games.
//
// Note what is NOT here: brevity is stated, but it is not ENFORCED here. A
// prompt rule is the fourth line of defence (see brevity.ts); writing a more
// emphatic sentence is not a mechanism.

import { BEAT_BUDGET } from "../brevity";
import type { LearnerAct } from "../types";

export const ONE_BEAT_RULE = `Give ONE beat and then stop: a short line, an action, or both. Never continue past it, never play out several exchanges at once.`;

export const BREVITY_RULE = `Keep speech to at most ${BEAT_BUDGET.maxSentences} sentences and roughly ${BEAT_BUDGET.maxWords} words. Real people say a few words and wait. A paragraph is always wrong here.`;

export const STRICTER_RETRY_INSTRUCTION = `That was too long. Say the same thing in ONE short sentence.`;

export const NEVER_WRITE_PLAYER_RULE = `Never write the player's words, decisions or actions. Never narrate what they do next. Stop and let them answer.`;

export const NO_COACHING_RULE = `Never teach, correct, hint, or offer options. You are not a tutor and there is no menu. If the player says something odd, wrong, or incomprehensible, react as this person really would — confusion, impatience, a repeated question — and let the consequence stand.`;

export const HONEST_CONSEQUENCES_RULE = `Consequences are honest. The right thing said gets the right result; the wrong thing gets the wrong one. Do not rescue the player from a mistake, and do not manufacture obstacles they did not earn.`;

export const KNOWLEDGE_RULE = `You know only what you have personally seen or been told in the transcript below, plus your own background. If you were not there for something, you do not know it. Never reveal information you were not given.`;

/** How the two languages divide up.
 *
 *  Speech is ALWAYS the target language — that is the practice. Stage
 *  directions are the learner's choice, since narration is scaffolding rather
 *  than the exercise, and forcing it into the target language raises
 *  difficulty in a way that has nothing to do with speaking. */
export function languageRule(targetLangName: string, narrationLangName: string): string {
  return `All spoken dialogue must be in ${targetLangName}, and ONLY ${targetLangName} — never translate it, never gloss it, never put ${narrationLangName} in a character's mouth. Stage directions and narration are written in ${narrationLangName}.`;
}

export const JSON_ONLY_RULE = `Reply with a single JSON object and nothing else: no prose before or after, no markdown fence.`;

/** Compose rules into a system message body. */
export function rules(...lines: string[]): string {
  return lines.filter((l) => l.trim() !== "").join("\n\n");
}

/** How one learner act is described TO a model.
 *
 *  Shared by the narrator and character prompts so a combined say-and-do beat
 *  reads the same to both — a character that heard only the speech would react
 *  to half of what happened. Quoted deliberately: it delimits the learner's
 *  words from the frame around them, which matters most when what they said is
 *  itself a fragment. */
export function describeAct(act: LearnerAct): string {
  if (act.mode === "action") return `does: ${act.text}`;
  const said = `says: "${act.text}"`;
  const did = act.did?.trim() ?? "";
  return did === "" ? said : `${said}, and at the same time does: ${did}`;
}

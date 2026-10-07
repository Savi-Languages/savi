// The end-of-scene debrief.
//
// Immersion holds for the whole scene: wrong input gets a real reaction, never
// a correction. That is the right call in the moment and a bad place to leave
// it, so the feedback arrives afterwards, in the learner's own language, once
// the fiction is over.
//
// The WORD LISTS ARE COMPUTED, not asked for. A model asked "which words did
// they use?" will confidently list words nobody said — and `/v2/gloss` already
// knows the answer, lemmatized. The model is asked only for the prose a
// spreadsheet cannot write: what actually went wrong, and what to try next.

import { asArray, asRecord, asText, parseLlmJson } from "../../llmJson";
import type { LlmRequest } from "../llm";
import type { Coverage, SceneBrief, TranscriptLine } from "../types";
import { NARRATOR, PLAYER, heardByPlayer } from "../types";
import { JSON_ONLY_RULE, rules } from "./rules";

export const DEBRIEF_MAX_TOKENS = 1400;

/** How many correction notes a debrief may carry.
 *
 *  Raised from three (founder, 2026-08-31). Three was arbitrary and it is the
 *  notes that carry the value; the guard against a wall of feedback is the
 *  "only what genuinely mattered" rule, which is about relevance rather than
 *  arithmetic. */
export const MAX_NOTES = 6;

export interface DebriefInput {
  brief: SceneBrief;
  coverage: Coverage;
  transcript: TranscriptLine[];
  outcome: "succeeded" | "failed" | "abandoned";
  targetLangName: string;
  narrationLangName: string;
}

export interface Debrief {
  /** How it went, in the learner's own language. Deliberately unbounded:
   *  a two-sentence cap made the coach stop mid-thought on a scene that had
   *  plenty to say about it. Length is the model's judgement; padding is
   *  discouraged in the prompt, where an instruction belongs. */
  summary: string;
  /** Concrete things worth fixing. */
  notes: { said: string; better: string; why: string }[];
}

/** The scene as it happened, in order, with who did what.
 *
 *  The learner's lines used to be extracted and sent ALONE, which is how a
 *  coach came to explain that "fui a recoger mi pasaporte" was a good way to
 *  say you went to DROP OFF your passport: with the clerk's half of the
 *  exchange removed, there was nothing left to say what the sentence was
 *  answering. A line out of its conversation is not evidence about the line.
 *
 *  The learner's turns are marked, because they are the only ones that can be
 *  corrected — everything else is context. */
function conversation(
  transcript: TranscriptLine[],
  cast: SceneBrief["cast"],
): string {
  const nameOf = (id: string) => cast.find((c) => c.id === id)?.name ?? id;
  const lines = transcript
    // The learner is graded on the conversation they were in, not on notes
    // the orchestrator passed to a character behind their back.
    .filter(heardByPlayer)
    .map((l) => {
      const who =
        l.speaker === PLAYER
          ? "LEARNER"
          : l.speaker === NARRATOR
            ? ""
            : nameOf(l.speaker);
      const parts = [l.say && `"${l.say}"`, l.did && `(${l.did})`].filter(
        Boolean,
      );
      const body = (
        l.didFirst ? [l.did && `(${l.did})`, l.say && `"${l.say}"`] : parts
      )
        .filter(Boolean)
        .join(" ");
      if (!body) return null;
      return who === "" ? `[${l.did || l.say}]` : `${who}: ${body}`;
    })
    .filter((l): l is string => l !== null);
  return lines.join("\n");
}

export function buildDebriefPrompt(input: DebriefInput): LlmRequest {
  const said = conversation(input.transcript, input.brief.cast);

  const system = rules(
    `You are a warm, specific language coach writing a short debrief in ` +
      `${input.narrationLangName}, after a roleplay scene the learner has ` +
      `just finished. The scene is over, so you may now talk about the ` +
      `language directly.`,
    `Be concrete and kind. Name what actually happened, not generic ` +
      `encouragement. Never invent a line the learner did not say.`,
    `Write as much as the scene earned and no more: a clean run needs two ` +
      `sentences, a messy one needs more. Never pad, never repeat the ` +
      `summary in the notes, and never invent something to say.`,
    `Note only what genuinely mattered — a real misunderstanding, a wrong ` +
      `word, a form that would sound odd. Do not list every small slip, and ` +
      `do not correct something that was fine. Up to ${MAX_NOTES}, but ` +
      `fewer is normal and none is a fine answer for a scene that went well.`,
    `Never list which vocabulary they used; that is counted separately and ` +
      `you would get it wrong.`,
    JSON_ONLY_RULE,
  );

  const user = `<scene>
${input.brief.title} — ${input.brief.setting}
How it opened: ${input.brief.opening}
What the learner was trying to do: ${input.brief.goal}
How it ended: ${
    input.outcome === "abandoned"
      ? "the learner chose to stop here, with the current goal still open — " +
        "that is how every scene ends, and it is not a failure"
      : input.outcome
  }
</scene>

<conversation>
${said || "(nothing was said)"}
</conversation>

<instructions>
Lines marked LEARNER are theirs, in ${input.targetLangName}, and are the only
ones you may correct. Everything else is what they were answering — read it
before you judge a line, because the same sentence is right or wrong depending
on what it replied to.
</instructions>

Reply as JSON: {"summary": "<how it went, in ${input.narrationLangName}>",
   "notes": [{"said": "<their words, verbatim>",
   "better": "<a natural alternative in ${input.targetLangName}>",
   "why": "<why, in ${input.narrationLangName}>"}]}`;

  return {
    label: "debrief",
    profile: "quality",
    maxTokens: DEBRIEF_MAX_TOKENS,
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
  };
}

export function parseDebrief(text: string): Debrief | null {
  return parseLlmJson<Debrief>(text, (v) => {
    const o = asRecord(v);
    if (!o) return null;
    const summary = asText(o.summary);
    const notes = asArray(o.notes)
      .map((n) => {
        const r = asRecord(n);
        const said = r && asText(r.said);
        const better = r && asText(r.better);
        return said && better
          ? { said, better, why: (r && asText(r.why)) ?? "" }
          : null;
      })
      .filter((n): n is Debrief["notes"][number] => n !== null)
      .slice(0, MAX_NOTES);
    // A debrief with neither prose nor notes has nothing to say; showing an
    // empty panel would be worse than showing the counted words alone.
    return summary || notes.length > 0
      ? { summary: summary ?? "", notes }
      : null;
  });
}

/** The part of the debrief that is arithmetic, not judgement.
 *
 *  Computed from coverage — which came from the gloss the scene already ran —
 *  so it is exact, lemmatized, and free. */
export interface WordReport {
  /** Lexicon words the learner produced themselves. */
  produced: string[];
  /** Lexicon words that appeared, but only from a character. */
  met: string[];
}

/** There is no `missed` any more. When the plan was six specific words, the
 *  ones that never came up were a fact about the scene. The lexicon is thirty
 *  candidates the scene never promised individually, and listing the
 *  twenty-five it did not reach as "still waiting for a scene" would be a wall
 *  of words the learner was never owed. */
export function wordReport(coverage: Coverage): WordReport {
  const produced: string[] = [];
  const met: string[] = [];
  for (const lemma of coverage.lexicon) {
    const who = coverage.surfaced[lemma];
    if (who === "player") produced.push(lemma);
    else if (who === "npc") met.push(lemma);
  }
  return { produced, met };
}

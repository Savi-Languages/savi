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
import { PLAYER } from "../types";
import { JSON_ONLY_RULE, rules } from "./rules";

export const DEBRIEF_MAX_TOKENS = 700;

export interface DebriefInput {
  brief: SceneBrief;
  coverage: Coverage;
  transcript: TranscriptLine[];
  outcome: "succeeded" | "failed" | "abandoned";
  targetLangName: string;
  narrationLangName: string;
}

export interface Debrief {
  /** Two or three sentences on how it went. */
  summary: string;
  /** Concrete things worth fixing — at most a handful. */
  notes: { said: string; better: string; why: string }[];
}

export function buildDebriefPrompt(input: DebriefInput): LlmRequest {
  const said = input.transcript
    .filter((l) => l.speaker === PLAYER && l.say.trim() !== "")
    .map((l) => `- "${l.say}"`)
    .join("\n");

  const system = rules(
    `You are a warm, specific language coach writing a short debrief in ${input.narrationLangName}, after a roleplay scene the learner has just finished. The scene is over, so you may now talk about the language directly.`,
    `Be concrete and kind. Name what actually happened, not generic encouragement. Never invent a line the learner did not say.`,
    `At most three notes, and only for things that genuinely mattered — a real misunderstanding, a wrong word, a form that would sound odd. Do not list every small slip, and do not correct something that was fine.`,
    `Never list which vocabulary they used; that is counted separately and you would get it wrong.`,
    JSON_ONLY_RULE,
  );

  const user = `Scene: ${input.brief.title} — ${input.brief.setting}
Their goal: ${input.brief.goal}
How it ended: ${input.outcome}

What they said, in ${input.targetLangName}:
${said || "(they never spoke)"}

Reply as JSON: {"summary": "<2-3 sentences in ${input.narrationLangName}>", "notes": [{"said": "<their words, verbatim>", "better": "<a natural alternative in ${input.targetLangName}>", "why": "<one short sentence in ${input.narrationLangName}>"}]}`;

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
        return said && better ? { said, better, why: (r && asText(r.why)) ?? "" } : null;
      })
      .filter((n): n is Debrief["notes"][number] => n !== null)
      .slice(0, 3);
    // A debrief with neither prose nor notes has nothing to say; showing an
    // empty panel would be worse than showing the counted words alone.
    return summary || notes.length > 0 ? { summary: summary ?? "", notes } : null;
  });
}

/** The part of the debrief that is arithmetic, not judgement.
 *
 *  Computed from coverage — which came from the gloss the scene already ran —
 *  so it is exact, lemmatized, and free. */
export interface WordReport {
  /** Planned words the learner produced themselves. */
  produced: string[];
  /** Planned words that appeared, but only from a character. */
  met: string[];
  /** Planned words the scene never got to. */
  missed: string[];
}

export function wordReport(coverage: Coverage): WordReport {
  const produced: string[] = [];
  const met: string[] = [];
  const missed: string[] = [];
  for (const lemma of coverage.planned) {
    const who = coverage.surfaced[lemma];
    if (who === "player") produced.push(lemma);
    else if (who === "npc") met.push(lemma);
    else missed.push(lemma);
  }
  return { produced, met, missed };
}

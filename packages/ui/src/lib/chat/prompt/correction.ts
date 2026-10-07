// "How should I have said that?"
//
// The one place the fiction is allowed to break mid-scene, and only because
// the learner asked. Everything else about the design refuses to coach: a
// character never corrects, never hints, never offers a menu. But a learner
// genuinely stuck has to be able to get unstuck without abandoning the scene,
// and the alternative — guessing, then reading a confused reply — teaches
// nothing.
//
// It is a SEPARATE call, not an instruction bolted onto the character prompt.
// That is what keeps the in-scene prompt free of any reason to teach: the
// character does not know this exists.

import { asArray, asRecord, asText, parseLlmJson } from "../../llmJson";
import type { LlmRequest } from "../llm";
import type { TranscriptLine } from "../types";
import { PLAYER, heardByPlayer } from "../types";
import { JSON_ONLY_RULE, rules } from "./rules";

export const CORRECTION_MAX_TOKENS = 350;

export interface CorrectionInput {
  /** What the learner is trying to say, in either language. */
  intent: string;
  /** The last few lines, for register and context. */
  transcript: TranscriptLine[];
  targetLangName: string;
  narrationLangName: string;
}

export interface Correction {
  /** One natural way to say it, in the target language. */
  say: string;
  /** Why, briefly, in the learner's language. */
  why: string;
  /** Optional alternatives — a register or two apart. */
  alternatives: string[];
}

export function buildCorrectionPrompt(input: CorrectionInput): LlmRequest {
  const recent = input.transcript
    .filter(heardByPlayer)
    .slice(-6)
    .map(
      (l) =>
        `${l.speaker === PLAYER ? "PLAYER" : l.speaker.toUpperCase()}: ` +
        `${l.say || `(${l.did})`}`,
    )
    .join("\n");

  const system = rules(
    `You help someone mid-conversation in ${input.targetLangName}. They are ` +
      `stuck and have asked how to say something. Answer directly and ` +
      `briefly.`,
    `Give them something a real person would actually say in this situation, ` +
      `at the right register for who they are talking to — not a textbook ` +
      `sentence.`,
    `Explain in ${input.narrationLangName}, in one sentence. No grammar ` +
      `lecture.`,
    JSON_ONLY_RULE,
  );

  const user = `The conversation so far:
${recent || "(it has just started)"}

They want to say: ${input.intent}

Reply as JSON: {"say": "<the line, in ${input.targetLangName}>",
   "why": "<one sentence in ${input.narrationLangName}>",
   "alternatives": ["<optional other phrasings>"]}`;

  return {
    label: "correction",
    profile: "fast",
    maxTokens: CORRECTION_MAX_TOKENS,
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
  };
}

export function parseCorrection(text: string): Correction | null {
  return parseLlmJson<Correction>(text, (v) => {
    const o = asRecord(v);
    if (!o) return null;
    const say = asText(o.say);
    if (!say) return null;
    return {
      say,
      why: asText(o.why) ?? "",
      alternatives: asArray(o.alternatives)
        .map(asText)
        .filter((s): s is string => s !== null)
        .slice(0, 3),
    };
  });
}

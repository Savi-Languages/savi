// One character, spawned fresh for one beat.
//
// The character has no memory between calls, so everything that makes them
// *them* is re-sent every time: the persona sheet verbatim, then the transcript
// of what THIS character has personally witnessed, then the new input. Nothing
// else. If it is not in this prompt, the character does not know it — which is
// the point, and why `cast.spawnBriefFor` is the only source of the transcript.
//
// The reply is JSON rather than a bare line so `say` (target language,
// brevity-budgeted) can be measured separately from `do` (a stage direction,
// which renders in the narration language and has no word budget worth
// enforcing).

import { asRecord, asText, parseLlmJson } from "../../llmJson";
import type { CharacterSpawn } from "../cast";
import type { LlmRequest } from "../llm";
import type { TranscriptLine } from "../types";
import { PLAYER } from "../types";
import {
  BREVITY_RULE,
  JSON_ONLY_RULE,
  KNOWLEDGE_RULE,
  NEVER_WRITE_PLAYER_RULE,
  NO_COACHING_RULE,
  NO_REPORTED_SPEECH_RULE,
  ONE_BEAT_RULE,
  languageRule,
  rules,
} from "./rules";

/** Completion budget for one beat.
 *
 *  NOT a brevity mechanism, despite how it reads. On a reasoning model
 *  `max_tokens` bounds thinking AND answer, so a tight ceiling does not
 *  shorten the reply — it deletes it, at random, whenever the model happens to
 *  think for longer than usual. Measured on Groq's gpt-oss-120b: reasoning for
 *  one identical prompt ranged 372–1318 characters, and the long tail spent
 *  the entire 400-token budget before emitting a single character of answer.
 *
 *  So this is a COST bound with enough headroom that thinking cannot starve
 *  the answer. Brevity is enforced where it can actually be enforced: by
 *  measuring the reply (see brevity.ts), which no model can talk its way past. */
export const BEAT_MAX_TOKENS = 900;

export interface CharacterPromptInput {
  spawn: CharacterSpawn;
  targetLangName: string;
  narrationLangName: string;
  /** What just happened, as this character heard it. */
  input: string;
  /** What the scene wants from this beat, from the planner. Never shown to
   *  the learner and never phrased as a vocabulary instruction to the
   *  character — "she asks about the suitcase", not "use the word maleta". */
  intent?: string | null;
  /** Words the scene still owes. Offered as a nudge, never a requirement:
   *  a character forced to say a word it has no reason to say is exactly the
   *  stilted vocabulary drill this design exists to avoid. */
  steer?: string[];
}

export function renderTranscript(lines: TranscriptLine[], selfId: string): string {
  if (lines.length === 0) return "(nothing yet)";
  return lines
    .map((l) => {
      const who = l.speaker === selfId ? "YOU" : l.speaker === PLAYER ? "THE PLAYER" : l.speaker.toUpperCase();
      // In the order it happened, so a character reading the transcript back
      // sees the same sequence the learner saw.
      const said = l.say && `"${l.say}"`;
      const done = l.did && `(${l.did})`;
      const parts = (l.didFirst ? [done, said] : [said, done]).filter(Boolean);
      return `${who}: ${parts.join(" ")}`;
    })
    .join("\n");
}

export function buildCharacterPrompt(input: CharacterPromptInput): LlmRequest {
  const { persona, transcript } = input.spawn;

  const system = rules(
    `You are ${persona.name}, ${persona.role}. You speak: ${persona.voice}. You know: ${persona.knows}. You want: ${persona.wants}.`,
    `You are a real person in a real moment, not a language teacher and not a narrator.`,
    languageRule(input.targetLangName, input.narrationLangName),
    ONE_BEAT_RULE,
    BREVITY_RULE,
    NEVER_WRITE_PLAYER_RULE,
    NO_COACHING_RULE,
    // "do" is a body, not a narrator: what you say goes in "say", once.
    NO_REPORTED_SPEECH_RULE,
    KNOWLEDGE_RULE,
    JSON_ONLY_RULE,
  );

  const steer =
    input.steer && input.steer.length > 0
      ? `\n\nIf — and only if — it fits naturally, these words would be useful here: ${input.steer.join(", ")}. Never force one in; a line that sounds like a vocabulary exercise is worse than one that skips them all.`
      : "";

  const user = `What you have seen and heard:
${renderTranscript(transcript, persona.id)}

Just now: ${input.input}${input.intent ? `\n\nWhat this moment is about: ${input.intent}` : ""}${steer}

Reply as JSON: {"say": "<what you say in ${input.targetLangName}, or empty>", "do": "<what you physically DO — a body, never speech and never a description of speech — in ${input.narrationLangName}, or empty>", "when": "before" | "after"}

"when" is when you do it relative to speaking. Checking something before you answer is "before"; gesturing as you finish is "after".`;

  return {
    label: `character:${persona.id}`,
    profile: "fast",
    maxTokens: BEAT_MAX_TOKENS,
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
  };
}

/** The second attempt, after the contract rejected the first.
 *
 *  `ask` names what was actually wrong (see `prompt/shape.ts`) rather than
 *  restating the rules: the rules were already in the prompt the model just
 *  broke, so repeating them louder is not a mechanism. The rejected reply is
 *  included as the assistant turn, because "that one" is what the correction
 *  refers to. */
export function withRepairAsk(req: LlmRequest, previous: string, ask: string): LlmRequest {
  return {
    ...req,
    label: `${req.label}:retry`,
    messages: [
      ...req.messages,
      { role: "assistant", content: previous },
      { role: "user", content: ask },
    ],
  };
}

export interface CharacterReply {
  say: string;
  did: string;
  /** `do` happened before `say`. */
  didFirst: boolean;
}

// Parsing does NOT repair the reply's SHAPE — `prompt/shape.ts` checks it and
// `beat.ts` retries on a violation before repairing. A parser that quietly
// tidied its input would leave that check nothing to see, and the model would
// never be asked to do better.

export function parseCharacterReply(text: string): CharacterReply | null {
  const parsed = parseLlmJson<CharacterReply>(text, (v) => {
    const o = asRecord(v);
    if (!o) return null;
    const say = asText(o.say) ?? "";
    const did = asText(o.do) ?? asText(o.did) ?? "";
    // Anything that is not recognisably "before" reads as after — the order
    // this rendered in before the field existed, and the commoner one.
    const didFirst = (asText(o.when) ?? "").trim().toLowerCase().startsWith("before");
    return say === "" && did === "" ? null : { say, did, didFirst };
  });
  if (parsed) return parsed;

  // Deliberate asymmetry with the scene brief, which fails hard: a roleplay
  // line that came back as prose instead of JSON is still a usable line, and
  // throwing the scene's momentum away over punctuation would be worse than
  // taking the model at its word.
  const prose = text.replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  if (prose === "") return null;
  // ...but only PROSE. A reply that is valid JSON and simply had nothing in
  // it has already failed on its own terms; treating it as a line would put
  // `{"say":"","do":""}` on screen as dialogue and speak it aloud.
  try {
    JSON.parse(prose);
    return null;
  } catch {
    return { say: prose, did: "", didFirst: false };
  }
}

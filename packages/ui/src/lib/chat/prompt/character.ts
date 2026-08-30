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
  ONE_BEAT_RULE,
  STRICTER_RETRY_INSTRUCTION,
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

Reply as JSON: {"say": "<what you say in ${input.targetLangName}, or empty>", "do": "<what you physically do, in ${input.narrationLangName}, or empty>", "when": "before" | "after"}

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

/** The stricter second attempt, after the brevity gate rejected the first. */
export function withStricterRetry(req: LlmRequest, previous: string): LlmRequest {
  return {
    ...req,
    label: `${req.label}:retry`,
    messages: [
      ...req.messages,
      { role: "assistant", content: previous },
      { role: "user", content: `${STRICTER_RETRY_INSTRUCTION} Reply as the same JSON shape.` },
    ],
  };
}

export interface CharacterReply {
  say: string;
  did: string;
  /** `do` happened before `say`. */
  didFirst: boolean;
}

/** Quote pairs a model actually uses for dialogue. Apostrophes are absent on
 *  purpose: `l'avion` and `d'accord` would turn half a French sentence into a
 *  quotation. */
const QUOTE_PAIRS: Array<[string, string]> = [
  ['"', '"'],
  ["\u201c", "\u201d"],
  ["\u00ab", "\u00bb"],
  ["\u300c", "\u300d"],
];

/** Quoted spans in `text`, and the text with them removed. */
function extractQuoted(text: string): { quoted: string[]; rest: string } {
  const quoted: string[] = [];
  let rest = text;
  for (const [open, close] of QUOTE_PAIRS) {
    // Non-greedy, so two quotations in one line stay two.
    const pattern = new RegExp(`${escapeRe(open)}([^${escapeRe(close)}]+)${escapeRe(close)}`, "g");
    rest = rest.replace(pattern, (_m, inner: string) => {
      quoted.push(inner.trim());
      return " ";
    });
  }
  return { quoted, rest };
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Tidy what is left of a stage direction after a quotation is lifted out.
 *
 *  "María frunce el ceño y dice,  mientras coloca el folleto." still reads as
 *  a sentence with a hole in it, so the dangling speech verb goes too. Only
 *  the punctuation is language-independent; that is deliberate, because a
 *  language-specific cleanup list would be six lists that drift. */
function tidyDirection(text: string): string {
  const cleaned = text
    .replace(/\s+/g, " ")
    .replace(/\s+([,.;:!?])/g, "$1")
    // A comma or colon now butting against another separator, or ending the
    // line, is the seam the quotation was lifted from.
    .replace(/[,;:]\s*(?=[,.;:])/g, "")
    .replace(/[\s,;:]+$/g, "")
    .replace(/^[\s,;:.]+/g, "")
    .trim();
  // What is left of "and says," is not a stage direction. Measured in words
  // rather than characters, and only ever applied to a residue a quotation
  // was just lifted out of: in that position a one- or two-word remainder is
  // the speech verb it was attached to, in every language, where a real
  // direction ("she looks up from the screen") is a clause.
  return cleaned.split(/\s+/).filter(Boolean).length < 3 ? "" : cleaned;
}

/**
 * Put a reply back into its own shape, structurally.
 *
 * Models put whole narrated lines in `do` — dialogue, quotation marks and
 * all: *María frunce el ceño y dice, "¿Podría repetir?" mientras coloca el
 * folleto.* Rendered as written, that speech is never spoken, never glossed,
 * never counted as an encounter, and shows up in the stage-direction slot in
 * the wrong language. A prompt rule does not fix it, because the rule is
 * already there and this is what the model did anyway.
 *
 * A quotation mark inside `do` is an unambiguous structural signal, so:
 * lift the quoted text into `say` when `say` is empty, drop it as duplicate
 * when `say` already has it, and tidy the seam either way.
 */
export function normalizeCharacterReply(reply: CharacterReply): CharacterReply {
  if (reply.did.trim() === "") return reply;
  const { quoted, rest } = extractQuoted(reply.did);
  if (quoted.length === 0) return reply;
  const say = reply.say.trim() === "" ? quoted.join(" ") : reply.say;
  return { ...reply, say, did: tidyDirection(rest) };
}

export function parseCharacterReply(text: string): CharacterReply | null {
  const parsed = parseLlmJson<CharacterReply>(text, (v) => {
    const o = asRecord(v);
    if (!o) return null;
    const say = asText(o.say) ?? "";
    const did = asText(o.do) ?? asText(o.did) ?? "";
    // Anything that is not recognisably "before" reads as after — the order
    // this rendered in before the field existed, and the commoner one.
    const didFirst = (asText(o.when) ?? "").trim().toLowerCase().startsWith("before");
    return say === "" && did === "" ? null : normalizeCharacterReply({ say, did, didFirst });
  });
  if (parsed) return parsed;

  // Deliberate asymmetry with the scene brief, which fails hard: a roleplay
  // line that came back as prose instead of JSON is still a usable line, and
  // throwing the scene's momentum away over punctuation would be worse than
  // taking the model at its word.
  const prose = text.replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  return prose === "" ? null : { say: prose, did: "", didFirst: false };
}

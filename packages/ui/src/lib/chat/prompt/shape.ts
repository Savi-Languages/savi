// What a character beat must LOOK like, checked rather than requested.
//
// The prompt asks for `{say, do}` with speech in one and a stage direction in
// the other. Models comply most of the time and, when they do not, they do it
// in a handful of recognisable ways: the whole beat narrated into `do` with
// the dialogue quoted inside it, a speaker name prefixed onto `say`, an
// asterisked action smuggled into speech, two characters' turns in one reply.
//
// Each of those is a defect the learner sees: speech in the `do` slot is never
// spoken, never glossed and never counted as an encounter, and it renders in
// the wrong language. Asking more firmly does not fix it — the rule is already
// in the prompt, and this is what the model did anyway.
//
// So the shape is a CONTRACT with three layers, the same ones brevity has:
//
//   1. `problems()` measures the reply against it.
//   2. The caller retries ONCE, told exactly what was wrong (`repairAsk`).
//   3. `repair()` fixes what it can, unconditionally, whatever came back.
//
// Layer 3 is what makes this safe to rely on: a second model call is a chance,
// not a guarantee, and the beat has to render either way.

import type { CharacterReply } from "./character";

/** A recognised way for a beat to be malformed. */
export type ShapeCode =
  /** Quoted dialogue sitting in the stage-direction field. */
  | "dialogue_in_action"
  /** `say` opens with "María:" — the model narrating a script, not speaking. */
  | "attribution_in_speech"
  /** `*shrugs*` or "(she smiles)" inside spoken words. */
  | "narration_in_speech"
  /** More than one character's turn in a single beat. */
  | "multiple_turns"
  /** Longer than the beat budget (folded in so one retry fixes everything). */
  | "too_long";

export interface ShapeProblem {
  code: ShapeCode;
  /** What to tell the model, in the second person. */
  instruction: string;
}

/** `Name:` at the start of a line — a script, not a spoken line.
 *
 *  Bounded to at most TWO words, the first capitalised. A length bound alone
 *  is not enough: "Te digo una cosa: no puedo" is a perfectly ordinary Spanish
 *  sentence whose clause before the colon is short and starts with a capital,
 *  and flagging it would cost a round trip AND teach the model to mangle a
 *  line that was fine. Names are one or two words ("María", "Señora Ruiz");
 *  clauses are longer. */
const ATTRIBUTION = /(^|\n)\s*\p{Lu}[\p{L}.'-]{0,15}(?: \p{L}[\p{L}.'-]{0,15})?:\s/u;

/** Every quote pair a model uses for dialogue. Apostrophes are excluded on
 *  purpose — `l'avion` is not a quotation. */
const QUOTED = /["“”«»「」]/u;

/** `*action*` or a parenthetical aside. Both are stage directions wearing
 *  speech, and both have a field of their own to go in. */
const STAGE_IN_SPEECH = /\*[^*]+\*|\([^)]{2,}\)/u;

export interface ShapeOptions {
  /** Whether the line is within the brevity budget. Passed in rather than
   *  measured here so this module stays about SHAPE, and so one retry can fix
   *  a beat that is both misshapen and too long. */
  withinBudget?: boolean;
}

/**
 * Every way this reply breaks the contract. Empty means it is well-formed.
 *
 * Deliberately conservative: each rule matches a pattern that is *never*
 * legitimate in the field it was found in. A false positive costs a wasted
 * round trip and, worse, teaches the model to mangle a line that was fine.
 */
export function problems(reply: CharacterReply, opts: ShapeOptions = {}): ShapeProblem[] {
  const out: ShapeProblem[] = [];
  const say = reply.say.trim();
  const did = reply.did.trim();

  if (QUOTED.test(did)) {
    out.push({
      code: "dialogue_in_action",
      instruction:
        'Your "do" field contained spoken words in quotation marks. Everything the character SAYS goes in "say", unquoted. "do" is only what they physically do, with no dialogue in it at all.',
    });
  }
  if (ATTRIBUTION.test(say)) {
    out.push({
      code: "attribution_in_speech",
      instruction:
        'Your "say" field began with a name and a colon. You ARE that character — write only the words they speak, with no name in front of them.',
    });
  }
  if (STAGE_IN_SPEECH.test(say)) {
    out.push({
      code: "narration_in_speech",
      instruction:
        'Your "say" field contained an action in asterisks or brackets. Spoken words only in "say"; anything they do belongs in "do".',
    });
  }
  // Two attributions, or a quoted line inside speech, means the reply played
  // out an exchange instead of one beat.
  if (QUOTED.test(say) && ATTRIBUTION.test(say)) {
    out.push({
      code: "multiple_turns",
      instruction:
        "You wrote more than one turn. Give ONE line from ONE character and stop, so the player can answer.",
    });
  }
  if (opts.withinBudget === false) {
    out.push({
      code: "too_long",
      instruction: "That was too long. Say the same thing in ONE short sentence.",
    });
  }
  return out;
}

/** The corrective instruction for a retry: what was wrong, then the shape. */
export function repairAsk(found: ShapeProblem[]): string {
  const lines = found.map((p) => `- ${p.instruction}`).join("\n");
  return `${lines}\n\nSend the same beat again, corrected, as the same JSON object and nothing else.`;
}

/** Quote pairs, for lifting a quotation out of a stage direction. */
const QUOTE_PAIRS: Array<[string, string]> = [
  ['"', '"'],
  ["“", "”"],
  ["«", "»"],
  ["「", "」"],
];

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Quoted spans in `text`, and the text with them removed. */
function extractQuoted(text: string): { quoted: string[]; rest: string } {
  const quoted: string[] = [];
  let rest = text;
  for (const [open, close] of QUOTE_PAIRS) {
    const pattern = new RegExp(`${escapeRe(open)}([^${escapeRe(close)}]+)${escapeRe(close)}`, "g");
    rest = rest.replace(pattern, (_m, inner: string) => {
      quoted.push(inner.trim());
      return " ";
    });
  }
  return { quoted, rest };
}

/** Tidy what is left of a stage direction after something is lifted out of it.
 *
 *  "María frunce el ceño y dice,  mientras coloca el folleto." still reads as
 *  a sentence with a hole in it, so the dangling speech verb goes too. Only
 *  punctuation is language-independent; that is deliberate, because a
 *  per-language list of speech verbs would be six lists that drift. */
function tidy(text: string): string {
  const cleaned = text
    .replace(/\s+/g, " ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/[,;:]\s*(?=[,.;:])/g, "")
    .replace(/[\s,;:]+$/g, "")
    .replace(/^[\s,;:.]+/g, "")
    .trim();
  // Measured in words, and only ever applied to a residue something was just
  // lifted out of: in that position a one- or two-word remainder is the speech
  // verb it was attached to, in every language, where a real direction ("she
  // looks up from the screen") is a clause.
  return cleaned.split(/\s+/).filter(Boolean).length < 3 ? "" : cleaned;
}

/**
 * Put a reply back into its own shape, structurally — layer 3.
 *
 * Runs on every reply, retried or not, because a retry is a chance rather
 * than a guarantee and the beat has to render either way. Each repair is the
 * inverse of a rule in [`problems`]:
 *
 * - dialogue quoted inside `do` is lifted into `say` (or dropped as a
 *   duplicate when `say` already has it), and the seam closed;
 * - a `Name:` prefix on `say` is removed;
 * - an asterisked or bracketed action inside `say` is MOVED to `do` rather
 *   than deleted — it is real information in the wrong field.
 */
export function repair(reply: CharacterReply): CharacterReply {
  let say = reply.say;
  let did = reply.did;

  // 1. Dialogue that ended up in the direction.
  if (did.trim() !== "") {
    const { quoted, rest } = extractQuoted(did);
    if (quoted.length > 0) {
      if (say.trim() === "") say = quoted.join(" ");
      did = tidy(rest);
    }
  }

  // 2. A script's speaker prefix. Same bound as ATTRIBUTION — a repair that
  //    is greedier than the check would eat the first clause of a good line.
  say = say.replace(/^\s*\p{Lu}[\p{L}.'-]{0,15}(?: \p{L}[\p{L}.'-]{0,15})?:\s*/u, "").trim();

  // 3. Stage directions wearing speech. Moved, not deleted.
  const lifted: string[] = [];
  say = say
    .replace(/\*([^*]+)\*/g, (_m, inner: string) => {
      lifted.push(inner.trim());
      return " ";
    })
    .replace(/\(([^)]{2,})\)/g, (_m, inner: string) => {
      lifted.push(inner.trim());
      return " ";
    });
  say = say.replace(/\s+/g, " ").replace(/\s+([,.;:!?])/g, "$1").trim();
  if (lifted.length > 0) {
    did = [did.trim(), ...lifted].filter(Boolean).join("; ");
  }

  return { ...reply, say, did };
}

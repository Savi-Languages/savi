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

import { GESTURE_MAX_WORDS } from "./character";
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
  /** A stage direction that REPORTS speech instead of describing a body. */
  | "reported_speech"
  /** The gesture names its own actor — the mark of a narrated sentence. */
  | "named_actor"
  /** The gesture is a sentence, not a phrase. */
  | "gesture_too_long"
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
const ATTRIBUTION =
  /(^|\n)\s*\p{Lu}[\p{L}.'-]{0,15}(?: \p{L}[\p{L}.'-]{0,15})?:\s/u;

/** Every quote pair a model uses for dialogue. Apostrophes are excluded on
 *  purpose — `l'avion` is not a quotation. */
const QUOTED = /["“”«»「」]/u;

/** `*action*` or a parenthetical aside. Both are stage directions wearing
 *  speech, and both have a field of their own to go in. */
const STAGE_IN_SPEECH = /\*[^*]+\*|\([^)]{2,}\)/u;

/**
 * The alternation lists behind the three speech detectors below.
 *
 * Lists rather than one long literal only because a 403-character regex does
 * not fit a line and cannot be wrapped: a regex literal takes no
 * continuation. `new RegExp` builds the identical pattern — asserted in
 * shape.test.ts, which compares `.source` and `.flags` against the literals
 * these replaced.
 */
const SPEECH_VERBS = [
  "say",
  "says",
  "said",
  "saying",
  "ask",
  "asks",
  "asked",
  "asking",
  "tell",
  "tells",
  "told",
  "telling",
  "explain",
  "explains",
  "explained",
  "explaining",
  "repeat",
  "repeats",
  "repeated",
  "repeating",
  "reply",
  "replies",
  "replied",
  "replying",
  "answer",
  "answers",
  "answered",
  "answering",
  "mention",
  "mentions",
  "mentioned",
  "mentioning",
  "add",
  "adds",
  "added",
  "adding",
  "state",
  "states",
  "stated",
  "stating",
  "insist",
  "insists",
  "insisted",
  "insisting",
  "emphasise",
  "emphasises",
  "emphasize",
  "emphasizes",
  "emphasizing",
  "emphasising",
];

/** Words that open a reported clause: "repeats THAT you must wait". */
const CLAUSE_OPENERS = [
  "that",
  "if",
  "whether",
  "what",
  "whats",
  "where",
  "when",
  "why",
  "who",
  "whom",
  "whose",
  "which",
  "how",
];

/** After `to`, these mean a noun phrase follows, not an infinitive. */
const NOT_AN_INFINITIVE = [
  "the",
  "a",
  "an",
  "his",
  "her",
  "their",
  "its",
  "my",
  "your",
  "our",
  "one",
  "another",
  "each",
  "both",
];

/** Nouns that name a speech act, so a gesture holding one is reporting it. */
const SPEECH_OBJECTS = [
  "instruction",
  "instructions",
  "question",
  "questions",
  "explanation",
  "warning",
  "apology",
  "greeting",
  "remark",
  "remarks",
  "comment",
  "comments",
  "announcement",
  "words",
  "sentence",
  "phrase",
];

/** Verbs that CAN report speech. Necessary evidence, never sufficient.
 *
 *  An earlier version treated a hit here as proof and deleted the clause,
 *  on a comment claiming these were "only verbs whose object IS an
 *  utterance". That was simply false — they are verbs that *can* take one —
 *  and it destroyed five legitimate directions out of five:
 *
 *    repeats his hand-pointing · answers with a nod · adds a stamp to the
 *    form · states the form on the counter · repeats the gesture
 *
 *  Every one of those is a body doing something. See [`reportsSpeech`]. */
export const SPEECH_VERB = new RegExp(`\\b(${SPEECH_VERBS.join("|")})\\b`, "i");

/** What turns a speech verb into reported speech: a clause it introduces.
 *
 *  "explains THAT you should…", "asks IF you need…", "tells him TO wait",
 *  "asking WHAT's happening". The wh-words belong here for the same reason
 *  the others do — they are the closed class English uses to hang a reported
 *  clause off a verb of speaking — and leaving them out is what let "María
 *  knocks on your door, asking what's happening" through.
 *
 *  This is the grammar of reporting an utterance, and a body cannot do it —
 *  you cannot point that something, or nod whether.
 *
 *  The `to` arm excludes determiners, or it swallows every prepositional
 *  phrase in the language: "adds a stamp TO THE form" is a hand doing
 *  something, and reading it as an infinitive deleted it. */
export const REPORTING_CLAUSE = new RegExp(
  `\\b(${CLAUSE_OPENERS.join("|")})\\b` +
    `|\\bto\\s+(?!${NOT_AN_INFINITIVE.join("|")})\\p{Ll}+\\b`,
  "u",
);

/** Or an object that is ITSELF an utterance.
 *
 *  "repeats the INSTRUCTION" reports speech; "repeats the GESTURE" does not,
 *  and the only thing separating them is the noun.
 *
 *  Every entry is a thing that exists ONLY as speech. That bar is the whole
 *  point, and the first version of this list missed it — it held `name`,
 *  `address`, `price`, `number`, `details`, which is the verb list's own
 *  mistake one level down: things that CAN be uttered and are just as often
 *  written on a form. Paired with `adds`, each one deleted a hand doing
 *  paperwork:
 *
 *    adds the number to the form · adds the price to the total · adds her
 *    name to the list · adds the details to the record
 *
 *  `answer` and `offer` went the same way — an answer can be written in a
 *  box. Two "can be speech" signals multiplied together are still not proof;
 *  what makes the pair work is that each half is certain on its own. */
export const SPEECH_OBJECT = new RegExp(
  `\\b(${SPEECH_OBJECTS.join("|")})\\b`,
  "i",
);

function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

/** Does the gesture name the character performing it?
 *
 *  A stage direction for your own body has no subject — everyone knows who it
 *  is. So a gesture containing the speaker's own name is not a gesture; it is
 *  a sentence about them, which is what narrating looks like, and a narrator
 *  reaches for what was said. Matching the NAME rather than a part of speech
 *  keeps it language-independent: no verb list, no noun bank. */
export function namesOwnActor(gesture: string, speakerName: string): boolean {
  return ownName(gesture, speakerName) !== null;
}

/** Where a gesture names its own actor, if it does.
 *
 *  Two different faults wear the same name. As the FIRST word — "María hands
 *  the form over" — it is narration: a sentence about her, with the gesture
 *  hiding inside it. Anywhere else — "reaches toward Martín's shoulder",
 *  written by Martín — it is somebody else's gesture: nobody reaches for
 *  their own shoulder by name, so a character who wrote that has slipped
 *  into another character's shoes. Observed live, in a scene where Martín's
 *  spawn answered as the neighbour. Both are caught; the repair differs. */
export function ownName(
  gesture: string,
  speakerName: string,
): "subject" | "mention" | null {
  const name = speakerName.trim();
  if (name.length < 2) return null;
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!new RegExp(`(?<!\\p{L})${esc}(?!\\p{L})`, "iu").test(gesture))
    return null;
  const first = gesture.trim().split(/\s+/)[0] ?? "";
  return first.replace(/[^\p{L}]/gu, "").toLowerCase() === name.toLowerCase()
    ? "subject"
    : "mention";
}

/** Where one clause of a stage direction ends and the next begins. */
const CLAUSE = /,\s*(?![^(]*\))|\s+and\s+/;

/**
 * Split reported speech out of a line of prose.
 *
 * Shared by the gesture repair and the NARRATOR's, because the failure is the
 * same on both sides: "María knocks on your door, asking what's happening"
 * delivers her line as English prose, so it is never spoken in the target
 * language, never glossed, and never counted — and the surprise of the reply
 * is gone before the reply exists.
 *
 * Returns what survives and what was taken, because the caller cares about
 * both: the orchestrator can look at the removed clause, find the character
 * named in it, and route them in to actually say the thing.
 */
export function stripReportedSpeech(text: string): {
  kept: string;
  removed: string[];
} {
  if (text.trim() === "" || !reportsSpeech(text))
    return { kept: text, removed: [] };
  const removed: string[] = [];
  const kept: string[] = [];
  for (const clause of text.split(CLAUSE)) {
    if (clause.trim() === "") continue;
    (reportsSpeech(clause) ? removed : kept).push(clause.trim());
  }
  return { kept: tidy(kept.join(", ")), removed };
}

/**
 * Does this clause REPORT speech, rather than merely contain a verb that
 * sometimes does?
 *
 * Both halves are required: a verb of speaking, AND either the grammar of
 * reporting (a `that`/`if`/`whether`/`to`-clause) or an object that is made
 * of words. That is what separates "repeats the instruction" from "repeats
 * his hand-pointing" — the verb is identical and the noun is the whole
 * difference.
 *
 * Still English-only, and still word lists; what changed is that it now
 * needs two independent signals instead of one, and that each list holds only
 * members that are certain on their own — because the cost of a false
 * positive here is a deleted clause the learner never sees.
 */
export function reportsSpeech(clause: string): boolean {
  if (!SPEECH_VERB.test(clause)) return false;
  return REPORTING_CLAUSE.test(clause) || SPEECH_OBJECT.test(clause);
}

export interface ShapeOptions {
  /** Whether the line is within the brevity budget. Passed in rather than
   *  measured here so this module stays about SHAPE, and so one retry can fix
   *  a beat that is both misshapen and too long. */
  withinBudget?: boolean;
  /** This character's own name, for the `named_actor` check. */
  speakerName?: string;
}

/**
 * Every way this reply breaks the contract. Empty means it is well-formed.
 *
 * Deliberately conservative: each rule matches a pattern that is *never*
 * legitimate in the field it was found in. A false positive costs a wasted
 * round trip and, worse, teaches the model to mangle a line that was fine.
 */
export function problems(
  reply: CharacterReply,
  opts: ShapeOptions = {},
): ShapeProblem[] {
  const out: ShapeProblem[] = [];
  const say = reply.say.trim();
  const did = reply.did.trim();

  if (QUOTED.test(did)) {
    out.push({
      code: "dialogue_in_action",
      instruction:
        'Your "do" field contained spoken words in quotation marks. ' +
        'Everything the character SAYS goes in "say", unquoted. "do" is ' +
        "only what they physically do, with no dialogue in it at all.",
    });
  }
  if (ATTRIBUTION.test(say)) {
    out.push({
      code: "attribution_in_speech",
      instruction:
        'Your "say" field began with a name and a colon. You ARE that ' +
        "character — write only the words they speak, with no name in " +
        "front of them.",
    });
  }
  if (STAGE_IN_SPEECH.test(say)) {
    out.push({
      code: "narration_in_speech",
      instruction:
        'Your "say" field contained an action in asterisks or brackets. ' +
        'Spoken words only in "say"; anything they do belongs in "do".',
    });
  }
  // Two attributions, or a quoted line inside speech, means the reply played
  // out an exchange instead of one beat.
  if (QUOTED.test(say) && ATTRIBUTION.test(say)) {
    out.push({
      code: "multiple_turns",
      instruction:
        "You wrote more than one turn. Give ONE line from ONE character and " +
        "stop, so the player can answer.",
    });
  }
  if (reportsSpeech(did)) {
    out.push({
      code: "reported_speech",
      instruction:
        'Your "do" field described what is said — "repeats the instruction", ' +
        '"explains the price", "asks if…". That is speech, and it belongs ' +
        'in "say", once. Describe only what the body does: hands something ' +
        "over, looks up, points, frowns. If a clause contains a verb of " +
        "speaking, delete the whole clause.",
    });
  }
  // The two checks that enforce the SHAPE the prompt asks for, rather than
  // blacklisting what it must not contain. A gesture is "a verb phrase with no
  // subject, at most N words"; these are the two halves of that, and both are
  // language-independent — no verb list, no noun bank. They also happen to
  // catch the failure that prompted them twice over: "María asks you to hand
  // over any form of identification and the required documents for the
  // procedure" names its actor AND runs to sixteen words.
  if (opts.speakerName && ownName(did, opts.speakerName) !== null) {
    out.push({
      code: "named_actor",
      instruction:
        ownName(did, opts.speakerName) === "subject"
          ? 'Your "gesture" named you. Nobody else could be doing it, so a ' +
            "name there means you have written a sentence about yourself " +
            "instead of an action: drop the name and give the verb phrase " +
            'alone — "looks up", "hands over the form".'
          : `Your "gesture" mentions ${opts.speakerName} — but you ARE ` +
            `${opts.speakerName}. A body does not reach for its own ` +
            `shoulder by name. You have answered as somebody else. Answer ` +
            `again as ${opts.speakerName}, from inside their situation: ` +
            `what ${opts.speakerName} says, and what ${opts.speakerName}'s ` +
            `body does.`,
    });
  }
  if (wordCount(did) > GESTURE_MAX_WORDS) {
    out.push({
      code: "gesture_too_long",
      instruction:
        `Your "gesture" was a sentence. It is a phrase — at most ` +
        `${GESTURE_MAX_WORDS} words, one thing the body does, no subject.`,
    });
  }
  if (opts.withinBudget === false) {
    out.push({
      code: "too_long",
      instruction:
        "That was too long. Say the same thing in ONE short sentence.",
    });
  }
  return out;
}

/** The corrective instruction for a retry: what was wrong, then the shape. */
export function repairAsk(found: ShapeProblem[]): string {
  const lines = found.map((p) => `- ${p.instruction}`).join("\n");
  return (
    `${lines}\n\nSend the same beat again, corrected, as the same JSON ` +
    `object and nothing else.`
  );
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
    const pattern = new RegExp(
      `${escapeRe(open)}([^${escapeRe(close)}]+)${escapeRe(close)}`,
      "g",
    );
    rest = rest.replace(pattern, (_m, inner: string) => {
      quoted.push(inner.trim());
      return " ";
    });
  }
  return { quoted, rest };
}

/** Close the seam left by a clause that was lifted out.
 *
 *  Punctuation only. This used to also drop a result under three words, as a
 *  proxy for "what is left is just the speech verb" — but a proxy is what it
 *  was, and it deleted "turns away" along with the stub it was aiming at.
 *  Both callers now remove that stub by CLAUSE, which is the thing itself
 *  rather than a guess at its length, so the guard is gone. */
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
  return cleaned;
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
export function repair(
  reply: CharacterReply,
  opts: ShapeOptions = {},
): CharacterReply {
  let say = reply.say;
  let did = reply.did;

  // 1. Dialogue that ended up in the direction.
  if (did.trim() !== "") {
    const { quoted, rest } = extractQuoted(did);
    if (quoted.length > 0) {
      if (say.trim() === "") say = quoted.join(" ");
      // "she says \"X\" and turns away" leaves "she says and turns away" — a
      // speech verb with nothing left to report, because what it reported has
      // just been lifted out. Dropped at CLAUSE level so the rest of the
      // direction survives; bounded to three words so it can only ever be the
      // stub, never a real clause that happens to contain the verb.
      const kept = rest.split(CLAUSE).filter((c) => {
        const words = c.trim().split(/\s+/).filter(Boolean);
        return words.length > 0 && !(words.length <= 3 && SPEECH_VERB.test(c));
      });
      // No word-count guard: the clause filter above already removed the stub
      // it existed for, and applied on top it deleted "turns away" — the
      // surviving half of the direction.
      did = tidy(kept.join(", "));
    }
  }

  // 2a. The gesture naming its own actor. As the subject, stripping the name
  //     leaves the verb phrase that was hiding inside the sentence — and when
  //     the sentence was reported speech, step 3 then removes what is left of
  //     it. As a MENTION, it is not this character's gesture at all, and there
  //     is nothing to salvage: it goes. (The line stays — it may be wrong the
  //     same way, but that is not something a regex can know, and the retry
  //     was its chance.)
  if (opts.speakerName) {
    const where = ownName(did, opts.speakerName);
    if (where === "subject") did = did.trim().split(/\s+/).slice(1).join(" ");
    else if (where === "mention") did = "";
  }

  // 2. A script's speaker prefix. Same bound as ATTRIBUTION — a repair that
  //    is greedier than the check would eat the first clause of a good line.
  say = say
    .replace(/^\s*\p{Lu}[\p{L}.'-]{0,15}(?: \p{L}[\p{L}.'-]{0,15})?:\s*/u, "")
    .trim();

  // 3. Reported speech in the direction. DELETED, not moved: there is
  //    nowhere for it to go — the utterance itself is in `say`, and this is a
  //    second-hand copy of it. The clause goes; the rest of the direction,
  //    which usually does describe a body, stays.
  if (did.trim() !== "" && reportsSpeech(did)) {
    const kept = did
      .split(CLAUSE)
      .filter((clause) => clause.trim() !== "" && !reportsSpeech(clause));
    did = tidy(kept.join(", "));
  }

  // 4. Stage directions wearing speech. Moved, not deleted.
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
  say = say
    .replace(/\s+/g, " ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .trim();
  if (lifted.length > 0) {
    did = [did.trim(), ...lifted].filter(Boolean).join("; ");
  }

  return { ...reply, say, did };
}

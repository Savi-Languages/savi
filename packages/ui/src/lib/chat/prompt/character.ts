// One character, spawned fresh for one beat.
//
// The character has no memory between calls, so everything that makes them
// *them* is re-sent every time: the persona sheet verbatim, then the transcript
// of what THIS character has personally witnessed, then the new input. Nothing
// else. If it is not in this prompt, the character does not know it — which is
// the point, and why `cast.spawnBriefFor` is the only source of the transcript.
//
// The reply is JSON rather than a bare line so `say` (target language,
// brevity-budgeted) can be measured separately from `gesture` (the body, which
// renders in the narration language).
//
// That second field was called `do` and described by what it must NOT contain
// — no dialogue, no quotation marks, no summarising what is said. Four
// prohibitions, and models kept writing "María asks you to hand over any form
// of identification and the required documents for the procedure" anyway. The
// name was the problem: `do` means "what happens", which is narration's own
// question, and a free-text field called that gets a sentence. A sentence
// about a character reaches for what they said.
//
// So the field is `gesture` and is specified by its SHAPE — one verb phrase,
// no subject, at most GESTURE_MAX_WORDS words — with the prohibitions falling
// out of it rather than being listed. You cannot gesture that somebody asked
// you for documents.

import { asRecord, asText, parseLlmJson } from "../../llmJson";
import type { CharacterSpawn } from "../cast";
import type { LlmRequest } from "../llm";
import type { PersonaSheet } from "../types";
import { sceneLog } from "../ledger";
import {
  BREVITY_RULE,
  JSON_ONLY_RULE,
  KNOWLEDGE_RULE,
  MOVE_FORWARD_RULE,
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
 *  So this is a COST bound with enough headroom that thinking cannot starve the
 *  answer. Brevity is enforced where it can actually be enforced: by measuring
 *  the reply (see brevity.ts), which no model can talk its way past.
 */
export const BEAT_MAX_TOKENS = 900;

/** Longest a gesture may be, in words.
 *
 *  A gesture is a phrase; a sentence is what narration looks like, and a
 *  narrator reaches for what was said. Generous enough for a compound body
 *  beat ("points at the sign then turns back to the screen"), tight enough
 *  that reported speech cannot fit — it has a proposition to carry, and the
 *  one that prompted this ran to sixteen words. */
export const GESTURE_MAX_WORDS = 12;

export interface CharacterPromptInput {
  spawn: CharacterSpawn;
  targetLangName: string;
  narrationLangName: string;
  /** What just happened, as this character heard it. */
  input: string;
  /** DEPRECATED and no longer sent. Kept so the field's absence is a
   *  decision on the record rather than a deletion nobody can find.
   *
   *  The planner writes one intent per beat and the loop reads
   *  `beats[turn].intent` — a script indexed by turn NUMBER, not by what has
   *  actually happened. When the learner moves faster than the plan, the plan
   *  is behind, and a character told "where this moment is going" performs a
   *  beat the conversation already passed. That is what produced an official
   *  who asked "¿Necesita ayuda?", was told the passport was missing, and
   *  answered "¿Todo bien? ¿Necesita asistencia para reportar la pérdida?" —
   *  beat two, delivered on schedule, to someone who had already answered it.
   *
   *  The plan still shapes the scene: the NARRATOR holds it, and the narrator
   *  is the one deciding who speaks and what the world does. A character's
   *  job is smaller and more human — react to what was just said. */
  intent?: never;
  /** Everyone in the scene, so the ledger can name them. */
  cast?: PersonaSheet[];
  /** The learner's vocabulary for this situation — the scene's lexicon, with
   *  what has already landed removed. Offered as a REGISTER, never a list to
   *  work through: the instruction is "when you reach for a word and one of
   *  these says it, use that one", and a word that does not fit the line is
   *  meant to be ignored. See coverage.ts for why this stopped being three. */
  steer?: string[];
  /** The one register word the orchestrator judged this moment gives this
   *  character a reason to say. Optional; a nudge with a reason behind it,
   *  where the register alone was thirty words and no reason. */
  focus?: string;
}

/**
 * The reply spec, with each field's LANGUAGE stated on the field itself.
 *
 * Language drift in structured output is a documented, systematic failure —
 * a model that has been told "narration is in English" at the top of a prompt
 * will still write a Spanish stage direction, because by the time it is
 * filling in `do` the constraint is a paragraph away and the field is not
 * labelled with it. Anthropic's prompting guidance is to separate kinds of
 * content with XML tags and to pin format with examples; this is the first
 * half of that, and [`EXAMPLES`] is the second.
 *
 * Stated per field, and the second field is stated by its SHAPE rather than
 * by a list of what it must not hold — see the module comment.
 */
function outputFormat(
  targetLangName: string,
  narrationLangName: string,
): string {
  return `<output_format>
Reply with ONE JSON object and nothing else:

{"say": "…", "gesture": "…", "when": "before" | "after"}

  "say"      — the words YOU speak out loud, as this character.
               Written in ${targetLangName}. ONLY ${targetLangName}.
               Never ${narrationLangName}.
               Never the player's line. You are the person they are talking
               TO: if a sentence would make sense coming from them, it is
               not yours.

  "gesture"  — ONE thing your body does, as a verb phrase with NO SUBJECT.
               You are the only person it could be, so naming yourself is the
               sign you have stopped acting and started narrating.

                 "looks up from the screen"
                 "hands over a form"
                 "points at the sign behind her"

               A phrase, never a sentence: at most ${GESTURE_MAX_WORDS} words.
               Written in ${narrationLangName}, and never ${targetLangName} —
               not one word of it, not even a word you just said.
               "you"/"your" in a gesture is always the PLAYER. You are
               "his"/"her": "points at his own door", never "your door", when
               the door is yours.
               Empty is fine and common — most beats are just a line.

  "when"     — "before" if you do it before speaking, "after" if after.
</output_format>`;
}

/**
 * Worked examples, which the guidance calls the most reliable format lever.
 *
 * Deliberately SCHEMATIC rather than written out in a language. The pair of
 * languages varies per learner, so a Spanish example in front of a Japanese
 * scene would plant exactly the drift it was meant to prevent. What an example
 * has to teach here is not vocabulary — the transcript above is full of real
 * target-language text — it is which field takes which kind of content, and
 * that is language-independent.
 *
 * Three correct and two wrong, per "cover edge cases and vary enough that
 * Claude doesn't pick up unintended patterns". Both wrong ones are failures
 * observed in real scenes, each with the reason attached: a rejected example
 * with no explanation teaches the shape without the rule.
 */
const EXAMPLES = `<examples>
<example note="ordinary reply, with a small action after it">
{"say": "<one short line, in the language you speak>", "gesture": "<verb \
phrase, no subject>", "when": "after"}
</example>

<example note="you check something first, then answer">
{"say": "<your answer, in the language you speak>", "gesture": "<verb phrase, \
no subject>", "when": "before"}
</example>

<example note="you only speak — no action at all">
{"say": "<one short line, in the language you speak>", "gesture": "", "when": \
"after"}
</example>

<example note="WRONG — a sentence, with a subject, narrating instead of acting">
{"say": "", "gesture": "<name> asks you to hand over your documents"}
Why this is wrong: it names its own actor, and it is a sentence. That is what
narrating looks like — and a narrator reaches for what was SAID. A gesture has
no subject and no speech in it. The line goes in "say"; the gesture is the body
alone, if there is a body beat at all.
</example>

<example note="WRONG — you said the player's line">
{"say": "<a request only the player would make, e.g. asking for the help YOU \
are there to give>", "gesture": ""}
Why this is wrong: you are the person they came to. Their half of the
exchange is theirs to speak, even when the designer's note describes it.
</example>

<example note="WRONG — the gesture written in the language you speak">
{"say": "<one short line>", "gesture": "<a verb phrase, in the language you \
speak>"}
Why this is wrong: the gesture is scaffolding for the learner and is always in
the narration language. Speaking is the exercise; scaffolding is not.
</example>
</examples>`;

export function buildCharacterPrompt(input: CharacterPromptInput): LlmRequest {
  const { persona, transcript } = input.spawn;

  // Everything that is the SAME on every turn of this character's scene —
  // who they are, the rules, the reply shape, the worked examples — is the
  // system message, and everything that changes turn to turn is the user
  // message. That split is prompt hygiene on its own (stable framing first,
  // volatile content last is what the guidance recommends), and it is also
  // exactly what prompt caching needs: a provider caches a PREFIX, so the
  // reply shape and examples were uncacheable for as long as they sat below
  // the transcript. Measured: the system message alone was 549 tokens,
  // under Anthropic's 1024 minimum; with the format and examples in it,
  // ~1300. That prefix is now read from cache from the second beat on, and
  // OpenAI-compatible providers cache the same prefix automatically.
  const system = `${rules(
    `You are ${persona.name}, ${persona.role}. You speak: ${persona.voice}. ` +
      `You know: ${persona.knows}. You want: ${persona.wants}.`,
    `You are a real person in a real moment, not a language teacher and not ` +
      `a narrator.`,
    languageRule(input.targetLangName, input.narrationLangName),
    ONE_BEAT_RULE,
    BREVITY_RULE,
    NEVER_WRITE_PLAYER_RULE,
    NO_COACHING_RULE,
    MOVE_FORWARD_RULE,
    // The gesture is a body, not a narrator: what you say goes in "say".
    NO_REPORTED_SPEECH_RULE,
    KNOWLEDGE_RULE,
    JSON_ONLY_RULE,
  )}

${outputFormat(input.targetLangName, input.narrationLangName)}

${EXAMPLES}`;

  // A register, not a checklist. "Work these in if they fit" was three words
  // picked blind against a line the model was about to write anyway, with a
  // strong permission to skip them — so they were skipped, every turn. This
  // is the whole situational vocabulary, framed as the words this person
  // would use here: a word gets used because it fit the line, not because
  // the line was bent around it.
  //
  // Measured on a real scene, the register alone landed one word in nine lines:
  // "when you would naturally reach for a word" only ever swaps a synonym in,
  // and most of these words are not synonyms for anything — they are ANGLES
  // (`riesgo`, `medida`, `cubrir`) that the line has to be about. So: aim for
  // one per line, and the orchestrator, having read the moment, names the one
  // that fits it.
  const rest = (input.steer ?? []).filter((w) => w !== input.focus);
  const theRest =
    rest.length > 0 ? `\n\nThe rest of your register: ${rest.join(", ")}` : "";
  const steer =
    input.steer && input.steer.length > 0
      ? `\
\n\n<vocabulary>\nWords the person you are talking to is practising. All of \
them belong in this situation.${
          input.focus
            ? `\n\nThe one this moment calls for: ${input.focus}. Say what ` +
              `you were going to say in a way that uses it, if that is at ` +
              `all natural.`
            : ""
        }${theRest}\
\n\nAim to use one of these in each line — choose the angle that lets you, \
since these are the words this situation is made of. Never bend a line to fit \
one in: a sentence that sounds like a vocabulary exercise is worse than one \
that uses none of them.\n</vocabulary>`
      : "";

  // ONE chronology. This was two blocks — a prose transcript and a separate
  // state ledger — which printed every gesture twice, once as a parenthetical
  // and once as a row. What does the work is that a gesture gets its OWN row
  // rather than hiding inside a line, and that the block is framed as what is
  // true; neither needs a second copy of the conversation. See ledger.ts.
  const log = sceneLog(
    transcript,
    input.cast ?? [persona],
    persona.id,
    transcript.length - 1,
    {
      perspective: input.narrationLangName === "English",
    },
  );

  const user = `<scene_so_far>
${log === "" ? "(nothing yet)" : log}

Everything you have witnessed, in order — what was said AND what was done.
This is what is TRUE right now: who is holding what, what has been handed
over, what is where. Do not contradict it, and do not invent an object that is
not in it — if nobody has produced a mop, there is no mop.
</scene_so_far>

<just_now>
${input.input}
</just_now>${steer}`;

  return {
    label: `character:${persona.id}`,
    profile: "fast",
    maxTokens: BEAT_MAX_TOKENS,
    messages: [
      // The cache breakpoint. Marked here rather than decided by the cloud,
      // because only the client knows this prompt repeats every turn — the
      // planner's does not, and caching it would be a write nobody reads.
      { role: "system", content: system, cache: true },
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
export function withRepairAsk(
  req: LlmRequest,
  previous: string,
  ask: string,
): LlmRequest {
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
    // `gesture` is what the prompt asks for; `do`/`did` are what saved
    // scenes and stubborn models still send.
    const did = asText(o.gesture) ?? asText(o.do) ?? asText(o.did) ?? "";
    // Anything that is not recognisably "before" reads as after — the order
    // this rendered in before the field existed, and the commoner one.
    const didFirst = (asText(o.when) ?? "")
      .trim()
      .toLowerCase()
      .startsWith("before");
    return say === "" && did === "" ? null : { say, did, didFirst };
  });
  if (parsed) return parsed;

  // Deliberate asymmetry with the scene brief, which fails hard: a roleplay
  // line that came back as prose instead of JSON is still a usable line, and
  // throwing the scene's momentum away over punctuation would be worse than
  // taking the model at its word.
  const prose = text
    .replace(/^```(?:json)?/i, "")
    .replace(/```$/, "")
    .trim();
  if (prose === "") return null;
  // ...but only PROSE. A reply that is valid JSON and simply had nothing in
  // it has already failed on its own terms; treating it as a line would put
  // `{"say":"","do":""}` on screen as dialogue and speak it aloud.
  try {
    JSON.parse(prose);
    return null;
  } catch {
    // Nor JSON that broke off — a reply cut short by the token budget.
    // `{"say": "Hola, ¿qué tal? Bienvenido a la ofi` used to fall through to
    // here and be displayed, spoken and recorded as dialogue, braces and
    // all. What it was saying is still worth having, up to the last sentence
    // it finished.
    if (/^\s*[{[]/.test(prose) || /"(?:say|gesture|do|did)"\s*:/.test(prose)) {
      const say = completeSentences(partialString(prose, "say"));
      return say === "" ? null : { say, did: "", didFirst: false };
    }
    return { say: prose, did: "", didFirst: false };
  }
}

/** The value of `"key": "…` in JSON that may stop mid-string. */
function partialString(text: string, key: string): string {
  const m = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)`, "u").exec(
    text,
  );
  if (!m) return "";
  const raw = m[1].replace(/\\$/u, "");
  try {
    return JSON.parse(`"${raw}"`) as string;
  } catch {
    return raw;
  }
}

/** Up to the end of the last sentence that actually ended. */
function completeSentences(text: string): string {
  const m = /^[\s\S]*[.!?。！？…]["'\u201d\u2019)\]」』]?/u.exec(text.trim());
  return m ? m[0].trim() : "";
}

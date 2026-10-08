// The planner: one call that turns a pile of due vocabulary into a scene.
//
// This is the part that makes SV-10 not a chat wrapper. Left to itself a model
// asked to "use these words" either ignores most of them or writes a stilted
// vocabulary drill. Committing FIRST to a setting, a goal, a cast and a
// per-beat word plan — and only then running the turn loop against that
// commitment — is what lets coverage be steered rather than hoped for.
//
// The pool handed over is deliberately much larger than one scene can use, so
// the planner can pick words that cohere naturally instead of forcing a scene
// to contain both "customs officer" and "aubergine". Nothing is quota'd: a
// scene that uses eleven words well beats one that jams in thirty.

import { asArray, asRecord, asText, parseLlmJson } from "../../llmJson";
import type { LlmRequest } from "../llm";
import { withinBudget } from "../brevity";
import type { BeatBudget } from "../brevity";
import {
  SECOND_PERSON_RULE,
  scaffoldLanguageRule,
  toSecondPerson,
} from "./person";
import type {
  PersonaSheet,
  PlannedBeat,
  SceneBrief,
  TargetWord,
} from "../types";
import { NARRATOR, PLAYER } from "../types";
import {
  HONEST_CONSEQUENCES_RULE,
  JSON_ONLY_RULE,
  NEVER_WRITE_PLAYER_RULE,
  NO_COACHING_RULE,
  languageRule,
  rules,
} from "./rules";

/** How many NPCs a scene should aim for. Encouraged, not enforced: a market
 *  haggle wants one person and an airport counter might want three, and a hard
 *  cap would make the planner cut a character the scene needs. */
export const SOFT_NPC_CAP = 5;

/**
 * Completion budget for a brief, and the largest one in the feature.
 *
 * It has to be, because `max_tokens` bounds THINKING plus answer on a
 * reasoning model (docs/cloud-api/post-ai-chat.md), and the planner is both
 * the biggest answer here — a title, a setting, a goal, an opening, up to
 * `SOFT_NPC_CAP` full persona sheets, the beats and a 15-30 word lexicon, call
 * it ~900 tokens of JSON — and the hardest think. At 2500 a real session came
 * back cut off mid-beat after 1622 characters: ~480 tokens of answer, so
 * ~2000 went to reasoning, and the ceiling deleted the rest of the scene.
 *
 * 6000 gives the reasoning ~5x the answer's size before it can starve it,
 * which is the margin `BEAT_MAX_TOKENS` and `ORCHESTRATOR_MAX_TOKENS` already
 * carry for far smaller answers. It is a COST bound with room to spare, not a
 * length control — brevity is enforced by the layers that measure the reply
 * (`goalWithinBudget` here, `brevity.ts` for lines), which is the only kind
 * that works on a model whose thinking is not ours to see. The cloud's
 * `MAX_TOKENS_CAP` sits above it at 8192, as a guard rail should.
 */
export const PLANNER_MAX_TOKENS = 6000;

export interface PlannerInput {
  targetLangName: string;
  narrationLangName: string;
  /** The candidate pool — far more than one scene can use. */
  pool: TargetWord[];
  /** A steer from the learner ("something at a pharmacy"), or null. */
  request?: string | null;
  /** For a continuation: what has already happened. */
  previous?: {
    brief: SceneBrief;
    recentTranscript: string;
    covered: string[];
    /** The goal is still in play — the scene only ran out of words. Write
     *  fresh beats and fresh vocabulary toward the goal that is already
     *  there, not a new one. */
    keepGoal?: boolean;
  } | null;
}

function poolLines(pool: TargetWord[]): string {
  return pool
    .map((w) => {
      const elicit = w.direction === "production" ? " [aim to elicit]" : "";
      return `- ${w.lemma} (${w.gloss})${elicit}`;
    })
    .join("\n");
}

export function buildPlannerPrompt(
  input: PlannerInput,
  mode: "new" | "continue" = "new",
): LlmRequest {
  const system = rules(
    `You are the designer of a short, playable roleplay scene for someone ` +
      `learning ${input.targetLangName}. You design it; you do not act it ` +
      `out.`,
    languageRule(input.targetLangName, input.narrationLangName),
    NEVER_WRITE_PLAYER_RULE,
    NO_COACHING_RULE,
    HONEST_CONSEQUENCES_RULE,
    SECOND_PERSON_RULE,
    scaffoldLanguageRule(input.narrationLangName),
    // Was "ordinary… everyday friction", which produced counters and queues
    // and then more counters and more queues. The bound that matters is
    // REAL, not COMMON: a burst pipe and a lost passport are things people
    // genuinely deal with, they are far more interesting to play, and the
    // language they demand is not the language of a ticket window.
    `The scene must be a situation a real person genuinely ends up in, but ` +
      `not necessarily a common one. `,
    `Some everyday examples include: A grocery store visit, a phone call to ` +
      `book an appointment, an annual checkup, `,
    `a car maintenance, searching for where to buy a certain item, and a ` +
      `night at the bar. `,
    `But don't limit yourself to them. Also consider emergency/rare ` +
      `situations: a lost passport, a minor injury, a major injury, `,
    `accidentally getting caught in the front line, a plane crash, a car ` +
      `crash, a minor collision/scraping, a hospital waiting room, `,
    `a misunderstanding with a neighbor, getting pulled over by the police, ` +
      `getting harassed by the police for no reason, and getting caught in a ` +
      `hurricane. `,
    `The above examples are not exhaustive, and you are encouraged to ` +
      `brainstorm creative options. Rare and urgent is welcome, and often ` +
      `better. `,
    `What is out of bounds is the unreal: no adventure, no fantasy, no ` +
      `thriller. Nothing the learner could not plausibly walk into next ` +
      `month.`,
    `Vary. If you have set a scene at a service counter, set the next one ` +
      `somewhere else entirely.`,
    // Was "fewer if the situation doesn't need as many. Only include a
    // character the scene genuinely needs" — two sentences of minimising
    // against one number, and it produced a cast of one nearly every time. An
    // airport with a single official in it is not a plausible airport, and a
    // one-NPC scene cannot do the thing this design rests on: being sent to
    // somebody else, and having to explain yourself twice.
    `Populate the place for realism. A real airport, clinic or town hall ` +
      `has several people in it: whoever you first speak to, whoever they ` +
      `send you on to, someone else waiting. Two or three characters is ` +
      `normal, ${SOFT_NPC_CAP} is the ceiling, and one is right only when ` +
      `the situation genuinely contains one person — a phone call, a ` +
      `doorstep.`,
    JSON_ONLY_RULE,
  );

  const shape = `{
  "title": "<short name for the scene, in ${input.narrationLangName}>",
  "setting": "<one sentence, ${input.narrationLangName}>",
  "goal": "<what YOU — addressing the learner — are trying to achieve, " +
    "${input.narrationLangName}. ONE sentence, at most " +
    "${GOAL_BUDGET.maxWords} words — it sits above every line of the scene. " +
    "Concrete enough to say plainly whether it happened>",
  "opening": "<the situation you find yourself in, addressed to the learner " +
    "as \"you\", ${input.narrationLangName}, 2 sentences max>",
  "present": ["<ids of the cast members who are WITH the learner as the " +
    "scene opens — not the ones who arrive later>"],
  "cast": [
    {
      "id": "<lowercase-slug>",
      "name": "<name>",
      "role": "<what they are in this scene>",
      "voice": "<how they speak, a few words>",
      "knows": "<what they know at the start, one sentence>",
      "wants": "<what they want, one sentence>"
    }
  ],
  "beats": [
    { "intent": "<what happens in this beat, one line, written from the " +
      "SCENE\'s side — what a character does or what the world does, never " +
      "the player\'s line>", "pull": ["<lemma>", "..."] }
  ],
  "targets": ["<every lemma you actually committed to across the beats>"],
  "lexicon": ["<every lemma from the list above that could plausibly come up " +
    "in THIS situation — as many as genuinely belong, typically 15–30. " +
    "Include the targets>"]
}`;

  const vocab =
    input.pool.length === 0
      ? `No words are due for this learner right now. Write the scene ` +
        `without a vocabulary: leave "lexicon" and "targets" empty and give ` +
        `every beat an empty "pull". Do not invent words.`
      : `\
Words this learner owes review on. Choose the ones that fit ONE coherent \
situation and can appear naturally; ignore the rest. There is no quota and no \
minimum — a scene that uses eleven of them well is better than one that forces \
in thirty. Words marked [aim to elicit] are ones the learner should be pushed \
to SAY; the others they mainly need to understand.

Two lists come out of this, and they do different jobs.

"pull" (per beat) and "targets" are the words you build the scene AROUND. How \
many you commit to is how many the scene has to land before it is done — so \
commit to what it will actually REACH. Put the words you care about in the \
EARLY beats: a scene that plants six words and lands all six is worth more \
than one that plans thirteen and reaches four.

"lexicon" is wider: every word from the list that could plausibly come up in \
this situation, whether or not you planned a beat for it. The characters see \
it as their register — words to prefer when they would naturally reach for one \
— and any of them landing counts toward the scene. Be generous here and \
honest: a word that belongs at a pharmacy counter goes in; a word that would \
have to be dragged there stays out.

${poolLines(input.pool)}`;

  const task =
    mode === "continue" && input.previous
      ? `${
          input.previous.keepGoal
            ? `This scene is still in progress and its goal is UNCHANGED — ` +
              `the player has not reached it yet. What has run out is the ` +
              `vocabulary: every word offered so far has come up. Write ` +
              `fresh beats that move the same goal forward from where the ` +
              `story is now, and a fresh lexicon of words that fit those ` +
              `beats. Send the goal back exactly as it is.`
            : `The player wants this scene to keep going rather than end. ` +
              `Extend it: same setting and cast unless the story has ` +
              `genuinely moved, a NEW goal that follows from what just ` +
              `happened, and fresh beats. Do not repeat beats they have ` +
              `already played.`
        }

Scene so far — "${input.previous.brief.title}": ${input.previous.brief.setting}
Goal that was in play: ${input.previous.brief.goal}
Recent transcript:
${input.previous.recentTranscript}

Already used, so prefer other words: \
${input.previous.covered.join(", ") || "(none yet)"}`
      : input.request?.trim()
        ? `The player asked for: ${input.request.trim()}`
        : `Pick the situation yourself, from the vocabulary.`;

  return {
    label: "planner",
    profile: "quality",
    maxTokens: PLANNER_MAX_TOKENS,
    messages: [
      { role: "system", content: system },
      {
        role: "user",
        content:
          `${vocab}\n\n${task}\n\nReply with exactly this ` +
          `shape:\n${shape}`,
      },
    ],
  };
}

/** One persona sheet, from whichever prompt produced it.
 *
 *  Exported because the NARRATOR writes these too, for someone who arrives
 *  mid-scene. One parser means one slugifier and one set of reserved-id rules;
 *  two would drift, and the id is a record key. */
export function asPersona(v: unknown): PersonaSheet | null {
  const o = asRecord(v);
  if (!o) return null;
  const id = asText(o.id);
  const name = asText(o.name);
  if (!id || !name) return null;
  return {
    // Slugify: the id becomes a record key and appears in prompts, so a stray
    // space or capital would make two spellings of the same character.
    id: id
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, ""),
    name,
    role: asText(o.role) ?? "",
    voice: asText(o.voice) ?? "",
    knows: asText(o.knows) ?? "",
    wants: asText(o.wants) ?? "",
  };
}

function asBeat(v: unknown): PlannedBeat | null {
  const o = asRecord(v);
  if (!o) return null;
  const intent = asText(o.intent);
  if (!intent) return null;
  const pull = asArray(o.pull)
    .map(asText)
    .filter((s): s is string => s !== null);
  return { intent, pull };
}

/** Articles in the languages this repo plans scenes in. `an?` is a regex
 *  fragment on purpose: it covers both "a" and "an". */
const LEADING_ARTICLES = [
  "el",
  "la",
  "los",
  "las",
  "un",
  "una",
  "unos",
  "unas",
  "lo",
  "le",
  "les",
  "du",
  "de",
  "des",
  "the",
  "an?",
  "der",
  "die",
  "das",
  "il",
  "lo",
  "gli",
  "o",
  "os",
  "as",
];

/** Leading articles and determiners, for the handful of languages a pool can
 *  currently be in. Only ever used to try a SECOND lookup — a word is never
 *  rewritten unless the stripped form is itself in the pool. */
const LEADING_ARTICLE = new RegExp(
  `^(?:${LEADING_ARTICLES.join("|")})\\s+`,
  "iu",
);

/** Every lemma the pool actually holds, lowercased. */
function lemmaIndex(pool: TargetWord[]): Set<string> {
  const idx = new Set<string>();
  for (const w of pool) {
    const key = w.lemma.trim().toLowerCase();
    if (key !== "") idx.add(key);
  }
  return idx;
}

/**
 * The pool lemma a planner's word meant, or `null` if it meant none of them.
 *
 * Coverage matches by LEMMA, against the lemma `/v2/gloss` resolves a surface
 * to. So a "target" that is not a pool lemma is not merely uncounted — it can
 * never be counted, by anything, ever — offered to a character on every turn
 * for nothing, and counted for nobody.
 *
 * The planner is asked for lemmas and mostly obliges, but "el formulario" for
 * `formulario` and "hacer una reserva" for `reserva` are the kind of thing a
 * model writes without noticing, and both are silently fatal. So each pull is
 * resolved back to the pool, and anything that resolves to nothing is dropped
 * — a word that cannot count is not a word to offer.
 */
function resolveTarget(raw: string, idx: Set<string>): string | null {
  const word = raw.trim().toLowerCase();
  if (word === "") return null;
  if (idx.has(word)) return word;
  const bare = word.replace(LEADING_ARTICLE, "").trim();
  if (idx.has(bare)) return bare;
  // A phrase names one pool word plus scaffolding around it.
  for (const token of bare.split(/\s+/)) if (idx.has(token)) return token;
  return null;
}

/** Validate a planner reply into a brief, or `null` to retry.
 *
 *  A brief is not salvageable the way a stray dialogue line is: everything
 *  downstream reads it, so a half-parsed one would produce a scene with no
 *  goal or no cast. Fail and let the caller ask again. */
/**
 * How long the scene's goal may be.
 *
 * NOT `BEAT_BUDGET`. The founder asked for the spoken line's ceiling — two
 * sentences, fifty words — and measuring the goals that prompted the request
 * showed it would have changed nothing: both are ONE sentence of
 * thirty-odd words, and pass 50w/2s untouched.
 *
 *   33w  "Get the building manager to understand that you smell gas and need
 *         an evacuation or emergency technician NOW — not tomorrow, not after
 *         a form, not after a phone call to someone else."
 *   35w  "Convince the fire department dispatcher (who you can hear but not
 *         speak to directly) that this is urgent enough to send a truck NOW…"
 *   16w  "Coordinate with the insurance company and the plumber to fix the
 *         damage and prevent further issues."          ← reads fine
 *
 * A goal is not a line of dialogue: it sits in the page header above every
 * beat of the scene, and it has to read at a glance. One sentence and twenty
 * words is the budget that separates the three above the way a reader does.
 */
export const GOAL_BUDGET: BeatBudget = {
  maxSentences: 1,
  maxWords: 20,
  maxCjkChars: 40,
};

/** Is the brief's chrome within the goal's budget?
 *
 *  The goal sits in the page header on every turn of the scene, so a
 *  four-clause goal — "Get the building manager to understand that you smell
 *  gas and need an evacuation or emergency technician NOW — not tomorrow, not
 *  after a form, not after a phone call to someone else" — is three lines of
 *  chrome above every beat. Measured in the narration language, which is why
 *  it borrows `brevity`'s budget rather than inventing one. */
export function goalWithinBudget(
  brief: SceneBrief,
  narrationLang: string,
): boolean {
  return withinBudget(brief.goal, narrationLang, GOAL_BUDGET);
}

/** The second ask, after the goal came back as a paragraph. */
export function withShorterGoal(req: LlmRequest, previous: string): LlmRequest {
  return {
    ...req,
    label: `${req.label}:retry`,
    messages: [
      ...req.messages,
      { role: "assistant", content: previous },
      {
        role: "user",
        content:
          `The "goal" was too long. It sits above every line of the ` +
          `scene, so it has to read at a glance: ONE sentence, at most ` +
          `${GOAL_BUDGET.maxWords} words. Send the same brief again with a ` +
          `shorter goal — the same goal, said plainly, with the ` +
          `qualifications dropped — and nothing else changed.`,
      },
    ],
  };
}

/**
 * Retry a brief that was CUT OFF rather than refused.
 *
 * The retry used to send the identical request, which is not a retry: the
 * ceiling that cut the first reply cuts the second one in the same place, and
 * the only record of it was `attempts=2 truncated=true` in a fault. Raising
 * `PLANNER_MAX_TOKENS` buys room; this is what to do when even that runs out,
 * and the thing to give up is the brief's SIZE, since the scene can be built
 * from fewer people and fewer beats but not from half a JSON object.
 *
 * The cut-off text goes back as the assistant turn deliberately. The model can
 * see exactly where it stopped, which is a far better instruction than any
 * number of words about length.
 */
export function withSmallerBrief(
  req: LlmRequest,
  previous: string,
): LlmRequest {
  return {
    ...req,
    label: `${req.label}:smaller`,
    messages: [
      ...req.messages,
      { role: "assistant", content: previous },
      {
        role: "user",
        content:
          `That reply ran out of room before the JSON was finished — ` +
          `you can see where it stops. Send the whole brief again, complete, ` +
          `in less space: at most two people in "cast", at most three ` +
          `"beats", and one short clause for each of "role", "voice", ` +
          `"knows" and "wants". Keep "lexicon" as generous as before; it is ` +
          `cheap. A smaller scene that parses is worth more than a richer ` +
          `one that arrives half-written.`,
      },
    ],
  };
}

export function parseSceneBrief(
  value: unknown,
  pool?: TargetWord[],
): SceneBrief | null {
  const o = asRecord(value);
  if (!o) return null;

  // `undefined` — no pool to check against (tests; a stored brief on the
  // resume path is already whatever it is) — passes words through. An EMPTY
  // pool is different and must not: a scene planned before the review
  // session had loaded got a pool of `[]`, the planner invented words in the
  // narration language ("burst", "pipe", "water"), and because an empty pool
  // was treated as no pool they went through unchecked — twenty-one English
  // "lemmas" no Spanish gloss could ever match, and a counter at 0 for the
  // life of the scene. With an empty pool every word resolves to nothing,
  // which is the truth.
  const idx = pool === undefined ? null : lemmaIndex(pool);
  const target = (raw: string): string | null =>
    idx ? resolveTarget(raw, idx) : raw.trim().toLowerCase() || null;

  const cast = asArray(o.cast)
    .map(asPersona)
    .filter((p): p is PersonaSheet => p !== null)
    // Drop any character claiming a RESERVED id. Observed live: asked for the
    // cast, a model listed `player` among them — reading "who is in this scene"
    // rather than "who do you voice". Left in, that persona would take over the
    // learner's own transcript channel, and the orchestrator naming it as a
    // speaker would spawn a call that writes the player's lines — the one thing
    // every prompt in this feature forbids. Structurally impossible is better
    // than forbidden.
    .filter((p) => p.id !== PLAYER && p.id !== NARRATOR);
  // Pulls are resolved to pool lemmas HERE, so `steerFor` and `startCoverage`
  // are reading the same strings coverage will be matched against.
  const beats = asArray(o.beats)
    .map(asBeat)
    .filter((b): b is PlannedBeat => b !== null)
    .map((b) => ({
      ...b,
      pull: b.pull.map(target).filter((l): l is string => l !== null),
    }));
  const goal = asText(o.goal);
  const opening = asText(o.opening);

  // A scene with nobody in it, no goal, or no opening is not a scene.
  if (cast.length === 0 || !goal || !opening) return null;

  // Trust the beats over the `targets` list: a model that names a word in
  // `targets` but never plans a beat for it has not actually committed to it,
  // and coverage would then permanently report it missing.
  const planned = new Set<string>();
  for (const b of beats) for (const p of b.pull) planned.add(p);

  // Resolved against the pool the same way, for the same reason: a lemma
  // coverage cannot match is a word that can never count.
  const lexicon = new Set<string>();
  for (const raw of asArray(o.lexicon).map(asText)) {
    const lemma = raw ? target(raw) : null;
    if (lemma) lexicon.add(lemma);
  }

  // Every string the learner reads is addressed TO them. The prompt asks for
  // this and the planner still writes "The player must…" often enough to be
  // the first thing you notice about a scene — so it is fixed here as well,
  // where a substitution costs nothing and no round trip.
  return {
    title: toSecondPerson(asText(o.title) ?? "Scene"),
    setting: toSecondPerson(asText(o.setting) ?? ""),
    goal: toSecondPerson(goal),
    opening: toSecondPerson(opening),
    cast,
    beats,
    targets: [...planned],
    lexicon: [...lexicon],
    // Who is there at the curtain. Filtered to the cast; absent means all.
    present:
      o.present === undefined
        ? undefined
        : asArray(o.present)
            .map(asText)
            .filter((s): s is string => s !== null)
            .map((s) =>
              s
                .toLowerCase()
                .replace(/[^a-z0-9]+/g, "-")
                .replace(/^-|-$/g, ""),
            )
            .filter((s) => cast.some((c) => c.id === s)),
  };
}

export function parsePlannerReply(
  text: string,
  pool?: TargetWord[],
): SceneBrief | null {
  return parseLlmJson(text, (v) => parseSceneBrief(v, pool));
}

// The orchestrator: the world's referee for one turn.
//
// Split from the characters on purpose. The orchestrator holds scene-level
// truth (the goal, who is present, whether an action worked) which no character
// is allowed to know in full; and separating them gives each its own token
// budget, so neither can monologue on the other's behalf.
//
// It resolves a non-verbal ACTION, decides who reacts, and reports whether the
// goal has landed. It does not speak for anybody.

import { asArray, asRecord, asText, parseLlmJson } from "../../llmJson";
import type { LlmRequest } from "../llm";
import type {
  CharacterId,
  LearnerAct,
  PersonaSheet,
  SceneBrief,
  TranscriptLine,
} from "../types";
import { NARRATOR, PLAYER } from "../types";
import { asPersona } from "./planner";
import { SECOND_PERSON_RULE, toSecondPerson } from "./person";
import { stripReportedSpeech } from "./shape";
import {
  HONEST_CONSEQUENCES_RULE,
  JSON_ONLY_RULE,
  describeAct,
  NEVER_WRITE_PLAYER_RULE,
  NO_COACHING_RULE,
  ONE_BEAT_RULE,
  languageRule,
  rules,
} from "./rules";

/** As `BEAT_MAX_TOKENS`: headroom so reasoning cannot starve the answer, not
 *  a brevity device. This was the budget that actually failed in the field —
 *  at 300 the orchestrator returned nothing about one turn in five. */
export const ORCHESTRATOR_MAX_TOKENS = 700;

export interface OrchestratorPromptInput {
  brief: SceneBrief;
  targetLangName: string;
  narrationLangName: string;
  /** The scene-level transcript (what everyone present witnessed). */
  transcript: TranscriptLine[];
  act: LearnerAct;
  /** Who is with the learner as this turn begins. */
  present: CharacterId[];
  /** Planner beat intent for this point in the scene, if any. */
  intent?: string | null;
  /** The register still outstanding — what characters may be nudged toward. */
  remaining: string[];
  /** The character who last spoke to the learner, and whether they asked
   *  something. A reply goes to whoever the learner is answering. */
  lastSpeaker?: { id: CharacterId; asked: boolean } | null;
}

function renderScene(lines: TranscriptLine[]): string {
  if (lines.length === 0) return "(the scene has just opened)";
  return lines
    .map((l) => {
      const who = l.speaker === PLAYER ? "PLAYER" : l.speaker.toUpperCase();
      const parts = [l.say && `"${l.say}"`, l.did && `(${l.did})`].filter(
        Boolean,
      );
      return `${who}: ${parts.join(" ")}`;
    })
    .join("\n");
}

export function buildOrchestratorPrompt(
  input: OrchestratorPromptInput,
): LlmRequest {
  const cast = input.brief.cast
    .map((c) => `${c.id} — ${c.name}, ${c.role}`)
    .join("\n");

  // An act with a body in it — a pure action, or speech that came with one.
  // Both need adjudicating; only speech alone can stand without narration.
  const acted =
    input.act.mode === "action" || (input.act.did?.trim() ?? "") !== "";

  const system = rules(
    `You are the referee of a roleplay scene for someone learning ` +
      `${input.targetLangName}. You describe what the world does; you never ` +
      `speak for a character and never speak for the player.`,
    // The observed failure: the orchestrator announced the beat — "Laura
    // smiles, pulls a book from the shelf, and asks if you need a library card"
    // — and then Laura said it. The line arrives twice, once as narration in
    // the wrong language, and the surprise of the reply is gone before it
    // lands.
    `A character who has something to say goes in "speakers" — that is what ` +
      `the field is FOR, and it is the only way their words reach the ` +
      `player in ${input.targetLangName}. You never report what a character ` +
      `says or is ABOUT to say. Not "she asks if you need a card", not "he ` +
      `explains the price". Their words are theirs to deliver, in their own ` +
      `turn, in ${input.targetLangName} — you would be saying them first, ` +
      `in ${input.narrationLangName}. Describe bodies and the world: who ` +
      `moves, what changes, what the room does.`,
    // The mute-newcomer bug, stated as a mechanism rather than a rule. Only the
    // characters in the cast have a voice — every other name is a string in a
    // sentence — so a person the orchestrator merely DESCRIBED arriving could
    // be seen doing things for the rest of the scene and never say a word.
    // Observed live: a woman joined the scene, acted for several turns, and
    // never spoke once. Telling the orchestrator not to invent people would
    // have been the wrong fix; scenes legitimately send you to somebody else.
    // The superintendent kept talking from the lobby after the player had
    // climbed to the third floor. Nothing tracked where anyone was: every line
    // went to every character, and any character could answer any turn. The
    // orchestrator is the only thing that knows where people are, so it says —
    // and the code holds it to that: only "present" hear, only "present" speak.
    // Observed: María asked "¿La llave de qué?", the player answered her, and
    // the orchestrator sent the answer to Don Carlos. The orchestrator is told
    // each turn who spoke last and whether they asked something.
    `A reply goes to whoever the player is answering. By default that is the ` +
      `last character who spoke to them — above all if that character asked ` +
      `them something — unless the player names someone else or the words ` +
      `are plainly for someone else. Others may add a line after, but the ` +
      `person addressed answers first.`,
    `You keep track of WHERE people are. Only the characters with the player ` +
      `hear what is said and can answer. When the player moves — up a floor, ` +
      `into another room, out to the street — say who goes with them and who ` +
      `stays; anyone who stays cannot hear the next exchange or speak in it ` +
      `until the story brings them back together, and when it does, say so. ` +
      `"present" is the list of characters with the player AFTER this turn.`,
    `People can arrive, and HOW you bring them on decides whether they can ` +
      `ever speak. Someone you only describe is scenery: the player can ` +
      `watch them and will never hear a word from them, because only the ` +
      `characters listed above have a voice. So anyone the scene genuinely ` +
      `brings on — the player is sent to another window, a neighbour comes ` +
      `out, the technician finally turns up — goes in "enter" with a full ` +
      `sheet, and from that moment they are a real person who can answer. ` +
      `This is for someone the story actually produces; most turns bring ` +
      `nobody on.`,
    languageRule(input.targetLangName, input.narrationLangName),
    ONE_BEAT_RULE,
    SECOND_PERSON_RULE,
    NEVER_WRITE_PLAYER_RULE,
    NO_COACHING_RULE,
    HONEST_CONSEQUENCES_RULE,
    // Answers "is a private action considered?" — it is, here.
    `Some acts are addressed to nobody: checking their own passport, reading ` +
      `a sign, counting their change. Those need NO speakers. Say what they ` +
      `find, leave "speakers" empty, and do not have someone comment on it — ` +
      `a person looking in their own bag is not being watched.`,
    JSON_ONLY_RULE,
  );

  // Stable across every turn of a scene, so it lives in the system message
  // with the rules — the cacheable prefix — rather than under the transcript.
  // The one turn-dependent clause (whether narration may be empty) moved to
  // the user message with the rest of what depends on the act.
  const shape = `\
Reply as JSON: {"narration": "<one short sentence in \
${input.narrationLangName}>", "speakers": ["<character id>", "..."], "focus": \
{}, "present": ["<character id>", "..."], "enter": [], "goal": "open" | \
"succeeded" | "failed"}

"focus" — for each speaker you name, ONE word from the register that this \
moment gives them a natural reason to say: {"<speaker id>": "<word>"}. Read \
what just happened and pick the word the line was going to be about anyway; \
the character will try to say it that way. Leave a speaker out when nothing \
fits — a word forced in is worse than none.

"present" is everyone with the player once this turn has happened. Usually it \
is the same list you were given; it changes when the player moves, or someone \
leaves or arrives. A speaker must be present.

When someone who was ELSEWHERE is with the player again, add "meanwhile": \
{"<their id>": "<one sentence, in ${input.narrationLangName}, about them by \
name — what they did while they were away>"}. Time passed for them too: a \
superintendent who went to the basement checked the basement; a neighbour who \
went upstairs found something there. The player does not see this line — only \
that character does — so it is what they KNOW when they speak next, not what \
the player is told. Leave it out when nobody has come back.

"enter" is almost always []. When the scene brings on someone who is not \
listed in the cast, put their whole sheet there — {"id": "<lowercase-slug>", \
"name": "<name>", "role": "<what they are in this scene>", "voice": "<how they \
speak, a few words>", "knows": "<what they already know, one sentence>", \
"wants": "<what they want, one sentence>"} — and name them in "speakers" too \
if they say something this turn.`;

  // Conditional, and it has to be. Stated flatly — "narration is often none
  // at all" — it reads as advice about every turn, but its reason is only
  // ever about SPEECH: a reply is its own beat. Applied to an action it is
  // exactly backwards, and it silenced the one voice that could answer.
  // "I check the situation and decide where to pull over" came back with no
  // narration at all and the other driver talking instead.
  //
  // In the USER message, not the system one, because it flips with the act:
  // in the system message it made the stable prefix alternate between two
  // texts, and a cache keyed on the prefix missed every time it flipped.
  const thisTurn = acted
    ? `The player ACTED. Narration is REQUIRED this turn, and it ANSWERS ` +
      `WHAT THEY DID: did it work, what did they find, what changed. They ` +
      `cannot see the world except through you, so returning nothing — or ` +
      `describing something else that happened instead — leaves them with no ` +
      `idea whether their own action landed. One short sentence, about their ` +
      `act.`
    : `The player SPOKE. Narration is at most one short sentence and often ` +
      `none at all — the reply IS the beat, and narration would only pad it. ` +
      `Leave "narration" empty when there is nothing the world needs to do.`;

  // The scene header is stable for the life of a brief — it changes only on
  // an extension or an arrival, both rare — so it belongs with the rules in
  // the prefix rather than under the transcript.
  //
  // Honest measurement: ~900 tokens without it, ~940 with a one-person cast,
  // and a realistic scene lands around the 1024 floor — so the orchestrator's
  // prefix caches on some scenes and not others. That is accepted rather than
  // fought: the marker costs nothing below the minimum, the orchestrator is one
  // call a turn where a character is one to three, and the character's prefix
  // (~1300) is where the money is.
  const header = `Scene: ${input.brief.title} — ${input.brief.setting}
The player's goal: ${input.brief.goal}
Characters present:
${cast}`;

  const name = (id: CharacterId) =>
    input.brief.cast.find((c) => c.id === id)?.name ?? id;
  const here = input.present;
  const elsewhere = input.brief.cast
    .map((c) => c.id)
    .filter((id) => !here.includes(id));
  const planned = input.intent
    ? `\n\nPlanned for this moment: ${input.intent}`
    : "";
  const register =
    input.remaining.length > 0
      ? `\n\nThe register — words the player is practising, all of which ` +
        `belong here: ${input.remaining.join(", ")}`
      : "";
  const named = (ids: CharacterId[]) =>
    ids.map((id) => `${name(id)} (${id})`).join(", ");
  const where = `With the player right now: ${
    here.length > 0 ? named(here) : "nobody"
  }.${elsewhere.length > 0 ? ` Elsewhere: ${named(elsewhere)}.` : ""}`;

  const user = `${where}

What has happened:
${renderScene(input.transcript)}

The player ${describeAct(input.act)}${
    input.lastSpeaker
      ? `\nLast to speak to the player: ${name(input.lastSpeaker.id)} \
(${input.lastSpeaker.id})${
          input.lastSpeaker.asked
            ? " — who asked them \
something"
            : ""
        }.`
      : ""
  }

${thisTurn}${planned}${register}

Decide: what the world does in response, which characters (if any) react now, \
and whether the player's goal has been reached or definitively lost.`;

  return {
    label: "orchestrator",
    profile: "fast",
    maxTokens: ORCHESTRATOR_MAX_TOKENS,
    messages: [
      {
        role: "system",
        content: `${system}\n\n${header}\n\n${shape}`,
        cache: true,
      },
      { role: "user", content: user },
    ],
  };
}

export interface OrchestratorReply {
  narration: string;
  speakers: CharacterId[];
  /** People the scene brings on this turn, as full persona sheets.
   *
   *  The orchestrator is the only component that knows scene-level truth, so it
   *  is the only one that can decide a new person has walked in. Until this
   *  field existed it could only DESCRIBE them, and a described person has no
   *  persona, no channel and no voice — visible for the rest of the scene and
   *  permanently mute.
   */
  enter: PersonaSheet[];
  /** Who is with the learner after this turn, or `null` for "unchanged" —
   *  the orchestrator did not say, and silence is not everyone leaving. */
  present: CharacterId[] | null;
  /** One register word per named speaker that this moment gives them a reason
   *  to say. The old three-word nudge was picked blind, before the line
   *  existed; this is picked by the one component that has read the moment. */
  focus: Record<CharacterId, string>;
  /** What a character who is BACK with the learner did while they were away,
   *  by id. Written to that character alone — see `heardByPlayer`. Without
   *  it a character who stepped out and came back had simply been paused,
   *  and played their return as though no time had passed. */
  meanwhile: Record<CharacterId, string>;
  goal: "open" | "succeeded" | "failed";
}

/** Ask again, after a reply that said nothing at all.
 *
 *  An empty narration with no speakers is indistinguishable from a reply that
 *  failed to parse, and both leave the turn with no beat in it. Rather than
 *  conscript a character to cover — which invents an audience for an act that
 *  may have had none — the orchestrator is told what it did and asked for the
 *  one thing only it can give.
 */
export function withOrchestratorNudge(req: LlmRequest): LlmRequest {
  return {
    ...req,
    label: `${req.label}:retry`,
    messages: [
      ...req.messages,
      {
        role: "user",
        content:
          `You returned no narration and no speakers, which leaves ` +
          `the player with no idea whether anything happened. Answer again. ` +
          `If they acted alone — checking their own bag, reading a sign, ` +
          `looking at a document — that is fine and needs no character: ` +
          `leave "speakers" empty and say in one short sentence what they ` +
          `find or what changes. Same JSON shape.`,
      },
    ],
  };
}

/**
 * Take reported speech out of the narration, and route the speaker in.
 *
 * "María knocks on your door, asking what's happening" is the orchestrator
 * doing a character's job: the line arrives as English prose, so it is never
 * spoken in the target language, never glossed and never counted — and María,
 * who should have said it, was never asked to.
 *
 * So the clause is removed, leaving the part that IS the narrator's ("María
 * knocks on your door"), and if the removed clause named someone in the cast
 * they are added to `speakers` — which turns the fault into the beat it was
 * trying to be. A prompt rule already forbids this; the rule has been there
 * through three sightings.
 */
export function repairNarration(
  reply: OrchestratorReply,
  cast: PersonaSheet[],
): OrchestratorReply {
  const { kept, removed } = stripReportedSpeech(reply.narration);
  if (removed.length === 0) return reply;

  // Searched over the WHOLE narration, not just the clause that was removed:
  // "María knocks on your door, asking what's happening" puts the subject at
  // the head and the reported speech in a trailing participle, so the name is
  // in the half that SURVIVES. What matters is whose sentence it was.
  //
  // The first cast member named, and only the first: a narration that mentions
  // two people and reports one line does not mean both should speak.
  const speaker = cast.find((c) =>
    new RegExp(
      `\\b${c.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`,
      "iu",
    ).test(reply.narration),
  );
  const speakers =
    speaker && !reply.speakers.includes(speaker.id)
      ? [...reply.speakers, speaker.id]
      : reply.speakers;
  return { ...reply, narration: kept, speakers };
}

/** What the parser needs to know about who is already here: ids, and names,
 *  because the orchestrator matches on either. */
export type KnownCast = readonly { id: CharacterId; name: string }[];

export function parseOrchestratorReply(
  text: string,
  known: KnownCast,
  /**
   * The register the orchestrator was shown, so a focus word can be checked.
   */
  remaining: readonly string[] = [],
): OrchestratorReply | null {
  const register = new Set(remaining.map((w) => w.toLowerCase()));
  return parseLlmJson<OrchestratorReply>(text, (v) => {
    const o = asRecord(v);
    if (!o) return null;
    const goalRaw = asText(o.goal);
    const goal: OrchestratorReply["goal"] =
      goalRaw === "succeeded" || goalRaw === "failed" ? goalRaw : "open";
    const ids = known.map((c) => c.id);
    const byName = (name: string) =>
      known.find(
        (c) => c.name.trim().toLowerCase() === name.trim().toLowerCase(),
      );

    // Arrivals are read BEFORE speakers, and that order is the fix: someone
    // who walks in this turn very often speaks in the same turn, and filtering
    // speakers against a cast that does not yet contain them is precisely how
    // a newcomer ends up mute.
    //
    // Matched by NAME as well as id. Observed live: the cast listed
    // `vecina — Rosa, your neighbour`, and when Rosa knocked, the orchestrator
    // entered her again as `rosa` — a second Rosa with an empty memory. The
    // arrival is dropped, and anything the orchestrator said about `rosa` this
    // turn is routed to the Rosa who was already here.
    const enter: PersonaSheet[] = [];
    const alias = new Map<string, CharacterId>();
    for (const arrival of asArray(o.enter).map(asPersona)) {
      if (!arrival || arrival.id === PLAYER || arrival.id === NARRATOR)
        continue;
      if (ids.includes(arrival.id)) continue;
      const existing = byName(arrival.name);
      if (existing) {
        alias.set(arrival.id, existing.id);
        continue;
      }
      if (
        enter.some(
          (e) =>
            e.id === arrival.id ||
            e.name.toLowerCase() === arrival.name.toLowerCase(),
        )
      )
        continue;
      enter.push(arrival);
    }
    const voiced = [...ids, ...enter.map((e) => e.id)];
    const speakers = [
      ...new Set(
        asArray(o.speakers)
          .map(asText)
          .filter((s): s is string => s !== null)
          .map((s) => alias.get(s) ?? s)
          // A hallucinated character has no persona and no channel, so it
          // could only ever produce an unscripted spawn. Drop it rather than
          // invent one — the way to add someone is `enter`, with a sheet.
          .filter((s) => voiced.includes(s)),
      ),
    ];
    // Narration is read by the learner, so it is addressed to them. Fixed
    // here rather than retried: it is cosmetic, and a substitution costs
    // nothing where a round trip would be paid on every turn.
    // Presence, filtered like speakers: an id that is not in the cast is not
    // somewhere, it is nowhere. A missing field means unchanged; an EMPTY
    // list means the player is alone, which is a real answer.
    const present =
      o.present === undefined || o.present === null
        ? null
        : [
            ...new Set(
              asArray(o.present)
                .map(asText)
                .filter((s): s is string => s !== null)
                .map((s) => alias.get(s) ?? s)
                .filter((s) => voiced.includes(s)),
            ),
          ];
    // Offstage notes, keyed by character. Any known id is accepted here; the
    // loop only delivers them to characters who actually came back this turn.
    const meanwhile: Record<CharacterId, string> = {};
    const mw = asRecord(o.meanwhile);
    if (mw) {
      for (const [id, v] of Object.entries(mw)) {
        const who = alias.get(id) ?? id;
        const text = asText(v)?.trim() ?? "";
        if (voiced.includes(who) && text !== "") meanwhile[who] = text;
      }
    }
    // The focus word, per speaker: must be a real speaker and a real register
    // word (matched case-insensitively — the register is lemmas, lowercased).
    const focus: Record<CharacterId, string> = {};
    const fo = asRecord(o.focus);
    if (fo) {
      for (const [id, v] of Object.entries(fo)) {
        const who = alias.get(id) ?? id;
        const word = asText(v)?.trim().toLowerCase() ?? "";
        if (speakers.includes(who) && word !== "" && register.has(word))
          focus[who] = word;
      }
    }
    return {
      narration: toSecondPerson(asText(o.narration) ?? ""),
      speakers,
      enter,
      present,
      meanwhile,
      focus,
      goal,
    };
  });
}

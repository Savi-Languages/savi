// The narrator: the world's referee for one turn.
//
// Split from the characters on purpose. The narrator holds scene-level truth
// (the goal, who is present, whether an action worked) which no character is
// allowed to know in full; and separating them gives each its own token
// budget, so neither can monologue on the other's behalf.
//
// It resolves a non-verbal ACTION, decides who reacts, and reports whether the
// goal has landed. It does not speak for anybody.

import { asArray, asRecord, asText, parseLlmJson } from "../../llmJson";
import type { LlmRequest } from "../llm";
import type { CharacterId, LearnerAct, PersonaSheet, SceneBrief, TranscriptLine } from "../types";
import { PLAYER } from "../types";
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
 *  at 300 the narrator returned nothing about one turn in five. */
export const NARRATOR_MAX_TOKENS = 700;

/** A hint injected into the prompt, not a hard stop.
 *
 *  A scene that has run this long should be looking for its ending, but
 *  cutting one off mid-exchange because a counter hit 20 would be the most
 *  arbitrary thing in the feature. */
export const SOFT_TURN_CEILING = 20;

export interface NarratorPromptInput {
  brief: SceneBrief;
  targetLangName: string;
  narrationLangName: string;
  /** The scene-level transcript (what everyone present witnessed). */
  transcript: TranscriptLine[];
  act: LearnerAct;
  turn: number;
  /** Planner beat intent for this point in the scene, if any. */
  intent?: string | null;
  /** Target lemmas not yet surfaced. */
  remaining: string[];
}

function renderScene(lines: TranscriptLine[]): string {
  if (lines.length === 0) return "(the scene has just opened)";
  return lines
    .map((l) => {
      const who = l.speaker === PLAYER ? "PLAYER" : l.speaker.toUpperCase();
      const parts = [l.say && `"${l.say}"`, l.did && `(${l.did})`].filter(Boolean);
      return `${who}: ${parts.join(" ")}`;
    })
    .join("\n");
}

export function buildNarratorPrompt(input: NarratorPromptInput): LlmRequest {
  const cast = input.brief.cast.map((c) => `${c.id} — ${c.name}, ${c.role}`).join("\n");

  // An act with a body in it — a pure action, or speech that came with one.
  // Both need adjudicating; only speech alone can stand without narration.
  const acted = input.act.mode === "action" || (input.act.did?.trim() ?? "") !== "";

  const system = rules(
    `You are the referee of a roleplay scene for someone learning ${input.targetLangName}. You describe what the world does; you never speak for a character and never speak for the player.`,
    // The observed failure: the narrator announced the beat — "Laura smiles,
    // pulls a book from the shelf, and asks if you need a library card" — and
    // then Laura said it. The line arrives twice, once as narration in the
    // wrong language, and the surprise of the reply is gone before it lands.
    `A character who has something to say goes in "speakers" — that is what the field is FOR, and it is the only way their words reach the player in ${input.targetLangName}. You never report what a character says or is ABOUT to say. Not "she asks if you need a card", not "he explains the price". Their words are theirs to deliver, in their own turn, in ${input.targetLangName} — you would be saying them first, in ${input.narrationLangName}. Describe bodies and the world: who moves, what changes, what the room does.`,
    languageRule(input.targetLangName, input.narrationLangName),
    ONE_BEAT_RULE,
    SECOND_PERSON_RULE,
    NEVER_WRITE_PLAYER_RULE,
    NO_COACHING_RULE,
    HONEST_CONSEQUENCES_RULE,
    // Conditional, and it has to be. Stated flatly — "narration is often none
    // at all" — it reads as advice about every turn, but its reason is only
    // ever about SPEECH: a reply is its own beat. Applied to an action it is
    // exactly backwards, and it silenced the one voice that could answer.
    // "I check the situation and decide where to pull over" came back with no
    // narration at all and the other driver talking instead.
    acted
      ? `The player ACTED. Narration is REQUIRED this turn, and it ANSWERS WHAT THEY DID: did it work, what did they find, what changed. They cannot see the world except through you, so returning nothing — or describing something else that happened instead — leaves them with no idea whether their own action landed. One short sentence, about their act.`
      : `The player SPOKE. Narration is at most one short sentence and often none at all — the reply IS the beat, and narration would only pad it.`,
    // Answers "is a private action considered?" — it is, here.
    `Some acts are addressed to nobody: checking their own passport, reading a sign, counting their change. Those need NO speakers. Say what they find, leave "speakers" empty, and do not have someone comment on it — a person looking in their own bag is not being watched.`,
    JSON_ONLY_RULE,
  );

  const pacing =
    input.turn >= SOFT_TURN_CEILING
      ? `\n\nThis scene has run long. Look for its natural ending — but do not cut off an exchange mid-flow to get there.`
      : "";

  const user = `Scene: ${input.brief.title} — ${input.brief.setting}
The player's goal: ${input.brief.goal}
Characters present:
${cast}

What has happened:
${renderScene(input.transcript)}

The player ${describeAct(input.act)}${input.intent ? `\n\nPlanned for this moment: ${input.intent}` : ""}${input.remaining.length > 0 ? `\n\nStill worth working in naturally: ${input.remaining.join(", ")}` : ""}${pacing}

Decide: what the world does in response, which characters (if any) react now, and whether the player's goal has been reached or definitively lost.

Reply as JSON: {"narration": "<one short sentence in ${input.narrationLangName}${acted ? "" : ", or empty"}>", "speakers": ["<character id>", "..."], "goal": "open" | "succeeded" | "failed"}`;

  return {
    label: "narrator",
    profile: "fast",
    maxTokens: NARRATOR_MAX_TOKENS,
    messages: [
      { role: "system", content: system },
      { role: "user", content: user },
    ],
  };
}

export interface NarratorReply {
  narration: string;
  speakers: CharacterId[];
  goal: "open" | "succeeded" | "failed";
}

/** Ask again, after a reply that said nothing at all.
 *
 *  An empty narration with no speakers is indistinguishable from a reply that
 *  failed to parse, and both leave the turn with no beat in it. Rather than
 *  conscript a character to cover — which invents an audience for an act that
 *  may have had none — the narrator is told what it did and asked for the one
 *  thing only it can give. */
export function withNarratorNudge(req: LlmRequest): LlmRequest {
  return {
    ...req,
    label: `${req.label}:retry`,
    messages: [
      ...req.messages,
      {
        role: "user",
        content: `You returned no narration and no speakers, which leaves the player with no idea whether anything happened. Answer again. If they acted alone — checking their own bag, reading a sign, looking at a document — that is fine and needs no character: leave "speakers" empty and say in one short sentence what they find or what changes. Same JSON shape.`,
      },
    ],
  };
}

/**
 * Take reported speech out of the narration, and route the speaker in.
 *
 * "María knocks on your door, asking what's happening" is the narrator doing
 * a character's job: the line arrives as English prose, so it is never spoken
 * in the target language, never glossed and never counted — and María, who
 * should have said it, was never asked to.
 *
 * So the clause is removed, leaving the part that IS the narrator's ("María
 * knocks on your door"), and if the removed clause named someone in the cast
 * they are added to `speakers` — which turns the fault into the beat it was
 * trying to be. A prompt rule already forbids this; the rule has been there
 * through three sightings.
 */
export function repairNarration(reply: NarratorReply, cast: PersonaSheet[]): NarratorReply {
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
    new RegExp(`\\b${c.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "iu").test(
      reply.narration,
    ),
  );
  const speakers =
    speaker && !reply.speakers.includes(speaker.id)
      ? [...reply.speakers, speaker.id]
      : reply.speakers;
  return { ...reply, narration: kept, speakers };
}

export function parseNarratorReply(text: string, known: CharacterId[]): NarratorReply | null {
  return parseLlmJson<NarratorReply>(text, (v) => {
    const o = asRecord(v);
    if (!o) return null;
    const goalRaw = asText(o.goal);
    const goal: NarratorReply["goal"] =
      goalRaw === "succeeded" || goalRaw === "failed" ? goalRaw : "open";
    const speakers = asArray(o.speakers)
      .map(asText)
      .filter((s): s is string => s !== null)
      // A hallucinated character has no persona and no channel, so it could
      // only ever produce an unscripted spawn. Drop it rather than invent one.
      .filter((s) => known.includes(s));
    // Narration is read by the learner, so it is addressed to them. Fixed
    // here rather than retried: it is cosmetic, and a substitution costs
    // nothing where a round trip would be paid on every turn.
    return { narration: toSecondPerson(asText(o.narration) ?? ""), speakers, goal };
  });
}

// Character isolation, as data.
//
// The aviation sim's insight, and the thing most likely to fail: each
// character knows only what a channel actually delivered to them. Enforcing
// that with prose ("remember, Maria didn't hear this") is exactly what leaks,
// because the model holding every character's lines in one context has no way
// to unknow them. So each character is a SEPARATE call, briefed only with its
// own persona and its own verbatim transcript.
//
// `appendToChannel` is the only function in the codebase that writes a
// transcript. That is the whole design: one writer, and it computes recipients
// from the channel rather than trusting a caller to remember who was present.

import type {
  Cast,
  Channel,
  CharacterId,
  PersonaSheet,
  TranscriptLine,
} from "./types";
import { PLAYER } from "./types";

export function createCast(personas: PersonaSheet[]): Cast {
  const cast: Cast = { personas: {}, channels: {} };
  // The learner is a node like any other, so the rendered transcript IS the
  // player's channel — no second code path that could disagree with it.
  cast.channels[PLAYER] = [];
  for (const p of personas) {
    cast.personas[p.id] = p;
    cast.channels[p.id] = [];
  }
  return cast;
}

/** Everyone with a channel — the whole cast plus the learner. A line on the
 *  `scene` channel reaches all of them; whether that is right depends on
 *  whether they are all in the room, which is what `withThePlayer` is for. */
export function present(cast: Cast): CharacterId[] {
  return Object.keys(cast.channels);
}

/** The channel a line spoken in the learner's presence goes on: the learner
 *  and whoever is with them. Everybody else is somewhere else. */
export function withThePlayer(
  here: readonly CharacterId[],
): Extract<Channel, { kind: "private" }> {
  return { kind: "private", participants: [PLAYER, ...here] };
}

/** Deliver one line, appending it verbatim to exactly its recipients.
 *
 *  Immutable: returns a new `Cast`. A scene is small and turns are seconds
 *  apart, so the cost is nothing and it makes the reducer trivially
 *  time-travellable for undo. */
export function appendToChannel(
  cast: Cast,
  channel: Channel,
  line: TranscriptLine,
): Cast {
  const recipients =
    channel.kind === "scene"
      ? present(cast)
      : // A private line still reaches its speaker, even if the caller forgot
        // to list them — a character who cannot remember what they just said
        // is a worse bug than one extra recipient.
        Array.from(new Set([...channel.participants, line.speaker])).filter(
          (id) => id in cast.channels,
        );

  const channels: Record<CharacterId, TranscriptLine[]> = {};
  for (const [id, lines] of Object.entries(cast.channels)) {
    channels[id] = recipients.includes(id) ? [...lines, line] : lines;
  }
  return { personas: cast.personas, channels };
}

/** What this character has personally witnessed, in order. */
export function transcriptFor(cast: Cast, id: CharacterId): TranscriptLine[] {
  return cast.channels[id] ?? [];
}

/** Everything a stateless character spawn is allowed to see.
 *
 *  Returning a struct rather than letting the prompt builder reach into `Cast`
 *  is deliberate: it makes "what does this character know" a single, testable
 *  boundary instead of a habit each prompt has to keep. */
export interface CharacterSpawn {
  persona: PersonaSheet;
  transcript: TranscriptLine[];
}

export function spawnBriefFor(
  cast: Cast,
  id: CharacterId,
): CharacterSpawn | null {
  const persona = cast.personas[id];
  if (!persona) return null;
  return { persona, transcript: transcriptFor(cast, id) };
}

/** Hard ceiling on how many characters one scene may hold.
 *
 *  The planner's `SOFT_NPC_CAP` is advice to a designer; this is a limit,
 *  because the orchestrator can now bring people in mid-scene and every
 *  character is a separate model call. A scene that grows a new face every turn
 *  is a cost problem before it is a story problem.
 */
export const CAST_CEILING = 6;

/** Bring characters into a scene that is already running.
 *
 *  Their channel starts EMPTY, and that is the point: someone who walks in
 *  halfway through did not hear the first half. What they DO know is whatever
 *  the orchestrator wrote into their `knows` — the designed channel for "María
 *  has already told her why you are here" — and from here on they receive scene
 *  lines like anybody else.
 *
 *  An id the cast already holds is ignored rather than replaced: the
 *  orchestrator naming an existing character as arriving must never wipe the
 *  memory of someone who is mid-conversation.
 */
export function admit(cast: Cast, arrivals: PersonaSheet[]): Cast {
  const personas = { ...cast.personas };
  const channels = { ...cast.channels };
  for (const p of arrivals) {
    if (p.id in personas) continue;
    if (Object.keys(personas).length >= CAST_CEILING) break;
    personas[p.id] = p;
    channels[p.id] = [];
  }
  return { personas, channels };
}

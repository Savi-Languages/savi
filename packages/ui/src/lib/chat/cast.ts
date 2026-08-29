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

import type { Cast, Channel, CharacterId, PersonaSheet, TranscriptLine } from "./types";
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

/** Everyone who can currently witness a scene-level line. */
export function present(cast: Cast): CharacterId[] {
  return Object.keys(cast.channels);
}

/** Deliver one line, appending it verbatim to exactly its recipients.
 *
 *  Immutable: returns a new `Cast`. A scene is small and turns are seconds
 *  apart, so the cost is nothing and it makes the reducer trivially
 *  time-travellable for undo. */
export function appendToChannel(cast: Cast, channel: Channel, line: TranscriptLine): Cast {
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

export function spawnBriefFor(cast: Cast, id: CharacterId): CharacterSpawn | null {
  const persona = cast.personas[id];
  if (!persona) return null;
  return { persona, transcript: transcriptFor(cast, id) };
}

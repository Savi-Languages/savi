// What is physically true in the scene, as a list.
//
// A character already receives the transcript, so in principle it has seen
// every gesture. In practice a gesture is one parenthetical inside a line of
// dialogue, and the model reads the block as *conversation* — so it tracks who
// said what and loses who is holding what. That is how María came to say
// "pásame la mopa" while holding out a mop, to a player who had never had one.
//
// So the same events are presented a second time, in a different shape: not
// prose but a ledger of observable facts, timestamped, one per line. Nothing
// here is inferred and nothing is asked of a model — every entry is a `did`
// that already happened, re-read as state rather than as narration. It costs
// no call and it cannot hallucinate, because it has nothing to invent from.
//
// PUBLIC by construction. It is built from the scene channel, which is what
// every character witnessed; a line delivered privately would never reach it.
// If private channels are ever used, this is the seam that must keep honouring
// them — build the ledger from the SPAWNED character's channel, not the scene.

import type { PersonaSheet, TranscriptLine } from "./types";
import { NARRATOR, PLAYER } from "./types";

/** `14:02` — the wall clock a line landed at, in the viewer's own locale. */
function clock(atMs: number): string {
  if (!Number.isFinite(atMs) || atMs <= 0) return "";
  return new Date(atMs).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Who did it, from the reading character's point of view. */
function actor(speaker: string, selfId: string, cast: PersonaSheet[]): string {
  if (speaker === PLAYER) return "the player";
  if (speaker === NARRATOR) return "";
  if (speaker === selfId) return "you";
  return cast.find((c) => c.id === speaker)?.name ?? speaker;
}

/**
 * The scene's physical facts, newest last, as one line each.
 *
 * Only entries with a body: speech is already in the transcript above, and
 * repeating it here would just be the conversation twice. Narrator lines DO
 * belong — "the water spreads across the floor" is a fact about the world that
 * no character performed, and it is exactly the kind of thing a character
 * needs and would not otherwise have in a usable form.
 */
export function sceneLedger(
  transcript: TranscriptLine[],
  cast: PersonaSheet[],
  selfId: string,
): string {
  const rows: string[] = [];
  for (const line of transcript) {
    const body = line.did.trim();
    if (body === "") continue;
    const at = clock(line.atMs);
    const who = actor(line.speaker, selfId, cast);
    const stamp = at === "" ? "" : `${at} — `;
    rows.push(who === "" ? `${stamp}${body}` : `${stamp}${who} ${body}`);
  }
  return rows.join("\n");
}

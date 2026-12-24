// The scene so far, as one list of facts.
//
// This began as TWO blocks — a prose transcript of the conversation, and a
// separate ledger of physical state — on the reasoning that a model reading a
// block of dialogue tracks who said what and loses who is holding what. That
// diagnosis was right; the remedy was one step too far.
//
// They are all facts about the world, and splitting them printed every gesture
// twice: once as a parenthetical inside its line, once as a ledger row. This
// codebase has already been bitten by exactly that — the learner's own line
// appeared in both `<transcript>` and `<just_now>`, and a character read it as
// two utterances and answered "is everything all right?". Duplication in a
// prompt is not free.
//
// So: one chronology, one row per fact. What actually does the work is not the
// separation, it is that **a gesture gets its own row** instead of hiding in a
// parenthetical, and that the block is framed as what is true rather than as
// something that was said. Both survive here.
//
// Built from the SPAWNED character's channel, which is what they personally
// witnessed — and since presence that is a real subset: a line said
// on the third floor never reached the character in the lobby, and their log
// has a gap where it happened.

import { toCharacterPerspective } from "./prompt/person";
import type { PersonaSheet, TranscriptLine } from "./types";
import { NARRATOR, PLAYER } from "./types";

/** `02:02 PM` — when a line landed, in the reader's own locale. */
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
 * Everything that has happened, oldest first, one fact per row.
 *
 * Speech is quoted; a body is not. A narrator line has no actor — "the water
 * spreads across the floor" is true of the world and belongs to nobody, which
 * is exactly why it has to be here: it exists in no other usable form.
 *
 * `upTo` excludes the turn being reported separately as what just happened.
 * The act is already the last entry, and printing it in both places offers a
 * model two utterances where there was one.
 */
export function sceneLog(
  transcript: TranscriptLine[],
  cast: PersonaSheet[],
  selfId: string,
  upTo = transcript.length,
  /** Rewrite stage directions into the reader's own perspective. Only when
   *  the narration language is English — see `toCharacterPerspective`. */
  opts: { perspective?: boolean } = {},
): string {
  const rows: string[] = [];
  const selfName = cast.find((c) => c.id === selfId)?.name ?? "";
  for (const line of transcript.slice(0, Math.max(0, upTo))) {
    const stamp = clock(line.atMs);
    const prefix = stamp === "" ? "" : `${stamp} — `;
    const who = actor(line.speaker, selfId, cast);
    const said = line.say.trim();
    // Directions are written to the LEARNER — "you" is the player, and the
    // reader is a name. Turned around before the row is built, so the "you"
    // this ledger prefixes to the reader's own rows is the only "you" left.
    const did =
      opts.perspective && selfName !== ""
        ? toCharacterPerspective(line.did.trim(), selfName)
        : line.did.trim();

    const speech =
      said === "" ? null : `${prefix}${who === "" ? "" : `${who}: `}"${said}"`;
    const body =
      did === "" ? null : `${prefix}${who === "" ? did : `${who} ${did}`}`;
    // In the order it happened, which is `didFirst`'s whole reason to exist.
    for (const row of line.didFirst ? [body, speech] : [speech, body]) {
      if (row) rows.push(row);
    }
  }
  return rows.join("\n");
}

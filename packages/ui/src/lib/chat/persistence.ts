// Saving and restoring a scene (SV-10).
//
// The whole serialization boundary in one tested pair. `SceneState` holds
// things the wire should not — per-character channels are derivable from the
// transcript plus the cast, so sending them would triple the payload to say
// the same thing twice.
//
// Rehydration REBUILDS the channels by replaying the transcript through
// `cast.appendToChannel`, which means a restored scene's isolation comes from
// the same single writer as a live one. Storing them instead would create a
// second path that could disagree with it, and isolation bugs are exactly the
// kind that hide.

import { appendToChannel, createCast } from "./cast";
import type { GlossWord } from "../types";
import type { Outcome, SceneBrief, SceneState, TranscriptLine } from "./types";

export interface SaveBody {
  id: string;
  lang: string;
  title: string;
  goal: string;
  targetLemmas: string[];
  coveredLemmas: string[];
  turnCount: number;
  outcome: Outcome | null;
  startedAtMs: number;
  endedAtMs: number | null;
  transcript: {
    brief: SceneBrief;
    lines: TranscriptLine[];
    surfaced: Record<string, "npc" | "player">;
    /** Kept so a resumed scene can still show its labels without re-glossing
     *  every line — and re-glossing would also re-bill it. */
    glossed: Record<string, GlossWord[]>;
  };
}

export function toSaveBody(
  scene: SceneState,
  glossed: Record<string, GlossWord[]>,
  endedAtMs: number | null,
): SaveBody {
  return {
    id: scene.id,
    lang: scene.lang,
    title: scene.brief.title,
    goal: scene.brief.goal,
    targetLemmas: scene.coverage.planned,
    coveredLemmas: Object.keys(scene.coverage.surfaced),
    turnCount: scene.turn,
    outcome: scene.outcome,
    startedAtMs: scene.startedAtMs,
    endedAtMs,
    transcript: {
      brief: scene.brief,
      lines: scene.transcript,
      surfaced: scene.coverage.surfaced,
      glossed,
    },
  };
}

export interface Restored {
  scene: SceneState;
  glossed: Record<string, GlossWord[]>;
}

/** Rebuild a scene from a saved body. `null` when the transcript is missing or
 *  unusable — a row can outlive its object, and half a scene is worse than an
 *  honest "this one can't be reopened". */
export function fromSaveBody(body: SaveBody | null | undefined): Restored | null {
  if (!body?.transcript?.brief) return null;
  const { brief, lines, surfaced, glossed } = body.transcript;
  if (!Array.isArray(lines) || !Array.isArray(brief.cast)) return null;

  // Replay through the ONE transcript writer, so a restored scene's isolation
  // is built by the same code as a live one's.
  let cast = createCast(brief.cast);
  for (const line of lines) {
    cast = appendToChannel(cast, { kind: "scene" }, line);
  }

  return {
    scene: {
      id: body.id,
      lang: body.lang,
      brief,
      cast,
      transcript: lines,
      coverage: { planned: body.targetLemmas ?? [], surfaced: surfaced ?? {} },
      turn: body.turnCount ?? 0,
      outcome: body.outcome ?? null,
      startedAtMs: body.startedAtMs ?? 0,
    },
    glossed: glossed ?? {},
  };
}

/** How often a live scene is written back.
 *
 *  Per TURN, not per keystroke: a turn is the unit a learner would be annoyed
 *  to lose, and it is already a network round trip's worth of work, so one
 *  more is not felt. */
export const SAVE_EVERY_TURNS = 1;

export function shouldSave(turn: number, ended: boolean): boolean {
  return ended || (turn > 0 && turn % SAVE_EVERY_TURNS === 0);
}

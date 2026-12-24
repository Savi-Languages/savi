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
import { openingPresence } from "./scene";
import { fault } from "../saviError";
import type { ChatSessionDetail, GlossWord } from "../types";
import type { TurnDiagnostic } from "./beat";
import type {
  CharacterId,
  Outcome,
  PersonaSheet,
  SceneBrief,
  SceneState,
  TranscriptLine,
} from "./types";

/** The part of a scene that is written once and rewritten only on a re-plan. */
export interface TranscriptHead {
  brief: SceneBrief;
  /** The scene's OPENING lines. Everything after turn 0 lives in a part. */
  lines: TranscriptLine[];
  surfaced: Record<string, "npc" | "player">;
  /** Kept so a resumed scene can still show its labels without re-glossing
   *  every line — and re-glossing would also re-bill it. */
  glossed: Record<string, GlossWord[]>;
  /** The turn this brief was adopted at — see `SceneState.planFrom`. */
  planFrom?: number;
}

/** One turn, as appended. Same shape as the head minus the brief, so the
 *  merge is a concatenation rather than a special case. */
export interface TranscriptPart {
  lines: TranscriptLine[];
  surfaced: Record<string, "npc" | "player">;
  glossed: Record<string, GlossWord[]>;
  /** The cast as of this turn.
   *
   *  The orchestrator can bring someone on mid-scene, and the head — written
   *  once, at the start — has never heard of them. Carried on the PART rather
   *  than by rewriting the head, because the head holds the whole
   *  transcript-so-far while the parts hold the turns after it: rewriting it
   *  mid-scene would restore every one of those lines twice.
   *
   *  The whole list, not a delta. It is a handful of small objects next to a
   *  turn's lines and glosses, and a union needs no ordering to be got right.
   */
  cast?: PersonaSheet[];
  /** What happened inside each character call — see `TurnDiagnostic`.
   *  Counts and flags, never text. Stored so a scene that lands few words
   *  can say whether the model declined them or the gate removed them. */
  diagnostics?: TurnDiagnostic[];
  /** Who was with the learner at the end of this turn. */
  present?: CharacterId[];
}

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
  transcript: TranscriptHead;
}

export interface TurnBody {
  /** Turn index, from zero — the scene's `turn` BEFORE the turn resolved. */
  seq: number;
  part: TranscriptPart;
  coveredLemmas: string[];
  turnCount: number;
  outcome: Outcome | null;
  endedAtMs: number | null;
}

/** The head: everything a scene is before anyone has taken a turn.
 *
 *  Written at scene start and again only when the scene is re-planned. `lines`
 *  is whatever the transcript holds at that moment — the opening beats — and
 *  the turns that follow are appended, never folded back in here. */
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
    targetLemmas: scene.coverage.lexicon,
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
      planFrom: scene.planFrom ?? 0,
    },
  };
}

/** One turn's worth of transcript, to append.
 *
 *  `lines` and `glossed` are THIS turn's only — the whole point is that a save
 *  does not grow with the scene. `surfaced` is the running map rather than a
 *  delta, because it is a dozen entries at most and the alternative is a merge
 *  order that has to be got right on every read. */
export function toTurnBody(
  scene: SceneState,
  seq: number,
  lines: TranscriptLine[],
  glossed: Record<string, GlossWord[]>,
  endedAtMs: number | null,
  diagnostics: TurnDiagnostic[] = [],
): TurnBody {
  return {
    seq,
    part: {
      lines,
      surfaced: scene.coverage.surfaced,
      glossed,
      cast: scene.brief.cast,
      diagnostics,
      present: scene.present,
    },
    coveredLemmas: Object.keys(scene.coverage.surfaced),
    turnCount: scene.turn,
    outcome: scene.outcome,
    endedAtMs,
  };
}

export interface Restored {
  scene: SceneState;
  glossed: Record<string, GlossWord[]>;
}

/**
 * Rebuild a scene from a saved head and its appended turns.
 *
 * THROWS a `SaviError` when the head cannot be used. It used to return
 * `Restored | null`, and the caller turned that null into a detail that read
 * "the row exists but its head object is missing or unusable" — a guess,
 * because the one function that knew which it was had already dropped the
 * answer. They are not the same incident:
 *
 *   `scene_head_missing`   the row outlived its object. Storage lost it (or
 *                          never had it), the brief lived only there, and no
 *                          amount of retrying will open this scene again.
 *   `scene_head_malformed` the object was written and read back fine, and its
 *                          shape is wrong. The writer or the schema is at
 *                          fault, and every scene saved by that build is too.
 *
 * A missing PART is different again, and not a fault: the rest of the
 * conversation is still real, so it is skipped and the scene opens without it.
 * The server sends `null` in place for exactly this reason — a dropped part
 * would renumber the turns after it and silently rewrite what was said.
 */
export function fromSaveBody(
  body: SaveBody | null | undefined,
  parts?: readonly (TranscriptPart | null | undefined)[],
): Restored {
  const usable = (parts ?? []).filter(
    (p): p is TranscriptPart => !!p && Array.isArray(p.lines),
  );
  // How much of the conversation outlived the brief. Numbers only, so they
  // can ride to the analytics pipe: "the head went with twelve turns behind
  // it" and "the head went on a scene that never started" are the same code
  // and very different events.
  const scale = { parts: (parts ?? []).length, usableParts: usable.length };
  if (!body?.transcript) {
    throw fault({
      component: "chat.history",
      code: "scene_head_missing",
      facts: scale,
    });
  }
  const { brief, surfaced, glossed } = body.transcript;
  const head = body.transcript.lines;
  if (!brief || !Array.isArray(head) || !Array.isArray(brief.cast)) {
    throw fault({
      component: "chat.history",
      code: "scene_head_malformed",
      facts: {
        ...scale,
        hasBrief: !!brief,
        hasLines: Array.isArray(head),
        hasCast: Array.isArray(brief?.cast),
      },
    });
  }
  // Deduplicated by line id, first occurrence winning.
  //
  // Re-planning REWRITES the head — with the whole transcript as it stood at
  // that moment — while the parts it already had are kept (the server takes
  // the greater `part_count`, deliberately, so a re-plan cannot strand them).
  // Every turn before the extension is therefore in both, and a reopened
  // scene replayed them a second time, out of order, after the new opening.
  // Ids are client-generated per line, so this is a safe place to settle it —
  // and the read side is where a half-written scene is already tolerated.
  const seen = new Set<string>();
  const lines = [...head, ...usable.flatMap((p) => p.lines)].filter((l) => {
    if (!l?.id) return true;
    if (seen.has(l.id)) return false;
    seen.add(l.id);
    return true;
  });
  // Later turns win: `surfaced` is the running map as of that turn, and
  // `glossed` is keyed by line id, so nothing collides that should not.
  const mergedSurfaced = usable.reduce(
    (acc, p) => ({ ...acc, ...(p.surfaced ?? {}) }),
    surfaced ?? {},
  );
  const mergedGlossed = usable.reduce(
    (acc, p) => ({ ...acc, ...(p.glossed ?? {}) }),
    glossed ?? {},
  );

  // Anyone the orchestrator brought on mid-scene. Without this they are in the
  // transcript but in nobody's cast, which is the mute newcomer again — only
  // now permanent, since a resumed scene can no longer admit them.
  const people = [...brief.cast];
  for (const arrival of usable.flatMap((p) => p.cast ?? [])) {
    if (!arrival?.id || people.some((c) => c.id === arrival.id)) continue;
    people.push(arrival);
  }
  const fullBrief = { ...brief, cast: people };

  // Replay through the ONE transcript writer, so a restored scene's isolation
  // is built by the same code as a live one's. A line that recorded who
  // heard it goes to exactly them; one from before presence existed goes to
  // everyone, which is what it did at the time.
  let cast = createCast(fullBrief.cast);
  for (const line of lines) {
    const channel = line.heardBy
      ? { kind: "private" as const, participants: line.heardBy }
      : { kind: "scene" as const };
    cast = appendToChannel(cast, channel, line);
  }
  // Where everyone was when the scene was last saved.
  const lastPresent = [...usable]
    .reverse()
    .find((p) => Array.isArray(p.present))?.present;
  const present = (lastPresent ?? openingPresence(fullBrief)).filter((id) =>
    fullBrief.cast.some((c) => c.id === id),
  );

  return {
    scene: {
      id: body.id,
      lang: body.lang,
      brief: fullBrief,
      cast,
      transcript: lines,
      coverage: { lexicon: body.targetLemmas ?? [], surfaced: mergedSurfaced },
      present,
      turn: body.turnCount ?? 0,
      planFrom: body.transcript.planFrom ?? 0,
      outcome: body.outcome ?? null,
      startedAtMs: body.startedAtMs ?? 0,
    },
    glossed: mergedGlossed,
  };
}

/**
 * Rebuild a scene from what `GET /v2/chat/sessions/{id}` returns.
 *
 * The server stores the head as the request's `transcript` and serves it back
 * beside the row's metadata, so the detail IS a `SaveBody` — the metadata at
 * the top, the head under `transcript`. Resume used to hand `fromSaveBody`
 * the head alone, which has no `transcript` of its own, so every saved scene
 * read as `scene_head_missing` and the learner was told to delete a scene
 * that was intact. The shape is pinned by a test built the way `chat.rs`
 * builds the response, not by round-tripping our own writer.
 */
export function fromSessionDetail(detail: ChatSessionDetail): Restored {
  const body =
    detail.transcript == null
      ? null
      : ({ ...detail, transcript: detail.transcript } as unknown as SaveBody);
  return fromSaveBody(
    body,
    detail.parts as (TranscriptPart | null)[] | undefined,
  );
}

/** How often a live scene is written back.
 *
 *  Per TURN, not per keystroke: a turn is the unit a learner would be annoyed
 *  to lose, and it is already a network round trip's worth of work, so one
 *  more is not felt. Since SV-10's append change a save is one small object
 *  rather than the whole conversation, so there is nothing to save by saving
 *  less often. */
export const SAVE_EVERY_TURNS = 1;

export function shouldSave(turn: number, ended: boolean): boolean {
  return ended || (turn > 0 && turn % SAVE_EVERY_TURNS === 0);
}

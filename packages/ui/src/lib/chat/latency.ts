// The shape of one turn, as data.
//
// `/v2/ai/chat` does not stream and nothing in this codebase does, so a turn
// cannot be made to feel fast by dribbling tokens. What it CAN do is spend as
// few sequential model calls as the situation actually requires, and render
// each beat the moment it lands rather than at the end.
//
// This module states that plan separately from the code that executes it, so
// "a normal exchange costs one round trip" is a test rather than a hope. If
// the loop and the plan ever disagree, the plan's tests fail.

import type { CharacterId, LearnerAct, SceneState } from "./types";

export type TurnStage =
  /** Orchestrator and the single responding character, fired together. */
  | { kind: "orchestrator+character"; id: CharacterId }
  /** Orchestrator alone — it must adjudicate before anyone can react. */
  | { kind: "orchestrator" }
  /** Every reacting character, concurrently. Ids are known only after the
   *  orchestrator has spoken, so they are filled in at runtime. */
  | { kind: "characters" };

export interface TurnPlan {
  stages: TurnStage[];
  /** Why this shape — surfaced in the docs and in test failure messages. */
  reason: string;
}

/** The NPCs with the learner right now. Not the whole cast: a three-person
 *  scene with one person in the room is a one-person exchange, and takes the
 *  one-hop path. */
export function npcIds(state: SceneState): CharacterId[] {
  return state.present;
}

/**
 * Plan the model calls for one turn.
 *
 * Two shapes:
 *
 * - **Speech at a single character** — the overwhelmingly common turn. The
 *   character is answering the player directly, and the orchestrator is only
 *   observing, so neither depends on the other: one stage, one round trip.
 *   Speech that comes WITH a non-verbal act does not qualify: there is
 *   something to adjudicate again.
 * - **Anything else** — a non-verbal action has to be adjudicated before
 *   anyone can react to its outcome, and with several characters present the
 *   orchestrator is what decides who speaks. Two stages. The characters still run
 *   concurrently: three NPCs is never three sequential calls.
 */
export function planTurnCalls(state: SceneState, act: LearnerAct): TurnPlan {
  const npcs = npcIds(state);
  // `did` disqualifies the fast path: a beat that contains a non-verbal act
  // has something to resolve before anyone can react to the result of it,
  // which is the same reason a pure action takes two stages. Costs one extra
  // round trip on the minority of turns that do both at once.
  const alsoDid = act.mode === "speech" && (act.did?.trim() ?? "") !== "";
  if (act.mode === "speech" && !alsoDid && npcs.length === 1) {
    return {
      stages: [{ kind: "orchestrator+character", id: npcs[0] }],
      reason:
        "speech at the only character present — nothing to adjudicate first",
    };
  }
  if (act.mode === "action" || alsoDid) {
    return {
      stages: [{ kind: "orchestrator" }, { kind: "characters" }],
      reason:
        "an action must be resolved before anyone can react to the result",
    };
  }
  return {
    stages: [{ kind: "orchestrator" }, { kind: "characters" }],
    reason: "several characters present — the orchestrator decides who answers",
  };
}

/** Sequential model round trips this plan costs, before any brevity retry. */
export function sequentialHops(plan: TurnPlan): number {
  return plan.stages.length;
}

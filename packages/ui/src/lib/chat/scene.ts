// Scene lifecycle: plan it, play it, end it — or refuse the ending and go on.
//
// The turn loop (beat.ts) knows about one exchange. This knows about the arc:
// when a scene has done what it set out to do, and what "the learner wants to
// keep going" means (a fresh planning pass that takes the existing scene into
// account, not an unbounded chat).

import { startCoverage, coverageComplete, noteSurfaced, steerFor } from "./coverage";
import type { ScenePorts, TurnResult, TurnSettings } from "./beat";
import { resolveTurn } from "./beat";
import { createCast } from "./cast";
import { buildPlannerPrompt, parsePlannerReply } from "./prompt/planner";
import type { PlannerInput } from "./prompt/planner";
import { SOFT_TURN_CEILING } from "./prompt/narrator";
import type { LearnerAct, SceneBrief, SceneState, TranscriptLine } from "./types";
import { NARRATOR, PLAYER } from "./types";

export type EndingReason = "goal" | "coverage" | "abandoned";

export interface Ending {
  reason: EndingReason;
  outcome: NonNullable<SceneState["outcome"]>;
}

/** Build a scene from a candidate pool.
 *
 *  One retry, because the brief is the one reply in the whole feature that
 *  cannot be salvaged: everything downstream reads it, so a half-parsed brief
 *  yields a scene with no goal or nobody in it. */
export async function planScene(
  input: PlannerInput,
  ports: ScenePorts,
  lang: string,
  mode: "new" | "continue" = "new",
): Promise<SceneState | null> {
  let brief: SceneBrief | null = null;
  for (let attempt = 0; attempt < 2 && !brief; attempt++) {
    const reply = await ports.llm.complete(buildPlannerPrompt(input, mode));
    brief = parsePlannerReply(reply.text);
  }
  if (!brief) return null;
  return sceneFrom(brief, lang, ports);
}

export function sceneFrom(brief: SceneBrief, lang: string, ports: ScenePorts): SceneState {
  const cast = createCast(brief.cast);
  const state: SceneState = {
    id: ports.id(),
    lang,
    brief,
    cast,
    transcript: [],
    coverage: startCoverage(brief),
    turn: 0,
    outcome: null,
    startedAtMs: ports.now(),
  };
  // The opening is a narrator beat like any other, so it appears in the
  // transcript, reaches every character's channel, and is saved and restored
  // with the scene rather than being re-derived from the brief.
  const opening: TranscriptLine = {
    id: ports.id(),
    speaker: NARRATOR,
    say: "",
    did: brief.opening,
    atMs: ports.now(),
  };
  return { ...state, transcript: [opening], cast: castWith(state, opening) };
}

function castWith(state: SceneState, line: TranscriptLine): SceneState["cast"] {
  const channels = { ...state.cast.channels };
  for (const id of Object.keys(channels)) channels[id] = [...channels[id], line];
  return { personas: state.cast.personas, channels };
}

export interface AppliedTurn extends TurnResult {
  ending: Ending | null;
}

/** Play one turn and fold its consequences into the scene. */
export async function applyTurn(
  state: SceneState,
  act: LearnerAct,
  settings: TurnSettings,
  ports: ScenePorts,
  onBeat?: (line: TranscriptLine) => void,
): Promise<AppliedTurn> {
  const turn = await resolveTurn({ state, act, settings, ports }, onBeat);

  // Coverage, from the gloss results the turn already fetched. The learner's
  // own line counts as `player` and outranks any earlier npc use of the same
  // word: being shown a word and reaching for it are different achievements.
  let coverage = turn.state.coverage;
  for (const beat of turn.beats) {
    const words = turn.glossed[beat.id] ?? [];
    if (words.length === 0) continue;
    coverage = noteSurfaced(coverage, words, beat.speaker === PLAYER ? "player" : "npc");
  }

  const next = { ...turn.state, coverage };
  return { ...turn, state: next, ending: endingCheck(next) };
}

/** Has the scene finished?
 *
 *  Two ways: the goal resolved — success OR failure, both are endings, and a
 *  scene you lost is a scene — or every planned word has surfaced, at which
 *  point the scene has done its job even if the errand is unfinished.
 *
 *  The turn ceiling is deliberately NOT here. It is a hint injected into the
 *  narrator's prompt (see SOFT_TURN_CEILING); cutting a scene off mid-exchange
 *  because a counter hit twenty would be the most arbitrary thing in the
 *  feature. */
export function endingCheck(state: SceneState): Ending | null {
  if (state.outcome === "succeeded" || state.outcome === "failed") {
    return { reason: "goal", outcome: state.outcome };
  }
  if (coverageComplete(state.coverage)) {
    return { reason: "coverage", outcome: "succeeded" };
  }
  return null;
}

/** True once the scene should be nudging toward a close. */
export function overrunning(state: SceneState): boolean {
  return state.turn >= SOFT_TURN_CEILING;
}

/** Words to dangle at the next beat. */
export function steer(state: SceneState): string[] {
  return steerFor(state.coverage, state.turn, state.brief);
}

/** The last few lines, rendered for a planner continuation prompt. */
export function recentTranscript(state: SceneState, lines = 8): string {
  return state.transcript
    .slice(-lines)
    .map((l) => {
      const who = l.speaker === PLAYER ? "PLAYER" : l.speaker.toUpperCase();
      return `${who}: ${[l.say && `"${l.say}"`, l.did && `(${l.did})`].filter(Boolean).join(" ")}`;
    })
    .join("\n");
}

/** The learner refused the ending: plan a continuation of THIS scene.
 *
 *  A fresh planning pass rather than "just keep chatting", so the extension
 *  gets its own goal and its own word plan and the loop has something to steer
 *  toward again. The transcript carries over — it is the same evening — while
 *  coverage restarts against the new plan, with already-used words fed back in
 *  so the planner reaches for different ones. */
export async function continueScene(
  state: SceneState,
  poolInput: Omit<PlannerInput, "previous">,
  ports: ScenePorts,
): Promise<SceneState | null> {
  const next = await planScene(
    {
      ...poolInput,
      previous: {
        brief: state.brief,
        recentTranscript: recentTranscript(state),
        covered: Object.keys(state.coverage.surfaced),
      },
    },
    ports,
    state.lang,
    "continue",
  );
  if (!next) return null;

  // Same scene, continued: keep the id, the clock and everything already said,
  // and adopt the new brief's cast alongside the old one so a character who is
  // still standing there does not lose their memory mid-conversation.
  const cast = createCast([...state.brief.cast, ...next.brief.cast.filter(
    (c) => !state.brief.cast.some((old) => old.id === c.id),
  )]);
  const channels: SceneState["cast"]["channels"] = {};
  for (const id of Object.keys(cast.channels)) {
    channels[id] = state.cast.channels[id] ?? [...state.transcript];
  }

  return {
    ...next,
    id: state.id,
    startedAtMs: state.startedAtMs,
    turn: state.turn,
    transcript: [...state.transcript, ...next.transcript],
    cast: { personas: cast.personas, channels },
    outcome: null,
  };
}

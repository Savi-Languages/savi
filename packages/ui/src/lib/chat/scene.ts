// Scene lifecycle: plan it, play it, end it — or refuse the ending and go on.
//
// The turn loop (beat.ts) knows about one exchange. This knows about the arc:
// when a scene has done what it set out to do, and what "the learner wants to
// keep going" means (a fresh planning pass that takes the existing scene into
// account, not an unbounded chat).

import { carryCoverage, startCoverage, coverageComplete, noteSurfaced, steerFor } from "./coverage";
import type { ScenePorts, TurnResult, TurnSettings } from "./beat";
import { resolveTurn } from "./beat";
import { createCast } from "./cast";
import {
  buildPlannerPrompt,
  GOAL_BUDGET,
  goalWithinBudget,
  parsePlannerReply,
  withShorterGoal,
} from "./prompt/planner";
import { truncateAtSentence } from "./brevity";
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
  const req = buildPlannerPrompt(input, mode);
  let brief: SceneBrief | null = null;
  let raw = "";
  for (let attempt = 0; attempt < 2 && !brief; attempt++) {
    const reply = await ports.llm.complete(req);
    raw = reply.text;
    brief = parsePlannerReply(raw, input.pool);
  }
  if (!brief) return null;

  // The goal sits in the header above every line of the scene, so it gets the
  // same three defences a spoken line gets: measure, retry once, truncate
  // regardless. A four-clause goal is three rows of chrome over every beat.
  if (!goalWithinBudget(brief, input.narrationLangName)) {
    const retry = await ports.llm.complete(withShorterGoal(req, raw));
    const shorter = parsePlannerReply(retry.text, input.pool);
    if (shorter && goalWithinBudget(shorter, input.narrationLangName)) brief = shorter;
  }
  brief = {
    ...brief,
    goal: truncateAtSentence(brief.goal, input.narrationLangName, GOAL_BUDGET).text,
  };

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
    planFrom: 0,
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
  // COVERAGE is now the only ending the loop reaches on its own. A resolved
  // goal used to end the scene, which meant a scene could finish owing eleven
  // of its fifteen words — the learner having practised none of them — and the
  // only way on was a button. The goal resolving now means the SCENE needs a
  // new goal, not that the session is over: see `needsExtension`.
  if (coverageComplete(state.coverage)) {
    return { reason: "coverage", outcome: "succeeded" };
  }
  // Nothing to chase. A planner that named no words leaves a quota of zero,
  // and `needsExtension` would otherwise fire on every resolved goal forever
  // — the scene re-planning itself in place until the learner gave up. With
  // no words owed, the goal resolving is the ending, the way it used to be.
  if (state.coverage.quota === 0 && state.outcome !== null) {
    return { reason: "goal", outcome: state.outcome };
  }
  return null;
}

/** The goal resolved, but the scene still owes words.
 *
 *  The signal to extend rather than to stop. Both halves matter: without a
 *  resolved goal there is nothing to re-plan around, and without outstanding
 *  words there is nothing left to practise, which is `endingCheck`'s job. */
export function needsExtension(state: SceneState): boolean {
  const resolved = state.outcome === "succeeded" || state.outcome === "failed";
  return resolved && state.coverage.quota > 0 && !coverageComplete(state.coverage);
}

/** True once the scene should be nudging toward a close. */
export function overrunning(state: SceneState): boolean {
  return state.turn >= SOFT_TURN_CEILING;
}

/** Words to dangle at the next beat. Indexed like `beat.ts` does it — by the
 *  current brief's own beats, not by the scene's turn counter. */
export function steer(state: SceneState): string[] {
  return steerFor(state.coverage, state.turn - (state.planFrom ?? 0), state.brief);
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
  /** `"asked"` — the learner pressed keep going, so the pool may grow.
   *  `"auto"` — the loop extended the scene to finish the words it still
   *  owes, so the pool may not. See `carryCoverage`. */
  why: "asked" | "auto" = "asked",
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
    // The turn counter carries on — the scene HAS run this long — but the new
    // brief's beats start at zero, so the plan is read from here.
    planFrom: state.turn,
    transcript: [...state.transcript, ...next.transcript],
    cast: { personas: cast.personas, channels },
    // Carried, not restarted. Adopting the new brief's coverage wholesale
    // wiped what the learner had already produced and reset the counter to
    // 0/N — which is most of why an extension read as a different situation
    // rather than the same one, continued.
    coverage: carryCoverage(state.coverage, next.brief, why === "asked"),
    outcome: null,
  };
}

// Scene lifecycle: plan it, play it, end it — or refuse the ending and go on.
//
// The turn loop (beat.ts) knows about one exchange. This knows about the arc:
// when a scene has done what it set out to do, and what "the learner wants to
// keep going" means (a fresh planning pass that takes the existing scene into
// account, not an unbounded chat).

import {
  carryCoverage,
  exhausted,
  noteSurfaced,
  startCoverage,
  steerFor,
} from "./coverage";
import type { ScenePorts, TurnResult, TurnSettings } from "./beat";
import { resolveTurn } from "./beat";
import { appendToChannel, createCast, withThePlayer } from "./cast";
import {
  buildPlannerPrompt,
  GOAL_BUDGET,
  goalWithinBudget,
  parsePlannerReply,
  withShorterGoal,
  withSmallerBrief,
} from "./prompt/planner";
import { truncateAtSentence } from "./brevity";
import { fault, toSaviError } from "../saviError";
import type { PlannerInput } from "./prompt/planner";
import type { LlmRequest } from "./llm";
import type {
  CharacterId,
  LearnerAct,
  SceneBrief,
  SceneState,
  TranscriptLine,
} from "./types";
import { NARRATOR, PLAYER } from "./types";

/** How a scene ended. Only the learner ends one — see `replanReason` for
 *  what the loop does instead when a goal resolves. `outcome` is the state
 *  of the goal that was in play at that moment. */
export interface Ending {
  outcome: NonNullable<SceneState["outcome"]>;
}

/** Build a scene from a candidate pool.
 *
 *  One retry, because the brief is the one reply in the whole feature that
 *  cannot be salvaged: everything downstream reads it, so a half-parsed brief
 *  yields a scene with no goal or nobody in it.
 *
 *  THROWS a `SaviError` rather than returning null. It used to return
 *  `SceneState | null`, and four unrelated failures — the chain refusing, no
 *  provider configured, a signed-out session, a reply that would not parse —
 *  all reached the learner as "Couldn't build a scene just now". The reason
 *  was not hidden; it was destroyed here. */
export async function planScene(
  input: PlannerInput,
  ports: ScenePorts,
  lang: string,
  mode: "new" | "continue" = "new",
): Promise<SceneState> {
  const first = buildPlannerPrompt(input, mode);
  let brief: SceneBrief | null = null;
  let raw = "";
  let truncated = false;
  let outputTokens = 0;
  let attempts = 0;
  for (; attempts < 2 && !brief; attempts++) {
    // The second attempt is only worth making if it differs from the first.
    // A reply that was CUT OFF will be cut off again at the same ceiling, so
    // that case asks for a smaller brief; a reply that would not PARSE gets
    // the same request again, which is what a transient garbling deserves.
    const req: LlmRequest =
      attempts === 0 ? first : truncated ? withSmallerBrief(first, raw) : first;
    const reply = await ports.llm.complete(req).catch((e: unknown) => {
      // The provider's own failure, kept as itself. Calling a 502 "the
      // planner's reply was not usable" would be a lie about which half
      // broke, and that is the half an operator has to fix.
      throw toSaviError(e, {
        component: "chat.planner",
        code: "scene_unplannable",
      });
    });
    raw = reply.text;
    truncated = reply.truncated;
    outputTokens = reply.usage?.outputTokens ?? outputTokens;
    brief = parsePlannerReply(raw, input.pool);
  }
  if (!brief) {
    // Two different faults with two different fixes, and they are
    // indistinguishable from the text alone: a model that REFUSED wrote prose
    // where JSON belonged, and a model that ran OUT OF ROOM wrote correct JSON
    // and stopped mid-token. Only the second one is about a token ceiling,
    // and `outputTokens` next to that ceiling is what says whether the answer
    // or the reasoning spent it.
    throw fault({
      component: "chat.planner",
      code: truncated ? "brief_truncated" : "brief_unparsable",
      facts: { attempts, truncated, replyChars: raw.length, outputTokens },
      detail: raw,
    });
  }

  // The goal sits in the header above every line of the scene, so it gets the
  // same three defences a spoken line gets: measure, retry once, truncate
  // regardless. A four-clause goal is three rows of chrome over every beat.
  if (!goalWithinBudget(brief, input.narrationLangName)) {
    const retry = await ports.llm.complete(withShorterGoal(first, raw));
    const shorter = parsePlannerReply(retry.text, input.pool);
    if (shorter && goalWithinBudget(shorter, input.narrationLangName))
      brief = shorter;
  }
  brief = {
    ...brief,
    goal: truncateAtSentence(brief.goal, input.narrationLangName, GOAL_BUDGET)
      .text,
  };

  return sceneFrom(brief, lang, ports);
}

export function sceneFrom(
  brief: SceneBrief,
  lang: string,
  ports: ScenePorts,
): SceneState {
  const cast = createCast(brief.cast);
  // Who is there as the curtain rises. The planner says; a brief from before
  // it could say means everyone.
  const present = openingPresence(brief);
  const state: SceneState = {
    id: ports.id(),
    lang,
    brief,
    cast,
    transcript: [],
    coverage: startCoverage(brief),
    present,
    turn: 0,
    planFrom: 0,
    outcome: null,
    startedAtMs: ports.now(),
  };
  // The opening is a narrator beat like any other, so it appears in the
  // transcript, reaches the channel of everyone who was there for it, and is
  // saved and restored with the scene rather than re-derived from the brief.
  const channel = withThePlayer(present);
  const opening: TranscriptLine = {
    id: ports.id(),
    speaker: NARRATOR,
    say: "",
    did: brief.opening,
    atMs: ports.now(),
    heardBy: channel.participants,
  };
  return {
    ...state,
    transcript: [opening],
    cast: appendToChannel(cast, channel, opening),
  };
}

/** The brief's word on who is there at the start, restricted to its cast. */
export function openingPresence(brief: SceneBrief): CharacterId[] {
  const ids = brief.cast.map((c) => c.id);
  if (!brief.present) return ids;
  return brief.present.filter((id) => ids.includes(id));
}

export interface AppliedTurn extends TurnResult {
  /** Why the scene should re-plan itself now, if it should. */
  replan: ReplanReason | null;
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
    coverage = noteSurfaced(
      coverage,
      words,
      beat.speaker === PLAYER ? "player" : "npc",
    );
  }

  // Which lexicon lemmas each character's line carried, for the record.
  const lexicon = new Set(coverage.lexicon);
  const diagnostics = turn.diagnostics.map((d) => {
    const line = turn.beats.find((b) => b.speaker === d.speaker);
    const words = line ? (turn.glossed[line.id] ?? []) : [];
    const hits = [
      ...new Set(
        words
          .map((w) => (w.lemma ?? w.word).toLowerCase())
          .filter((l) => lexicon.has(l)),
      ),
    ];
    return { ...d, hits };
  });

  const next = { ...turn.state, coverage };
  return { ...turn, diagnostics, state: next, replan: replanReason(next) };
}

/** Why the scene needs a new plan.
 *
 *  Only ever to keep GOING, never to stop. There is no word-based ending and
 *  no turn ceiling — both were removed once the scene stopped owing a number
 *  of words (see coverage.ts). A scene runs until the learner ends it, and
 *  re-plans itself at exactly two moments:
 *
 *  - **`goal`** — resolved, won or lost. A resolved goal used to end the
 *    scene, which meant a scene could finish owing eleven of its fifteen
 *    words; then it meant "extend if words are still owed"; now nothing is
 *    owed and it simply means the scene needs a new goal.
 *  - **`words`** — the register is used up. The characters would otherwise
 *    play on with nothing to offer, so the planner is asked for fresh words
 *    toward the SAME goal — swapping the goal out from under a learner who
 *    is mid-errand would be the one thing worse than an empty register.
 */
export type ReplanReason = "goal" | "words";

export function replanReason(state: SceneState): ReplanReason | null {
  if (state.outcome === "succeeded" || state.outcome === "failed")
    return "goal";
  if (exhausted(state.coverage)) return "words";
  return null;
}

/** Words to dangle at the next beat. Indexed like `beat.ts` does it — by the
 *  current brief's own beats, not by the scene's turn counter. */
export function steer(state: SceneState): string[] {
  return steerFor(
    state.coverage,
    state.turn - (state.planFrom ?? 0),
    state.brief,
  );
}

/** The last few lines, rendered for a planner continuation prompt. */
export function recentTranscript(state: SceneState, lines = 8): string {
  return state.transcript
    .slice(-lines)
    .map((l) => {
      const who = l.speaker === PLAYER ? "PLAYER" : l.speaker.toUpperCase();
      const parts = [l.say && `"${l.say}"`, l.did && `(${l.did})`];
      return `${who}: ${parts.filter(Boolean).join(" ")}`;
    })
    .join("\n");
}

/** Plan a continuation of THIS scene.
 *
 *  A fresh planning pass rather than "just keep chatting", so the extension
 *  gets its own beats and its own words and the loop has something to steer
 *  toward again. The transcript carries over — it is the same evening — and so
 *  does everything the learner has already produced.
 *
 *  `why` is what the planner is told, and one value changes what it may do:
 *  on `"words"` the goal is still in play, so the planner writes fresh beats
 *  and fresh vocabulary toward the goal that is already there — and the goal
 *  is copied forward in code regardless of what it wrote, because a header
 *  that changes under a learner mid-errand is not something to leave to a
 *  prompt. */
export async function continueScene(
  state: SceneState,
  poolInput: Omit<PlannerInput, "previous">,
  ports: ScenePorts,
  why: "asked" | ReplanReason = "asked",
): Promise<SceneState> {
  const keepGoal = why === "words";
  const planned = await planScene(
    {
      ...poolInput,
      previous: {
        brief: state.brief,
        recentTranscript: recentTranscript(state),
        covered: Object.keys(state.coverage.surfaced),
        keepGoal,
      },
    },
    ports,
    state.lang,
    "continue",
  );
  const next = keepGoal
    ? {
        ...planned,
        brief: {
          ...planned.brief,
          goal: state.brief.goal,
          title: state.brief.title,
        },
      }
    : planned;

  // Same scene, continued: keep the id, the clock and everything already said,
  // and adopt the new brief's cast alongside the old one so a character who is
  // still standing there does not lose their memory mid-conversation.
  const cast = createCast([
    ...state.brief.cast,
    ...next.brief.cast.filter(
      (c) => !state.brief.cast.some((old) => old.id === c.id),
    ),
  ]);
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
    // People are where they are. A brand-new cast member the new brief puts
    // in the room joins; nobody already here is moved by a re-plan.
    present: [
      ...state.present,
      ...openingPresence(next.brief).filter(
        (id) =>
          !state.present.includes(id) &&
          !state.brief.cast.some((c) => c.id === id),
      ),
    ],
    // Carried, not restarted. Adopting the new brief's coverage wholesale
    // wiped what the learner had already produced and reset the counter to
    // zero — which is most of why an extension read as a different situation
    // rather than the same one, continued.
    coverage: carryCoverage(state.coverage, next.brief),
    outcome: null,
  };
}

// One turn of a scene.
//
// A pure function over injected ports: no fetch, no queue, no React. It
// returns the new state, the beats it produced, and a DESCRIPTION of the
// write-backs to perform — never performing them — which is what lets a whole
// scene be played in a unit test with no network.
//
// Beats are handed to `onBeat` as they land, so the UI renders the narrator's
// line while a character is still being written. That progressive render is
// the entire latency story, since nothing here streams.

import { truncateAtSentence, withinBudget } from "./brevity";
import { appendToChannel, spawnBriefFor } from "./cast";
import type { GlossPort } from "./gloss";
import type { LlmPort } from "./llm";
import { planTurnCalls } from "./latency";
import {
  buildCharacterPrompt,
  parseCharacterReply,
  withStricterRetry,
} from "./prompt/character";
import { buildNarratorPrompt, parseNarratorReply } from "./prompt/narrator";
import type {
  CharacterId,
  LearnerAct,
  SceneState,
  TranscriptLine,
} from "./types";
import { NARRATOR, PLAYER } from "./types";

export interface ScenePorts {
  llm: LlmPort;
  gloss: GlossPort;
  now(): number;
  id(): string;
}

export interface TurnSettings {
  targetLangName: string;
  narrationLangName: string;
}

export interface TurnInput {
  state: SceneState;
  act: LearnerAct;
  settings: TurnSettings;
  ports: ScenePorts;
}

export interface TurnResult {
  state: SceneState;
  /** Lines produced this turn, in order — the learner's own act first. */
  beats: TranscriptLine[];
  /** Whether the narrator called the goal this turn. */
  goal: "open" | "succeeded" | "failed";
}

function line(
  ports: ScenePorts,
  speaker: CharacterId,
  say: string,
  did: string,
): TranscriptLine {
  return { id: ports.id(), speaker, say, did, atMs: ports.now() };
}

/** Ask one character for a beat, enforcing the budget in code.
 *
 *  Layer 2 and 3 of brevity.ts: measure, retry once with a stricter
 *  instruction, then truncate on a sentence boundary regardless. The retry is
 *  worth the round trip because a re-asked line is a real line, where a
 *  truncated one has lost whatever it was building to. */
async function speak(
  input: TurnInput,
  id: CharacterId,
  heard: string,
  intent: string | null,
  steer: string[],
): Promise<TranscriptLine | null> {
  const spawn = spawnBriefFor(input.state.cast, id);
  if (!spawn) return null;

  const req = buildCharacterPrompt({
    spawn,
    targetLangName: input.settings.targetLangName,
    narrationLangName: input.settings.narrationLangName,
    input: heard,
    intent,
    steer,
  });

  let reply = await input.ports.llm.complete(req);
  let parsed = parseCharacterReply(reply.text);
  if (!parsed) return null;

  if (!withinBudget(parsed.say, input.state.lang)) {
    const retry = await input.ports.llm.complete(withStricterRetry(req, reply.text));
    const second = parseCharacterReply(retry.text);
    // Keep the retry only if it actually helped — a stricter ask that came
    // back longer is not an improvement, and we still have the first line.
    if (second && withinBudget(second.say, input.state.lang)) {
      reply = retry;
      parsed = second;
    }
  }

  const cut = truncateAtSentence(parsed.say, input.state.lang);
  return line(input.ports, id, cut.text, parsed.did);
}

/** Resolve one learner turn. */
export async function resolveTurn(
  input: TurnInput,
  onBeat?: (line: TranscriptLine) => void,
): Promise<TurnResult> {
  const { act, ports } = input;
  const beats: TranscriptLine[] = [];
  let state = input.state;

  const emit = (l: TranscriptLine, toScene = true) => {
    beats.push(l);
    state = {
      ...state,
      cast: toScene ? appendToChannel(state.cast, { kind: "scene" }, l) : state.cast,
      transcript: [...state.transcript, l],
    };
    onBeat?.(l);
  };

  // The learner's own act is a beat like any other, and it must be delivered
  // BEFORE anyone is spawned — a character that cannot see what was just said
  // to it would answer the previous turn.
  const actLine =
    act.mode === "speech" ? line(ports, PLAYER, act.text, "") : line(ports, PLAYER, "", act.text);
  emit(actLine);

  const remaining = input.state.coverage.planned.filter(
    (l) => !(l in input.state.coverage.surfaced),
  );
  const intent = input.state.brief.beats[input.state.turn]?.intent ?? null;
  const steer = input.state.brief.beats[input.state.turn]?.pull ?? [];
  const heard =
    act.mode === "speech" ? `the player says: "${act.text}"` : `the player ${act.text}`;

  const narratorReq = buildNarratorPrompt({
    brief: state.brief,
    targetLangName: input.settings.targetLangName,
    narrationLangName: input.settings.narrationLangName,
    transcript: input.state.transcript,
    act,
    turn: state.turn,
    intent,
    remaining,
  });

  const plan = planTurnCalls(input.state, act);
  const known = state.brief.cast.map((c) => c.id);

  let narration = "";
  let goal: TurnResult["goal"] = "open";
  let speakers: CharacterId[] = [];
  let fastLine: TranscriptLine | null = null;

  if (plan.stages[0].kind === "narrator+character") {
    // The single-character fast path: nobody is waiting on anybody, so one
    // round trip covers the whole turn.
    const only = plan.stages[0].id;
    const [narratorReply, spoken] = await Promise.all([
      ports.llm.complete(narratorReq),
      speak({ ...input, state }, only, heard, intent, steer),
    ]);
    const parsed = parseNarratorReply(narratorReply.text, known);
    narration = parsed?.narration ?? "";
    goal = parsed?.goal ?? "open";
    fastLine = spoken;
  } else {
    const narratorReply = await ports.llm.complete(narratorReq);
    const parsed = parseNarratorReply(narratorReply.text, known);
    narration = parsed?.narration ?? "";
    goal = parsed?.goal ?? "open";
    speakers = parsed?.speakers ?? [];
  }

  if (narration !== "") emit(line(ports, NARRATOR, "", narration));
  if (fastLine) emit(fastLine);

  if (speakers.length > 0) {
    // Concurrently: three characters reacting is one wait, not three.
    const spoken = await Promise.all(
      speakers.map((id) => speak({ ...input, state }, id, heard, intent, steer)),
    );
    for (const l of spoken) if (l) emit(l);
  }

  return {
    state: { ...state, turn: state.turn + 1, outcome: goal === "open" ? null : goal },
    beats,
    goal,
  };
}

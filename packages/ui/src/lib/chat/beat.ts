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
import type { DifficultyThresholds } from "./difficulty";
import { DEFAULT_THRESHOLDS, tooHard } from "./difficulty";
import type { GlossPort } from "./gloss";
import { wordsOf } from "./gloss";
import type { LlmPort } from "./llm";
import { planTurnCalls } from "./latency";
import {
  buildCharacterPrompt,
  parseCharacterReply,
  withStricterRetry,
} from "./prompt/character";
import { buildNarratorPrompt, parseNarratorReply } from "./prompt/narrator";
import { describeAct } from "./prompt/rules";
import type { GlossWord } from "../types";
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
  /** The language to gloss INTO — the learner's own. */
  glossLang: string;
  thresholds?: DifficultyThresholds;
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
  /** Per-line gloss results, keyed by line id.
   *
   *  One `/v2/gloss` call per line serves three purposes at once — the labels
   *  a tap reveals, the unknown-word ratio that drives steering, and which
   *  planned lemmas actually surfaced. Returning it means nothing downstream
   *  has to ask again. */
  glossed: Record<string, GlossWord[]>;
}

function line(
  ports: ScenePorts,
  speaker: CharacterId,
  say: string,
  did: string,
  didFirst = false,
): TranscriptLine {
  return { id: ports.id(), speaker, say, did, didFirst, atMs: ports.now() };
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
): Promise<{ line: TranscriptLine; gloss: GlossWord[] } | null> {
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

  let say = truncateAtSentence(parsed.say, input.state.lang).text;

  // The gloss call is on the critical path for an NPC line, and deliberately:
  // it is a cached-projection lookup, not a model call, and it is the only way
  // to know a line is over the learner's head BEFORE showing it to them. The
  // same response then serves the labels and coverage, so it is one call doing
  // three jobs rather than one call's worth of latency for one job.
  let gloss = await glossLine(input, say);
  const thresholds = input.settings.thresholds ?? DEFAULT_THRESHOLDS;
  if (tooHard(gloss, thresholds)) {
    const simpler = await input.ports.llm.complete({
      ...req,
      label: `${req.label}:simplify`,
      messages: [
        ...req.messages,
        { role: "assistant", content: reply.text },
        {
          role: "user",
          content: `That used words this person does not know yet. Say the same thing far more simply, in the most ordinary words you would use with someone still learning. Same JSON shape.`,
        },
      ],
    });
    const easier = parseCharacterReply(simpler.text);
    if (easier && easier.say !== "") {
      const easierSay = truncateAtSentence(easier.say, input.state.lang).text;
      const easierGloss = await glossLine(input, easierSay);
      // Keep it only if it actually got easier. A "simpler" line that is just
      // as hard is a wasted round trip, not a reason to discard the original.
      if (!tooHard(easierGloss, thresholds)) {
        say = easierSay;
        gloss = easierGloss;
        parsed = easier;
      }
    }
  }

  return { line: line(input.ports, id, say, parsed.did, parsed.didFirst), gloss };
}

/** One gloss call for one line. Never throws: glossing is an aid, and a scene
 *  that stops because a label could not be fetched would be a worse failure
 *  than a line with no labels. */
async function glossLine(input: TurnInput, text: string): Promise<GlossWord[]> {
  const words = wordsOf(text);
  if (words.length === 0) return [];
  try {
    const res = await input.ports.gloss.line({
      lang: input.state.lang,
      glossLang: input.settings.glossLang,
      line: text,
      words,
    });
    return res.words;
  } catch {
    return [];
  }
}

/** Resolve one learner turn. */
export async function resolveTurn(
  input: TurnInput,
  onBeat?: (line: TranscriptLine) => void,
): Promise<TurnResult> {
  const { act, ports } = input;
  const beats: TranscriptLine[] = [];
  const glossed: Record<string, GlossWord[]> = {};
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
    act.mode === "speech"
      ? line(ports, PLAYER, act.text, act.did?.trim() ?? "")
      : line(ports, PLAYER, "", act.text);
  emit(actLine);

  // Glossing the learner's own words is what turns "they typed something" into
  // "they produced `facturar`" — lemmatized, so a conjugation counts. Only
  // speech: a non-verbal action is written in the narration language and is
  // not target-language production. Fired now and awaited at the end, so it
  // costs nothing on the critical path.
  const playerGloss =
    act.mode === "speech" ? glossLine(input, act.text) : Promise.resolve<GlossWord[]>([]);

  const remaining = input.state.coverage.planned.filter(
    (l) => !(l in input.state.coverage.surfaced),
  );
  const intent = input.state.brief.beats[input.state.turn]?.intent ?? null;
  const steer = input.state.brief.beats[input.state.turn]?.pull ?? [];
  const heard = `the player ${describeAct(act)}`;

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
    if (spoken) {
      fastLine = spoken.line;
      glossed[spoken.line.id] = spoken.gloss;
    }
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
    for (const s of spoken) {
      if (!s) continue;
      glossed[s.line.id] = s.gloss;
      emit(s.line);
    }
  }

  glossed[actLine.id] = await playerGloss;

  return {
    state: { ...state, turn: state.turn + 1, outcome: goal === "open" ? null : goal },
    beats,
    goal,
    glossed,
  };
}

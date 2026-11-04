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
import {
  admit,
  appendToChannel,
  CAST_CEILING,
  spawnBriefFor,
  withThePlayer,
} from "./cast";
import { steerFor } from "./coverage";
import { fault, toSaviError } from "../saviError";
import type { SaviError } from "../saviError";
import type { DifficultyThresholds } from "./difficulty";
import { DEFAULT_THRESHOLDS, tooHard } from "./difficulty";
import type { GlossPort } from "./gloss";
import { wordsOf } from "./gloss";
import type { LlmPort } from "./llm";
import { planTurnCalls } from "./latency";
import {
  buildCharacterPrompt,
  parseCharacterReply,
  withRepairAsk,
} from "./prompt/character";
import type { CharacterReply } from "./prompt/character";
import {
  problems as shapeProblems,
  repair as repairShape,
  repairAsk,
} from "./prompt/shape";
import {
  buildOrchestratorPrompt,
  parseOrchestratorReply,
  repairNarration,
  withOrchestratorNudge,
} from "./prompt/orchestrator";
import { describeAct } from "./prompt/rules";
import type { GlossWord } from "../types";
import type {
  CharacterId,
  LearnerAct,
  PersonaSheet,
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

/** What happened inside one character call, for the record.
 *
 *  Saved with the turn (see `TranscriptPart.diagnostics`), because the one
 *  question a stored transcript cannot answer is WHY a line carried no words:
 *  the model chose not to, or the difficulty gate rewrote a line that did.
 *  Those need opposite fixes, and a scene at "2 words" after ten turns did
 *  not say which. Counts and flags only — no prompt text, no reply text. */
export interface TurnDiagnostic {
  speaker: CharacterId;
  /** Register size the character was shown. */
  offered: number;
  /** Shape faults in the first reply, if any. */
  faults: string[];
  /** The retry's reply was kept over the first. */
  retried: boolean;
  /** The difficulty gate fired on the line. */
  tooHard: boolean;
  /** …and its simpler rewrite was kept. */
  simplified: boolean;
  /** Lexicon lemmas in the line as finally spoken. Filled in by `applyTurn`. */
  hits: string[];
  /**
   * The one word the orchestrator picked for this speaker this turn, if any.
   */
  focus?: string;
  /** Who served the line that was kept, and what the prompt cache did for
   *  it. `cacheRead` of zero on every call is the signature of a marker
   *  below the model's minimum prefix — which is what every Haiku 4.5 call
   *  had been, unseen, until this was recorded. */
  provider?: string;
  model?: string;
  cacheRead?: number;
  cacheWrite?: number;
}

export interface TurnResult {
  state: SceneState;
  /** One per character call this turn. */
  diagnostics: TurnDiagnostic[];
  /** Lines produced this turn, in order — the learner's own act first. */
  beats: TranscriptLine[];
  /** Whether the orchestrator called the goal this turn. */
  goal: "open" | "succeeded" | "failed";
  /** Per-line gloss results, keyed by line id.
   *
   *  One `/v2/gloss` call per line serves three purposes at once — the labels
   *  a tap reveals, the unknown-word ratio that drives steering, and which
   *  planned lemmas actually surfaced. Returning it means nothing downstream
   *  has to ask again. */
  glossed: Record<string, GlossWord[]>;
  /** The gloss call that failed this turn, if one did.
   *
   *  Glossing is an aid and a beat must not die with it — but it is ALSO
   *  where coverage comes from, and where the difficulty gate comes from. A
   *  swallowed failure therefore reads as "the scene used none of its words"
   *  and "every line was easy", both stated with total confidence.
   *
   *  The FAULT, not a boolean. This used to be `glossFailed: true`, which
   *  told the learner only what they could already see — no labels — and
   *  never whether the key was rejected, the credit was gone, or the
   *  provider was down. Those need different things done about them. */
  glossFault: SaviError | null;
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

/** Ask one character for a beat, enforcing the contract in code.
 *
 *  Two things are checked and neither is left to the prompt: the beat's SHAPE
 *  (`prompt/shape.ts` — dialogue in the right field, one turn, no script
 *  attributions) and its LENGTH (`brevity.ts`). Both feed ONE retry that names
 *  every violation at once, because two separate retries would be two round
 *  trips to fix one bad reply.
 *
 *  Then the repair runs regardless of what came back. A retry is a chance, not
 *  a guarantee — the model can fail the contract twice, and the beat still has
 *  to render. That is the layer the learner is actually protected by; the
 *  retry only makes the common case a real line rather than a salvaged one. */
async function speak(
  input: TurnInput,
  id: CharacterId,
  heard: string,
  steer: string[],
  failures: { fault: SaviError | null; unanswered: SaviError | null },
  focus?: string,
): Promise<{
  line: TranscriptLine;
  gloss: GlossWord[];
  diag: TurnDiagnostic;
} | null> {
  const spawn = spawnBriefFor(input.state.cast, id);
  if (!spawn) return null;
  const diag: TurnDiagnostic = {
    speaker: id,
    offered: steer.length,
    faults: [],
    retried: false,
    tooHard: false,
    simplified: false,
    hits: [],
    ...(focus ? { focus } : {}),
  };

  const req = buildCharacterPrompt({
    spawn,
    cast: input.state.brief.cast,
    targetLangName: input.settings.targetLangName,
    narrationLangName: input.settings.narrationLangName,
    input: heard,
    steer,
    focus,
  });

  // A character who cannot be reached is one silent character, not a failed
  // turn: under `Promise.all` one 429 used to reject every line of the turn.
  // The reason is kept, so a turn where NOBODY answered can say why.
  let reply;
  try {
    reply = await input.ports.llm.complete(req);
  } catch (e) {
    failures.unanswered ??= toSaviError(e, {
      component: "chat.turn",
      code: "turn_failed",
    });
    return null;
  }
  let parsed = parseCharacterReply(reply.text);
  if (!parsed) {
    failures.unanswered ??= fault({
      component: "chat.character",
      code: "ai_reply_unusable",
      facts: { truncated: reply.truncated },
    });
    return null;
  }

  // The speaker's own name goes in, so a gesture that names its actor can be
  // recognised without a part-of-speech list.
  const shapeOpts = { speakerName: spawn.persona.name };
  const faults = (r: CharacterReply) =>
    shapeProblems(r, {
      ...shapeOpts,
      withinBudget: withinBudget(r.say, input.state.lang),
    });

  const found = faults(parsed);
  diag.faults = found.map((f) => f.code);
  if (found.length > 0) {
    // Optional, so it may fail without costing the line: the first reply is
    // still real, and the repair below salvages it either way.
    const retry = await input.ports.llm
      .complete(withRepairAsk(req, reply.text, repairAsk(found)))
      .catch(() => null);
    const second = retry ? parseCharacterReply(retry.text) : null;
    // Keep the retry only if it is strictly better. A "corrected" beat that
    // broke the contract in a new way is not an improvement, and the first
    // reply is still a real line — repair can salvage either.
    if (retry && second && faults(second).length < found.length) {
      reply = retry;
      parsed = second;
      diag.retried = true;
    }
  }

  // Unconditional, whatever the retry did or did not achieve.
  parsed = repairShape(parsed, shapeOpts);
  if (parsed.say.trim() === "" && parsed.did.trim() === "") return null;

  let say = truncateAtSentence(parsed.say, input.state.lang).text;

  // The gloss call is on the critical path for an NPC line, and deliberately:
  // it is a cached-projection lookup, not a model call, and it is the only way
  // to know a line is over the learner's head BEFORE showing it to them. The
  // same response then serves the labels and coverage, so it is one call doing
  // three jobs rather than one call's worth of latency for one job.
  let gloss = await glossLine(input, say, failures);
  const thresholds = input.settings.thresholds ?? DEFAULT_THRESHOLDS;
  if (tooHard(gloss, thresholds)) {
    diag.tooHard = true;
    // Optional too: the line it would replace is already a line.
    const simpler = await input.ports.llm
      .complete({
        ...req,
        label: `${req.label}:simplify`,
        messages: [
          ...req.messages,
          { role: "assistant", content: reply.text },
          {
            role: "user",
            content:
              `That used words this person does not know yet. Say the ` +
              `same thing far more simply, in the most ordinary words you ` +
              `would use with someone still learning. Same JSON shape.`,
          },
        ],
      })
      .catch(() => null);
    const easier = simpler ? parseCharacterReply(simpler.text) : null;
    if (easier && easier.say !== "") {
      const easierSay = truncateAtSentence(easier.say, input.state.lang).text;
      const easierGloss = await glossLine(input, easierSay, failures);
      // Keep it only if it actually got easier. A "simpler" line that is just
      // as hard is a wasted round trip, not a reason to discard the original.
      if (!tooHard(easierGloss, thresholds)) {
        say = easierSay;
        gloss = easierGloss;
        parsed = easier;
        diag.simplified = true;
      }
    }
  }

  // The reply the line came from: provider, model, and what the cache did.
  diag.provider = reply.provider;
  diag.model = reply.model;
  if (reply.usage) {
    diag.cacheRead = reply.usage.cacheReadTokens;
    diag.cacheWrite = reply.usage.cacheWriteTokens;
  }

  return {
    line: line(input.ports, id, say, parsed.did, parsed.didFirst),
    gloss,
    diag,
  };
}

/** One gloss call for one line. Never throws: glossing is an aid, and a scene
 *  that stops because a label could not be fetched would be a worse failure
 *  than a line with no labels. */
async function glossLine(
  input: TurnInput,
  text: string,
  failures?: { fault: SaviError | null },
): Promise<GlossWord[]> {
  const words = wordsOf(text, input.state.lang);
  if (words?.length === 0 || text.trim() === "") return [];
  try {
    const res = await input.ports.gloss.line({
      lang: input.state.lang,
      glossLang: input.settings.glossLang,
      line: text,
      ...(words ? { words } : {}),
    });
    return res.words;
  } catch (e) {
    // Recorded WITH ITS REASON, not just swallowed. The beat survives either
    // way; what must not survive is a coverage count of zero presented as a
    // fact, or a failure the learner cannot act on. The first fault wins —
    // a turn glosses several lines, and the second outage says nothing the
    // first did not.
    if (failures && failures.fault === null) {
      failures.fault = toSaviError(e, {
        component: "chat.gloss",
        code: "gloss_failed",
      });
    }
    return [];
  }
}

/** Who answers when the orchestrator names nobody.
 *
 *  The character who spoke most recently — the one the learner is plainly
 *  talking to — falling back to the first in the cast. Not "everyone": a
 *  silent scene is the bug, and three characters all answering at once is a
 *  different one. */
function defaultResponder(state: SceneState): CharacterId | null {
  // Among those PRESENT. A learner alone on the third floor who says
  // something is not answered by the superintendent in the lobby.
  const here = state.present;
  if (here.length === 0) return null;
  for (let i = state.transcript.length - 1; i >= 0; i -= 1) {
    const speaker = state.transcript[i].speaker;
    if (here.includes(speaker)) return speaker;
  }
  return here[0];
}

/** Parse a orchestrator reply and put it back in its lane.
 *
 *  The orchestrator narrating a character's LINE is the one fault worth
 *  repairing here rather than only forbidding: the repair has somewhere to send
 *  it. See `repairNarration`.
 */
function orchestrate(
  text: string,
  state: SceneState,
  register: readonly string[],
) {
  const parsed = parseOrchestratorReply(text, state.brief.cast, register);
  // Arrivals count as cast for the repair: if the orchestrator reported the
  // line of someone who walks in this turn, that line should be routed to them
  // rather than stranded in the narration.
  return parsed
    ? repairNarration(parsed, [...state.brief.cast, ...parsed.enter])
    : null;
}

/** Bring on whoever the orchestrator says has arrived.
 *
 *  Both halves are needed and they are easy to get half-right: the BRIEF's
 *  cast is what the orchestrator and the UI read (who is here,
    whose name is on a
 *  line), and the CAST is what `spawnBriefFor` reads (who has a persona and a
 *  channel, i.e. who can be asked to speak). A person in one and not the other
 *  is exactly the mute newcomer this fixes.
 *
 *  Capped at `CAST_CEILING`. Past it the arrival is dropped rather than the
 *  scene refused — someone described but not admitted is the old behaviour,
 *  which is survivable; an unbounded cast is a per-turn cost multiplier. */
function withArrivals(state: SceneState, arrivals: PersonaSheet[]): SceneState {
  const room = Math.max(0, CAST_CEILING - state.brief.cast.length);
  const names = new Set(
    state.brief.cast.map((c) => c.name.trim().toLowerCase()),
  );
  const entering = arrivals
    .filter(
      (p) =>
        !(p.id in state.cast.personas) &&
        !names.has(p.name.trim().toLowerCase()),
    )
    .slice(0, room);
  if (entering.length === 0) return state;
  return {
    ...state,
    brief: { ...state.brief, cast: [...state.brief.cast, ...entering] },
    cast: admit(state.cast, entering),
    // Someone who has just walked in is, by definition, here.
    present: [...state.present, ...entering.map((p) => p.id)],
  };
}

/** Apply the orchestrator's word on who is with the learner after this turn.
 *  `null` is "unchanged". Ids are already filtered to the cast by the parser.
 */
function withPresent(
  state: SceneState,
  present: CharacterId[] | null,
): SceneState {
  if (present === null) return state;
  return { ...state, present };
}

/** Resolve one learner turn. */
export async function resolveTurn(
  input: TurnInput,
  onBeat?: (line: TranscriptLine) => void,
): Promise<TurnResult> {
  const { act, ports } = input;
  const beats: TranscriptLine[] = [];
  const glossed: Record<string, GlossWord[]> = {};
  const diagnostics: TurnDiagnostic[] = [];
  // `fault` is the gloss outage (degrades a turn); `unanswered` is why a
  // character produced nothing (fails one only when nobody else answered).
  const failures: { fault: SaviError | null; unanswered: SaviError | null } = {
    fault: null,
    unanswered: null,
  };
  let state = input.state;

  // Delivered to the learner and whoever is WITH them — not to the whole
  // cast. A character left in the lobby does not hear the third floor. The
  // recipients are written onto the line so a restored scene rebuilds the
  // same channels rather than handing everyone everything.
  const emitTo = (line0: TranscriptLine, participants: CharacterId[]) => {
    const channel = { kind: "private" as const, participants };
    const l: TranscriptLine = { ...line0, heardBy: participants };
    beats.push(l);
    state = {
      ...state,
      cast: appendToChannel(state.cast, channel, l),
      transcript: [...state.transcript, l],
    };
    onBeat?.(l);
  };
  const emit = (line0: TranscriptLine) =>
    emitTo(line0, withThePlayer(state.present).participants);

  // Time passed for whoever was away. On the turn they are back, the
  // orchestrator's one line about what they did meanwhile goes to THEM alone —
  // in the transcript, so it survives a reopen; not to the learner, who was
  // not there for it. It is what the character knows when they next speak.
  const before = new Set(state.present);
  const offstage = (notes: Record<CharacterId, string>) => {
    for (const id of state.present) {
      if (before.has(id)) continue;
      const note = notes[id]?.trim();
      if (!note) continue;
      emitTo(line(ports, NARRATOR, "", note), [id]);
    }
  };

  // The learner's own act is a beat like any other, and it must be delivered
  // BEFORE anyone is spawned — a character that cannot see what was just said
  // to it would answer the previous turn.
  const actLine =
    act.mode === "speech"
      ? line(
          ports,
          PLAYER,
          act.text,
          act.did?.trim() ?? "",
          act.didFirst ?? false,
        )
      : line(ports, PLAYER, "", act.text);
  emit(actLine);

  // Glossing the learner's own words is what turns "they typed something" into
  // "they produced `facturar`" — lemmatized, so a conjugation counts. Only
  // speech: a non-verbal action is written in the narration language and is
  // not target-language production. Fired now and awaited at the end, so it
  // costs nothing on the critical path.
  const playerGloss =
    act.mode === "speech"
      ? glossLine(input, act.text, failures)
      : Promise.resolve<GlossWord[]>([]);

  // Indexed by the CURRENT brief's own beats, not by the scene's turn counter.
  // A re-plan adopts a fresh list of beats while `turn` keeps climbing (it is
  // the save sequence), so `beats[turn]` looked up the extension's beats[0]
  // at index 12 — undefined, every turn, for the whole extension.
  const planIndex = input.state.turn - (input.state.planFrom ?? 0);
  // The intent is the orchestrator's, and ONLY the orchestrator's. It is a plan
  // indexed by beat, so it lags a learner who moves faster than it — the
  // orchestrator can weigh that against what actually happened; a character
  // handed it just performs the beat, however stale.
  const intent = input.state.brief.beats[planIndex]?.intent ?? null;
  // COVERAGE-aware, which the raw beat pull was not. Reading `beats[i].pull`
  // directly meant a character was nudged toward words already said, and — far
  // worse — was handed NOTHING at all once the scene outlived its planned
  // beats, which is most of a five-minute scene. `steerFor` puts this beat's
  // own words first and tops up from whatever the scene still owes, so the
  // nudge never runs dry while a word is outstanding.
  const steer = steerFor(input.state.coverage, planIndex, input.state.brief);
  // The orchestrator sees the whole register, because it now picks from it: one
  // word per speaker that THIS moment gives them a reason to say. It used to
  // see only the head of the list, back when its only job with words was to
  // shape the situation toward them.
  const remaining = steer;
  // Who the learner is answering. The last character to speak to them, and
  // whether that line asked something — the orchestrator routes replies on it.
  const lastLine = [...input.state.transcript]
    .reverse()
    .find(
      (l) =>
        l.speaker !== PLAYER && l.speaker !== NARRATOR && l.say.trim() !== "",
    );
  const lastSpeaker = lastLine
    ? { id: lastLine.speaker, asked: /[?？]\s*$/.test(lastLine.say.trim()) }
    : null;
  const heard = `the player ${describeAct(act)}`;

  const orchestratorReq = buildOrchestratorPrompt({
    brief: state.brief,
    targetLangName: input.settings.targetLangName,
    narrationLangName: input.settings.narrationLangName,
    transcript: input.state.transcript,
    act,
    present: state.present,
    intent,
    remaining,
    lastSpeaker,
  });

  const plan = planTurnCalls(input.state, act);

  let narration = "";
  let goal: TurnResult["goal"] = "open";
  let speakers: CharacterId[] = [];
  let focus: Record<CharacterId, string> = {};
  let fastLine: TranscriptLine | null = null;

  if (plan.stages[0].kind === "orchestrator+character") {
    // The single-character fast path: nobody is waiting on anybody, so one
    // round trip covers the whole turn.
    const only = plan.stages[0].id;
    const [orchestratorReply, spoken] = await Promise.all([
      ports.llm.complete(orchestratorReq),
      speak({ ...input, state }, only, heard, steer, failures),
    ]);
    const parsed = orchestrate(orchestratorReply.text, state, steer);
    narration = parsed?.narration ?? "";
    goal = parsed?.goal ?? "open";
    state = withArrivals(state, parsed?.enter ?? []);
    state = withPresent(state, parsed?.present ?? null);
    offstage(parsed?.meanwhile ?? {});
    if (spoken) {
      fastLine = spoken.line;
      glossed[spoken.line.id] = spoken.gloss;
      diagnostics.push(spoken.diag);
    }
  } else {
    const orchestratorReply = await ports.llm.complete(orchestratorReq);
    const parsed = orchestrate(orchestratorReply.text, state, steer);
    narration = parsed?.narration ?? "";
    goal = parsed?.goal ?? "open";
    speakers = parsed?.speakers ?? [];
    focus = parsed?.focus ?? {};
    // Before the narration is emitted, so an arrival witnesses the line that
    // brings them on rather than starting from the turn after it — and so
    // someone who just left does not.
    state = withArrivals(state, parsed?.enter ?? []);
    state = withPresent(state, parsed?.present ?? null);
    offstage(parsed?.meanwhile ?? {});
  }

  // A turn that produces nothing is a dead scene — but the cure depends on
  // WHY nothing came back, and the first version of this got that wrong.
  //
  // Some acts are addressed to nobody. Checking your own passport, reading a
  // sign, counting your change: a real moment with no audience, where the
  // right answer is a line of narration and silence from everyone else.
  // Conscripting a character there invents someone looking over the
  // learner's shoulder. So an empty reply is treated as the orchestrator
  // FAILING to answer — including the case where it failed to parse, which
  // lands identically — and the orchestrator is asked again before anyone else
  // is asked to cover for it.
  if (!fastLine && speakers.length === 0 && narration === "") {
    const retry = await ports.llm.complete(
      withOrchestratorNudge(orchestratorReq),
    );
    const parsed = orchestrate(retry.text, state, steer);
    if (parsed) {
      narration = parsed.narration;
      goal = parsed.goal;
      speakers = parsed.speakers;
      focus = parsed.focus;
      state = withArrivals(state, parsed.enter);
      state = withPresent(state, parsed.present);
      offstage(parsed.meanwhile);
    }
  }

  // Only now, with the orchestrator given its second chance and its
  // instruction, does anyone get conscripted — and the ordering is the point. A
  // solo act that the orchestrator DESCRIBED needs nobody, and that is the
  // normal path for "I check my own passport". This covers what is left: a
  // spoken turn nobody answered, which is a dead end however well narrated, and
  // a turn that still has nothing on screen at all, which is the stall.
  //
  // `!fastLine` matters — on the single-character fast path somebody has
  // already answered, and firing this there would spawn them twice.
  // Held to in code, whatever the orchestrator said: a speaker who is not with
  // the learner cannot be heard. This is the line that used to let the
  // superintendent answer from the lobby.
  speakers = speakers.filter((id) => state.present.includes(id));
  // The fast path's line too. It was written in parallel with the
  // orchestrator's call, before anyone knew whether its speaker would still be
  // here — "you climb to the third floor" and the superintendent answered
  // from the lobby anyway, because the filter above never saw this line.
  if (fastLine && !state.present.includes(fastLine.speaker)) {
    delete glossed[fastLine.id];
    diagnostics.splice(
      diagnostics.findIndex((d) => d.speaker === fastLine?.speaker),
      1,
    );
    fastLine = null;
  }

  const unanswered = act.mode === "speech" && act.text.trim() !== "";
  if (!fastLine && speakers.length === 0 && (unanswered || narration === "")) {
    const fallback = defaultResponder(state);
    if (fallback) speakers = [fallback];
  }

  if (narration !== "") emit(line(ports, NARRATOR, "", narration));
  if (fastLine) emit(fastLine);

  let answered = fastLine !== null;
  if (speakers.length > 0) {
    // Concurrently: three characters reacting is one wait, not three.
    const spoken = await Promise.all(
      speakers.map((id) =>
        speak({ ...input, state }, id, heard, steer, failures, focus[id]),
      ),
    );
    for (const s of spoken) {
      if (!s) continue;
      glossed[s.line.id] = s.gloss;
      diagnostics.push(s.diag);
      emit(s.line);
      answered = true;
    }
  }

  // Everyone asked came back with nothing usable — an outage, or valid JSON
  // with the wrong key. A spoken line nobody answers is a dead end, so the
  // default responder gets one more try before the turn gives up.
  if (!answered && unanswered) {
    const fallback = defaultResponder(state);
    const s = fallback
      ? await speak({ ...input, state }, fallback, heard, steer, failures)
      : null;
    if (s) {
      glossed[s.line.id] = s.gloss;
      diagnostics.push(s.diag);
      emit(s.line);
      answered = true;
    }
  }

  // Nothing but the learner's own line: no narration, nobody answering. That
  // is not a beat, so it is not presented as one — the turn fails with the
  // reason the characters gave, and the caller takes the learner's line back
  // off the screen so it can be sent again.
  if (!answered && narration === "") {
    throw (
      failures.unanswered ??
      fault({ component: "chat.turn", code: "ai_reply_unusable" })
    );
  }

  glossed[actLine.id] = await playerGloss;

  return {
    state: {
      ...state,
      turn: state.turn + 1,
      outcome: goal === "open" ? null : goal,
    },
    beats,
    diagnostics,
    goal,
    glossed,
    glossFault: failures.fault,
  };
}

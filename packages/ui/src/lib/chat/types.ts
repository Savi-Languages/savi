// Domain types for situation-simulation scenes (SV-10). Types only — no logic,
// so every other module in `chat/` can import this without a cycle.

/** A character id. `"player"` and `"narrator"` are reserved. */
export type CharacterId = string;

export const PLAYER: CharacterId = "player";
export const NARRATOR: CharacterId = "narrator";

/** Who witnessed a line.
 *
 *  The spine of character isolation: a line delivered on a private channel
 *  reaches only its participants, so an official genuinely does not know what
 *  you told the clerk. Modelled as data rather than as prose discipline
 *  because prose discipline is exactly what leaks. */
export type Channel =
  { kind: "scene" } | { kind: "private"; participants: CharacterId[] };

/** What fixes a character's identity across stateless spawns.
 *
 *  Each character is a separate LLM call with no memory, so everything that
 *  makes them *them* has to be re-sent verbatim every beat. Short on purpose:
 *  a long sheet is a long prompt on the critical path, N times per turn. */
export interface PersonaSheet {
  id: CharacterId;
  name: string;
  /** "check-in agent", "border officer" — what they are in the scene. */
  role: string;
  /** How they speak: clipped, warm, bureaucratic, impatient. */
  voice: string;
  /** What they know at scene start, in one sentence. Bounds them. */
  knows: string;
  /** What they want. Gives them a reason to push back. */
  wants: string;
}

/** One word the scene is being built to exercise. */
export interface TargetWord {
  lemma: string;
  gloss: string;
  /** Which ranking surfaced it — the planner uses this to decide whether the
   *  NPC should SAY the word or the learner should be pushed to produce it. */
  direction: "comprehension" | "production";
}

/** A beat the planner committed to, in order. */
export interface PlannedBeat {
  /** Target lemmas this beat should pull for. May be empty. */
  pull: string[];
  /** What should happen, one short line. */
  intent: string;
}

export interface SceneBrief {
  title: string;
  setting: string;
  /** What the LEARNER is trying to achieve — concrete enough to resolve. */
  goal: string;
  cast: PersonaSheet[];
  beats: PlannedBeat[];
  /** The lemmas the beats pull for — the planner's priority within the
   *  lexicon, and nothing more. Not a commitment: the scene owes nobody a
   *  number of words. */
  targets: string[];
  /** Due lemmas the planner judged could plausibly come up in THIS situation:
   *  wider than any beat's pull, far narrower than the pool it chose from.
   *  Handed to characters as a vocabulary to prefer — never a list to work
   *  through — and any of them landing counts. */
  lexicon: string[];
  /** The opening situation handed to the learner. */
  opening: string;
  /** Who is with the learner as the scene opens. A cast member the planner
   *  wrote to arrive later ("Mariana rushes in from the stairwell") is in the
   *  cast and not here. Absent means everyone. */
  present?: CharacterId[];
}

export type Speaker = CharacterId;

/** Did the learner witness this line?
 *
 *  Nearly always. The exception is a line the orchestrator writes to ONE
 *  character about what they did while they were away from the learner — it is
 *  in the transcript so it survives a reopen, and it is nobody else's: not
 *  shown, not spoken aloud, not counted as something the learner read. Every
 *  consumer that renders, voices, grades or writes back a line asks this.
 */
export function heardByPlayer(line: Pick<TranscriptLine, "heardBy">): boolean {
  return !line.heardBy || line.heardBy.includes(PLAYER);
}

export interface TranscriptLine {
  id: string;
  speaker: Speaker;
  /** Target-language speech. Empty for a pure action or narration line. */
  say: string;
  /** Stage direction — what was done, or what the narrator reports. Rendered
   *  in the native language unless the learner turned that off. */
  did: string;
  /** Who this line reached — the learner and whoever was with them. Recorded
   *  so a restored scene rebuilds the same channels a live one had, rather
   *  than handing every character every line. Absent on lines saved before
   *  presence existed, which read as everyone. */
  heardBy?: CharacterId[];
  /** Whether `did` happened BEFORE `say` rather than after it.
   *
   *  Order is not decoration: a clerk who checks the schedule and then quotes
   *  a time is doing something different from one who quotes a time and then
   *  checks. Rendering every action underneath made the second reading the
   *  only one available. Optional so transcripts saved before this defaulted
   *  to what they already showed. */
  didFirst?: boolean;
  atMs: number;
}

/** The learner's two modes of acting.
 *
 *  Speech is the language practice and may be spoken or typed; a non-verbal
 *  action is *not* target-language production and is typed only, so an STT
 *  pass never garbles "I hand over my passport" into dialogue.
 *
 *  A speech act may carry `did` — something done in the SAME beat, waving
 *  while greeting. Without it, saying and doing cost two turns and the NPC
 *  answers the first half before the second arrives, which is not how either
 *  one happened. It stays optional and separate from `text` because only
 *  `text` is target-language production: `did` is never glossed, never
 *  counted, and never sent through speech-to-text. */
export type LearnerAct =
  | {
      mode: "speech";
      text: string;
      did?: string;
      /** The action came first — the learner typed it in the primary box and
       *  added speech under it. Rendered in that order, same as an NPC's
       *  `didFirst`: waving and then speaking is not speaking and then
       *  waving. */
      didFirst?: boolean;
    }
  | { mode: "action"; text: string };

export type Outcome = "succeeded" | "failed" | "abandoned";

/** Per-character verbatim transcripts. See `cast.ts` for the append rule. */
export interface Cast {
  personas: Record<CharacterId, PersonaSheet>;
  /** What each character has personally witnessed, in order. */
  channels: Record<CharacterId, TranscriptLine[]>;
}

/** Who has used each planned lemma so far. */
export interface Coverage {
  /** Every lemma a hit can count against: the brief's targets first (the
   *  planner's priority), then the rest of its lexicon. No denominator lives
   *  here any more — see coverage.ts for the two it used to have and why
   *  neither survived. */
  lexicon: string[];
  /** lemma → whether the NPC said it or the learner produced it. Player use
   *  outranks NPC use: being shown a word is not the same as reaching for it.
   */
  surfaced: Record<string, "npc" | "player">;
}

export interface SceneState {
  id: string;
  lang: string;
  brief: SceneBrief;
  cast: Cast;
  transcript: TranscriptLine[];
  coverage: Coverage;
  /** Who is with the learner right now — the characters who hear what is
   *  said and can answer. The orchestrator moves people in and out; a character
   *  left on the ground floor when the learner climbs to the third does not
   *  hear the third floor and cannot speak from it. That is the failure this
   *  exists for: the superintendent kept talking from the lobby. */
  present: CharacterId[];
  /** Completed learner turns. */
  turn: number;
  /** The turn at which the CURRENT brief was adopted.
   *
   *  `brief.beats` is a plan indexed from zero, and a re-plan brings a
   *  brand-new list of beats while `turn` keeps climbing (it is the save
   *  sequence, and the debrief's "how long" figure). Without this offset the
   *  extension's beats[0] was looked up at beats[12], so every turn after an
   *  extension ran with no intent and no word plan at all. Absent on scenes
   *  saved before it existed, which reads as zero. */
  planFrom?: number;
  outcome: Outcome | null;
  startedAtMs: number;
}

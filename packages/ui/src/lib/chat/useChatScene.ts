// The one React file in `chat/`.
//
// Everything it orchestrates is pure and separately tested; this exists only
// to connect that logic to the things a component needs — state that
// re-renders, the API client, the offline queue, TTS, and the engagement
// clock. Keeping it thin is what keeps the scene loop testable without a DOM.

import { useCallback, useMemo, useRef, useState } from "react";
import { fault, toSaviError } from "../saviError";
import type { SaviError } from "../saviError";
import { api, drainSoon, queue } from "../instances";
import { speak, stopSpeaking } from "../speech";
import { voiceQueue } from "./voiceQueue";
import type { GlossWord, HeardTextPayload } from "../types";
import type { ScenePorts, TurnSettings } from "./beat";
import { cloudGloss } from "./gloss";
import { cloudLlm } from "./llm";
import {
  npcHeardPayload,
  npcReadPayload,
  playerSpokenPayloads,
  playerUnsplitPayload,
  tapGlossPayload,
} from "./events";
import { visibleLemmas } from "./echo";
import { settledWithin, SPEECH_GRACE_MS } from "./pacing";
import {
  fromSessionDetail,
  shouldSave,
  toSaveBody,
  toTurnBody,
} from "./persistence";
import type { PlannerInput } from "./prompt/planner";
import type { TurnDiagnostic } from "./beat";
import { applyTurn, continueScene, planScene, steer } from "./scene";
import type { ReplanReason } from "./scene";
import type { Ending } from "./scene";
import type { ChatSettings } from "./settings";
import type {
  CharacterId,
  LearnerAct,
  SceneState,
  TranscriptLine,
} from "./types";
import { NARRATOR, PLAYER, heardByPlayer } from "./types";
import { assignVoices } from "./voices";

export interface UseChatScene {
  scene: SceneState | null;
  beats: TranscriptLine[];
  glossed: Record<string, GlossWord[]>;
  busy: boolean;
  /** What stopped the scene, as an object the UI can open up. */
  error: SaviError | null;
  /** Set when the scene is playable but NOT being saved. */
  /** Something degraded but the scene plays on — a failed save, a gloss
   *  outage. Shown quietly; the scene is still usable. */
  saveError: SaviError | null;
  ending: Ending | null;
  start(input: PlannerInput, lang: string): Promise<void>;
  /** Take a turn. `extendWith` is the word pool the loop re-plans from when
   *  the goal resolves before the scene has finished its words. */
  act(
    act: LearnerAct,
    extendWith?: Omit<PlannerInput, "previous">,
  ): Promise<void>;
  keepGoing(input: Omit<PlannerInput, "previous">): Promise<void>;
  resume(id: string): Promise<void>;
  say(line: TranscriptLine): void;
  /** Label one tapped word, fetching it if the gloss pass skipped it. */
  lookUp(line: TranscriptLine, word: string): Promise<string | null>;
  /** End the scene deliberately. With a resolved goal no longer stopping it,
   *  this and finishing the words are the only two ways out. */
  finish(): void;
  reset(): void;
}

/** Queue one scene encounter AND ask for it to be sent.
 *
 *  Every scene write goes through here. Enqueueing alone left them sitting in
 *  the outbox until something else in the app happened to drain it, so a
 *  learner who only did scenes saw "words reviewed today" stay at 0, a tapped
 *  word kept being treated as known, and events that drained after midnight
 *  counted toward the next day. Every other enqueue site in the app drains;
 *  this makes it impossible for a scene site to forget. */
function record(payload: HeardTextPayload): void {
  void queue.enqueue("heardText", payload).then(drainSoon);
}

export function useChatScene(
  settings: ChatSettings,
  langNames: TurnSettings,
): UseChatScene {
  const [scene, setScene] = useState<SceneState | null>(null);
  const [beats, setBeats] = useState<TranscriptLine[]>([]);
  const [glossed, setGlossed] = useState<Record<string, GlossWord[]>>({});
  const [busy, setBusyState] = useState(false);
  /** The same flag, readable inside a callback. `act` used to check the
   *  closure's `busy`, which is whatever it was when the callback was last
   *  rebuilt — a second tap could start a second turn over the first. */
  const busyRef = useRef(false);
  const setBusy = useCallback((on: boolean) => {
    busyRef.current = on;
    setBusyState(on);
  }, []);
  const [error, setError] = useState<SaviError | null>(null);
  const [ending, setEnding] = useState<Ending | null>(null);
  /** True between "the scene is over" and "the debrief is on screen" — the
   *  closing line is still being spoken. Folded into `busy` so the composer is
   *  not accepting a turn for a scene that has already ended. */
  const [settling, setSettling] = useState(false);
  const revealed = useRef<string[]>([]);
  /** Bumped whenever the scene the hook is showing changes. A deferred
   *  debrief checks it before landing, so leaving a scene mid-utterance cannot
   *  pop its debrief over the next one. */
  const sceneToken = useRef(0);
  /** Resolves when the last thing we asked the platform to say has stopped. */
  const speechSettled = useRef<Promise<void>>(Promise.resolve());
  /** The in-flight (or last) head write — `false` when it failed. An append
   *  waits on it, because the server refuses a turn for an unknown scene. */
  const headWrite = useRef<Promise<boolean>>(Promise.resolve(true));
  /** Why the scene is not being stored, if it is not. Shown quietly: it does
   *  not stop the scene, and it must not be discovered by finding an empty
   *  history weeks later. */
  const [saveError, setSaveError] = useState<SaviError | null>(null);

  const ports: ScenePorts = useMemo(
    () => ({
      llm: cloudLlm(api, settings.model),
      gloss: cloudGloss(api),
      now: () => Date.now(),
      id: () => crypto.randomUUID(),
    }),
    [settings.model],
  );

  const turnSettings: TurnSettings = useMemo(
    () => ({ ...langNames, thresholds: settings.thresholds }),
    [langNames, settings.thresholds],
  );

  const voices = useMemo(
    () =>
      scene
        ? assignVoices(
            scene.brief.cast.map((c) => c.id),
            typeof window !== "undefined" && window.speechSynthesis
              ? (window.speechSynthesis.getVoices() as unknown as Parameters<
                  typeof assignVoices
                >[1])
              : [],
            scene.lang,
          )
        : {},
    [scene],
  );

  /** The scene's one voice queue. Lines play in order — two characters
   *  answering in one turn used to cancel each other, since `speak` silences
   *  whatever is sounding — and `settled` is when the last falls silent. */
  const spoken = useRef(
    voiceQueue<{ lang: string } & Parameters<typeof speak>[2] & object>(
      (text, { lang, ...opts }) => speak(text, lang, opts),
      stopSpeaking,
    ),
  );

  /** Speak, in turn, and remember when the scene falls silent. */
  const voice = useCallback(
    (
      text: string,
      lang: string,
      speaker: CharacterId,
      onStart?: () => void,
    ) => {
      void spoken.current.say(text, { ...voices[speaker], lang, onStart });
      speechSettled.current = spoken.current.settled();
    },
    [voices],
  );

  /** Silence the current line and drop any still queued. Every place the
   *  scene goes quiet on purpose — the learner acts, ends, leaves — comes
   *  through here, never `stopSpeaking` directly: that would end one line and
   *  let the next queued one start. */
  const silence = useCallback(() => spoken.current.stop(), []);

  /** Speak one line, and record the HEARING as its own encounter.
   *
   *  Separate from the read encounter on purpose (the founder's rule): a
   *  sentence shown and the same sentence voiced are two different retrievals,
   *  stamped at the moment each actually happened. */
  const say = useCallback(
    (line: TranscriptLine) => {
      if (!scene || line.say.trim() === "" || line.speaker === PLAYER) return;
      // A replay tap interrupts — that is what the tap is for. Only a turn's
      // own lines wait for one another.
      silence();
      // Recorded when the line STARTS sounding, and only then — with no voice
      // for the language, or the line dropped from the queue, nothing was
      // heard and nothing is recorded.
      voice(line.say, scene.lang, line.speaker, () => {
        const payload = npcHeardPayload(scene.lang, scene.id, line, Date.now());
        if (payload) record(payload);
      });
    },
    [scene, voice, silence],
  );

  /** Record what a beat means for the learning log, and voice it if asked. */
  const land = useCallback(
    (state: SceneState, line: TranscriptLine, auto: boolean) => {
      if (line.speaker === PLAYER || line.speaker === NARRATOR) return;
      // Not shown, not spoken, not counted: a line the learner was not there
      // for is not an encounter they had.
      if (!heardByPlayer(line)) return;
      const read = npcReadPayload(state.lang, state.id, line);
      // Only when the text was actually on screen. In audio-only mode the
      // learner did not read it, and claiming they did would inflate exactly
      // the signal the mode exists to avoid.
      if (read && settings.npcTextWithAudio) record(read);
      if (auto && settings.voiceOut) {
        voice(line.say, state.lang, line.speaker, () => {
          const heard = npcHeardPayload(state.lang, state.id, line, Date.now());
          if (heard) record(heard);
        });
      }
    },
    [settings.npcTextWithAudio, settings.voiceOut, voice],
  );

  /** Write the scene's HEAD — brief, opening lines, metadata.
   *
   *  Once at scene start, and again only when the scene is re-planned. Never
   *  awaited: a scene that refuses to continue because a save failed would be
   *  a worse outcome than losing the save.
   *
   *  But never silent either. Swallowing this meant a deployment whose object
   *  store was unset or misconfigured looked exactly like one that was
   *  working — scenes played, nothing was stored, and the resume list read
   *  "no earlier scenes yet" as though that were a fact about the learner.
   *  The promise is kept in `headWrite` so an append cannot outrun it. */
  /** Turns written to nobody yet, by `seq`, oldest retried first.
   *
   *  A failed append used to be forgotten the moment a LATER one succeeded:
   *  that success cleared the notice, nothing ever went back for the missing
   *  turn, and a probe ended up storing seqs [0, 2]. A part stays here until
   *  the server has it, and the notice stays up until nothing is left. */
  const unsaved = useRef<Map<number, Record<string, unknown>>>(new Map());

  /** Clear the notice only if it is a SAVE fault — the same slot carries a
   *  gloss outage, which a successful save says nothing about. */
  const clearSaveFault = useCallback(() => {
    if (unsaved.current.size > 0) return;
    setSaveError((prev) => (prev?.component === "chat.save" ? null : prev));
  }, []);

  const saveHead = useCallback(
    (state: SceneState, glosses: Record<string, GlossWord[]>) => {
      headWrite.current = api
        .saveChatSession(
          toSaveBody(state, glosses, null) as unknown as Record<
            string,
            unknown
          >,
        )
        .then(() => {
          clearSaveFault();
          return true;
        })
        .catch((e) => {
          setSaveError(
            toSaviError(e, { component: "chat.save", code: "scene_unsaved" }),
          );
          return false;
        });
    },
    [clearSaveFault],
  );

  /** Send every outstanding part, oldest first, stopping at the first that
   *  fails — it and everything after it stay queued for the next turn. */
  const flush = useCallback(
    async (state: SceneState, glosses: Record<string, GlossWord[]>) => {
      for (const seq of [...unsaved.current.keys()].sort((a, b) => a - b)) {
        const body = unsaved.current.get(seq);
        if (!body) continue;
        try {
          await api.appendChatTurn(state.id, body);
        } catch (e) {
          // A 404 means the head is missing, not that the turn was bad.
          // Write it and try once more.
          let failure: unknown = e;
          if ((e as { status?: number })?.status === 404) {
            saveHead(state, glosses);
            if ((await headWrite.current) === false) return;
            try {
              await api.appendChatTurn(state.id, body);
              failure = null;
            } catch (again) {
              failure = again;
            }
          }
          if (failure !== null) {
            setSaveError(
              toSaviError(failure, {
                component: "chat.save",
                code: "scene_unsaved",
              }),
            );
            return;
          }
        }
        unsaved.current.delete(seq);
      }
      clearSaveFault();
    },
    [saveHead, clearSaveFault],
  );

  /** Append ONE turn.
   *
   *  Constant-size whatever the scene's length — the reason the transcript is
   *  stored in parts at all. `seq` is the turn index before it resolved, so a
   *  retried save replaces its turn rather than adding one. */
  const saveTurn = useCallback(
    async (
      state: SceneState,
      seq: number,
      lines: TranscriptLine[],
      glosses: Record<string, GlossWord[]>,
      ended: boolean,
      diagnostics: TurnDiagnostic[] = [],
    ) => {
      if (!shouldSave(state.turn, ended)) return;
      unsaved.current.set(
        seq,
        toTurnBody(
          state,
          seq,
          lines,
          glosses,
          ended ? Date.now() : null,
          diagnostics,
        ) as unknown as Record<string, unknown>,
      );
      // The server refuses a turn for a scene it has never seen. A head write
      // that FAILED used to switch every later append off for the rest of the
      // scene; it is retried here instead, and the turns wait in `unsaved`.
      if ((await headWrite.current) === false) {
        saveHead(state, glosses);
        if ((await headWrite.current) === false) return;
      }
      await flush(state, glosses);
    },
    [saveHead, flush],
  );

  const start = useCallback(
    async (input: PlannerInput, lang: string) => {
      setBusy(true);
      setError(null);
      setEnding(null);
      revealed.current = [];
      sceneToken.current += 1;
      setSettling(false);
      setSaveError(null);
      headWrite.current = Promise.resolve(true);
      unsaved.current = new Map();
      try {
        const next = await planScene(input, ports, lang);
        setScene(next);
        setBeats(next.transcript);
        setGlossed({});
        // Saved at turn 0 so an abandoned scene still appears in the list —
        // "I started something and walked away" is worth being able to
        // return to. It is also what every later turn appends ONTO: the
        // server refuses a turn for a scene it has never seen.
        saveHead(next, {});
      } catch (e) {
        setError(
          toSaviError(e, {
            component: "chat.scene",
            code: "scene_unplannable",
          }),
        );
      } finally {
        setBusy(false);
      }
    },
    [ports, saveHead],
  );

  /** Extend the scene in place: a new goal, the same conversation.
   *
   *  One code path for both the button and the loop's own extension; `why`
   *  is the only difference, and it decides whether the word pool may grow. */
  const extend = useCallback(
    async (
      from: SceneState,
      input: Omit<PlannerInput, "previous">,
      why: "asked" | ReplanReason,
    ): Promise<SceneState | null> => {
      const token = sceneToken.current;
      const next = await continueScene(from, input, ports, why);
      // Left, restarted or ended while the planner was out: the plan is for a
      // scene that is no longer on screen.
      if (sceneToken.current !== token) return null;
      if (!next) return null;
      setScene(next);
      setBeats(next.transcript);
      setEnding(null);
      sceneToken.current += 1;
      setSettling(false);
      // A re-plan replaces the brief, so the head is written again. The turns
      // already appended are untouched — the row's part_count never goes down.
      saveHead(next, glossed);
      return next;
    },
    [ports, saveHead, glossed],
  );

  const act = useCallback(
    async (
      learnerAct: LearnerAct,
      extendWith?: Omit<PlannerInput, "previous">,
    ) => {
      if (!scene || busyRef.current) return;
      setBusy(true);
      setError(null);
      silence();
      // The scene this turn belongs to. Every await below can come back to a
      // different one — the learner pressed Back, New scene, or End — and a
      // turn that lands then would put the old scene back over the setup
      // screen, speak its line, and append at a `seq` that overwrites the
      // ended marker on the server.
      const token = sceneToken.current;
      const current = () => sceneToken.current === token;
      try {
        const result = await applyTurn(
          scene,
          learnerAct,
          turnSettings,
          ports,
          (line) => {
            // Progressive render: the narrator's line appears while a character
            // is still being written. With nothing streaming, this IS the
            // latency story.
            if (current()) setBeats((prev) => [...prev, line]);
          },
        );
        if (!current()) return;

        setScene(result.state);
        setGlossed((prev) => ({ ...prev, ...result.glossed }));
        // Coverage and the difficulty gate both come from the gloss. When it
        // fails, the honest reading of "0/13 words" is "we could not tell",
        // not "the scene used none of them".
        // The gloss failure's own cause, not a restatement of the symptom:
        // "word tracking is unavailable" is what the learner can already see.
        if (result.glossFault !== null) {
          setSaveError((prev) => prev ?? result.glossFault);
        }

        for (const line of result.beats) land(result.state, line, true);

        setEnding(null);
        if (result.replan === "goal") {
          // The goal resolved. That is a MOMENT — the scene's last line is
          // usually the one that says whether it worked — so the learner gets
          // the pause: see how it went, keep going, or a new scene. Keep
          // going is the re-plan; the loop does not take that decision for
          // them. (It briefly did, when a resolved goal could leave words
          // owed. Nothing is owed now.) The banner waits for the line to
          // finish being spoken, or it would cut it off mid-sentence.
          const token = sceneToken.current;
          setSettling(true);
          void settledWithin(speechSettled.current, SPEECH_GRACE_MS).then(
            () => {
              setSettling(false);
              if (sceneToken.current === token) {
                setEnding({ outcome: result.state.outcome ?? "succeeded" });
              }
            },
          );
        } else if (result.replan === "words" && extendWith) {
          // The register ran out with the goal still open. Nothing to decide:
          // the scene refreshes its words toward the same goal, behind the
          // closing line so the new beats do not land on top of a sentence
          // still being spoken, with `busy` held so the learner is not typing
          // into a scene being rewritten. If the refresh fails the scene just
          // plays on without a register — the goal is still live.
          const token = sceneToken.current;
          setSettling(true);
          void settledWithin(speechSettled.current, SPEECH_GRACE_MS).then(
            async () => {
              if (sceneToken.current !== token) {
                setSettling(false);
                return;
              }
              // Fails soft — the goal is still live — but never silently: a
              // scene whose words stopped refreshing says so.
              const refreshed = await extend(
                result.state,
                extendWith,
                "words",
              ).catch((e) => {
                setSaveError(
                  (prev) =>
                    prev ??
                    toSaviError(e, {
                      component: "chat.scene",
                      code: "scene_unplannable",
                    }),
                );
                return undefined;
              });
              if (refreshed === null && sceneToken.current === token) {
                setSaveError(
                  (prev) =>
                    prev ??
                    fault({
                      component: "chat.scene",
                      code: "scene_unplannable",
                    }),
                );
              }
              setSettling(false);
            },
          );
        }

        // The learner's own production, split into recalled and copied by what
        // was on screen when they said it.
        if (learnerAct.mode === "speech") {
          const actLine = result.beats[0];
          const words = result.glossed[actLine?.id ?? ""] ?? [];
          const visible = visibleLemmas(
            scene.transcript,
            glossed,
            revealed.current,
          );
          for (const payload of playerSpokenPayloads(
            scene.lang,
            scene.id,
            words,
            visible,
            actLine?.atMs ?? Date.now(),
          )) {
            record(payload);
          }
          // No lemmas because the gloss FAILED: still the learner's
          // production, so it is recorded unsplit rather than dropped.
          if (words.length === 0 && result.glossFault !== null) {
            const unsplit = playerUnsplitPayload(
              scene.lang,
              scene.id,
              learnerAct.text,
              actLine?.atMs ?? Date.now(),
            );
            if (unsplit) record(unsplit);
          }
        }
        // Only THIS turn's lines and labels — that is what "append" means,
        // and sending the whole conversation again is what this replaced.
        // A resolved goal stamps the row ended, as the loop's endings always
        // did; a turn after Keep going carries null and clears it again.
        void saveTurn(
          result.state,
          scene.turn,
          result.beats,
          result.glossed,
          result.replan === "goal",
          result.diagnostics,
        );
      } catch (e) {
        if (!current()) return;
        // The learner's line went up progressively and nobody heard it. Take
        // it back down, so what is on screen is what the scene holds and the
        // line can simply be sent again.
        setBeats(scene.transcript);
        setError(
          toSaviError(e, { component: "chat.turn", code: "turn_failed" }),
        );
      } finally {
        setBusy(false);
      }
    },
    [scene, turnSettings, ports, land, glossed, saveTurn, extend, setBusy],
  );

  const keepGoing = useCallback(
    async (input: Omit<PlannerInput, "previous">) => {
      if (!scene) return;
      setBusy(true);
      setError(null);
      try {
        if (!(await extend(scene, input, "asked"))) {
          setError(
            fault({ component: "chat.scene", code: "scene_unplannable" }),
          );
        }
      } catch (e) {
        setError(
          toSaviError(e, { component: "chat.turn", code: "turn_failed" }),
        );
      } finally {
        setBusy(false);
      }
    },
    [scene, extend],
  );

  /** A tapped word: get a label for it, and record the failed retrieval.
   *
   *  EVERY word is tappable, not only the ones the gloss pass labelled. It
   *  skips words it believes the learner knows — which is a belief, and the
   *  tap is the learner saying otherwise. When there is no stored label this
   *  translates the one word with its line as context, which is the same
   *  single-word path the reader uses.
   *
   *  The encounter is recorded either way, and recorded FIRST: it is a fact
   *  about what the learner did, and it should not depend on whether a
   *  translation happened to come back. */
  const lookUp = useCallback(
    async (line: TranscriptLine, word: string): Promise<string | null> => {
      if (!scene) return null;
      revealed.current = [...revealed.current, word.toLowerCase()];
      record(tapGlossPayload(scene.lang, scene.id, line, word, Date.now()));

      const known = (glossed[line.id] ?? []).find(
        (w) => w.word.toLowerCase() === word.toLowerCase(),
      )?.gloss;
      if (known) return known;
      try {
        const res = await api.translate(
          word,
          langNames.glossLang,
          scene.lang,
          line.say,
        );
        return res.text.trim() || null;
      } catch {
        // A label that will not load is a label the learner does not get.
        // It is not a reason to lose the tap, which is already recorded.
        return null;
      }
    },
    [scene, glossed, langNames.glossLang],
  );

  const resume = useCallback(async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      const detail = await api.getChatSession(id);
      const restored = fromSessionDetail(detail);
      // The save state belongs to the scene being left. A failed head write
      // there would otherwise refuse every append to this one, and its
      // "not being saved" notice would sit over a scene that is.
      headWrite.current = Promise.resolve(true);
      unsaved.current = new Map();
      setSaveError(null);
      setScene(restored.scene);
      setBeats(restored.scene.transcript);
      setGlossed(restored.glossed);
      setEnding(null);
      revealed.current = [];
      sceneToken.current += 1;
      setSettling(false);
    } catch (e) {
      // `scene_unreadable` is only the ACTIVITY, and it is a fallback: a fault
      // that already knows better passes straight through `toSaviError`, so a
      // head that is gone reaches the learner AS `scene_head_missing` rather
      // than under "the saved scene could not be reopened". This pair is what
      // an un-faulted throw gets — a transport failure, most likely.
      setError(
        toSaviError(e, { component: "chat.history", code: "scene_unreadable" }),
      );
    } finally {
      setBusy(false);
    }
  }, []);

  const finish = useCallback(() => {
    // Not mid-turn: the turn would land after this, reset the ending, and
    // append over the ended marker. The button is disabled too; this is the
    // part that does not depend on the UI remembering.
    if (busyRef.current) return;
    // A words re-plan can still be out (it runs behind the closing line, with
    // `busy` already down). Landing after this, it would clear the ending.
    sceneToken.current += 1;
    silence();
    setSettling(false);
    // The learner's call, and the only way a scene ends. `outcome` is the
    // state of whichever goal was in play: a resolved one re-plans within a
    // grace window, so this is nearly always "the goal was still open".
    setEnding({ outcome: scene?.outcome ?? "abandoned" });
    // The row's `endedAtMs` used to be written by the loop's own endings, and
    // the learner's End never wrote it. Now the learner's End is the only
    // ending there is. An empty part at the current sequence carries the
    // timestamp; a later turn at the same sequence (after Keep going) simply
    // replaces it, which is what a retried save does anyway.
    if (scene) void saveTurn(scene, scene.turn, [], {}, true);
  }, [scene, saveTurn]);

  const reset = useCallback(() => {
    silence();
    setScene(null);
    setBeats([]);
    setGlossed({});
    setEnding(null);
    setError(null);
    setSettling(false);
    revealed.current = [];
    sceneToken.current += 1;
    // Keyed by `seq` alone, so they must not survive into the next scene,
    // where a flush would append them under the wrong scene's id.
    unsaved.current = new Map();
  }, []);

  return {
    scene,
    beats,
    glossed,
    busy: busy || settling,
    error,
    saveError,
    ending,
    start,
    act,
    keepGoing,
    resume,
    say,
    lookUp,
    finish,
    reset,
  };
}

/** Words the scene still wants — surfaced for the UI's own steering hints. */
export function remainingWords(scene: SceneState | null): string[] {
  return scene ? steer(scene) : [];
}

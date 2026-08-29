// The one React file in `chat/`.
//
// Everything it orchestrates is pure and separately tested; this exists only
// to connect that logic to the things a component needs — state that
// re-renders, the API client, the offline queue, TTS, and the engagement
// clock. Keeping it thin is what keeps the scene loop testable without a DOM.

import { useCallback, useMemo, useRef, useState } from "react";
import { describeError } from "../api";
import { api, queue } from "../instances";
import { speak, stopSpeaking } from "../speech";
import type { GlossWord } from "../types";
import type { ScenePorts, TurnSettings } from "./beat";
import { cloudGloss } from "./gloss";
import { cloudLlm } from "./llm";
import { npcHeardPayload, npcReadPayload, playerSpokenPayloads, tapGlossPayload } from "./events";
import { visibleLemmas } from "./echo";
import { fromSaveBody, shouldSave, toSaveBody } from "./persistence";
import type { PlannerInput } from "./prompt/planner";
import { applyTurn, continueScene, planScene, steer } from "./scene";
import type { Ending } from "./scene";
import type { ChatSettings } from "./settings";
import type { LearnerAct, SceneState, TranscriptLine } from "./types";
import { NARRATOR, PLAYER } from "./types";
import { assignVoices } from "./voices";

export interface UseChatScene {
  scene: SceneState | null;
  beats: TranscriptLine[];
  glossed: Record<string, GlossWord[]>;
  busy: boolean;
  error: string | null;
  ending: Ending | null;
  start(input: PlannerInput, lang: string): Promise<void>;
  act(act: LearnerAct): Promise<void>;
  keepGoing(input: Omit<PlannerInput, "previous">): Promise<void>;
  resume(id: string): Promise<void>;
  say(line: TranscriptLine): void;
  reveal(line: TranscriptLine, word: string, gloss: string): void;
  reset(): void;
}

export function useChatScene(settings: ChatSettings, langNames: TurnSettings): UseChatScene {
  const [scene, setScene] = useState<SceneState | null>(null);
  const [beats, setBeats] = useState<TranscriptLine[]>([]);
  const [glossed, setGlossed] = useState<Record<string, GlossWord[]>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ending, setEnding] = useState<Ending | null>(null);
  const revealed = useRef<string[]>([]);

  const ports: ScenePorts = useMemo(
    () => ({
      llm: cloudLlm(api),
      gloss: cloudGloss(api),
      now: () => Date.now(),
      id: () => crypto.randomUUID(),
    }),
    [],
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
              ? (window.speechSynthesis.getVoices() as unknown as Parameters<typeof assignVoices>[1])
              : [],
            scene.lang,
          )
        : {},
    [scene],
  );

  /** Speak one line, and record the HEARING as its own encounter.
   *
   *  Separate from the read encounter on purpose (the founder's rule): a
   *  sentence shown and the same sentence voiced are two different retrievals,
   *  stamped at the moment each actually happened. */
  const say = useCallback(
    (line: TranscriptLine) => {
      if (!scene || line.say.trim() === "" || line.speaker === PLAYER) return;
      speak(line.say, scene.lang, voices[line.speaker]);
      const payload = npcHeardPayload(scene.lang, scene.id, line, Date.now());
      if (payload) queue.enqueue("heardText", payload);
    },
    [scene, voices],
  );

  /** Record what a beat means for the learning log, and voice it if asked. */
  const land = useCallback(
    (state: SceneState, line: TranscriptLine, auto: boolean) => {
      if (line.speaker === PLAYER || line.speaker === NARRATOR) return;
      const read = npcReadPayload(state.lang, state.id, line);
      // Only when the text was actually on screen. In audio-only mode the
      // learner did not read it, and claiming they did would inflate exactly
      // the signal the mode exists to avoid.
      if (read && settings.npcTextWithAudio) queue.enqueue("heardText", read);
      if (auto && settings.voiceOut) {
        speak(line.say, state.lang, voices[line.speaker]);
        const heard = npcHeardPayload(state.lang, state.id, line, Date.now());
        if (heard) queue.enqueue("heardText", heard);
      }
    },
    [settings.npcTextWithAudio, settings.voiceOut, voices],
  );

  /** Write the scene back.
   *
   *  Never awaited by the caller and never surfaced as an error: a scene that
   *  refuses to continue because a save failed would be a worse outcome than
   *  losing the save, and a deployment with no object store answers 501 here
   *  by design. */
  const save = useCallback(
    (state: SceneState, glosses: Record<string, GlossWord[]>, ended: boolean) => {
      if (!shouldSave(state.turn, ended)) return;
      void api
        .saveChatSession(
          toSaveBody(state, glosses, ended ? Date.now() : null) as unknown as Record<string, unknown>,
        )
        .catch(() => {});
    },
    [],
  );

  const start = useCallback(
    async (input: PlannerInput, lang: string) => {
      setBusy(true);
      setError(null);
      setEnding(null);
      revealed.current = [];
      try {
        const next = await planScene(input, ports, lang);
        if (!next) {
          setError("Couldn't build a scene just now — try again.");
          return;
        }
        setScene(next);
        setBeats(next.transcript);
        setGlossed({});
        // Saved at turn 0 so an abandoned scene still appears in the list —
        // "I started something and walked away" is worth being able to
        // return to.
        save(next, {}, false);
      } catch (e) {
        setError(describeError(e));
      } finally {
        setBusy(false);
      }
    },
    [ports, save],
  );

  const act = useCallback(
    async (learnerAct: LearnerAct) => {
      if (!scene || busy) return;
      setBusy(true);
      setError(null);
      stopSpeaking();
      try {
        const result = await applyTurn(scene, learnerAct, turnSettings, ports, (line) => {
          // Progressive render: the narrator's line appears while a character
          // is still being written. With nothing streaming, this IS the
          // latency story.
          setBeats((prev) => [...prev, line]);
        });

        setScene(result.state);
        setGlossed((prev) => ({ ...prev, ...result.glossed }));
        setEnding(result.ending);

        for (const line of result.beats) land(result.state, line, true);

        // The learner's own production, split into recalled and copied by what
        // was on screen when they said it.
        if (learnerAct.mode === "speech") {
          const actLine = result.beats[0];
          const words = result.glossed[actLine?.id ?? ""] ?? [];
          const visible = visibleLemmas(scene.transcript, glossed, revealed.current);
          for (const payload of playerSpokenPayloads(
            scene.lang,
            scene.id,
            words,
            visible,
            actLine?.atMs ?? Date.now(),
          )) {
            queue.enqueue("heardText", payload);
          }
        }
        const merged = { ...glossed, ...result.glossed };
        save(result.state, merged, result.ending !== null);
      } catch (e) {
        setError(describeError(e));
      } finally {
        setBusy(false);
      }
    },
    [scene, busy, turnSettings, ports, land, glossed, save],
  );

  const keepGoing = useCallback(
    async (input: Omit<PlannerInput, "previous">) => {
      if (!scene) return;
      setBusy(true);
      setError(null);
      try {
        const next = await continueScene(scene, input, ports);
        if (!next) {
          setError("Couldn't extend the scene — try again.");
          return;
        }
        setScene(next);
        setBeats(next.transcript);
        setEnding(null);
      } catch (e) {
        setError(describeError(e));
      } finally {
        setBusy(false);
      }
    },
    [scene, ports],
  );

  /** A tapped word: show the label, and record the failed retrieval. */
  const reveal = useCallback(
    (line: TranscriptLine, word: string, gloss: string) => {
      if (!scene) return;
      revealed.current = [...revealed.current, gloss ? word.toLowerCase() : word.toLowerCase()];
      queue.enqueue("heardText", tapGlossPayload(scene.lang, scene.id, line, word));
    },
    [scene],
  );

  const resume = useCallback(async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      const detail = await api.getChatSession(id);
      const restored = fromSaveBody(detail.transcript as Parameters<typeof fromSaveBody>[0]);
      if (!restored) {
        setError("That scene can't be reopened — its transcript is missing.");
        return;
      }
      setScene(restored.scene);
      setBeats(restored.scene.transcript);
      setGlossed(restored.glossed);
      setEnding(null);
      revealed.current = [];
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  }, []);

  const reset = useCallback(() => {
    stopSpeaking();
    setScene(null);
    setBeats([]);
    setGlossed({});
    setEnding(null);
    setError(null);
    revealed.current = [];
  }, []);

  return {
    scene,
    beats,
    glossed,
    busy,
    error,
    ending,
    start,
    act,
    keepGoing,
    resume,
    say,
    reveal,
    reset,
  };
}

/** Words the scene still wants — surfaced for the UI's own steering hints. */
export function remainingWords(scene: SceneState | null): string[] {
  return scene ? steer(scene) : [];
}

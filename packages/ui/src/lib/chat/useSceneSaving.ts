import { useCallback } from "react";

import type { SaviError } from "../saviError";
import { api } from "../instances";
import type { GlossWord } from "../types";
import { shouldSave, toSaveBody, toTurnBody } from "./persistence";

import type { TurnDiagnostic } from "./beat";

import { sceneSaver } from "./sceneSaver";
import type { SceneSaver } from "./sceneSaver";
import type { SceneState, TranscriptLine } from "./types";
import type { Dispatch, RefObject, SetStateAction } from "react";

export function useSceneSaving(
  saver: RefObject<SceneSaver | null>,
  setSaveError: Dispatch<SetStateAction<SaviError | null>>,
) {
  /** Start saving a scene, retiring whichever saver came before.
   *
   *  The retired one keeps running — its writes are its own scene's data —
   *  but stops reporting, so its failures never land on this scene's
   *  notice. */
  const beginSaving = useCallback((id: string, headSaved: boolean) => {
    saver.current?.detach();
    const next = sceneSaver(
      id,
      {
        saveHead: (body) => api.saveChatSession(body),
        appendTurn: (sceneId, body) => api.appendChatTurn(sceneId, body),
      },
      (f) =>
        // A null only clears a SAVE fault — the same slot carries a gloss
        // outage, which a successful save says nothing about.
        setSaveError(
          (prev) => f ?? (prev?.component === "chat.save" ? null : prev),
        ),
      { headSaved },
    );
    saver.current = next;
    return next;
  }, []);

  /** Write the scene's HEAD — brief, opening lines, metadata.
   *
   *  Once at scene start, and again only when the scene is re-planned. Never
   *  awaited: a scene that refuses to continue because a save failed would be
   *  a worse outcome than losing the save.
   *
   *  But never silent either. Swallowing this meant a deployment whose object
   *  store was unset or misconfigured looked exactly like one that was
   *  working — scenes played, nothing was stored, and the resume list read
   *  "no earlier scenes yet" as though that were a fact about the learner. */
  const saveHead = useCallback(
    (
      to: SceneSaver | null,
      state: SceneState,
      glosses: Record<string, GlossWord[]>,
    ) => {
      if (!to || to.id !== state.id) return;
      to.head(
        toSaveBody(state, glosses, null) as unknown as Record<string, unknown>,
      );
    },
    [],
  );

  /** Append ONE turn.
   *
   *  Constant-size whatever the scene's length — the reason the transcript is
   *  stored in parts at all. `seq` is the turn index before it resolved, so a
   *  retried save replaces its turn rather than adding one. The saver is the
   *  one the turn STARTED under, passed in, never read from the ref here: by
   *  the time this runs the learner may be in another scene. */
  const saveTurn = useCallback(
    async (
      to: SceneSaver | null,
      state: SceneState,
      seq: number,
      lines: TranscriptLine[],
      glosses: Record<string, GlossWord[]>,
      ended: boolean,
      diagnostics: TurnDiagnostic[] = [],
    ) => {
      if (!to || to.id !== state.id) return;
      if (!shouldSave(state.turn, ended)) return;
      await to.turn(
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
    },
    [],
  );
  return { beginSaving, saveHead, saveTurn };
}

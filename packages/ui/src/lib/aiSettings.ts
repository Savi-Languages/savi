// Which model each provider's key gets spent on (SV-10).
//
// A roaming setting, `ai.model.<provider>`, and NOT a column on the key row.
// The model is a choice; the key is a credential. Storing them together meant
// changing your mind about a model required pasting the credential again — a
// key row has no update path, and deliberately never reads a key back.
//
// The cloud reads the same place (`ai::chosen_models`) and falls back to
// whatever the key row still carries, so keys stored before this keep working.

import { useCallback, useEffect, useState } from "react";
import type { ApiClient } from "./api";

/** provider id → model id. */
export type ModelChoices = Record<string, string>;

/** Both choices the `ai` setting holds: the everyday model per provider, and
 *  the model for the STRONG chain (learning cards, watch review, discovery).
 *  They are one setting on the wire, so they are read and written together —
 *  writing one alone would clear the other. */
export interface AiModelSettings {
  model: ModelChoices;
  learningModel: ModelChoices;
}

const KEY = "ai";

function readMap(value: unknown, field: string): ModelChoices {
  const map = (value as Record<string, unknown> | null | undefined)?.[field];
  if (!map || typeof map !== "object") return {};
  const out: ModelChoices = {};
  for (const [provider, chosen] of Object.entries(
    map as Record<string, unknown>,
  )) {
    if (typeof chosen === "string" && chosen.trim() !== "")
      out[provider] = chosen.trim();
  }
  return out;
}

/** Pull `ai.model` out of a settings response, tolerating every shape a
 *  missing or half-written setting can take. */
export function readModelChoices(value: unknown): ModelChoices {
  return readMap(value, "model");
}

export function readAiModelSettings(value: unknown): AiModelSettings {
  return {
    model: readMap(value, "model"),
    learningModel: readMap(value, "learningModel"),
  };
}

/** Setting one provider's model leaves the others alone — the whole `ai` key
 *  is written back, so a partial write would silently clear its siblings. */
export function withModel(
  current: ModelChoices,
  provider: string,
  model: string,
): ModelChoices {
  const next = { ...current };
  if (model.trim() === "") delete next[provider];
  else next[provider] = model.trim();
  return next;
}

export function useModelChoices(api: ApiClient) {
  const [all, setAll] = useState<AiModelSettings>({
    model: {},
    learningModel: {},
  });

  useEffect(() => {
    api
      .getSettings()
      .then((res) => setAll(readAiModelSettings(res.settings?.[KEY]?.value)))
      .catch(() => {});
  }, [api]);

  const write = useCallback(
    (field: keyof AiModelSettings, provider: string, model: string) => {
      setAll((prev) => {
        const next = {
          ...prev,
          [field]: withModel(prev[field], provider, model),
        };
        // Optimistic: the dropdown should not wait on a round trip, and a
        // failed write leaves the previous choice in force server-side. The
        // WHOLE setting goes back, both maps, or the other would be cleared.
        void api.putSetting(KEY, next, Date.now()).catch(() => {});
        return next;
      });
    },
    [api],
  );

  return {
    choices: all.model,
    choose: (provider: string, model: string) =>
      write("model", provider, model),
    learning: all.learningModel,
    chooseLearning: (provider: string, model: string) =>
      write("learningModel", provider, model),
  };
}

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

const KEY = "ai";

/** Pull `ai.model` out of a settings response, tolerating every shape a
 *  missing or half-written setting can take. */
export function readModelChoices(value: unknown): ModelChoices {
  const model = (value as { model?: unknown } | null | undefined)?.model;
  if (!model || typeof model !== "object") return {};
  const out: ModelChoices = {};
  for (const [provider, chosen] of Object.entries(model as Record<string, unknown>)) {
    if (typeof chosen === "string" && chosen.trim() !== "") out[provider] = chosen.trim();
  }
  return out;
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
  const [choices, setChoices] = useState<ModelChoices>({});

  useEffect(() => {
    api
      .getSettings()
      .then((res) => setChoices(readModelChoices(res.settings?.[KEY]?.value)))
      .catch(() => {});
  }, [api]);

  const choose = useCallback(
    (provider: string, model: string) => {
      setChoices((prev) => {
        const next = withModel(prev, provider, model);
        // Optimistic: the dropdown should not wait on a round trip, and a
        // failed write leaves the previous choice in force server-side.
        void api.putSetting(KEY, { model: next }, Date.now()).catch(() => {});
        return next;
      });
    },
    [api],
  );

  return { choices, choose };
}

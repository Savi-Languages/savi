// Which model each provider's key gets spent on (SV-10).
//
// A roaming setting, `ai.model.<provider>`, and NOT a column on the key row.
// The model is a choice; the key is a credential. Storing them together meant
// changing your mind about a model required pasting the credential again — a
// key row has no update path, and deliberately never reads a key back.
//
// The cloud reads the same place (`ai::chosen_models`) and falls back to
// whatever the key row still carries, so keys stored before this keep working.

import { useEffect, useRef, useState } from "react";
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

export function useModelChoices(api: ApiClient, onSceneChange?: () => void) {
  const [all, setAll] = useState<AiModelSettings>();
  const [scenes, setScenes] = useState<ModelChoices>({});
  const [error, fail] = useState("");
  const [busy, setBusy] = useState(false);
  const [revision, retry] = useState(0);
  const saving = useRef(false);
  useEffect(() => {
    let active = true;
    fail("");
    api.getSettings().then(
      (res) => {
        if (!active) return;
        setAll(readAiModelSettings(res.settings?.[KEY]?.value));
        setScenes(readMap(res.settings?.chat?.value, "model"));
      },
      () => {
        if (active) fail("Could not load your model choices.");
      },
    );
    return () => {
      active = false;
    };
  }, [api, revision]);
  async function choose(
    field: "model" | "learningModel" | "scenes",
    provider: string,
    model: string,
  ) {
    if (saving.current || !all) return;
    const owner = api.token;
    saving.current = true;
    setBusy(true);
    fail("");
    try {
      const key = field === "scenes" ? "chat" : KEY;
      const source = (await api.getSettings()).settings?.[key]?.value;
      if (api.token !== owner) throw Error();
      const previous = source && typeof source === "object" ? source : {};
      const name = field === "scenes" ? "model" : field;
      const value = {
        ...previous,
        [name]: withModel(readMap(source, name), provider, model),
      };
      const saved = await api.putSetting(key, value, Date.now());
      if (key === "chat") {
        setScenes(readMap(saved.value, "model"));
        onSceneChange?.();
      } else setAll(readAiModelSettings(saved.value));
    } catch {
      fail("Could not save this model. Check your connection and retry.");
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  return {
    all,
    scenes,
    error,
    busy,
    choose,
    reload: () => retry((n) => n + 1),
  };
}

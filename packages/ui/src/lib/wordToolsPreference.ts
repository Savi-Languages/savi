import { useSyncExternalStore } from "react";
import type { ApiClient } from "./api";

const SETTING_KEY = "wordTools";

export interface WordToolsPreference {
  enabled: boolean;
}

export const DEFAULT_WORD_TOOLS: WordToolsPreference = { enabled: true };

let current: WordToolsPreference = { ...DEFAULT_WORD_TOOLS };
let generation = 0;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function normalize(value: unknown): WordToolsPreference {
  return {
    enabled: (value as Partial<WordToolsPreference> | null)?.enabled !== false,
  };
}

/** Load the roaming preference after sign-in. Word help defaults on offline. */
export async function loadWordToolsPreference(
  api: ApiClient,
  settings = api.getSettings(),
  active = () => true,
): Promise<void> {
  const request = ++generation;
  try {
    const row = (await settings).settings[SETTING_KEY];
    if (!active() || request !== generation) return;
    if (row) current = normalize(row.value);
  } catch {
    // Keep the useful default when settings are unavailable.
  } finally {
    emit();
  }
}

export function setWordToolsPreference(api: ApiClient, enabled: boolean): void {
  generation++;
  current = { enabled };
  emit();
  void api.putSetting(SETTING_KEY, current, Date.now()).catch(() => {
    // Keep the immediate local choice; the next signed-in load reconciles it.
  });
}

export function resetWordToolsPreference(): void {
  generation++;
  current = { ...DEFAULT_WORD_TOOLS };
  emit();
}

export function useWordToolsPreference(): WordToolsPreference {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => current,
  );
}

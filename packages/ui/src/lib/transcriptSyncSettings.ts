import { useSyncExternalStore } from "react";
import type { ApiClient } from "./api";

const SETTING_KEY = "transcriptSync";
export interface TranscriptSyncSettings { enabled: boolean }

let current: TranscriptSyncSettings = { enabled: false };
let generation = 0;
let accountGeneration = 0;
const listeners = new Set<() => void>();
const emit = () => { for (const listener of listeners) listener(); };
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const normalize = (value: unknown): TranscriptSyncSettings => ({
  enabled: (value as { enabled?: unknown } | null)?.enabled === true,
});

export function getTranscriptSync(): TranscriptSyncSettings { return current; }

export async function loadTranscriptSync(api: ApiClient): Promise<void> {
  const request = ++generation;
  try {
    const row = (await api.getSettings("transcriptSyncSettings")).settings[SETTING_KEY];
    if (request !== generation) return;
    current = normalize(row?.value);
  } catch {
    if (request !== generation) return;
    // Unreachable cloud and explicit opt-out intentionally share the same
    // fail-closed path: captured transcript text never enters an outbox.
    current = { enabled: false };
  }
  emit();
}

export async function updateTranscriptSync(
  api: ApiClient,
  enabled: boolean,
): Promise<TranscriptSyncSettings> {
  const account = accountGeneration;
  generation++;
  const winner = await api.putSetting(SETTING_KEY, { enabled }, Date.now());
  if (account !== accountGeneration) throw Error("Account changed while saving transcript settings");
  generation++;
  current = normalize(winner.value);
  emit();
  return current;
}

export function resetTranscriptSync(): void {
  generation++;
  accountGeneration++;
  current = { enabled: false };
  emit();
}

export function useTranscriptSync(): TranscriptSyncSettings {
  return useSyncExternalStore(subscribe, getTranscriptSync);
}

import { useSyncExternalStore } from "react";
import { accountScope } from "./accountSubject";
import type { ApiClient } from "./api";

const SETTING_KEY = "transcriptSync";
export interface TranscriptSyncSettings {
  enabled: boolean;
}

const disabled: TranscriptSyncSettings = { enabled: false };
let current: TranscriptSyncSettings = disabled;
let currentApi: ApiClient | null = null;
let currentOwner: string | null = null;
const ownerOf = (api: ApiClient) => `${api.baseUrl}|${accountScope(api.token)}`;
let generation = 0;
let accountGeneration = 0;
const listeners = new Set<() => void>();
const emit = () => {
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const normalize = (value: unknown): TranscriptSyncSettings => ({
  enabled: (value as { enabled?: unknown } | null)?.enabled === true,
});

export function getTranscriptSync(): TranscriptSyncSettings {
  return currentApi && currentOwner === ownerOf(currentApi)
    ? current
    : disabled;
}

export async function loadTranscriptSync(
  api: ApiClient,
  settings = api.getSettings(),
  active = () => true,
): Promise<void> {
  const owner = ownerOf(api);
  if (currentOwner !== owner) {
    current = disabled;
    currentApi = api;
    currentOwner = owner;
    emit();
  }
  const request = ++generation;
  try {
    const snapshot = await settings;
    const row = snapshot.offline ? undefined : snapshot.settings[SETTING_KEY];
    if (!active() || request !== generation || ownerOf(api) !== owner) return;
    currentApi = api;
    currentOwner = owner;
    current = normalize(row?.value);
  } catch {
    if (!active() || request !== generation || ownerOf(api) !== owner) return;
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
  const owner = ownerOf(api);
  const account = accountGeneration;
  const request = ++generation;
  if (!enabled) {
    current = disabled;
    emit();
  }
  const winner = await api.putSetting(SETTING_KEY, { enabled }, Date.now());
  if (account !== accountGeneration || ownerOf(api) !== owner)
    throw Error("Account changed while saving transcript settings");
  if (request !== generation) return getTranscriptSync();
  generation++;
  currentApi = api;
  currentOwner = owner;
  current = normalize(winner.value);
  emit();
  return current;
}

export function resetTranscriptSync(): void {
  generation++;
  accountGeneration++;
  current = disabled;
  currentApi = null;
  currentOwner = null;
  emit();
}

export function useTranscriptSync(): TranscriptSyncSettings {
  return useSyncExternalStore(subscribe, getTranscriptSync);
}

import { useSyncExternalStore } from "react";
import { accountScope, optionalAccountSubject } from "./accountSubject";
import type { ApiClient } from "./api";

const SETTING_KEY = "transcriptSync";
export interface TranscriptSyncSettings {
  enabled: boolean;
  pendingOptOut?: boolean;
}

const disabled: TranscriptSyncSettings = { enabled: false };
const locallyDisabled: TranscriptSyncSettings = {
  enabled: false,
  pendingOptOut: true,
};
// Only an opt-out may be replayed from device storage. Enabling capture
// uploads always requires a current, affirmative answer from the account.
const memoryOptOut = new Map<string, number>();
function storageKey(api: ApiClient): string | null {
  const subject = optionalAccountSubject(api.token);
  return subject ? `savi.transcriptOptOut:${api.baseUrl}:${subject}` : null;
}
function pendingOptOut(api: ApiClient): number | undefined {
  const key = storageKey(api);
  try {
    if (key) {
      const time = Number(localStorage.getItem(key));
      if (Number.isSafeInteger(time) && time > 0) return time;
    }
  } catch {
    /* Storage may be disabled. Retain the choice in memory. */
  }
  return memoryOptOut.get(ownerOf(api));
}
function rememberOptOut(api: ApiClient, time?: number): void {
  const owner = ownerOf(api);
  if (time === undefined) memoryOptOut.delete(owner);
  else memoryOptOut.set(owner, time);
  const key = storageKey(api);
  try {
    if (!key) return;
    if (time === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, String(time));
  } catch {
    /* The in-memory choice still applies. */
  }
}
let current: TranscriptSyncSettings = disabled;
let currentApi: ApiClient | null = null;
let currentOwner: string | null = null;
const ownerOf = (api: ApiClient) => `${api.baseUrl}|${accountScope(api.token)}`;
let generation = 0;
let accountGeneration = 0;
let writeGeneration = 0;
let lastWrite = 0;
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
  if (!currentApi || currentOwner !== ownerOf(currentApi)) return disabled;
  if (current.enabled && pendingOptOut(currentApi) !== undefined)
    return locallyDisabled;
  return current;
}

export async function loadTranscriptSync(
  api: ApiClient,
  settings?: ReturnType<ApiClient["getSettings"]>,
  active = () => true,
): Promise<void> {
  if (!active()) return;
  const owner = ownerOf(api);
  const pending = pendingOptOut(api);
  if (currentOwner !== owner || (pending !== undefined && current.enabled)) {
    current = pending === undefined ? disabled : locallyDisabled;
    currentApi = api;
    currentOwner = owner;
    emit();
  }
  const request = ++generation;
  try {
    const snapshot =
      pending === undefined
        ? await (settings ?? api.getSettings("transcriptSync", { fresh: true }))
        : undefined;
    const row =
      pending === undefined
        ? snapshot?.offline
          ? undefined
          : snapshot?.settings[SETTING_KEY]
        : await api.putSetting(SETTING_KEY, { enabled: false }, pending);
    if (!active() || request !== generation || ownerOf(api) !== owner) return;
    if (pending !== undefined) rememberOptOut(api);
    currentApi = api;
    currentOwner = owner;
    current = normalize(row?.value);
  } catch {
    if (!active() || request !== generation || ownerOf(api) !== owner) return;
    // Unreachable cloud and explicit opt-out intentionally share the same
    // fail-closed path: captured transcript text never enters an outbox.
    current = pendingOptOut(api) === undefined ? disabled : locallyDisabled;
  }
  emit();
}

export async function updateTranscriptSync(
  api: ApiClient,
  enabled: boolean,
): Promise<TranscriptSyncSettings> {
  const owner = ownerOf(api);
  const account = accountGeneration;
  const write = ++writeGeneration;
  generation++;
  const time = Math.max(
    Date.now(),
    lastWrite + 1,
    (pendingOptOut(api) ?? 0) + 1,
  );
  lastWrite = time;
  if (!enabled) {
    rememberOptOut(api, time);
    currentApi = api;
    currentOwner = owner;
    current = locallyDisabled;
    emit();
  }
  const winner = await api.putSetting(SETTING_KEY, { enabled }, time);
  if (account !== accountGeneration || ownerOf(api) !== owner)
    throw Error("Account changed while saving transcript settings");
  if (write !== writeGeneration) return getTranscriptSync();
  generation++;
  rememberOptOut(api);
  currentApi = api;
  currentOwner = owner;
  current = normalize(winner.value);
  emit();
  return current;
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (event) => {
    if (!currentApi || !event.key || event.key !== storageKey(currentApi))
      return;
    // Another tab changed this account's intent. Stop uploads immediately.
    // The tab that made the choice handles the write to the account.
    generation++;
    writeGeneration++;
    memoryOptOut.delete(ownerOf(currentApi));
    current = event.newValue ? locallyDisabled : disabled;
    emit();
  });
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

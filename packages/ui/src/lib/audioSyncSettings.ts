// The roaming audioSync setting lives in the cloud settings table and follows
// the user across devices — but it's cached in memory here and exposed via
// useSyncExternalStore, the same reactive-store shape as appLang.
//
// Load once (from the cloud) on sign-in; write-through on every change (LWW,
// so the cloud reconciles concurrent devices).

import { useSyncExternalStore } from "react";
import type { ApiClient } from "./api";
import { DEFAULT_AUDIO_SYNC } from "./drive";
import type { AudioSyncSettings } from "./types";

const SETTING_KEY = "audioSync";

let current: AudioSyncSettings = { ...DEFAULT_AUDIO_SYNC };
let settingsToken: string | null = null;
let loaded = false;
let loadFailed = false;
let generation = 0;
let accountGeneration = 0;
let pendingWrite: Promise<AudioSyncSettings> | undefined;
const listeners = new Set<() => void>();

export type AudioSyncLoadResult = "loaded" | "failed" | "stale";

function emit(): void {
  for (const l of listeners) l();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getAudioSync(): AudioSyncSettings {
  return current;
}

/** Sync may only use a vault checked with its own cloud credentials. */
export function getAudioSyncForSession(
  token: string | null,
): AudioSyncSettings {
  return token && token === settingsToken && !loadFailed
    ? current
    : DEFAULT_AUDIO_SYNC;
}

/** Whether the cloud value has been loaded yet (vs. the default placeholder).
 *  The drawer shows a muted "loading" state until this is true. */
export function isAudioSyncLoaded(): boolean {
  return loaded;
}

/** Did the last load fail? Stable identity for useSyncExternalStore. */
export function isAudioSyncLoadFailed(): boolean {
  return loadFailed;
}

function normalize(value: unknown): AudioSyncSettings {
  const v = (value ?? {}) as Partial<AudioSyncSettings>;
  return {
    enabled: v.enabled === true,
    vaultPath:
      typeof v.vaultPath === "string" && v.vaultPath.trim()
        ? v.vaultPath
        : DEFAULT_AUDIO_SYNC.vaultPath,
    vaultFolderId: typeof v.vaultFolderId === "string" ? v.vaultFolderId : null,
    // Must be carried through: normalize() is applied to every write, so
    // dropping an unmodelled field here would silently un-stamp the
    // fragmented-audio migration on the next settings change and re-run it
    // over the user's whole Drive.
    fragmentMigratedAtMs:
      typeof v.fragmentMigratedAtMs === "number"
        ? v.fragmentMigratedAtMs
        : null,
  };
}

/** Load the setting from the cloud (call on sign-in). Failures leave the
 *  default in place — same code path as offline / opted-out. */
export async function loadAudioSync(
  api: ApiClient,
  settings = api.getSettings("audioSyncSettings"),
  active = () => true,
): Promise<AudioSyncLoadResult> {
  const token = api.token;
  const request = ++generation;
  try {
    const res = await settings;
    if (!active() || request !== generation || token !== api.token)
      return "stale";
    const row = res.settings[SETTING_KEY];
    current = row ? normalize(row.value) : { ...DEFAULT_AUDIO_SYNC };
    settingsToken = token;
    loadFailed = false;
    loaded = true;
    emit();
    return "loaded";
  } catch {
    if (!active() || request !== generation || token !== api.token)
      return "stale";
    // Unreachable cloud → keep the default (disabled); retried on next load.
    //
    // But REMEMBER that it failed. The default is indistinguishable from a
    // real "nothing is configured", and a screen that cannot tell them apart
    // invites the user to configure something that already exists — which for
    // the Drive vault means re-pointing it and writing a new
    // last-write-wins row over the good one. Callers must be able to say
    // "we don't know" instead of "there is none".
    loadFailed = true;
    loaded = true;
    emit();
    return "failed";
  }
}

/** Merge a partial change, write through to the cloud (LWW), and notify. The
 *  in-memory value adopts the server winner after confirmation. Throws if the
 *  cloud write fails so the caller can surface it (and the toggle can revert).
 */
export function updateAudioSync(
  api: ApiClient,
  patch: Partial<AudioSyncSettings>,
): Promise<AudioSyncSettings> {
  const account = accountGeneration;
  const token = api.token;
  const previous = pendingWrite;
  const save = async () => {
    // Partial writes must start from the previous server winner. A failed
    // save does not block later changes or leak them into a new session.
    if (previous) await previous.catch(() => {});
    if (
      account !== accountGeneration ||
      token !== api.token ||
      (settingsToken !== null && settingsToken !== token)
    )
      throw new Error("The account changed before saving audio sync settings.");
    generation++;
    const next = normalize({ ...current, ...patch });
    const winner = await api.putSetting(SETTING_KEY, next, Date.now());
    if (account !== accountGeneration || token !== api.token)
      throw new Error("The account changed while saving audio sync settings.");
    // A successful save fences reads that began while the write was pending.
    generation++;
    loaded = true;
    loadFailed = false;
    current = normalize(winner.value);
    settingsToken = token;
    emit();
    return current;
  };
  const write = save().finally(() => {
    if (pendingWrite === write) pendingWrite = undefined;
  });
  pendingWrite = write;
  return write;
}

/** Reset to the disabled default in memory (on sign-out — does not touch the
 *  cloud row, so signing back in restores the saved config). */
export function resetAudioSync(): void {
  generation++;
  accountGeneration++;
  pendingWrite = undefined;
  current = { ...DEFAULT_AUDIO_SYNC };
  loaded = false;
  settingsToken = null;
  loadFailed = false;
  emit();
}

export function useAudioSync(): AudioSyncSettings {
  return useSyncExternalStore(subscribe, getAudioSync);
}

export function useAudioSyncLoaded(): boolean {
  return useSyncExternalStore(subscribe, isAudioSyncLoaded);
}

/** Whether the last load FAILED, as distinct from finding nothing configured.
 *
 *  A screen that offers to set something up must not offer it on this: the
 *  in-memory value is the DEFAULT, not the truth, and acting on it overwrites
 *  whatever the cloud actually holds. */
export function useAudioSyncLoadFailed(): boolean {
  return useSyncExternalStore(subscribe, isAudioSyncLoadFailed);
}

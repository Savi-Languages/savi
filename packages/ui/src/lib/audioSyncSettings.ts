// The roaming `audioSync` setting (Drive audio sync config). Unlike appLang
// (localStorage only), this lives in the CLOUD settings table so it follows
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
let loaded = false;
let loadFailed = false;
// Bumped by every load and by sign-out: only the newest load may write. A
// Retry can start while the boot load is still pending, and that stale load
// failing late would otherwise flip a good answer to "failed".
let loadSeq = 0;
const listeners = new Set<() => void>();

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
): Promise<void> {
  const seq = ++loadSeq;
  try {
    const res = await settings;
    if (seq !== loadSeq) return; // superseded (a newer load, or sign-out)
    const row = res.settings[SETTING_KEY];
    if (row) current = normalize(row.value);
    loadFailed = false;
  } catch {
    if (seq !== loadSeq) return;
    // Unreachable cloud → keep the default (disabled); retried on next load.
    //
    // But REMEMBER that it failed. The default is indistinguishable from a
    // real "nothing is configured", and a screen that cannot tell them apart
    // invites the user to configure something that already exists — which for
    // the Drive vault means re-pointing it and writing a new
    // last-write-wins row over the good one. Callers must be able to say
    // "we don't know" instead of "there is none".
    loadFailed = true;
  }
  loaded = true;
  emit();
}

/** Merge a partial change, write through to the cloud (LWW), and notify. The
 *  in-memory value updates immediately (optimistic); a lost LWW race is
 *  reconciled on the next load. Throws if the cloud write fails so the caller
 *  can surface it (and the toggle can revert). */
export async function updateAudioSync(
  api: ApiClient,
  patch: Partial<AudioSyncSettings>,
): Promise<AudioSyncSettings> {
  const next = normalize({ ...current, ...patch });
  const winner = await api.putSetting(SETTING_KEY, next, Date.now());
  loadSeq++;
  loaded = true;
  loadFailed = false;
  current = normalize(winner.value);
  emit();
  return current;
}

/** Reset to the disabled default in memory (on sign-out — does not touch the
 *  cloud row, so signing back in restores the saved config). */
export function resetAudioSync(): void {
  loadSeq += 1; // a load still in flight belongs to the old session
  current = { ...DEFAULT_AUDIO_SYNC };
  loaded = false;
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

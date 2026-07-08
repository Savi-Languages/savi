// App-wide language mode. ONE selector (in Settings) filters everything —
// words, episodes, and whatever comes next — instead of per-view pickers.
//
// This is the learner's TARGET language, and it ROAMS with the account: it is
// mirrored to the cloud settings table under the key "targetLanguage" — the SAME
// key the browser extension reads to auto-load subtitles (SV-8) — so the choice
// is one system-wide mode shared across desktop, web, and the extension.
// localStorage ("savi.lang", the key WordsView's old local picker used) stays the
// fast, offline cache; the cloud is the source of truth, loaded on sign-in
// (<AuthGate>) and written through (LWW) on change.

import { useSyncExternalStore } from "react";
import type { ApiClient } from "./api";

const LANG_KEY = "savi.lang";
// Cloud KV key — MUST match the browser extension's roaming key so the two share
// one value (see asbplayer extension/src/savi/cloud-settings.ts).
const CLOUD_KEY = "targetLanguage";

/** Daemon ships a ja analyzer today; reports/episodes are store-driven, so any
 * language with recorded data works. */
export const LANGS = ["ja", "en", "es", "fr", "de", "ko", "zh"];

function readStored(): string {
  try {
    return localStorage.getItem(LANG_KEY)?.trim() || "ja";
  } catch {
    return "ja";
  }
}

let current = readStored();
const listeners = new Set<() => void>();

export function getAppLang(): string {
  return current;
}

/** Update the in-memory value + localStorage cache and notify subscribers,
 *  WITHOUT touching the cloud (used both by local edits and by cloud loads). */
function setLocal(lang: string): void {
  if (lang === current) return;
  current = lang;
  try {
    localStorage.setItem(LANG_KEY, lang);
  } catch {
    // private-mode storage failure is fine — the choice just won't persist
  }
  for (const l of listeners) l();
}

/** Set the target language. Pass `api` (the signed-in hosts do) to write it
 *  through to the account (LWW) so it roams to every device + the extension. */
export function setAppLang(lang: string, api?: ApiClient): void {
  setLocal(lang);
  if (api) {
    void api.putSetting(CLOUD_KEY, lang, Date.now()).catch(() => {
      // Offline / lost race — the local cache still has it; reconciled next load.
    });
  }
}

/** Load the roaming target language from the cloud (call on sign-in). A missing
 *  row or unreachable cloud leaves the local value in place — same path as
 *  offline. Does not write back, so it can't loop with the write-through. */
export async function loadAppLang(api: ApiClient): Promise<void> {
  try {
    const res = await api.getSettings();
    const value = res.settings[CLOUD_KEY]?.value;
    if (typeof value === "string" && value.trim()) {
      setLocal(value.trim());
    }
  } catch {
    // Unreachable cloud → keep the cached value; retried on the next load.
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Reactive app language — every subscribed view re-renders on change. */
export function useAppLang(): string {
  return useSyncExternalStore(subscribe, getAppLang);
}

// App-wide language mode. ONE selector (in Settings) filters everything —
// words, episodes, and whatever comes next — instead of per-view pickers.
// Persisted under "savi.lang" (the key WordsView's old local picker used, so an
// existing choice carries over); in-memory fallback when storage is blocked.

import { useSyncExternalStore } from "react";

const LANG_KEY = "savi.lang";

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

export function setAppLang(lang: string): void {
  current = lang;
  try {
    localStorage.setItem(LANG_KEY, lang);
  } catch {
    // private-mode storage failure is fine — the choice just won't persist
  }
  for (const l of listeners) l();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Reactive app language — every subscribed view re-renders on change. */
export function useAppLang(): string {
  return useSyncExternalStore(subscribe, getAppLang);
}

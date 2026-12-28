// App-wide language mode. ONE selector (in Settings) filters everything —
// words, episodes, and whatever comes next — instead of per-view pickers.
//
// This is the learner's TARGET language, and it ROAMS with the account: it is
// mirrored to the cloud settings table under the key "targetLanguage" — the
// SAME key the browser extension reads to auto-load subtitles (SV-8) — so the
// choice is one system-wide mode shared across desktop, web, and the extension.
// Cache a local fallback only for the account that chose it. Older installs
// have an unowned savi.lang value. Never assign it to a different learner.

import { useSyncExternalStore } from "react";
import type { ApiClient } from "./api";

let cacheKey: string | null = null;
// Cloud KV key — MUST match the browser extension's roaming key so the two
// share one value (see asbplayer extension/src/savi/cloud-settings.ts).
const CLOUD_KEY = "targetLanguage";

/** Selectable languages. The first five are ANALYZED end to end — savi-core
 *  ships a lemmatizer for each, so words fold onto lemmas, coverage bands work,
 *  and the extension glosses them. `ko` and `zh` have no analyzer: reports and
 *  episodes are store-driven so recorded data still shows up, but nothing
 *  lemmatizes and the cloud answers 501 for the distribution chart. */
export const LANGS = ["ja", "en", "es", "fr", "de", "ko", "zh"];

/** Endonyms — a learner picking French recognizes "Français" faster than "fr",
 *  and the raw codes were what the selector used to render. Unlisted codes fall
 *  back to the bare code rather than being hidden, so a value that arrived from
 *  another device is never silently renamed. */
export const LANG_NAMES: Record<string, string> = {
  ja: "日本語",
  en: "English",
  es: "Español",
  fr: "Français",
  de: "Deutsch",
  ko: "한국어",
  zh: "中文",
};

/** Display label for a language code. */
export function langName(code: string): string {
  return LANG_NAMES[code] ?? code;
}

function readStored(account?: string): string {
  try {
    if (!cacheKey) return "ja";
    const value = localStorage.getItem(cacheKey)?.trim();
    if (value || !account) return value || "ja";
    // Claim only a cache entry that the previous version tied to this account.
    const legacyKey = "savi.lang:" + account;
    const legacy = localStorage.getItem(legacyKey)?.trim();
    if (!legacy) return "ja";
    localStorage.setItem(cacheKey, legacy);
    localStorage.removeItem(legacyKey);
    return legacy;
  } catch {
    return "ja";
  }
}

let current = "ja";
const listeners = new Set<() => void>();
let generation = 0;
let choiceGeneration = 0;
export const languageChoice = () => choiceGeneration;

export function getAppLang(): string {
  return current;
}

/** Update the in-memory value + localStorage cache and notify subscribers,
 *  WITHOUT touching the cloud (used both by local edits and by cloud loads). */
function setLocal(lang: string): void {
  try {
    if (cacheKey) localStorage.setItem(cacheKey, lang);
  } catch {
    // private-mode storage failure is fine — the choice just won't persist
  }
  if (lang === current) return;
  current = lang;
  for (const l of listeners) l();
}

/** Set the target language. Pass `api` (the signed-in hosts do) to write it
 *  through to the account (LWW) so it roams to every device + the extension. */
export function setAppLang(lang: string, api?: ApiClient): void {
  // An explicit choice wins over any cloud read that was already in flight.
  generation++;
  const choice = ++choiceGeneration;
  setLocal(lang);
  if (api) {
    void api
      .putSetting(CLOUD_KEY, lang, Date.now())
      .then((winner) => {
        if (choice !== choiceGeneration) return;
        generation++;
        const value = winner?.value;
        setLocal(
          typeof value === "string" && value.trim() ? value.trim() : lang,
        );
      })
      .catch(() => {
        // Offline / lost race — the local cache still has it; reconciled next
        // load.
      });
  }
}

/** Clear account-scoped state and invalidate a cloud read already in flight. */
export function resetAppLang(account?: string, origin = ""): void {
  generation++;
  choiceGeneration++;
  cacheKey = account ? "savi.lang." + JSON.stringify([origin, account]) : null;
  const next = readStored(account);
  if (current === next) return;
  current = next;
  for (const l of listeners) l();
}

/** Load the roaming target language from the cloud (call on sign-in). A missing
 *  row or unreachable cloud leaves the local value in place — same path as
 *  offline. Does not write back, so it can't loop with the write-through. */
export async function loadAppLang(
  api: ApiClient,
  settings = api.getSettings("appLang"),
  active = () => true,
): Promise<"loaded" | "failed" | "stale"> {
  const request = ++generation;
  try {
    const res = await settings;
    if (!active() || request !== generation) return "stale";
    const value = res.settings[CLOUD_KEY]?.value;
    if (typeof value === "string" && value.trim()) {
      setLocal(value.trim());
    }
    return "loaded";
  } catch {
    if (!active() || request !== generation) return "stale";
    // Keep the cached value and tell the gate to retry.
    return "failed";
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Subscribe to language changes outside React. Returns an unsubscribe.
 *  The desktop host uses this to re-scope its daemon's ambient capture. */
export const subscribeToAppLang = subscribe;

/** Reactive app language — every subscribed view re-renders on change. */
export function useAppLang(): string {
  return useSyncExternalStore(subscribe, getAppLang);
}

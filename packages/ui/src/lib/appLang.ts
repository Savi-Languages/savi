// App-wide language mode. ONE selector (in Settings) filters everything —
// words, episodes, and whatever comes next — instead of per-view pickers.
//
// This is the learner's TARGET language, and it ROAMS with the account: it is
// mirrored to the cloud settings table under the key "targetLanguage" — the
// SAME key the browser extension reads to auto-load subtitles (SV-8) — so the
// choice is one system-wide mode shared across desktop, web, and the extension.
// The per-account localStorage entry is the offline cache. AuthGate loads
// the cloud setting on sign-in, and local edits write through (LWW).

import { useSyncExternalStore } from "react";
import type { ApiClient } from "./api";

const LANG_KEY = "savi.lang";
const LANG_MIGRATED = "savi.lang.migrated";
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

function readStored(key = LANG_KEY): string {
  try {
    return localStorage.getItem(key)?.trim() || "ja";
  } catch {
    return "ja";
  }
}

let account: string | undefined;
let revision = 0;
let current = readStored();
const listeners = new Set<() => void>();

export function getAppLang(): string {
  return current;
}

function updateCurrent(lang: string): void {
  if (lang === current) return;
  current = lang;
  for (const l of listeners) l();
}

function cacheKey(owner: string | undefined): string {
  return owner === undefined ? LANG_KEY : LANG_KEY + ":" + owner;
}

function setLocal(lang: string): void {
  try {
    localStorage.setItem(cacheKey(account), lang);
  } catch {
    // Keep the in-memory preference when storage is unavailable.
  }
  updateCurrent(lang);
}

/** Select the signed-in account's offline language before loading its row. */
export function setAppLangAccount(owner: string | undefined): void {
  if (owner === account) return;
  revision++;
  account = owner;
  if (owner === undefined) {
    updateCurrent("ja");
    return;
  }
  const key = cacheKey(owner);
  try {
    if (!localStorage.getItem(LANG_MIGRATED)) {
      const legacy = localStorage.getItem(LANG_KEY)?.trim();
      if (legacy && !localStorage.getItem(key)) {
        localStorage.setItem(key, legacy);
      }
      localStorage.setItem(LANG_MIGRATED, "1");
    }
  } catch {
    // Storage may be unavailable on this host.
  }
  updateCurrent(readStored(key));
}

/** Set the target language. Pass `api` (the signed-in hosts do) to write it
 *  through to the account (LWW) so it roams to every device + the extension. */
export function setAppLang(lang: string, api?: ApiClient): void {
  revision++;
  setLocal(lang);
  if (api) {
    void api.putSetting(CLOUD_KEY, lang, Date.now()).catch(() => {
      // Offline / lost race — the local cache still has it; reconciled next
      // load.
    });
  }
}

/** Load the roaming target language from the cloud (call on sign-in). A missing
 *  row or unreachable cloud leaves the local value in place — same path as
 *  offline. Does not write back, so it can't loop with the write-through. */
export async function loadAppLang(
  api: ApiClient,
  settings = api.getSettings("appLang"),
): Promise<void> {
  try {
    const load = ++revision;
    const res = await settings;
    if (load !== revision) return;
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

/** Subscribe to language changes outside React. Returns an unsubscribe.
 *  The desktop host uses this to re-scope its daemon's ambient capture. */
export const subscribeToAppLang = subscribe;

/** Reactive app language — every subscribed view re-renders on change. */
export function useAppLang(): string {
  return useSyncExternalStore(subscribe, getAppLang);
}

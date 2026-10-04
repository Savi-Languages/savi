import { useEffect, useRef, useState } from "react";
import { api } from "./instances";
import { readingAccountScope } from "./readingRepository";
export interface ReadingPreferences {
  mode: "read" | "listen";
  furigana: boolean;
  wordColor: boolean;
  /** Independent of translations displayed throughout the transcript. */
  sentenceTranslation: boolean;
  night: boolean;
  readSize: number;
  listenSize: number;
  rate: number;
  intensive: boolean;
  ankiDeck: string;
  cardType: "word" | "sentence";
}
const defaults: ReadingPreferences = {
  mode: "listen",
  furigana: true,
  wordColor: true,
  sentenceTranslation: true,
  night: false,
  readSize: 20,
  listenSize: 18,
  rate: 1,
  intensive: false,
  ankiDeck: "savi",
  cardType: "sentence",
};
function normalize(value: unknown): ReadingPreferences {
  const v = (value ?? {}) as Partial<ReadingPreferences>;
  return {
    ...defaults,
    mode: v.mode === "read" ? "read" : "listen",
    furigana: v.furigana !== false,
    wordColor: v.wordColor !== false,
    sentenceTranslation: v.sentenceTranslation !== false,
    night: v.night === true,
    readSize: [16, 18, 20, 24].includes(v.readSize!) ? v.readSize! : 20,
    listenSize: [16, 18, 20, 24].includes(v.listenSize!) ? v.listenSize! : 18,
    rate: [0.5, 0.75, 1, 1.25, 1.5, 2].includes(v.rate!) ? v.rate! : 1,
    intensive: v.intensive === true,
    ankiDeck:
      typeof v.ankiDeck === "string" && v.ankiDeck.trim()
        ? v.ankiDeck.slice(0, 200)
        : "savi",
    cardType: v.cardType === "word" ? "word" : "sentence",
  };
}
interface Saved {
  value: ReadingPreferences;
  updatedAtMs: number;
  pending: boolean;
}
export function useReadingPreferences(scope: string) {
  const key = `savi.reading.preferences:${scope}`;
  const initial = (): Saved => {
    try {
      const c = JSON.parse(localStorage.getItem(key) ?? "null");
      return {
        value: normalize(c?.value),
        updatedAtMs: c?.updatedAtMs ?? 0,
        pending: c?.pending === true,
      };
    } catch {
      return { value: { ...defaults }, updatedAtMs: 0, pending: false };
    }
  };
  const [saved, setSaved] = useState<Saved>(initial),
    [status, setStatus] = useState("");
  const current = useRef(saved);
  current.current = saved;
  useEffect(() => {
    let alive = true;
    async function sync() {
      try {
        if (readingAccountScope() !== scope) return;
        const local = current.current;
        if (local.pending) {
          const winner = await api.putSetting(
            "readingPreferences",
            local.value,
            local.updatedAtMs,
          );
          if (
            alive &&
            readingAccountScope() === scope &&
            current.current.updatedAtMs === local.updatedAtMs
          ) {
            const next = {
              value: normalize(winner.value),
              updatedAtMs: winner.updatedAtMs,
              pending: false,
            };
            setSaved(next);
            localStorage.setItem(key, JSON.stringify(next));
            setStatus("");
          }
        } else {
          const res = await api.getSettings("readingPreferences");
          const row = res.settings.readingPreferences;
          if (
            alive &&
            readingAccountScope() === scope &&
            !current.current.pending &&
            row
          ) {
            const next = {
              value: normalize(row.value),
              updatedAtMs: row.updatedAtMs,
              pending: false,
            };
            setSaved(next);
            localStorage.setItem(key, JSON.stringify(next));
          }
        }
      } catch {
        if (alive)
          setStatus(
            "Reader settings are saved on this device; sync will retry.",
          );
      }
    }
    void sync();
    const online = () => void sync();
    window.addEventListener("online", online);
    return () => {
      alive = false;
      window.removeEventListener("online", online);
    };
  }, [scope, key, saved.pending, saved.updatedAtMs]);
  function update(patch: Partial<ReadingPreferences>) {
    const next = {
      value: normalize({ ...current.current.value, ...patch }),
      updatedAtMs: Math.max(Date.now(), current.current.updatedAtMs + 1),
      pending: true,
    };
    current.current = next;
    setSaved(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
    } catch {
      setStatus(
        "Device storage is unavailable. Keep this page open until settings sync.",
      );
    }
  }
  return { preferences: saved.value, update, status };
}

import { useEffect, useRef, useState } from "react";
import { api } from "./instances";
import { readingAccountScope } from "./readingRepository";
export const readingSizes = [16, 18, 20, 22, 24, 26, 28];
export interface ReadingPreferences {
  typeface?: "serif" | "sans";
  spacing?: "compact" | "relaxed" | "wide";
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
  automaticExamples?: boolean;
  fullStudyContext?: boolean;
  showAnkiExport?: boolean;
  ankiDeck: string;
  cardType: "word" | "sentence";
}
const defaults: ReadingPreferences = {
  mode: "listen",
  furigana: true,
  wordColor: true,
  sentenceTranslation: true,
  night: false,
  readSize: 22,
  listenSize: 18,
  rate: 1,
  intensive: false,
  automaticExamples: false,
  fullStudyContext: false,
  showAnkiExport: false,
  ankiDeck: "savi",
  cardType: "sentence",
};
function normalize(value: unknown): ReadingPreferences {
  const v = (value ?? {}) as Partial<ReadingPreferences>;
  const ankiDeck =
    typeof v.ankiDeck === "string" && v.ankiDeck.trim()
      ? v.ankiDeck.slice(0, 200)
      : defaults.ankiDeck;
  const cardType = v.cardType === "word" ? "word" : "sentence";
  const hasAnkiPreferences =
    ankiDeck !== defaults.ankiDeck || cardType !== defaults.cardType;
  return {
    ...defaults,
    typeface: v.typeface === "sans" ? "sans" : "serif",
    spacing:
      v.spacing === "wide" || v.spacing === "compact" ? v.spacing : "relaxed",
    mode: v.mode === "read" ? "read" : "listen",
    furigana: v.furigana !== false,
    wordColor: v.wordColor !== false,
    sentenceTranslation: v.sentenceTranslation !== false,
    night: v.night === true,
    readSize: readingSizes.includes(v.readSize!)
      ? v.readSize!
      : defaults.readSize,
    listenSize: readingSizes.includes(v.listenSize!) ? v.listenSize! : 18,
    rate: [0.5, 0.75, 1, 1.25, 1.5, 2].includes(v.rate!) ? v.rate! : 1,
    intensive: v.intensive === true,
    automaticExamples: v.automaticExamples === true,
    fullStudyContext: v.fullStudyContext === true,
    showAnkiExport:
      v.showAnkiExport === true ||
      (v.showAnkiExport === undefined && hasAnkiPreferences),
    ankiDeck,
    cardType,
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
          const res = await api.getSettings();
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
        "Device storage is unavailable. Keep this page open until settings " +
          "sync.",
      );
    }
  }
  return { preferences: saved.value, update, status };
}
/** One English subtitle setting for both views of an episode. */
export function useEnglishSubtitle(
  scope: string,
  sourceId: string,
  legacyId?: string,
): [boolean, (value: boolean) => void] {
  const prefix = `savi.reading.english-subtitle:${scope}:`;
  const key = prefix + sourceId;
  function read() {
    try {
      const old = legacyId && localStorage.getItem(prefix + legacyId);
      return (localStorage.getItem(key) ?? old) === "true";
    } catch {
      return false;
    }
  }
  const [choice, setChoice] = useState(() => ({ key, value: read() }));
  const value = choice.key === key ? choice.value : read();
  useEffect(() => {
    if (legacyId && value) {
      try {
        localStorage.setItem(key, "true");
      } catch {
        /* The setting still works in this session. */
      }
    }
  }, [key, legacyId, value]);
  return [
    value,
    (next) => {
      setChoice({ key, value: next });
      try {
        localStorage.setItem(key, String(next));
      } catch {
        /* Keep the in-memory choice. */
      }
    },
  ];
}

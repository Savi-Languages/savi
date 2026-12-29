import { useEffect, useState } from "react";
const FURIGANA_KEY = "savi.furigana";
const WORD_COLOR_KEY = "savi.wordColor";
const TRANSLATIONS_KEY = "savi.player.translations";
function storedBool(key: string, fallback: boolean): boolean {
  try {
    const v = localStorage.getItem(key);
    return v === null ? fallback : v === "1";
  } catch {
    return fallback;
  }
}
function useStoredFlag(key: string, fallback: boolean) {
  const [value, setValue] = useState(() => storedBool(key, fallback));
  useEffect(() => {
    try {
      localStorage.setItem(key, value ? "1" : "0");
    } catch {
      // Preferences stay available in memory when storage is unavailable.
    }
  }, [key, value]);
  return [value, setValue] as const;
}
export function useDisplayPreferences() {
  const [highlightTargets, setHighlightTargets] = useState(() =>
    storedBool("soak.highlightTargets", true),
  );
  const [furigana, setFurigana] = useStoredFlag(FURIGANA_KEY, true);
  const [wordColor, setWordColor] = useStoredFlag(WORD_COLOR_KEY, true);
  const [showTranslations, setShowTranslations] = useStoredFlag(
    TRANSLATIONS_KEY,
    false,
  );
  function setHighlight(checked: boolean) {
    setHighlightTargets(checked);
    try {
      localStorage.setItem("soak.highlightTargets", checked ? "1" : "0");
    } catch {
      // Keep the choice for this session.
    }
  }
  return {
    highlightTargets,
    setHighlight,
    furigana,
    setFurigana,
    wordColor,
    setWordColor,
    showTranslations,
    setShowTranslations,
  };
}

import { useEffect, useState } from "react";
import { api } from "../lib/instances";
import { matchesLanguage } from "../lib/languageTag";
import LoadingLabel from "./LoadingLabel";

interface LineProps {
  lang: string;
  line: string;
  context?: string[];
}

export default function ReviewLineMeaning(props: LineProps) {
  return useLineMeaning(props);
}

export function useLineMeaning({ lang, line, context }: LineProps) {
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<string | null>();
  const dialogue = context?.includes(line)
    ? context
    : [...(context ?? []), line];
  const nearby = dialogue.join("\n");
  const translate = !!line.trim() && !matchesLanguage(lang, "en");
  useEffect(() => {
    if (!translate) return;
    let active = true;
    setResult(undefined);
    void api
      .translate(line, "en", lang, nearby, "sentence")
      .then((res) => {
        if (active) setResult(res.text.trim() || null);
      })
      .catch(() => {
        if (active) setResult(null);
      });
    return () => {
      active = false;
    };
  }, [line, lang, nearby, attempt, translate]);
  if (!translate) return null;
  return (
    <div
      aria-label="Sentence meaning"
      className="mt-2 text-base leading-relaxed text-muted"
    >
      {result === undefined ? (
        <LoadingLabel>Translating sentence…</LoadingLabel>
      ) : (
        result || (
          <button
            className="text-accent min-h-11"
            onClick={() => retry((n) => n + 1)}
          >
            Retry sentence translation
          </button>
        )
      )}
    </div>
  );
}

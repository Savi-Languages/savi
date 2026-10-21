import { useEffect, useState } from "react";
import { loadTodaySentenceMeaning, type SentenceMeaning } from "../lib/todaySentenceMeaning";
import type { TodayOrigin } from "../lib/todayOrigin";
import { todayScope } from "../lib/todayReviewClient";

/** Mounted on the revealed back only; translation never gates grading. */
export default function TodaySentenceMeaning({ scope, lang, sentence, pending, origin }: {
  scope: string; lang: string; sentence: string; pending: boolean; origin?: TodayOrigin | null;
}) {
  const [meaning, setMeaning] = useState<SentenceMeaning | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setMeaning(null); setFailed(false);
    if (!pending && sentence.trim()) void loadTodaySentenceMeaning(scope, lang, sentence, origin).then(
      value => { if (active && todayScope() === scope) setMeaning(value); },
      () => { if (active && todayScope() === scope) setFailed(true); },
    );
    return () => { active = false; };
  }, [scope, lang, sentence, attempt, pending, origin]);
  return <section aria-label="Sentence meaning" className="space-y-2">
    <h3 className="text-sm text-muted">Sentence meaning</h3>
    {meaning ? <>
      <p className="whitespace-pre-wrap break-words rounded-xl bg-surface-2 p-4 text-lg" lang="en">{meaning.text}</p>
      <p className="text-xs text-muted">{meaning.source === "platform" ? "Platform English subtitles" : meaning.source === "original" ? "Original English sentence" : meaning.contextual ? "Machine translation · surrounding dialogue included" : "Machine translation · surrounding dialogue unavailable"}</p>
    </> : !sentence.trim() ? <p className="text-sm text-muted">{pending ? "Loading original sentence…" : "No original sentence was saved for this card."}</p>
      : failed ? <div className="text-sm text-muted">
        <p>Sentence meaning is unavailable. You can keep reviewing.</p>
        <button className="min-h-11 text-accent" onClick={() => setAttempt(value => value + 1)}>Retry sentence meaning</button>
      </div> : <p role="status" className="text-sm text-muted">Loading sentence meaning…</p>}
  </section>;
}

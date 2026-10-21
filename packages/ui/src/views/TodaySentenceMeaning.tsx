import { useEffect, useState } from "react";
import { loadTodaySentenceMeaning } from "../lib/todaySentenceMeaning";
import { todayScope } from "../lib/todayReviewClient";

/** Mounted on the revealed back only; translation never gates grading. */
export default function TodaySentenceMeaning({ scope, lang, sentence, pending }: {
  scope: string; lang: string; sentence: string; pending: boolean;
}) {
  const [meaning, setMeaning] = useState("");
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setMeaning(""); setFailed(false);
    if (sentence.trim()) void loadTodaySentenceMeaning(scope, lang, sentence).then(
      value => { if (active && todayScope() === scope) setMeaning(value); },
      () => { if (active && todayScope() === scope) setFailed(true); },
    );
    return () => { active = false; };
  }, [scope, lang, sentence, attempt]);
  return <section aria-label="Sentence meaning" className="space-y-2">
    <h3 className="text-sm text-muted">Sentence meaning</h3>
    {meaning ? <>
      <p className="whitespace-pre-wrap break-words rounded-xl bg-surface-2 p-4 text-lg" lang="en">{meaning}</p>
      <p className="text-xs text-muted">{/^en(?:-|$)/i.test(lang) ? "Original English sentence" : "Machine translation of the original sentence"}</p>
    </> : !sentence.trim() ? <p className="text-sm text-muted">{pending ? "Loading original sentence…" : "No original sentence was saved for this card."}</p>
      : failed ? <div className="text-sm text-muted">
        <p>Sentence meaning is unavailable. You can keep reviewing.</p>
        <button className="min-h-11 text-accent" onClick={() => setAttempt(value => value + 1)}>Retry sentence meaning</button>
      </div> : <p role="status" className="text-sm text-muted">Loading sentence meaning…</p>}
  </section>;
}

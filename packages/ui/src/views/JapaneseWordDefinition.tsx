import { useEffect, useState } from "react";
import { japaneseDefinitionSource, japaneseDefinitionUrl, lookupJapaneseDefinition, type JapaneseDefinition } from "../lib/japaneseDefinitions";
import { todayScope } from "../lib/todayReviewClient";

export default function JapaneseWordDefinition({ target, scope }: { target: string; scope: string }) {
  const [entries, setEntries] = useState<JapaneseDefinition[] | null>(null);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setEntries(null); setError(false);
    lookupJapaneseDefinition(target).then(result => {
      if (active && todayScope() === scope) setEntries(result);
    }).catch(() => { if (active && todayScope() === scope) setError(true); });
    return () => { active = false; };
  }, [target, scope, retry]);
  return <section aria-label="Word definition in Japanese" className="space-y-3 rounded-xl bg-surface-2 p-4">
    <h3 className="text-sm text-muted">Word definition in Japanese</h3>
    {error ? <p role="status" className="text-sm text-muted">Japanese definition could not load. <button className="text-accent" onClick={() => setRetry(n => n + 1)}>Retry definition</button></p>
      : entries === null ? <p role="status" className="text-sm text-muted">Loading Japanese definition…</p>
      : !entries.length ? <p className="text-sm text-muted">No Japanese definition found for this word or expression.</p>
      : entries.map((entry, index) => <div key={index} className="space-y-2">
          <p lang="ja" className="text-sm text-muted">{entry.word} · {entry.pos}</p>
          <ol lang="ja" className="ml-5 list-decimal space-y-2 text-base leading-relaxed">
            {entry.glosses.map((gloss, i) => <li key={i}>{gloss}</li>)}
          </ol>
          <a className="text-xs text-accent" href={japaneseDefinitionUrl(entry.word)} target="_blank" rel="noreferrer">{japaneseDefinitionSource.name} ↗</a>
        </div>)}
    {!!entries?.length && <p className="text-xs text-muted">Dictionary meanings; choose the sense that fits. <a className="underline" href={japaneseDefinitionSource.licenseUrl} target="_blank" rel="noreferrer">{japaneseDefinitionSource.license}</a> · Extracted via Kaikki.</p>}
  </section>;
}

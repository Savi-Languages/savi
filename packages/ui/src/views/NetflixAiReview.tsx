import { useEffect, useRef, useState } from 'react';
import { describeError } from '../lib/api';
import type { NetflixShowGroup } from '../lib/netflixPreview';
import type { NetflixAiResult, NetflixSuggestion } from '../lib/netflixAi';

export interface NetflixAiReviewProps {
  group: NetflixShowGroup;
  busy: boolean;
  onSuggest: (group: NetflixShowGroup) => Promise<NetflixAiResult>;
  onApply: (suggestions: NetflixSuggestion[]) => Promise<void>;
}
/** Parent keys this panel by the preview rows so stale suggestions cannot survive edits. */
export default function NetflixAiReview({ group, busy, onSuggest, onApply }: NetflixAiReviewProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<NetflixAiResult | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const suggest = async () => {
    setLoading(true); setError('');
    try {
      const next = await onSuggest(group);
      if (!mounted.current) return;
      setResult(next); setSelected(new Set(next.suggestions.map(s => s.index)));
    } catch (e) { if (mounted.current) setError(describeError(e)); }
    finally { if (mounted.current) setLoading(false); }
  };
  const apply = async () => {
    if (!result || busy || loading) return;
    setLoading(true); setError('');
    try { await onApply(result.suggestions.filter(s => selected.has(s.index))); }
    catch (e) { if (mounted.current) setError(describeError(e)); }
    finally { if (mounted.current) setLoading(false); }
  };
  const button = 'min-h-11 rounded-[10px] border border-border bg-surface-2 px-3 text-accent disabled:opacity-50';
  return <section aria-label={`AI review for ${group.title}`} className="flex flex-col gap-3 border-t border-border p-3 text-sm">
    <p className="text-muted">AI can compare unmatched titles with catalog episode names. This sends titles to your configured AI provider. Review suggestions before applying; runtime comes from the catalog.</p>
    <button type="button" className={button} disabled={busy || loading} onClick={() => void suggest()}>{loading ? 'Working…' : 'Suggest matches with AI'}</button>
    {error && <p role="alert">{error}</p>}
    {result && <>
      <p role="status" className="text-muted">{result.suggestions.length ? `${result.suggestions.length} suggested matches · ${result.unresolved} still unresolved` : 'No supported matches found. Use Change match or leave these records unresolved.'}</p>
      {result.suggestions.length > 0 && <>
        <div className="max-h-80 overflow-auto">{result.suggestions.map(s => <label key={s.index} className="flex gap-3 border-t border-border py-3">
          <input type="checkbox" className="mt-1" disabled={busy || loading} checked={selected.has(s.index)} onChange={e => setSelected(old => { const next = new Set(old); if (e.target.checked) next.add(s.index); else next.delete(s.index); return next; })} />
          <span className="min-w-0"><span className="block">{group.entries.find(e => e.index === s.index)?.value.row.title}</span>
            <span className="block text-accent">{s.identity.title}{s.year ? ` (${s.year})` : ''}{s.identity.mediaType === 'tv' ? ` · S${s.identity.season}E${s.identity.episode}` : ''}{s.episodeTitle ? ` · ${s.episodeTitle}` : ''} · {s.identity.runtimeMinutes ? `${s.identity.runtimeMinutes} min` : 'Runtime still needed'}</span>
            <span className="block text-xs text-muted">{s.reason}</span></span>
        </label>)}</div>
        <button type="button" className={button} disabled={busy || loading || !selected.size} onClick={() => void apply()}>Apply {selected.size} selected match{selected.size === 1 ? '' : 'es'}</button>
        <p className="text-xs text-muted">Applying saves these matches. Use Import below to add their viewing time.</p>
      </>}
    </>}
  </section>;
}

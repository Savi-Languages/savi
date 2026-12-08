import LoadingLabel from "./LoadingLabel";
import { useEffect, useRef, useState } from "react";
import { toSaviError } from "../lib/saviError";
import type { NetflixShowGroup } from "../lib/netflixPreview";
import type { NetflixAiResult, NetflixSuggestion } from "../lib/netflixAi";
import type { SaviError } from "../lib/saviError";
import FaultNotice from "./FaultNotice";

export interface NetflixAiReviewProps {
  group: NetflixShowGroup;
  busy: boolean;
  onSuggest: (group: NetflixShowGroup) => Promise<NetflixAiResult>;
  onApply: (suggestions: NetflixSuggestion[]) => Promise<void>;
}
/**
 * Parent keys this panel by the preview rows so stale suggestions cannot
 * survive edits.
 */
export default function NetflixAiReview({
  group,
  busy,
  onSuggest,
  onApply,
}: NetflixAiReviewProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<SaviError | null>(null);
  const [result, setResult] = useState<NetflixAiResult | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const suggest = async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await onSuggest(group);
      if (!mounted.current) return;
      setResult(next);
      setSelected(new Set());
    } catch (e) {
      if (mounted.current)
        setError(
          toSaviError(e, {
            component: "ui.netflixAiReview",
            code: "save_failed",
          }),
        );
    } finally {
      if (mounted.current) setLoading(false);
    }
  };
  const apply = async () => {
    if (!result || busy || loading) return;
    setLoading(true);
    setError(null);
    try {
      await onApply(result.suggestions.filter((s) => selected.has(s.index)));
    } catch (e) {
      if (mounted.current)
        setError(
          toSaviError(e, {
            component: "ui.netflixAiReview",
            code: "save_failed",
          }),
        );
    } finally {
      if (mounted.current) setLoading(false);
    }
  };
  const button =
    "min-h-11 rounded-[10px] border border-border bg-surface-2 px-3 " +
    "text-accent disabled:opacity-50";
  return (
    <section
      aria-label={`AI review for ${group.title}`}
      className="flex flex-col gap-3 border-t border-border p-3 text-sm"
    >
      <p className="text-muted">
        AI researches titles and checks proposed matches against source
        excerpts. This sends titles to the configured AI and search providers.
        Review the evidence and select matches to apply. Runtimes are catalog
        estimates, not verified Netflix durations.
      </p>
      <button
        type="button"
        className={button}
        disabled={busy || loading}
        onClick={() => void suggest()}
      >
        {loading ? (
          <LoadingLabel>Working…</LoadingLabel>
        ) : (
          "Suggest matches with AI"
        )}
      </button>
      {error && <FaultNotice fault={error} />}
      {result && (
        <>
          <p role="status" className="text-muted">
            {result.suggestions.length
              ? `${result.suggestions.length} suggested ` +
                `match${result.suggestions.length === 1 ? "" : "es"} · ` +
                `${result.unresolved} still unresolved`
              : "No supported matches found. Use Change match or leave these " +
                "records unresolved."}
          </p>
          {result.research && (
            <details open className="rounded-[10px] border border-border p-3">
              <summary className="cursor-pointer font-medium">
                AI research notes
              </summary>
              <p className="mt-2 whitespace-pre-wrap text-xs text-muted">
                {result.research.text}
              </p>
              <ul className="mt-2 flex flex-col gap-2">
                {result.research.sources.map((source) => (
                  <li key={source.url}>
                    <a
                      className="text-accent"
                      href={source.url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {source.title}
                    </a>
                  </li>
                ))}
              </ul>
              {!result.research.sources.some((s) => s.content?.trim()) && (
                <p className="text-xs text-muted">
                  Search returned no source excerpts to check. Citation links
                  and AI-written notes alone cannot support a match.
                </p>
              )}
            </details>
          )}
          {result.suggestions.length > 0 && (
            <>
              <div className="max-h-80 overflow-auto">
                {result.suggestions.map((s) => (
                  <label
                    key={s.index}
                    className="flex gap-3 border-t border-border py-3"
                  >
                    <input
                      type="checkbox"
                      className="mt-1"
                      disabled={busy || loading}
                      checked={selected.has(s.index)}
                      onChange={(e) =>
                        setSelected((old) => {
                          const next = new Set(old);
                          if (e.target.checked) next.add(s.index);
                          else next.delete(s.index);
                          return next;
                        })
                      }
                    />
                    <span className="min-w-0">
                      <span className="block">
                        {
                          group.entries.find((e) => e.index === s.index)?.value
                            .row.title
                        }
                      </span>
                      <span className="block text-accent">
                        {s.identity.title}
                        {s.year ? ` (${s.year})` : ""}
                        {s.identity.mediaType === "tv"
                          ? ` · S${s.identity.season}E${s.identity.episode}`
                          : ""}
                        {s.episodeTitle ? ` · ${s.episodeTitle}` : ""} ·{" "}
                        {s.identity.runtimeMinutes
                          ? `${s.identity.runtimeMinutes} min`
                          : "Runtime still needed"}
                      </span>
                      {s.numberingChanged && (
                        <span className="block font-medium">
                          Different numbering — confirm this covers the complete
                          Netflix record before selecting.
                        </span>
                      )}
                      <span className="block text-xs text-muted">
                        {s.reason}
                      </span>
                      {s.evidence?.map((proof, i) => (
                        <blockquote
                          key={`${proof.url}:${i}`}
                          className="my-2 border-l-2 border-border pl-3 text-xs"
                        >
                          <p className="whitespace-pre-wrap">{proof.quote}</p>
                          <a
                            className="text-accent"
                            href={proof.url}
                            target="_blank"
                            rel="noreferrer"
                          >
                            Read supporting source
                          </a>
                        </blockquote>
                      ))}
                      {s.airDate && (
                        <span className="block text-xs text-muted">
                          Catalog air date: {s.airDate}
                        </span>
                      )}
                      {s.overview && (
                        <span className="block text-xs text-muted">
                          {s.overview}
                        </span>
                      )}
                      {s.sourceUrl && (
                        <a
                          className="block text-xs text-accent"
                          href={s.sourceUrl}
                          target="_blank"
                          rel="noreferrer"
                        >
                          View catalog episode
                        </a>
                      )}
                      {s.sources?.map((source) => (
                        <a
                          key={source.url}
                          className="block text-xs text-accent"
                          href={source.url}
                          target="_blank"
                          rel="noreferrer"
                        >
                          {source.title}
                        </a>
                      ))}
                    </span>
                  </label>
                ))}
              </div>
              <button
                type="button"
                className={button}
                disabled={busy || loading || !selected.size}
                onClick={() => void apply()}
              >
                Apply {selected.size} selected match
                {selected.size === 1 ? "" : "es"}
              </button>
              <p className="text-xs text-muted">
                Applying saves these matches. Use Import below to add their
                viewing time.
              </p>
            </>
          )}
        </>
      )}
    </section>
  );
}

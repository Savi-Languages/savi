import Icon from "./Icon";
import ReadingDialog from "./ReadingDialog";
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
  const [confirmed, setConfirmed] = useState<Set<number>>(new Set());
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
      setConfirmed(new Set());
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
    if (!result || busy || loading || !selected.size) return;
    setLoading(true);
    setError(null);
    try {
      const chosen = result.suggestions.filter(
        (s) =>
          selected.has(s.index) &&
          (!s.numberingChanged || confirmed.has(s.index)),
      );
      if (!chosen.length) return;
      await onApply(chosen);
      if (mounted.current) setResult(null);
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
      {!result && error && <FaultNotice fault={error} />}
      {result && (
        <ReadingDialog
          title="Research a match"
          sheet
          footer={
            result.suggestions.length > 0 && (
              <button
                type="button"
                className="coast-sheet-done"
                disabled={busy || loading || !selected.size}
                onClick={() => void apply()}
              >
                <Icon name="check" size={18} />
                Apply {selected.size} selected match
                {selected.size === 1 ? "" : "es"}
              </button>
            )
          }
          onClose={() => {
            if (!loading) setResult(null);
          }}
        >
          <div className="history-research">
            {error && <FaultNotice fault={error} />}
            <p className="history-privacy">
              <Icon name="privacy" size={18} />
              Title research uses your configured AI and search providers. Check
              the episode and runtime before applying a match.
            </p>
            <p role="status" className="text-muted">
              {result.suggestions.length
                ? `${result.suggestions.length} suggested ` +
                  `match${result.suggestions.length === 1 ? "" : "es"} · ` +
                  `${result.unresolved} still unresolved`
                : "No supported matches. Use Change match or leave these " +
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
                <div className="history-proposals">
                  {result.suggestions.map((s) => (
                    <article key={s.index}>
                      <small>Proposed match</small>
                      <div className="history-proposal">
                        <span className="block">
                          {
                            group.entries.find((e) => e.index === s.index)
                              ?.value.row.title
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
                          <span className="history-numbering">
                            Different numbering — confirm this covers the
                            complete Netflix record before selecting.
                          </span>
                        )}
                        <span className="block text-xs text-muted">
                          {s.reason}
                        </span>
                        {!!s.evidence?.length && (
                          <details>
                            <summary>Read supporting excerpt</summary>
                            {s.evidence.map((proof, i) => (
                              <blockquote
                                key={`${proof.url}:${i}`}
                                className="border-l-2 border-border pl-3"
                              >
                                <p className="whitespace-pre-wrap">
                                  {proof.quote}
                                </p>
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
                          </details>
                        )}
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
                      </div>
                      {s.numberingChanged && (
                        <label>
                          This match covers the entire record.
                          <input
                            type="checkbox"
                            disabled={busy || loading}
                            checked={confirmed.has(s.index)}
                            onChange={(e) => {
                              const checked = e.target.checked;
                              const next = new Set(confirmed);
                              if (checked) next.add(s.index);
                              else {
                                next.delete(s.index);
                                const keep = new Set(selected);
                                keep.delete(s.index);
                                setSelected(keep);
                              }
                              setConfirmed(next);
                            }}
                          />
                        </label>
                      )}
                      <label>
                        <span>
                          Use this match
                          <small>Runtime is a catalog estimate.</small>
                        </span>
                        <input
                          type="checkbox"
                          aria-label={
                            "Use this match for " +
                            group.entries.find((e) => e.index === s.index)
                              ?.value.row.title
                          }
                          disabled={
                            busy ||
                            loading ||
                            (s.numberingChanged && !confirmed.has(s.index))
                          }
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
                      </label>
                    </article>
                  ))}
                </div>
                <p className="text-xs text-muted">
                  Applying saves the matches. Import viewing time separately.
                </p>
              </>
            )}
          </div>
        </ReadingDialog>
      )}
    </section>
  );
}

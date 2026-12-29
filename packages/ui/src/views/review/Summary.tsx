import { Glyph } from "../../coast/studio/Glyph";
import { useEffect } from "react";
import { trackAnalyticsEvent } from "../../lib/analytics";
import { GRADES, summarize, type SessionState } from "../../lib/reviewSession";

export function Summary({
  session,
  onAgain,
  onBack,
}: {
  session: SessionState;
  onAgain(): void;
  /** Absent in the shell: Review is a top-level destination, so "back to
   *  episodes" isn't where finishing a session should send you — the sidebar
   *  is right there. */
  onBack?(): void;
}) {
  const s = summarize(session.ratings);
  const words = new Set(session.ratings.map((r) => r.lemma)).size;
  useEffect(() => {
    trackAnalyticsEvent({
      event: "flashcard_session_completed",
      properties: { rating_count: s.total },
    });
  }, [s.total]);
  return (
    <section className="due-finish">
      <div data-coast-art="" aria-hidden="true">
        <Glyph name="Harbor" />
      </div>
      <h2>Session complete</h2>
      <p>
        {words} {words === 1 ? "word" : "words"} reviewed
        {s.total !== words && <> · {s.total} ratings</>}
      </p>
      <dl>
        {GRADES.filter(
          (g) => g.rating === 1 || g.rating === 3 || s.byRating[g.rating],
        ).map((g) => (
          <div key={g.rating}>
            <dt>{g.label}</dt>
            <dd>{s.byRating[g.rating] ?? 0}</dd>
          </div>
        ))}
      </dl>
      <button className="primary-btn" onClick={onBack ?? onAgain}>
        Done
      </button>
      {onBack && (
        <button className="linklike" onClick={onAgain}>
          Review more
        </button>
      )}
    </section>
  );
}

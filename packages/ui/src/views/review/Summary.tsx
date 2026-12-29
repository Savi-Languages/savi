import { Glyph } from "../../coast/studio/Glyph";
import { useEffect } from "react";
import { trackAnalyticsEvent } from "../../lib/analytics";
import { summarize, type SessionState } from "../../lib/reviewSession";

export function Summary({
  session,
  onUndo,
  onAgain,
  onBack,
}: {
  session: SessionState;
  onAgain(): void;
  onUndo(): void;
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
        <div>
          <dt>Forgot</dt>
          <dd>{s.byRating[1] ?? 0}</dd>
        </div>
        <div>
          <dt>Remembered</dt>
          <dd>{s.total - (s.byRating[1] ?? 0)}</dd>
        </div>
      </dl>
      {session.past.length > 0 && (
        <button className="linklike" onClick={onUndo}>
          Undo last rating
        </button>
      )}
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

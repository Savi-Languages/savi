import { useEffect, useState } from "react";
import {
  canRate,
  nextPickPair,
  openPickChecks,
  pairLimit,
} from "../lib/pickChecks";
import { evaluateOrders, type DifficultyRating } from "../lib/pickOutcomes";
import type { ReadingSummary } from "../lib/reading";
import { navigate } from "../lib/navigation";
import ReadingDialog from "./ReadingDialog";

type Props = {
  scope: string;
  lang: string;
  books: ReadingSummary[];
  hidden: ReadonlySet<string>;
  items: ReadingSummary[];
  scores: Parameters<typeof nextPickPair>[1];
  checking: boolean;
};
type Snapshot = Awaited<ReturnType<typeof openPickChecks>>;
const labels = {
  easy: "Too easy",
  right: "Just right",
  hard: "Too hard",
};
const verdict = {
  insufficient: "Too little evidence to tell the orders apart.",
  fewer: "Recommended had fewer misses.",
  more: "Recommended had more misses.",
  equal: "The two orders had the same number of misses.",
};

function Report({
  title,
  stats,
}: {
  title: string;
  stats: ReturnType<typeof evaluateOrders>["ratings"];
}) {
  const unit = stats.pairs === 1 ? "pair" : "pairs";
  return (
    <section>
      <h3>{title}</h3>
      <p>
        {stats.compared} of {stats.pairs} {unit} with both results ·{" "}
        {stats.different} with different picks · {stats.tied} tied
      </p>
      <p>
        Misses · Recommended {stats.recommendedMisses} · Coverage{" "}
        {stats.coverageMisses}
      </p>
      <p>
        <strong>{verdict[stats.verdict]}</strong>
      </p>
    </section>
  );
}

export default function PickChecks(props: Props) {
  const [open, show] = useState(false);
  return (
    <>
      <button className="compare-picks" onClick={() => show(true)}>
        Check my picks
      </button>
      {open && (
        <ReadingDialog title="Check my picks" onClose={() => show(false)}>
          <Checks {...props} />
        </ReadingDialog>
      )}
    </>
  );
}

function Checks({
  scope,
  lang,
  books,
  hidden,
  items,
  scores,
  checking,
}: Props) {
  const [view, set] = useState<Snapshot>();
  const [error, fail] = useState(false);
  const [saving, busy] = useState(false);
  const [confirm, ask] = useState(false);
  const [revision, refresh] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    set(undefined);
    busy(false);
    ask(false);
    fail(false);
    void openPickChecks(scope, lang, books, hidden, signal)
      .then((data) => {
        if (!signal.aborted) set(data);
      })
      .catch(() => {
        if (!signal.aborted) fail(true);
      });
    return () => controller.abort();
  }, [scope, lang, books, hidden, revision]);
  function update(task: Promise<void>) {
    busy(true);
    void task.then(() => refresh((n) => n + 1)).catch(() => fail(true));
  }
  if (error)
    return (
      <p role="alert">
        Could not access these checks. Check device storage, sign in again if
        needed and reopen Discover. No changes were saved.
      </p>
    );
  if (!view) return <p role="status">Checking saved pairs…</p>;
  const { checked, saved, now } = view;
  const results = evaluateOrders(checked, now);
  const missing = saved.length - checked.length;
  const next = nextPickPair(items, scores, saved);
  return (
    <div className="pick-comparison">
      <p>
        Which order works better for you? Recommended uses your settings.
        Coverage picks the highest share of familiar words among distinct
        tracked words in up to 20 lines. Each prediction stays fixed.
      </p>
      {checked.length > 0 && (
        <>
          <Report title="Your difficulty ratings" stats={results.ratings} />
          <Report title="Listening recall" stats={results.recall} />
          <p>
            An order misses when only the other title felt just right or only
            its first later listening check was correct. Your selected pairs
            cannot show what caused the difference.
          </p>
        </>
      )}
      {missing > 0 && (
        <p>
          {missing} {missing === 1 ? "pair" : "pairs"} unavailable. Hidden,
          archived, missing or changed texts are excluded.
        </p>
      )}
      {checked.map((pair) => (
        <section key={pair.titles[0].id}>
          <h3>Saved predictions</h3>
          <p>
            Recommended first · {pair.outcomes[pair.recommended].book.title}
          </p>
          <p>Coverage first · {pair.outcomes[pair.coverage].book.title}</p>
          {pair.outcomes.map(({ book, rating, recall }) => (
            <div key={book.id} className="pick-follow">
              <button
                disabled={saving}
                onClick={() => navigate({ page: "reading", bookId: book.id })}
              >
                Open {book.title}
              </button>
              {rating ? (
                <p>Your rating · {labels[rating.value]}</p>
              ) : canRate(book, pair.started, now) ? (
                <div role="group" aria-label={"Rate " + book.title}>
                  {(Object.keys(labels) as DifficultyRating[]).map((value) => (
                    <button
                      key={value}
                      disabled={saving}
                      onClick={() => update(view.rate(book.id, value))}
                    >
                      {labels[value]}
                    </button>
                  ))}
                </div>
              ) : (
                <p>Open this title and come back to rate how it felt.</p>
              )}
              {recall ? (
                <p>Listening · {recall.result ? "Correct" : "Missed"}</p>
              ) : (
                <p>No later listening answer on this device.</p>
              )}
            </div>
          ))}
        </section>
      ))}
      {saved.length >= pairLimit ? (
        <p>Check history is full.</p>
      ) : checking ? (
        <p role="status">Checking familiarity…</p>
      ) : next ? (
        <section>
          <h3>Try both titles</h3>
          <p>
            {next.first.title} and {next.second.title}
          </p>
          <p>
            Read each title after tracking and come back to rate it once. For
            timed episodes, answer a listening check in Soak Recall. Predictions
            and ratings stay on this device.
          </p>
          <button disabled={saving} onClick={() => update(view.track(next))}>
            Track this pair
          </button>
        </section>
      ) : (
        <p>
          Two measured titles with different scores and coverage are needed for
          a new check. Open more texts or adjust your filters.
        </p>
      )}
      {saved.length > 0 &&
        (confirm ? (
          <div>
            <p>
              Remove all these predictions and ratings? This keeps your library
              and Recall results.
            </p>
            <button disabled={saving} onClick={() => update(view.clear())}>
              Confirm clear
            </button>
            <button disabled={saving} onClick={() => ask(false)}>
              Cancel
            </button>
          </div>
        ) : (
          <button disabled={saving} onClick={() => ask(true)}>
            Clear checks
          </button>
        ))}
    </div>
  );
}

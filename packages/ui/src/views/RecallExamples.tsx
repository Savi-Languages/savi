import { useState } from "react";
import { historyGroups } from "../lib/wordHistory";
import { learnerKey } from "../lib/localEvidence";
import { navigate } from "../lib/navigation";
import { SavedDetail } from "./SavedPassages";
import { useSavedItems } from "./useSavedItems";

// Only load the library when the learner asks for practice examples.
// SavedDetail verifies the original cue and provides the dated timeline.
export default function RecallExamples({
  terms,
  owner,
  lang,
  close,
}: {
  terms: string[];
  owner: string;
  lang: string;
  close(): void;
}) {
  const { items, failed, setRetry } = useSavedItems(lang);
  const [selected, select] = useState<string>();
  if (owner !== learnerKey()) return null;
  const matches = terms.flatMap((term) =>
    historyGroups(items ?? [], term, lang).map((group) => group[0]),
  );
  const current = matches.find((item) => item.id === selected);
  return (
    <section aria-label="Practice examples">
      {failed && (
        <button
          className="coast-sheet-row"
          onClick={() => setRetry((n) => n + 1)}
        >
          Retry loading examples
        </button>
      )}
      {!failed && !items && <p role="status">Finding examples…</p>}
      {items && !matches.length && <p>No matching examples in your library.</p>}
      {matches.map((item) => (
        <button
          key={item.id}
          className="coast-sheet-row"
          onClick={() => select(item.id)}
        >
          <span>
            {item.focus} ·{" "}
            {item.learningPoint?.meaning ||
              item.meaning ||
              "Meaning unconfirmed"}
          </span>
        </button>
      ))}
      {current && (
        <SavedDetail
          key={current.id}
          items={items}
          selected={current}
          lang={lang}
          onClose={() => select(undefined)}
          openRoute={(route) => {
            close();
            if (owner === learnerKey()) navigate(route);
          }}
        />
      )}
    </section>
  );
}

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
  const saved = useSavedItems(lang, true);
  const practice = useSavedItems(lang);
  const [selected, select] = useState<string>();
  if (owner !== learnerKey()) return null;
  // The practice endpoint can omit Known bookmarks. Saved alone excludes
  // active reviews without a bookmark. Keep each original ID only once.
  const targets = new Set(terms);
  const byId = new Map(
    [...(practice.items ?? []), ...(saved.items ?? [])]
      .filter((row) => targets.has(row.focus))
      .map((row) => [row.id, row]),
  );
  const items = [...byId.values()].sort(
    (a, b) => b.createdAtMs - a.createdAtMs,
  );
  const failed = saved.failed || practice.failed;
  const loaded = !!saved.items && !!practice.items;
  const matches = terms.flatMap((term) =>
    historyGroups(items, term, lang).map((group) => group[0]),
  );
  const current = matches.find((item) => item.id === selected);
  return (
    <section aria-label="Practice examples">
      {failed && (
        <button
          className="coast-sheet-row"
          onClick={() => {
            if (saved.failed) saved.setRetry((n) => n + 1);
            if (practice.failed) practice.setRetry((n) => n + 1);
          }}
        >
          Retry loading examples
        </button>
      )}
      {!failed && !loaded && <p role="status">Finding examples…</p>}
      {!failed && loaded && !matches.length && (
        <p>No matching examples in your library.</p>
      )}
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

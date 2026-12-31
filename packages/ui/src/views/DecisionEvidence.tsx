import { Fragment } from "react";
import type { WatchReviewItem } from "../lib/watchReview";

export interface Assessment {
  id: string;
  lang: string;
  status: string;
  lineText: string;
  reason: string;
  show?: string;
  model?: string;
  checkedAtMs: number;
  evidence?: {
    lemma: string;
    surface: string;
    status: string;
    priorExposureDays: number;
    reviews: number;
  }[];
  pick?: {
    focus: string;
    meaning: string;
    quote?: string;
    targetLemmas?: string[];
  } | null;
}

const missing = "Unavailable";

function count(value: number) {
  return Number.isSafeInteger(value) && value >= 0 ? value : missing;
}

function spokenAt(item?: WatchReviewItem) {
  if (item?.textTiming === "untimed") return "Untimed subtitle";
  const start = item?.lineStartMs;
  if (start == null || !Number.isSafeInteger(start) || start < 0)
    return missing;
  const minutes = String(Math.floor(start / 60000)).padStart(2, "0");
  const seconds = String(Math.floor(start / 1000) % 60).padStart(2, "0");
  return minutes + ":" + seconds;
}

function assessedAt(time?: number) {
  if (!time || time < 0 || !Number.isFinite(new Date(time).getTime()))
    return missing;
  return new Date(time).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export default function DecisionEvidence({
  item,
  event,
  evidence,
  lang,
}: {
  item?: WatchReviewItem;
  event?: Assessment;
  evidence: NonNullable<Assessment["evidence"]>;
  lang: string;
}) {
  const show = item?.show?.trim() || event?.show?.trim();
  return (
    <>
      <h3>Learning evidence</h3>
      <dl>
        {show && (
          <>
            <dt>Show</dt>
            <dd>{show}</dd>
          </>
        )}
        <dt>Episode</dt>
        <dd>{item?.episodeTitle?.trim() || missing}</dd>
        <dt>Spoken at</dt>
        <dd>{spokenAt(item)}</dd>
        <dt>Assessed</dt>
        <dd>{assessedAt(event?.checkedAtMs)}</dd>
        {evidence.map((row, i) => (
          <Fragment key={i}>
            <dt>Word</dt>
            <dd lang={lang}>{row.lemma}</dd>
            <dt>Prior exposure days</dt>
            <dd>{count(row.priorExposureDays)}</dd>
            <dt>Reviews</dt>
            <dd>{count(row.reviews)}</dd>
            <dt>Soak vocabulary</dt>
            <dd>{row.status?.trim() || missing}</dd>
          </Fragment>
        ))}
        {event?.model && (
          <>
            <dt>Model</dt>
            <dd>{event.model}</dd>
          </>
        )}
      </dl>
      {!evidence.length && (
        <p>No earlier vocabulary evidence was recorded for this suggestion.</p>
      )}
    </>
  );
}

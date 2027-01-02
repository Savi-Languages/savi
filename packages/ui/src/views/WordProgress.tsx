import { useId, useState, type ReactNode } from "react";
import { navigate } from "../lib/navigation";
import type { Bucket, DistributionResponse } from "../lib/types";
import StatsScene from "./stats/StatsScene";
import ReadingDialog from "./ReadingDialog";
import "../coast/progress.css";

function browse(bucket?: Bucket) {
  navigate({ page: "stats", tab: "words", browse: true, bucket });
}

export function BrowseWords({ count }: { count?: number }) {
  const summary = useId();
  return (
    <button
      className={count === undefined ? "browse-fallback" : "stats-landscape"}
      aria-label="Browse all words"
      aria-describedby={count === undefined ? undefined : summary}
      onClick={() => browse()}
    >
      {count !== undefined && (
        <>
          <StatsScene book />
          <span id={summary} className="tracked-count">
            {count === 1 ? "Word tracked" : "Words tracked"}
            <strong data-long={count >= 100000}>{number(count)}</strong>
          </span>
        </>
      )}
      <span className="progress-link">All words</span>
    </button>
  );
}

function Meter({ values, total }: { values: number[]; total: number }) {
  const rest = Math.max(0, total - values.reduce((a, b) => a + b, 0));
  return (
    <div className="progress-meter" aria-hidden="true">
      {values.map((value, i) => (
        <i key={i} style={{ flexGrow: value }} />
      ))}
      <span style={{ flexGrow: rest }} />
    </div>
  );
}

const labels = ["Known", "Learning", "Seen"];
const buckets: Bucket[] = ["known", "word_box", "new"];
const number = (n: number) => n.toLocaleString();

export default function WordProgress({
  data,
  windows,
  detail,
}: {
  data: DistributionResponse;
  windows: { fromMs: number; label: string; days: number }[];
  detail: ReactNode;
}) {
  const [open, show] = useState(false);
  const [expanded, expand] = useState(false);
  const [period, setPeriod] = useState(7);
  const { summary, bands, offList, supersenses } = data;
  const total = bands.reduce((sum, b) => sum + b.total, 0);
  const known = bands.reduce((sum, b) => sum + b.known, 0);
  const other = offList.known + offList.new + offList.wordBox;
  const values = [summary.known, summary.wordBox, summary.new];
  const gain = summary.gains?.find(
    (g) => g.fromMs === windows.find((w) => w.days === period)?.fromMs,
  );
  const domains = supersenses.map((d) => ({
    name: d.label,
    value: d.known + d.wordBox + d.new,
  }));
  const groups = domains.slice(0, 3);
  if (domains.length > 3)
    groups.push({
      name: "Other topics",
      value: domains.slice(3).reduce((s, d) => s + d.value, 0),
    });
  const bandRows = bands.map((b) => {
    const ratio = b.total ? Math.round((b.known * 100) / b.total) : 0;
    return (
      <div
        className="progress-band"
        key={b.band}
        title={b.known + " of " + b.total + " known"}
      >
        <span>{b.label}</span>
        <Meter total={b.total} values={[b.known, b.wordBox, b.new]} />
        <b>{ratio === 0 && b.known > 0 ? "<1" : ratio}%</b>
      </div>
    );
  });
  return (
    <>
      <div className="vocabulary-overview">
        <section>
          <BrowseWords count={summary.tracked} />
          <Meter values={values} total={summary.tracked} />
          <div>
            {labels.map((name, i) => (
              <button
                key={name}
                className="progress-row"
                onClick={() => browse(buckets[i])}
              >
                <i />
                {name}
                <b>{number(values[i])}</b>
              </button>
            ))}
          </div>
        </section>
        <section>
          <div className="progress-heading">
            <h2>Frequency coverage</h2>
            <button className="progress-link" onClick={() => show(true)}>
              Details
            </button>
          </div>
          {total > 0 && (
            <p>
              You know {number(known)} of the {number(total)} most common words.
            </p>
          )}
          {bandRows.slice(0, 3)}
        </section>
      </div>
      {open && (
        <ReadingDialog
          page
          title="Word frequency"
          heading=""
          onClose={() => {
            show(false);
            expand(false);
          }}
        >
          <section className="coast-progress">
            <div className="progress-heading">
              <h1>Word frequency</h1>
              <button
                className="progress-toggle"
                aria-label="Detailed statistics"
                aria-pressed={expanded}
                onClick={() => expand(!expanded)}
              >
                <svg
                  width="20"
                  height="20"
                  viewBox="0 0 20 20"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  aria-hidden="true"
                >
                  <rect x="2" y="2" width="16" height="16" rx="2" />
                  <path d="M2 7h16M2 13h16M10 2v16" />
                </svg>
              </button>
            </div>
            {expanded ? (
              detail
            ) : (
              <>
                <div className="progress-card">
                  <span>Known in ranked history</span>
                  <div className="progress-figure">
                    <strong>{number(known)}</strong>
                  </div>
                  <Meter total={total} values={[known]} />
                  <p>
                    Of {number(total)} ranked words · {number(other)} more
                    tracked outside these bands
                  </p>
                </div>
                <div className="progress-heading">
                  <h2>Words gained</h2>
                  <select
                    aria-label="Words gained period"
                    value={period}
                    onChange={(e) => setPeriod(Number(e.target.value))}
                  >
                    {windows.map((w) => (
                      <option key={w.days} value={w.days}>
                        {w.label}
                      </option>
                    ))}
                  </select>
                </div>
                {gain ? (
                  [gain.known, gain.wordBox, gain.new].map((n, i) => (
                    <div key={i} className="progress-gain">
                      {labels[i]}
                      <b>+{number(n)}</b>
                    </div>
                  ))
                ) : (
                  <p>No gains available for this period.</p>
                )}
                {groups.length > 0 && (
                  <>
                    <h2>Where words come from</h2>
                    <Meter total={0} values={groups.map((g) => g.value)} />
                    <div>
                      {groups.map((g) => (
                        <div className="progress-domain" key={g.name}>
                          <i />
                          {g.name}
                          <b>{number(g.value)} words</b>
                        </div>
                      ))}
                    </div>
                  </>
                )}
                <h2>Frequency bands</h2>
                {bandRows}
              </>
            )}
          </section>
        </ReadingDialog>
      )}
    </>
  );
}

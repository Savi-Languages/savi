import { useMemo } from "react";
import RankHistogram from "../RankHistogram";
import type { BandCoverage, DomainCoverage } from "../../lib/types";

/** Coverage as a stacked histogram: bins over word rank, segments ordered
 *  strongest evidence (known) to weakest (never met). Bars are absolute
 *  counts, not normalized, which is why later bins look emptier: they
 *  genuinely are.
 *
 *  The axis conventions live in `<RankHistogram>`, shared with the show
 *  simulation's gain chart so the two can't drift apart. */
export function BandHistogram({ bands }: { bands: BandCoverage[] }) {
  const bins = useMemo(
    () =>
      bands.map((b) => ({
        startRank: b.startRank,
        endRank: b.endRank,
        label: b.label,
        values: {
          known: b.known,
          learning: b.wordBox,
          seen: b.new,
          untracked: b.untracked,
        },
        total: b.total,
      })),
    [bands],
  );

  return (
    <RankHistogram
      bins={bins}
      series={BAND_SERIES}
      yLabel="Distinct content words"
      renderTooltipFooter={(bin) => {
        const row = bin as (typeof bins)[number];
        const pct = Math.round(
          (row.values.known / Math.max(row.total, 1)) * 100,
        );
        return (
          <div
            className={"mt-1 border-t border-border pt-1 text-right text-text"}
          >
            <span className="tabular-nums">{pct}%</span> known ·{" "}
            <span className="tabular-nums">{row.total}</span> distinct content
            words
          </div>
        );
      }}
    />
  );
}

const BAND_SERIES = [
  { key: "known", color: "var(--color-word-known)", label: "known" },
  { key: "learning", color: "var(--color-word-learning)", label: "learning" },
  { key: "seen", color: "var(--color-word-seen)", label: "seen once" },
  { key: "untracked", color: "var(--color-word-unmet)", label: "not met yet" },
];

/** What KIND of vocabulary the user has, from WordNet's lexicographer files.
 *
 *  Capped at twelve: the tail is a long list of one- and two-word domains that
 *  says nothing, and the point of this chart is the shape of someone's
 *  interests, not an inventory. */
export function Domains({ domains }: { domains: DomainCoverage[] }) {
  const shown = domains.slice(0, 12);
  const max = Math.max(...shown.map((d) => d.known + d.wordBox + d.new), 1);

  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h2 className="text-sm font-medium text-muted">
          Where your words come from
        </h2>
        <span className="text-xs text-muted">
          semantic domains, commonest first
        </span>
      </div>
      <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {shown.map((d) => {
          const total = d.known + d.wordBox + d.new;
          return (
            <li key={d.domain} className="flex flex-col gap-1">
              <div className="flex items-baseline gap-2 text-sm">
                <span className="truncate text-text">{d.label}</span>
                <span
                  className={"ml-auto shrink-0 tabular-nums text-xs text-muted"}
                >
                  {total}
                </span>
              </div>
              <div
                className={
                  "flex h-2 w-full overflow-hidden rounded-full bg-surface-2"
                }
                role="img"
                aria-label={
                  `${d.label}: ${d.known} known, ${d.wordBox} ` +
                  `learning, ${d.new} seen once`
                }
              >
                <div
                  style={{ width: `${(d.known / max) * 100}%` }}
                  className="bg-success"
                />
                <div
                  style={{ width: `${(d.wordBox / max) * 100}%` }}
                  className="bg-accent"
                />
                <div
                  style={{ width: `${(d.new / max) * 100}%` }}
                  className="bg-accent-dim"
                />
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** One swatch row explaining every bar on this tab — the bands above and the
 *  domains below share the same four colours, so one legend covers both and
 *  the rows themselves stay free of repeated text.
 *
 *  Each label carries its definition on hover. "Known" in particular is not
 *  self-evident: it means Anki's maturity line, not "you've seen it a lot",
 *  and a reader who assumes the latter will mistrust the chart the first time
 *  a familiar word sits outside it. */
export function Legend() {
  const items: Array<[string, string, string]> = [
    [
      "var(--color-word-known)",
      "known",
      "Every sense holds for at least 21 days — Anki's mature-card line. " +
        "Reached by marking a word known, importing a mature Anki card, " +
        "reviewing it successfully, or simply meeting it enough times: " +
        "passive encounters build stability too, just more slowly. Spacing " +
        "matters more than volume — about 14 glossed encounters spread over " +
        "weeks will do it, where the same 14 on consecutive days will not.",
    ],
    [
      "var(--color-word-learning)",
      "learning",
      "Met more than once, or explicitly flagged/mined, but not yet holding " +
        "for 21 days. This is where most of an active vocabulary lives.",
    ],
    [
      "var(--color-word-seen)",
      "seen once",
      "Exactly one exposure and no deliberate evidence — a first encounter " +
        "that hasn't repeated yet.",
    ],
    [
      "var(--color-word-unmet)",
      "not met yet",
      "In the frequency list for this band, but absent from everything " +
        "you've watched, reviewed or imported. The room left to grow.",
    ],
  ];
  return (
    <ul
      className={
        "flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted"
      }
    >
      {items.map(([color, label, definition]) => (
        <li
          key={label}
          className={
            "flex cursor-help items-center gap-1.5 decoration-dotted " +
            "underline-offset-2 hover:underline"
          }
          title={definition}
        >
          <span
            className={
              "inline-block h-2.5 w-2.5 rounded-full border border-border"
            }
            style={{ background: color }}
            aria-hidden
          />
          {label}
        </li>
      ))}
    </ul>
  );
}

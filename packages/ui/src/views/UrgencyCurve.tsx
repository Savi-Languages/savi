// The review-backlog shape (SV-22, over SV-20's overview endpoint).
//
// The issue asked for this "in a fun way, like a smoothed distribution graph"
// — x = review urgency, y = how many words sit at that urgency. The point it
// makes is motivational rather than analytical: a tall right shoulder means
// "several words are about to slip", which is a reason to start now; a flat
// curve means the backlog is under control.
//
// The endpoint returns 20 raw equal-width bins. They're smoothed here rather
// than server-side, so the server keeps returning honest counts and only the
// presentation is opinionated.

import { useEffect, useMemo, useState } from "react";
import {
  Area,
  AreaChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { api } from "../lib/instances";
import { currentTimeZone, startOfLocalDay } from "../lib/localDays";
import type { ReviewDirection, ReviewOverviewResponse } from "../lib/types";

/** The heading counts work DONE, not work outstanding.
 *
 *  It used to read "Waiting for review 2,431". That number is honest — a word
 *  joins the backlog once any sense drops below 90% recall, and passive
 *  listening puts every word heard into the deck — but it grows with watching
 *  rather than with effort, so it climbs fastest exactly when the learner is
 *  doing the thing the product is for. Reading it as a to-do list is
 *  demoralising and wrong.
 *
 *  Words cleared today is the competence feedback the motivational layer is
 *  supposed to give (CLAUDE.md: SDT-aligned, competence feedback — not
 *  points or streak pressure). It goes UP when you work, and resets to a
 *  reachable zero each morning. The backlog is still fully visible as the
 *  curve underneath; only the headline number changed. */
function reviewedHeading(count: number | undefined): string {
  // older cloud: no number to claim
  if (count === undefined) return "Reviewed today";
  return count === 1
    ? "Reviewed 1 word today"
    : `Reviewed ${count} words today`;
}

interface Props {
  lang: string;
  mode: ReviewDirection;
}

/** Same bones as the loaded chart — header row, 8rem plot, label row — so
 *  arrival swaps content without a reflow. Animated because a static grey box
 *  reads as a broken image; a pulse reads as "coming". */
function CurveSkeleton() {
  return (
    <section className="flex animate-pulse flex-col gap-2" aria-busy="true">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h2 className="text-sm font-medium text-muted">Reviewed today</h2>
        <span className="h-4 w-8 rounded bg-surface-2" />
        <span className="ml-auto h-3 w-40 rounded bg-surface-2" />
      </div>
      <div
        className={
          "h-32 w-full rounded-[10px] bg-gradient-to-t from-surface-2/70 " +
          "to-surface-2/20"
        }
      />
      <div
        className={
          "grid grid-cols-[auto_1fr_auto] items-baseline gap-2 text-xs " +
          "text-muted"
        }
      >
        <span>remembered</span>
        <span className="hidden text-center text-muted/70 sm:block">
          how faded your words are
        </span>
        <span className="text-right">forgotten</span>
      </div>
    </section>
  );
}

/** Gaussian kernel smoothing over evenly-spaced bins.
 *
 *  Raw 20-bin counts are spiky enough that the eye reads the noise instead of
 *  the shape. Sigma is in bins.
 *
 *  **0.5, not 1.2.** At 1.2 the kernel spans ±4 bins and the centre carries
 *  only about a third of the weight, so a genuine cliff — the founder's real
 *  data drops 240 → 19 in the last bin — was drawn as a flat line. That is not
 *  smoothing noise, it is deleting the single most informative feature of the
 *  chart. At 0.5 the centre keeps ~66% and neighbours ~25% each: single-bin
 *  jitter still softens, but a real edge stays an edge.
 *
 *  The curve's `type="monotone"` interpolation does the rest of the visual
 *  smoothing without touching the values, which is the honest division of
 *  labour — shape from the renderer, numbers from the server. */
export function smooth(counts: number[], sigma = 0.5): number[] {
  const radius = Math.ceil(sigma * 3);
  const weights: number[] = [];
  for (let d = -radius; d <= radius; d++) {
    weights.push(Math.exp(-(d * d) / (2 * sigma * sigma)));
  }
  return counts.map((_, i) => {
    let sum = 0;
    let weight = 0;
    for (let d = -radius; d <= radius; d++) {
      const j = i + d;
      if (j < 0 || j >= counts.length) continue;
      const w = weights[d + radius];
      sum += counts[j] * w;
      weight += w;
    }
    return weight === 0 ? 0 : sum / weight;
  });
}

export default function UrgencyCurve({ lang, mode }: Props) {
  const [data, setData] = useState<ReviewOverviewResponse | null>(null);
  const [failed, setFailed] = useState(false);

  // The learner's OWN midnight — the server does no calendar arithmetic, so
  // the client that knows the timezone computes it. Recomputed per mount
  // rather than memoised forever, so a session running past midnight picks up
  // the new day on its next load.
  const dayStart = useMemo(
    () => startOfLocalDay(Date.now(), currentTimeZone()),
    [],
  );

  useEffect(() => {
    let alive = true;
    setFailed(false);
    api
      .getReviewOverview(lang, mode, dayStart)
      .then((r) => {
        if (alive) setData(r);
      })
      .catch(() => {
        // The backlog shape is context, not the feature. Failing to draw it
        // must never block starting a session.
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [lang, mode, dayStart]);

  const points = useMemo(() => {
    if (!data) return [];
    const smoothed = smooth(data.histogram.map((b) => b.count));
    const last = Math.max(data.histogram.length - 1, 1);
    return data.histogram.map((bin, i) => ({
      // Bin position on the server's FIXED [0, 1] recall-deficit axis.
      //
      // The bins no longer follow the data, so this axis is absolute: the same
      // x always means the same thing, and reviewing visibly slides the mass
      // left instead of the axis rescaling to hide the change. Bin index is
      // exact here because the server emits every bin, empty ones included.
      x: i / last,
      density: smoothed[i],
      count: bin.count,
    }));
  }, [data]);

  // The overview replays the user's whole event log, which on a real deck
  // takes seconds. Rendering nothing until it lands meant the section didn't
  // exist yet — someone who moved on quickly never learned there was a chart
  // here at all. The skeleton occupies the FINAL layout exactly, so the real
  // chart replaces it without moving anything.
  if (!failed && !data) return <CurveSkeleton />;
  // A failure stays silent: the backlog shape is context, not the feature, and
  // an error box here would be louder than the thing it is apologising for.
  if (failed || !data) return null;

  const total = data.histogram.reduce((n, b) => n + b.count, 0);
  if (total === 0) {
    return (
      <p className="text-sm text-muted">
        Nothing is waiting for review yet — words enter the queue as you meet
        them.
      </p>
    );
  }

  return (
    <section className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h2 className="text-sm font-medium text-muted">
          {reviewedHeading(data.reviewedSince)}
        </h2>
      </div>

      <div className="h-32 w-full">
        <ResponsiveContainer width="100%" height="100%">
          {/* Zero margins: the axis labels live in their own row below, so the
              curve is free to run edge to edge. Recharts centres a tick label
              on its tick, so keeping them inside meant either clipping the
              end labels or reserving margin the curve then couldn't use. */}
          <AreaChart
            data={points}
            margin={{ top: 4, right: 0, bottom: 0, left: 0 }}
          >
            <defs>
              <linearGradient id="urgency-fill" x1="0" y1="0" x2="0" y2="1">
                <stop
                  offset="0%"
                  stopColor="var(--color-flag)"
                  stopOpacity={0.55}
                />
                <stop
                  offset="100%"
                  stopColor="var(--color-flag)"
                  stopOpacity={0.05}
                />
              </linearGradient>
            </defs>
            {/* The domain now matches the data exactly, so the curve spans the
                full width and its ends are the axis's ends. */}
            <XAxis dataKey="x" type="number" domain={[0, 1]} hide />
            <YAxis hide />
            <Tooltip
              cursor={{ stroke: "var(--color-border)" }}
              content={({ active, payload }) => {
                if (!active || !payload?.length) return null;
                const p = payload[0].payload as { count: number; x: number };
                return (
                  <div
                    className={
                      "rounded-[10px] border border-border bg-surface-2 px-2 " +
                      "py-1 text-xs"
                    }
                  >
                    <span className="tabular-nums text-text">{p.count}</span>
                    <span className="text-muted">
                      {" "}
                      word{p.count === 1 ? "" : "s"} this faded
                    </span>
                  </div>
                );
              }}
            />
            <Area
              type="monotone"
              dataKey="density"
              stroke="var(--color-flag)"
              strokeWidth={2}
              fill="url(#urgency-fill)"
              isAnimationActive={false}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
      {/* The axis row carries its own caption, since it describes the SCALE
          rather than the section — the heading counts today's work, this
          measures every tracked word.

          Three items on one line, so it has to survive a narrow viewport: a
          3-column grid keeps the caption optically centred regardless of the
          end labels' widths (flex + justify-between would shift it whenever
          they changed), and the caption is the piece that yields — below `sm`
          it drops out entirely, because "remembered"/"forgotten" are what make
          the chart readable and the caption merely explains it. */}
      <div
        className={
          "grid grid-cols-[auto_1fr_auto] items-baseline gap-2 text-xs " +
          "text-muted"
        }
      >
        <span>remembered</span>
        <span
          className={
            "hidden cursor-help truncate text-center text-muted/70 " +
            "decoration-dotted underline-offset-2 hover:underline sm:block"
          }
          title={
            "Every word you're tracking, placed by how faded it is right " +
            "now. Reviewing a word sends it to the far left, so the whole " +
            "shape drifts leftwards as you work through it."
          }
        >
          how faded your words are
        </span>
        <span className="text-right">forgotten</span>
      </div>
    </section>
  );
}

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
import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api } from "../lib/instances";
import type { ReviewDirection, ReviewOverviewResponse } from "../lib/types";

interface Props {
  lang: string;
  mode: ReviewDirection;
}

/** Gaussian kernel smoothing over evenly-spaced bins.
 *
 *  Raw 20-bin counts are spiky enough that the eye reads the noise instead of
 *  the shape. Sigma is in bins; ~1.2 keeps a genuine cluster visible while
 *  flattening single-bin jitter. */
function smooth(counts: number[], sigma = 1.2): number[] {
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

  useEffect(() => {
    let alive = true;
    setFailed(false);
    api
      .getReviewOverview(lang, mode)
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
  }, [lang, mode]);

  const points = useMemo(() => {
    if (!data) return [];
    const smoothed = smooth(data.histogram.map((b) => b.count));
    return data.histogram.map((bin, i) => ({
      x: (bin.urgencyMin + bin.urgencyMax) / 2,
      density: smoothed[i],
      count: bin.count,
    }));
  }, [data]);

  if (failed || !data) return null;

  const total = data.histogram.reduce((n, b) => n + b.count, 0);
  if (total === 0) {
    return (
      <p className="text-sm text-muted">
        Nothing is waiting for review yet — words enter the queue as you meet them.
      </p>
    );
  }

  // "Days to clear at your current pace" is only honest once there IS a pace.
  // Before any review history the server hands back a cold-start constant, and
  // presenting that as a measurement would state a fabrication confidently to
  // exactly the user least able to spot it. An older cloud omits the flag, so
  // an undefined value is treated as "unknown" and stays silent too.
  const hasMeasuredPace = data.throughputIsDefault === false;
  const daysToClear =
    hasMeasuredPace && data.throughputPerDay > 0
      ? Math.ceil(data.backlogSize / data.throughputPerDay)
      : null;

  return (
    <section className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h2 className="text-sm font-medium text-muted">Waiting for review</h2>
        <span className="text-sm tabular-nums text-text">{data.backlogSize}</span>
        {daysToClear !== null ? (
          <span className="ml-auto text-xs text-muted">
            ~{daysToClear} day{daysToClear === 1 ? "" : "s"} to clear at your current pace
          </span>
        ) : (
          <span className="ml-auto text-xs text-muted">pace unknown until you've reviewed</span>
        )}
      </div>

      <div className="h-28 w-full">
        <ResponsiveContainer width="100%" height="100%">
          {/* Room at both edges for the 0 and 1 tick labels, which are
              centred on the axis ends and would otherwise be clipped. */}
          <AreaChart data={points} margin={{ top: 4, right: 30, bottom: 0, left: 30 }}>
            <defs>
              <linearGradient id="urgency-fill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--color-flag)" stopOpacity={0.55} />
                <stop offset="100%" stopColor="var(--color-flag)" stopOpacity={0.05} />
              </linearGradient>
            </defs>
            <XAxis
              dataKey="x"
              type="number"
              domain={[0, 1]}
              ticks={[0, 0.5, 1]}
              tick={{ fill: "var(--color-muted)", fontSize: 11 }}
              tickFormatter={(v: number) => (v === 0 ? "can wait" : v === 1 ? "urgent" : "")}
              axisLine={{ stroke: "var(--color-border)" }}
              tickLine={false}
            />
            <YAxis hide />
            <Tooltip
              cursor={{ stroke: "var(--color-border)" }}
              content={({ active, payload }) => {
                if (!active || !payload?.length) return null;
                const p = payload[0].payload as { count: number; x: number };
                return (
                  <div className="rounded-[10px] border border-border bg-surface-2 px-2 py-1 text-xs">
                    <span className="tabular-nums text-text">{p.count}</span>
                    <span className="text-muted"> word{p.count === 1 ? "" : "s"} at this urgency</span>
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
    </section>
  );
}

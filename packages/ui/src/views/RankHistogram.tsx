// The frequency-rank histogram, shared by the words tab's coverage bands and
// the show simulation's predicted gains (SV-30 follow-up).
//
// A true histogram, not a bar chart of categories: rank is one continuous
// quantity, the bins tile it without gaps, and the axis is therefore ticked at
// the bin EDGES (0, 1000, 2000, …) rather than labelled once per bar. That is
// what lets the eye read the slope — how far out the vocabulary reaches —
// instead of comparing unrelated columns.
//
// Recharts has no histogram type, so it is built from a numeric x-axis: each
// bar sits on its bin's CENTRE, the domain spans the full rank range, and
// `barCategoryGap={0}` makes each bar exactly one bin wide. Edges then fall
// where the ticks are.

import { useMemo, type ReactNode } from "react";
import {
  Bar,
  BarChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { histogramAxis } from "../lib/rankHistogram";

export interface HistogramBin {
  startRank: number;
  endRank: number;
  /** Human range, e.g. "1001–2000" — the tooltip's heading. */
  label: string;
  /** Series key → value. Keys must match `series[].key`. */
  values: Record<string, number>;
}

export interface HistogramSeries {
  key: string;
  color: string;
  /** Tooltip row label. */
  label: string;
}

interface Props {
  bins: readonly HistogramBin[];
  /** Stacked bottom-up in array order — strongest evidence first. */
  series: readonly HistogramSeries[];
  yLabel: string;
  xLabel?: string;
  /** Tailwind height class; the two call sites want different sizes. */
  heightClass?: string;
  /** Extra tooltip content under the series rows (totals, percentages). */
  renderTooltipFooter?(bin: HistogramBin): ReactNode;
}

export default function RankHistogram({
  bins,
  series,
  yLabel,
  xLabel = "word rank — commonest first",
  heightClass = "h-56",
  renderTooltipFooter,
}: Props) {
  // Recharts wants flat rows; the bin rides along so the tooltip can read it.
  const data = useMemo(
    () =>
      bins.map((bin) => ({
        center: (bin.startRank + bin.endRank) / 2,
        ...bin.values,
        __bin: bin,
      })),
    [bins],
  );
  const { domain, ticks } = useMemo(() => histogramAxis(bins), [bins]);

  return (
    <div className={`${heightClass} w-full`}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart
          data={data}
          margin={{ top: 4, right: 8, bottom: 0, left: 0 }}
          barCategoryGap={0}
        >
          <XAxis
            dataKey="center"
            type="number"
            domain={domain}
            ticks={ticks}
            tickFormatter={(v: number) =>
              v >= 1000 ? `${v / 1000}k` : String(v)
            }
            tick={{ fill: "var(--color-muted)", fontSize: 11 }}
            axisLine={{ stroke: "var(--color-border)" }}
            tickLine={{ stroke: "var(--color-border)" }}
            height={40}
            label={{
              value: xLabel,
              position: "insideBottom",
              offset: 0,
              fill: "var(--color-muted)",
              fontSize: 11,
            }}
          />
          <YAxis
            allowDecimals={false}
            tick={{ fill: "var(--color-muted)", fontSize: 11 }}
            axisLine={false}
            tickLine={false}
            width={54}
            label={{
              value: yLabel,
              angle: -90,
              position: "insideLeft",
              fill: "var(--color-muted)",
              fontSize: 11,
              style: { textAnchor: "middle" },
            }}
          />
          <Tooltip
            cursor={{ fill: "var(--color-surface-2)" }}
            content={({ active, payload }) => {
              if (!active || !payload?.length) return null;
              const bin = (payload[0].payload as { __bin: HistogramBin }).__bin;
              return (
                <div
                  className={
                    "rounded-[10px] border border-border bg-surface-2 p-2 " +
                    "text-xs shadow-lg"
                  }
                >
                  <div className="mb-1 font-medium text-text">{bin.label}</div>
                  {/* Reversed so the rows read top-down in the same order the
                      segments stack bottom-up. */}
                  {[...payload].reverse().map((p) => {
                    const s = series.find((x) => x.key === p.dataKey);
                    return (
                      <div
                        key={String(p.dataKey)}
                        className="flex items-center gap-2"
                      >
                        <span
                          className="inline-block h-2 w-2 rounded-full"
                          style={{ background: p.color }}
                        />
                        <span className="text-muted">
                          {s?.label ?? String(p.dataKey)}
                        </span>
                        <span className="ml-auto tabular-nums text-text">
                          {p.value as number}
                        </span>
                      </div>
                    );
                  })}
                  {renderTooltipFooter?.(bin)}
                </div>
              );
            }}
          />
          {series.map((s) => (
            <Bar
              key={s.key}
              dataKey={s.key}
              stackId="b"
              fill={s.color}
              stroke="var(--color-bg)"
              strokeWidth={1}
            />
          ))}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

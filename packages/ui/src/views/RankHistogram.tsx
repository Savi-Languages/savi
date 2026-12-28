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

import { useMemo, useState, type ReactNode } from "react";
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
  heading?: string;
  xLabel?: string;
  /** Tailwind height class; the two call sites want different sizes. */
  heightClass?: string;
  /** Extra tooltip content under the series rows (totals, percentages). */
  renderTooltipFooter?(bin: HistogramBin): ReactNode;
}

export default function RankHistogram(props: Props) {
  const [table, setTable] = useState(false);
  const [key, setKey] = useState("");
  const metric = props.series.find((s) => s.key === key) ?? props.series[0];
  return (
    <figure className="min-w-0">
      <figcaption className="flex flex-wrap items-center justify-between gap-2">
        {props.heading ? (
          <h3>{props.heading}</h3>
        ) : (
          <span className="text-sm text-muted">{props.yLabel}</span>
        )}
        {metric && (
          <button
            type="button"
            className="min-h-12 rounded-lg px-2 text-sm text-accent"
            onClick={() => setTable((show) => !show)}
          >
            {props.heading
              ? table
                ? "Chart"
                : "Table"
              : table
                ? "Show chart"
                : "Show table"}
          </button>
        )}
      </figcaption>
      {table && metric ? (
        <>
          {props.series.length > 1 && (
            <label className="mb-2 flex flex-wrap items-center gap-2 text-sm">
              Category
              <select
                value={metric.key}
                onChange={(event) => setKey(event.target.value)}
                className={
                  "min-h-12 max-w-full rounded-lg border border-border " +
                  "bg-surface px-2 text-base"
                }
              >
                {props.series.map((s) => (
                  <option key={s.key} value={s.key}>
                    {s.label}
                  </option>
                ))}
              </select>
            </label>
          )}
          <table className="w-full text-left text-sm tabular-nums">
            <caption className="sr-only">
              {props.yLabel} by frequency rank
            </caption>
            <thead className="text-muted">
              <tr>
                <th scope="col">Word rank</th>
                <th scope="col" className="text-right">
                  {metric.label}
                </th>
              </tr>
            </thead>
            <tbody>
              {props.bins.map((bin) => (
                <tr key={bin.startRank} className="border-t border-border">
                  <th scope="row" className="py-2 font-normal">
                    {(bin.startRank + 1).toLocaleString()}–
                    {bin.endRank.toLocaleString()}
                  </th>
                  <td className="text-right">
                    {(bin.values[metric.key] ?? 0).toLocaleString()}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : (
        <HistogramChart {...props} />
      )}
    </figure>
  );
}

function HistogramChart({
  bins,
  series,
  xLabel = "Word rank · most common first",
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
            tick={{ fill: "var(--color-muted)", fontSize: 12 }}
            axisLine={{ stroke: "var(--color-border)" }}
            tickLine={{ stroke: "var(--color-border)" }}
            height={40}
            label={{
              value: xLabel,
              position: "insideBottom",
              offset: 0,
              fill: "var(--color-muted)",
              fontSize: 12,
            }}
          />
          <YAxis
            allowDecimals={false}
            tick={{ fill: "var(--color-muted)", fontSize: 12 }}
            axisLine={false}
            tickLine={false}
            width={42}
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

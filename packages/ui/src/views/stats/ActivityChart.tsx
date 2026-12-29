import ChartTooltipRow from "../ChartTooltipRow";
import {
  Bar,
  BarChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import {
  formatDuration,
  KIND_FIELD,
  KIND_META,
  kindColors,
} from "../../lib/kindPalette";
import type { ActivityKind } from "../../lib/engagementClock";
import { KIND_ORDER, type LocalDay, type LocalHour } from "../../lib/localDays";

export function ActivityTable({
  hours,
  days,
  importedByDay,
}: {
  hours?: LocalHour[];
  days: LocalDay[];
  importedByDay: ReadonlyMap<string, number>;
}) {
  const periods = hours
    ? hours.map((h) => ({
        label: String(h.hour).padStart(2, "0") + ":00",
        byKind: h.byKind,
        imported: 0,
      }))
    : days.map((d) => ({
        label: d.day,
        byKind: d.byKind,
        imported: importedByDay.get(d.day) ?? 0,
      }));
  return (
    <table className="w-full text-left text-sm">
      <caption className="sr-only">Recorded learning activity</caption>
      <thead className="text-muted">
        <tr>
          <th scope="col">{hours ? "Local hour" : "Local date"}</th>
          <th scope="col">Activity</th>
          <th scope="col" className="text-right">
            Time
          </th>
        </tr>
      </thead>
      <tbody>
        {periods.flatMap(({ label, byKind, imported }) => {
          const activity = KIND_ORDER.map((k) => ({
            name: KIND_META[k].label,
            ms: byKind[KIND_FIELD[k]] ?? 0,
          }));
          if (imported)
            activity.push({ name: "Imported estimate", ms: imported });
          return activity
            .filter(({ ms }) => ms > 0)
            .map(({ name, ms }) => (
              <tr key={label + name} className="border-t border-border">
                <th scope="row" className="py-2 pr-2 font-medium tabular-nums">
                  {label}
                </th>
                <td className="py-2 pr-2 text-muted">{name}</td>
                <td className="py-2 text-right tabular-nums">
                  {formatDuration(ms)}
                </td>
              </tr>
            ));
        })}
      </tbody>
    </table>
  );
}

/** Stacked daily totals. Bars stack in depth order, deepest at the bottom. */
function engagementTick(minutes: number): string {
  if (minutes === 0) return "0";
  if (minutes < 1) return `${Number((minutes * 60).toPrecision(2))}s`;
  if (minutes < 60) return `${Number(minutes.toFixed(1))}m`;
  return `${Number((minutes / 60).toFixed(1))}h`;
}

type ActivityChartProps =
  | { hours: LocalHour[]; days?: never; importedByDay?: never }
  | {
      hours?: never;
      days: LocalDay[];
      importedByDay: ReadonlyMap<string, number>;
    };

export function ActivityChart({
  hours,
  days,
  importedByDay,
}: ActivityChartProps) {
  const colors = kindColors();
  const hourly = hours !== undefined;
  // Keep all 24 hours so idle periods remain visible.
  const data = (hours ?? days ?? []).map((period) => {
    const label =
      "hour" in period
        ? String(period.hour).padStart(2, "0")
        : period.day.slice(5);
    const imported =
      "day" in period ? (importedByDay?.get(period.day) ?? 0) : 0;
    return {
      label,
      ...Object.fromEntries(
        KIND_ORDER.map((kind) => [
          kind,
          period.byKind[KIND_FIELD[kind]] / 60_000,
        ]),
      ),
      imported: imported / 60_000,
      totalMs: period.totalMs + imported,
    };
  });

  return (
    <div className="h-56 w-full">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart
          data={data}
          margin={{ top: 4, right: hourly ? 8 : 4, bottom: 0, left: 0 }}
        >
          <XAxis
            dataKey="label"
            tick={{ fill: "var(--color-muted)", fontSize: 13 }}
            axisLine={{ stroke: "var(--color-border)" }}
            tickLine={false}
            interval={hourly ? 2 : "preserveStartEnd"}
            minTickGap={hourly ? undefined : 16}
            height={40}
            label={{
              value: hourly ? "Local hour" : "Local date",
              position: "insideBottom",
              offset: 0,
              fill: "var(--color-muted)",
              fontSize: 13,
            }}
          />
          <YAxis
            tick={{ fill: "var(--color-muted)", fontSize: 13 }}
            axisLine={false}
            tickLine={false}
            width={44}
            tickFormatter={engagementTick}
          />
          <Tooltip
            cursor={{ fill: "var(--color-surface-2)" }}
            content={({ active, payload, label }) => {
              if (!active || !payload?.length) return null;
              const row = payload[0].payload as { totalMs: number };
              return (
                <div
                  className={
                    "rounded-[10px] border border-border bg-surface-2 p-2 " +
                    "text-xs shadow-lg"
                  }
                >
                  <div className="mb-1 font-medium text-text">
                    {hourly ? label + ":00" : label}
                  </div>
                  {[...payload]
                    .reverse()
                    .filter((p) => (p.value as number) > 0)
                    .map((p) => (
                      <ChartTooltipRow
                        key={p.dataKey as string}
                        color={p.color}
                        label={
                          p.dataKey === "imported"
                            ? "Imported (estimate)"
                            : KIND_META[p.dataKey as ActivityKind].label
                        }
                        value={formatDuration((p.value as number) * 60_000)}
                      />
                    ))}
                  <div
                    className={
                      "mt-1 border-t border-border pt-1 text-right " +
                      "tabular-nums text-text"
                    }
                  >
                    {formatDuration(row.totalMs)}
                  </div>
                </div>
              );
            }}
          />
          {KIND_ORDER.map((kind) => (
            <Bar
              key={kind}
              dataKey={kind}
              stackId="activity"
              fill={colors[kind]}
              radius={hourly ? undefined : 0}
            />
          ))}
          {!hourly && (
            <Bar
              dataKey="imported"
              stackId="activity"
              fill="var(--color-muted)"
              fillOpacity={0.5}
            />
          )}
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

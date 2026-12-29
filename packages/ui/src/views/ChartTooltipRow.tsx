import type { ReactNode } from "react";

export default function ChartTooltipRow({
  color,
  label,
  value,
}: {
  color?: string;
  label: ReactNode;
  value: ReactNode;
}) {
  return (
    <div className="flex items-center gap-2">
      <span
        className="inline-block h-2 w-2 rounded-full"
        style={{ background: color }}
      />
      <span className="text-muted">{label}</span>
      <span className="ml-auto tabular-nums text-text">{value}</span>
    </div>
  );
}

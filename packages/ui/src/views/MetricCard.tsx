export default function MetricCard({
  label,
  value,
  title,
  className,
}: {
  label: string;
  value: string | number;
  title?: string;
  className?: string;
}) {
  const classes = [
    "rounded-card border border-border bg-surface p-3",
    title && "cursor-help",
    className,
  ];
  return (
    <div className={classes.filter(Boolean).join(" ")} title={title}>
      <div className="text-xs text-muted">{label}</div>
      <div className="mt-1 text-xl font-semibold tabular-nums">
        {typeof value === "number" ? value.toLocaleString() : value}
      </div>
    </div>
  );
}

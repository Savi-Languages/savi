interface Props {
  /** Progress in [0, 1]. */
  value: number;
}

/**
 * A thin progress bar for operations with no real progress channel (the
 * daemon's take-stitch / recap build is one blocking request). Driven by
 * `useFakeProgress`. Inline-styled so it needs no CSS additions.
 */
export function FakeProgressBar({ value }: Props) {
  const pct = Math.round(Math.min(1, Math.max(0, value)) * 100);
  return (
    <div
      aria-hidden="true"
      style={{
        height: 4,
        borderRadius: 2,
        background: "rgba(255,255,255,0.12)",
        overflow: "hidden",
        margin: "8px 0",
      }}
    >
      <div
        style={{
          height: "100%",
          width: `${pct}%`,
          background: "#ffd166",
          transition: "width 140ms linear",
        }}
      />
    </div>
  );
}

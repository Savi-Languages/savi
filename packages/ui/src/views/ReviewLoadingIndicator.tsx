export default function ReviewLoadingIndicator({ label }: { label: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      className={
        "flex items-center gap-3 rounded-lg bg-accent-dim p-3 text-sm " +
        "text-accent"
      }
    >
      <span
        aria-hidden="true"
        className={
          "h-4 w-4 shrink-0 animate-spin rounded-full border-2 " +
          "border-accent/30 border-t-accent motion-reduce:animate-none"
        }
      />
      <span>{label}</span>
    </div>
  );
}

import LoadingLabel from "./LoadingLabel";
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
      <LoadingLabel>{label}</LoadingLabel>
    </div>
  );
}

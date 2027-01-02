import type { ReactNode } from "react";

/** Keep the accessible label stable while the decorative indicator moves. */
export function LoadingMark() {
  return <span aria-hidden="true" className="coast-wave savi-loading-mark" />;
}

export function LaunchScreen({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="soak-launch" role="status" aria-label={label}>
      <LoadingMark />
      <span className="sr-only">{label}</span>
    </div>
  );
}

export default function LoadingLabel({ children }: { children: ReactNode }) {
  return (
    <span className="savi-loading">
      <LoadingMark />
      {children}
    </span>
  );
}

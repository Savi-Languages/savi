import type { ReactNode } from "react";

/** Keep the accessible label stable while the decorative indicator moves. */
export default function LoadingLabel({ children }: { children: ReactNode }) {
  return (
    <span className="savi-loading">
      <span aria-hidden="true" className="coast-wave">
        <i />
        <i />
        <i />
        <i />
        <i />
      </span>
      {children}
    </span>
  );
}

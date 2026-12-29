import type { ReactNode } from "react";

export default function VocabularyNote({ children }: { children: ReactNode }) {
  return (
    <div
      className={
        "rounded-card border border-dashed border-border bg-surface p-6 " +
        "text-center text-sm text-muted"
      }
    >
      {children}
    </div>
  );
}

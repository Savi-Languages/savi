import type { ReactNode } from "react";

export default function KanjiBreakdown({
  title,
  children,
  credits,
}: {
  title: string;
  children: ReactNode;
  credits?: ReactNode;
}) {
  return (
    <section className="coast-kanji-grid" aria-label={title}>
      <h3>{title}</h3>
      <div className="coast-kanji-list">{children}</div>
      {credits}
    </section>
  );
}

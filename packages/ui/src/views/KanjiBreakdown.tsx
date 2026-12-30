import type { ReactNode } from "react";

// Imported cards and the Studio preview supply their own card layout.
export function KanjiSection({
  title,
  children,
  variant,
}: {
  title: string;
  children: ReactNode;
  variant: "breakdown" | "review" | "studio";
}) {
  const review = variant === "review";
  return (
    <section
      className="coast-kanji-grid"
      aria-label={variant === "studio" ? undefined : title}
      data-card-section={review ? "kanji" : undefined}
    >
      <h3 className={review ? "font-medium" : undefined}>{title}</h3>
      {children}
    </section>
  );
}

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
    <KanjiSection title={title} variant="breakdown">
      <div className="coast-kanji-list">{children}</div>
      {credits}
    </KanjiSection>
  );
}

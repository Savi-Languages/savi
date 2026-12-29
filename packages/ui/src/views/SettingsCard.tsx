import type { ReactNode } from "react";

export function SettingsCard({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section
      className={
        "flex flex-col gap-3 rounded-card border " +
        "border-border bg-surface p-4"
      }
    >
      <div>
        <h2 className="text-[15px] font-medium text-text">{title}</h2>
        {description && <p className="text-sm text-muted">{description}</p>}
      </div>
      {children}
    </section>
  );
}

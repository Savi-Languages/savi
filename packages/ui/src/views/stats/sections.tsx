export function Panel({ children }: { children: React.ReactNode }) {
  return (
    <div
      className={
        "rounded-card border border-dashed border-border bg-surface p-8 " +
        "text-center text-[15px] text-muted"
      }
    >
      {children}
    </div>
  );
}

export function Card({
  title,
  action,
  children,
}: {
  title: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-card border border-border bg-surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-x-2">
        <h2 className="text-sm font-medium text-muted">{title}</h2>
        {action}
      </div>
      <div className="mt-3">{children}</div>
    </section>
  );
}

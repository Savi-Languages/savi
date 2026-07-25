import PageHeader from "./PageHeader";

interface Props {
  onOpenShow(showKey: string): void;
}

// Re-listen (SV-22): the shows grid. Filled in by M10 — for now it forwards to
// the existing episode list so the shell is navigable end to end.
export default function RelistenPage({ onOpenShow }: Props) {
  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-6 p-4 md:p-6">
      <PageHeader title="Re-listen" subtitle="What you've captured" />
      <ShowsGridPlaceholder onOpenShow={onOpenShow} />
    </div>
  );
}

function ShowsGridPlaceholder({ onOpenShow }: Props) {
  return (
    <button
      type="button"
      onClick={() => onOpenShow("")}
      className="rounded-card border border-border bg-surface p-8 text-center text-[15px] text-muted hover:bg-surface-2"
    >
      Browse all episodes
    </button>
  );
}

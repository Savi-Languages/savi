import PageHeader from "./PageHeader";
import WordsView from "./WordsView";
import { navigate, type StatsTab } from "../lib/navigation";

interface Props {
  tab: StatsTab;
}

// Stats (SV-22): learning time (SV-21's data) and word distributions.
// The charts land in M12/M13; the words tab reuses the existing view.
export default function StatsPage({ tab }: Props) {
  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6 p-4 md:p-6">
      <PageHeader title="Stats" />
      <nav className="flex gap-1 border-b border-border" aria-label="Stats sections">
        {(["time", "words"] as const).map((id) => (
          <button
            key={id}
            type="button"
            onClick={() => navigate({ page: "stats", tab: id })}
            aria-current={tab === id ? "true" : undefined}
            className={
              "-mb-px min-h-11 border-b-2 px-4 text-[15px] capitalize transition-colors " +
              (tab === id
                ? "border-accent text-accent"
                : "border-transparent text-muted hover:text-text")
            }
          >
            {id === "time" ? "Learning time" : "Words"}
          </button>
        ))}
      </nav>

      {tab === "time" && <EngagementPlaceholder />}
      {tab === "words" && <WordsView embedded />}
    </div>
  );
}

function EngagementPlaceholder() {
  return (
    <div className="rounded-card border border-dashed border-border bg-surface p-8 text-center text-[15px] text-muted">
      Learning-time charts land next.
    </div>
  );
}

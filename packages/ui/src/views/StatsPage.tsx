import ChoiceGroup from "../coast/ChoiceGroup";
import CoverageBands from "./CoverageBands";
import EngagementStats from "./EngagementStats";
import PageHeader from "./PageHeader";
import WordList from "./WordList";
import { goBack, navigate, type StatsTab } from "../lib/navigation";

interface Props {
  tab: StatsTab;
  /** The word list, a drill-down of the Words charts. */
  browse?: boolean;
}

// Stats (SV-22): learning time (SV-21's data) and word distributions.
//
// The Words tab leads with charts; the lemma list lives one level in, behind
// "Browse all words". The pre-renovation word page rendered every lemma at
// once and got slower every week — this one pages, so the entry point is cheap
// no matter how large the vocabulary gets.
export default function StatsPage({ tab, browse }: Props) {
  const showList = tab === "words" && browse === true;
  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-6 p-4 md:p-6">
      <PageHeader
        title={showList ? "Words" : "Stats"}
        onBack={showList ? goBack : undefined}
        backLabel="Back to word stats"
      />
      {!showList && (
        <ChoiceGroup
          kind="navigation"
          label="Stats sections"
          value={tab}
          options={[
            { value: "time", label: "Learning time" },
            { value: "words", label: "Words" },
          ]}
          onChange={(id) =>
            navigate({ page: "stats", tab: id }, { replace: true })
          }
        />
      )}

      {!showList && tab === "time" && <EngagementStats />}
      {!showList && tab === "words" && (
        <>
          <CoverageBands />
          <button
            type="button"
            onClick={() =>
              navigate({ page: "stats", tab: "words", browse: true })
            }
            className={
              "min-h-11 self-start rounded-[10px] border border-border px-4 " +
              "text-[15px] text-muted hover:bg-surface-2 hover:text-text"
            }
          >
            Browse all words
          </button>
        </>
      )}
      {showList && <WordList />}
    </div>
  );
}

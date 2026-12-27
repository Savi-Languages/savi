import { languageLabel } from "../coast/languageLabel";
import { BrowseWords } from "./WordProgress";
import SavedPassages from "./SavedPassages";
import CoastPage from "./CoastPage";
import { TimeStats } from "../coast/studio/TimeStats";
import { useAppLang } from "../lib/appLang";
import CoverageBands from "./CoverageBands";
import EngagementStats from "./EngagementStats";
import Icon from "./Icon";
import WordList from "./WordList";
import { goBack, type StatsTab } from "../lib/navigation";

interface Props {
  tab: StatsTab;
  /** The word list, a drill-down of the Words charts. */
  browse?: boolean;
  bucket?: import("../lib/types").Bucket;
}

// Stats (SV-22): learning time (SV-21's data) and word distributions.
//
// The Words tab leads with charts; the lemma list lives one level in, behind
// "Browse all words". The pre-renovation word page rendered every lemma at
// once and got slower every week — this one pages, so the entry point is cheap
// no matter how large the vocabulary gets.
export default function StatsPage({ tab, browse, bucket }: Props) {
  const language = languageLabel(useAppLang());
  if (tab === "time") return <EngagementStats coast />;
  const showList = tab === "words" && browse === true;
  if (showList)
    return (
      <div className="coast-word-list">
        <button
          className="words-back"
          aria-label="Back to word stats"
          onClick={goBack}
        >
          <Icon name="back" size={18} />
        </button>
        <h1>All words</h1>
        <WordList key={bucket} initialBucket={bucket} />
      </div>
    );
  return (
    <CoastPage
      page="stats"
      onCommand={() => {}}
      content={
        <div className="stats-content">
          {tab === "words" && (
            <section className="coast-progress">
              <div className="progress-heading">
                <span>Word progress</span>
                <BrowseWords />
              </div>
              <CoverageBands coast />
            </section>
          )}
          {tab === "saved" && <SavedPassages />}
        </div>
      }
    >
      <TimeStats
        active={tab}
        data={{
          language,
          days: [],
          day: 0,
          total: "",
          streak: "",
          average: "",
        }}
        status={<slot />}
      />
    </CoastPage>
  );
}

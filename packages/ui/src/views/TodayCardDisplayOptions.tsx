import { todayFrontSections, todayBackSections, type TodayCardDisplay } from "../lib/todayCardDisplay";

export default function TodayCardDisplayOptions({ value, onChange, richDetails }: {
  value: TodayCardDisplay; onChange: (value: TodayCardDisplay) => void; richDetails: boolean;
}) {
  return <details className="today-display">
    <summary>Card display</summary>
    <p>Applies to every Today card, across vocabulary and episode reviews. Saved for your account on this device.</p>
    <div className="today-display-sides">
      <fieldset><legend>Front · before reveal</legend>
        {Object.entries(todayFrontSections).map(([key, label]) => <label key={key}>
          <input type="checkbox" checked={value.front[key as keyof typeof todayFrontSections]}
            onChange={e => onChange({ ...value, front: { ...value.front, [key]: e.target.checked } })} />{label}
        </label>)}
        <p>The sentence hint is for meaning recall. Listening always uses audio and hides the text until reveal.</p>
      </fieldset>
      <fieldset><legend>Back · after reveal</legend>
        {Object.entries(todayBackSections).filter(([key]) => richDetails || key in todayFrontSections || key === "sentenceMeaning").map(([key, label]) => <label key={key}>
          <input type="checkbox" checked={value.back[key as keyof typeof todayBackSections]}
            onChange={e => onChange({ ...value, back: { ...value.back, [key]: e.target.checked } })} />{label}
        </label>)}
        {richDetails && <p>Japanese definitions come from the bundled Japanese Wiktionary. Some words and expressions may have no entry.</p>}
        <p>{richDetails ? "Readings, kanji, and explanations appear under More details." : "Extra dictionary details and AI explanations currently support Japanese."} The recall answer and grading buttons always stay visible.</p>
      </fieldset>
    </div>
  </details>;
}

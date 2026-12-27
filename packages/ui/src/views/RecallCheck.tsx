import {
  correction,
  minimum,
  readCalibration,
  type Tested,
} from "../lib/calibration";

const percent = (n: number) => Math.round(n * 100) + "%";

export default function RecallCheck() {
  const results = readCalibration();
  function detail(skill: Tested, name: string) {
    const { train, holdout } = results[skill];
    const adjustment = correction(results, skill);
    const points = Math.round(adjustment * 100);
    return (
      <div className="space-y-1 border-t border-border py-3">
        <h5 className="font-medium">{name}</h5>
        {train.n === 0 ? (
          <p>No first attempts yet</p>
        ) : (
          <p>
            {train.n} first attempts · {percent(train.adjusted / train.n)}{" "}
            predicted · {percent(train.actual / train.n)} recalled
          </p>
        )}
        <p className="text-muted">
          {train.n < minimum
            ? minimum - train.n + " more scheduled attempts before adjustment"
            : "Current adjustment " +
              (points > 0 ? "+" : "") +
              points +
              " percentage points"}
        </p>
        {holdout.n > 0 && (
          <div className="text-muted">
            <p>Random check · {holdout.n} attempts</p>
            <p>
              {percent(holdout.adjusted / holdout.n)} predicted ·{" "}
              {percent(holdout.actual / holdout.n)} recalled
            </p>
            {holdout.n >= minimum ? (
              <p>
                Brier score (lower is better) ·{" "}
                {(holdout.error / holdout.n).toFixed(3)} adjusted ·{" "}
                {(holdout.rawError / holdout.n).toFixed(3)} original
              </p>
            ) : (
              <p>Too few random checks to judge accuracy.</p>
            )}
          </div>
        )}
      </div>
    );
  }
  return (
    <section aria-label="Recall check" className="space-y-2 pt-4 text-sm">
      <h4 className="font-semibold">Recall check</h4>
      <p className="text-muted">
        First answers in mixed practice on this device. Again counts as a miss.
        Random checks never tune your estimates.
      </p>
      {detail("reading", "Reading")}
      {detail("production", "Production")}
    </section>
  );
}

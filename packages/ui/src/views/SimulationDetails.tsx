import { useMemo } from "react";
import { densifyBands } from "../lib/rankHistogram";
import { hasPace, type WpmThreshold } from "../lib/showSim";
import type { ShowSimulationDetail } from "../lib/types";
import { DefinitionRow } from "./DefinitionRow";
import RankHistogram from "./RankHistogram";
import { knownPctClass, wpmClass } from "./simulationMetricClasses";

export function SimulationDetails({
  detail,
  wpm,
}: {
  detail: ShowSimulationDetail;
  wpm: WpmThreshold;
}) {
  const ran = new Date(detail.createdAtMs);
  const gloss = detail.watchGlossed ? "glossed" : "unglossed";
  return (
    <>
      {detail.distributionAvailable ? (
        <GainDistribution detail={detail} />
      ) : (
        <p className="text-sm text-muted">
          Word-frequency distribution isn't available for this language yet.
        </p>
      )}
      <details className="forecast-method">
        <summary>How this forecast was calculated</summary>
        <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-3">
          <DefinitionRow
            label="Expected gain"
            labelClassName="text-muted"
            valueClassName="text-text"
          >
            {detail.gainedCount} words learned ({detail.gainPerHour.toFixed(1)}
            /h runtime)
            <span className="block text-xs text-muted">
              matured within ~2 months of watching, beyond what reviews alone
              would teach
            </span>
          </DefinitionRow>
          <DefinitionRow
            label="New words met"
            labelClassName="text-muted"
            valueClassName="text-text"
          >
            {detail.seededCount} enter your review queue
          </DefinitionRow>
          <DefinitionRow
            label="Natural comprehension"
            labelClassName="text-muted"
            valueClassName={knownPctClass(detail.knownRatio)}
          >
            {Math.round(detail.knownRatio * 100)}% of word tokens
          </DefinitionRow>
          <DefinitionRow
            label="Speaking speed"
            labelClassName="text-muted"
            valueClassName={wpmClass(detail.wordsPerMinute, wpm)}
          >
            {hasPace(detail)
              ? Math.round(detail.wordsPerMinute) + " wpm"
              : "Unavailable"}
            <span className="block text-xs text-muted">
              red above {Math.round(wpm.thresholdWpm)} wpm —{" "}
              {wpm.basis === "measured"
                ? "120% of your measured listening speed"
                : wpm.basis === "simulated"
                  ? "120% of your watched average"
                  : "default threshold"}
            </span>
          </DefinitionRow>
          <DefinitionRow
            label="Simulated plan"
            labelClassName="text-muted"
            valueClassName="text-text"
          >
            {Math.round(detail.viewMinutesPerDay)} min/day,{" "}
            {Math.round(detail.reviewsPerDay)} reviews/day, {gloss} —{" "}
            {detail.simDays} days
          </DefinitionRow>
          <DefinitionRow
            label="Simulated on"
            labelClassName="text-muted"
            valueClassName="text-text"
          >
            {ran.toLocaleDateString()}
          </DefinitionRow>
        </dl>
      </details>
    </>
  );
}

/** Where on the frequency curve the predicted gains fall — the same rank
 *  histogram the words tab uses for coverage, so the two read alike.
 *
 *  Two shape differences from the payload are handled here rather than in the
 *  chart: the cloud omits bands with no gains (a histogram's bins must tile
 *  the axis, so `densifyBands` restores the zeros), and off-list words have no
 *  rank at all, so they cannot sit on a rank axis — they get the same
 *  below-the-chart line the coverage view gives them. */
function GainDistribution({ detail }: { detail: ShowSimulationDetail }) {
  const bins = useMemo(
    () =>
      densifyBands(detail.gainBands).map((b) => ({
        startRank: b.startRank,
        endRank: b.endRank,
        label: b.label,
        values: { gained: b.count },
      })),
    [detail.gainBands],
  );

  if (bins.length === 0 && detail.gainOffList === 0) {
    return (
      <p className="text-sm text-muted">
        No predicted word gains to break down.
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      {bins.length > 0 && (
        <div className="forecast-plot">
          <RankHistogram
            bins={bins}
            series={GAIN_SERIES}
            yLabel="Words gained"
            heading="Gains by frequency"
            heightClass="h-44"
          />
        </div>
      )}
      {detail.gainOffList > 0 && (
        <p className="text-xs text-muted">
          Plus {detail.gainOffList} gained word
          {detail.gainOffList === 1 ? "" : "s"} outside this ranked list.
        </p>
      )}
      {detail.gainSupersenses.length > 0 && (
        <p className="flex flex-wrap gap-1.5 text-xs text-muted">
          {detail.gainSupersenses.slice(0, 8).map((s) => (
            <span
              key={s.domain}
              className="rounded-full border border-border px-2 py-0.5"
            >
              {s.label} × {s.count}
            </span>
          ))}
        </p>
      )}
    </div>
  );
}

/** Single series — these are all the same kind of word (predicted to reach
 *  Known), so the colour is the words tab's "known" green rather than the
 *  generic accent. */
const GAIN_SERIES = [
  { key: "gained", color: "var(--color-word-known)", label: "Words gained" },
];

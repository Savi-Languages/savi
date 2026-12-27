import { learnerKey } from "./localEvidence";
import type { Channel, Estimate } from "./wordKnowledge";

export type Tested = "reading" | "production";
type Totals = {
  n: number;
  actual: number;
  raw: number;
  adjusted: number;
  rawError: number;
  error: number;
};
type Sample = { train: Totals; holdout: Totals };
export type Calibration = Record<Tested, Sample>;
const empty = (): Totals => ({
  n: 0,
  actual: 0,
  raw: 0,
  adjusted: 0,
  rawError: 0,
  error: 0,
});
export const minimum = 20;

function totals(value?: Totals) {
  if (
    value &&
    Number.isSafeInteger(value.n) &&
    value.n >= 0 &&
    [
      value.actual,
      value.raw,
      value.adjusted,
      value.rawError,
      value.error,
    ].every((v) => Number.isFinite(v) && v >= 0 && v <= value.n)
  )
    return value;
  return empty();
}

const key = (owner: string) => "savi:recall:1:" + owner;
export function readCalibration(): Calibration {
  const owner = learnerKey();
  let raw: Calibration | undefined;
  if (owner) {
    try {
      raw = JSON.parse(localStorage.getItem(key(owner)) ?? "null");
    } catch {
      /* A fresh model needs no stored samples. */
    }
  }
  function sample(channel: Tested) {
    const s = raw?.[channel];
    return { train: totals(s?.train), holdout: totals(s?.holdout) };
  }
  return { reading: sample("reading"), production: sample("production") };
}

// Exploration is an independent check. Never fit the correction to it.
// Shrink toward zero with 40 neutral examples and cap at ten points.
export function correction(stats: Calibration, channel: Channel) {
  if (channel === "listening") return 0;
  const t = stats[channel].train;
  return t.n < minimum
    ? 0
    : Math.min(0.1, Math.max(-0.1, (t.actual - t.raw) / (t.n + 40)));
}

export function calibrated(
  estimate: Estimate,
  channel: Channel,
  stats?: Calibration,
): Estimate {
  if (!stats || estimate.probability === null) return estimate;
  const p = estimate.probability + correction(stats, channel);
  return { ...estimate, probability: Math.max(0.01, Math.min(0.99, p)) };
}

export type Forecast = {
  channel: Tested;
  raw: number;
  adjusted: number;
  holdout: boolean;
};

export function scoreForecast(
  owner: string | null,
  prediction: Forecast,
  recalled: boolean,
) {
  if (!owner || owner !== learnerKey()) return;
  const stats = readCalibration();
  const { channel, holdout, raw, adjusted } = prediction;
  const s = stats[channel][holdout ? "holdout" : "train"];
  const y = Number(recalled);
  s.n++;
  s.actual += y;
  s.raw += raw;
  s.adjusted += adjusted;
  s.rawError += (raw - y) ** 2;
  s.error += (adjusted - y) ** 2;
  try {
    localStorage.setItem(key(owner), JSON.stringify(stats));
  } catch {
    /* No rating depends on optional local statistics. */
  }
}

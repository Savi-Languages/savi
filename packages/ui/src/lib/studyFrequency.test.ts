import { expect, it } from "vitest";
import {
  groups,
  ranks,
  targetBand,
  frequencyIndex,
  normalizedBuckets,
  studyCoverage,
} from "./studyFrequency";

it("has a reachable boundary, measured against eligible targets only", () => {
  const words = normalizedBuckets({ buckets: {} });
  const first = studyCoverage(words)[0];
  expect(first).toEqual({ band: 0, known: 0, total: 499, goal: 325 });
  expect(groups).toHaveLength(15);
  expect(ranks.size).toBe(groups.flat().length);
  for (const row of studyCoverage(words)) {
    expect(row.goal).toBeLessThanOrEqual(row.total);
    for (const word of groups[row.band].slice(0, row.goal - 1))
      words.set(word, "known");
    expect(targetBand(words)).toBe(row.band);
    words.set(groups[row.band][row.goal - 1], "known");
    expect(targetBand(words)).toBe(Math.min(14, row.band + 1));
  }
});

it("counts variants once and excludes noise and counters", () => {
  const index = frequencyIndex("ホテル\nﾎﾃﾙ\n｜\n日間\n行く\n仕事\nの");
  expect(index.groups[0]).toEqual(["ホテル", "行く", "仕事"]);
  const words = normalizedBuckets({
    buckets: { ホテル: "new", ﾎﾃﾙ: "known", の: "known" },
  });
  expect(words.get("ホテル")).toBe("known");
  expect(studyCoverage(words).reduce((n, g) => n + g.known, 0)).toBe(1);
});

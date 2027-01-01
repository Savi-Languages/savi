import { expect, it } from "vitest";
import { evaluateOrders, planComparison, type FollowUp } from "./pickOutcomes";

const rich = { familiar: 70, score: 2 };
const easy = { familiar: 95, score: 1 };
const disagreement = planComparison(rich, easy)!;
const agree = planComparison({ ...rich, score: 0 }, easy)!;

it("freezes two independent predictions and abstains on ties", () => {
  expect(disagreement).toEqual({ recommended: 0, coverage: 1 });
  expect(agree).toEqual({ recommended: 1, coverage: 1 });
  expect(planComparison(easy, rich)).toEqual({ recommended: 1, coverage: 0 });
  expect(planComparison({ ...rich, score: 1 }, easy)).toBeUndefined();
  expect(planComparison({ ...rich, familiar: 95 }, easy)).toBeUndefined();
  expect(planComparison({ score: 1 }, rich)).toBeUndefined();
  expect(planComparison({ ...rich, familiar: NaN }, easy)).toBeUndefined();
  expect(planComparison({ ...rich, score: Infinity }, easy)).toBeUndefined();
  expect(planComparison(rich, undefined)).toBeUndefined();
});

const pair = (a: FollowUp, b: FollowUp, prediction = disagreement) => ({
  ...prediction,
  started: 100,
  outcomes: [a, b] as const,
});
const fit = { rating: { value: "right", at: 130 } } as const;
const hard = { rating: { value: "hard", at: 120 } } as const;
const hit = { recall: { result: true, at: 180 } };
const miss = { recall: { result: false, at: 200 } };

it("keeps difficulty fit and later listening checks separate", () => {
  const result = evaluateOrders(
    [
      pair({ ...fit, ...miss }, { ...hard, ...hit }),
      pair(hard, hard),
      pair(hard, fit, agree),
      pair(fit, {}),
    ],
    201,
  );
  expect(result.ratings).toEqual({
    pairs: 4,
    compared: 3,
    missing: 1,
    different: 2,
    tied: 1,
    recommendedMisses: 0,
    coverageMisses: 1,
    verdict: "fewer",
  });
  expect(result.recall).toEqual({
    pairs: 4,
    compared: 1,
    missing: 3,
    different: 1,
    tied: 0,
    recommendedMisses: 1,
    coverageMisses: 0,
    verdict: "more",
  });
});

it("withholds comparisons for missing, stale or future evidence", () => {
  const early = { recall: { result: true, at: 100 } };
  const future = { rating: { value: "right", at: 202 } } as const;
  const result = evaluateOrders(
    [
      pair({ ...early, ...future }, { ...miss, ...hard }),
      pair({ ...hit, ...fit }, {}),
    ],
    201,
  );
  expect(result.ratings.verdict).toBe("insufficient");
  expect(result.recall.verdict).toBe("insufficient");
  expect(result.recall.compared).toBe(0);
  expect(result.ratings.compared).toBe(0);
});

it("reports ties, agreements and a balanced split honestly", () => {
  const tied = pair(miss, miss);
  const same = pair(hit, miss, agree);
  const result = evaluateOrders([tied, same], 201);
  expect(result.recall.verdict).toBe("insufficient");
  expect(result.recall.recommendedMisses).toBe(1);
  expect(result.recall.coverageMisses).toBe(1);
  const split = evaluateOrders([pair(hit, miss), pair(miss, hit)], 201);
  expect(split.recall.verdict).toBe("equal");
});

type Candidate = { score: number; familiar?: number };
export type Prediction = { recommended: 0 | 1; coverage: 0 | 1 };

export function planComparison(
  a: Candidate | undefined,
  b: Candidate | undefined,
): Prediction | undefined {
  if (
    a?.familiar === undefined ||
    b?.familiar === undefined ||
    ![a.familiar, b.familiar].every(
      (v) => Number.isFinite(v) && v >= 0 && v <= 100,
    ) ||
    !Number.isFinite(a.score) ||
    !Number.isFinite(b.score) ||
    a.score === b.score ||
    a.familiar === b.familiar
  )
    return;
  return {
    recommended: a.score > b.score ? 0 : 1,
    coverage: a.familiar > b.familiar ? 0 : 1,
  };
}

export type DifficultyRating = "easy" | "right" | "hard";
export type FollowUp = {
  rating?: { value: DifficultyRating; at: number };
  recall?: { result: boolean; at: number };
};
type Pair = Prediction & {
  started: number;
  outcomes: readonly [FollowUp, FollowUp];
};

// Both rankings use the same two candidates. A miss means the alternative
// had a better outcome. One answer or two equal outcomes cannot show that.
export function evaluateOrders(pairs: Pair[], now: number) {
  function compare(kind: "rating" | "recall") {
    let compared = 0;
    let different = 0;
    let informative = 0;
    let tied = 0;
    let recommendedMisses = 0;
    let coverageMisses = 0;
    for (const pair of pairs) {
      const [a, b] = pair.outcomes.map((outcome) => {
        const mark = outcome[kind];
        if (
          !mark ||
          !Number.isSafeInteger(mark.at) ||
          mark.at <= pair.started ||
          mark.at > now
        )
          return;
        return "result" in mark ? mark.result : mark.value === "right";
      });
      if (a === undefined || b === undefined) continue;
      compared++;
      const disagree = pair.recommended !== pair.coverage;
      if (disagree) different++;
      if (a === b) {
        tied++;
        continue;
      }
      if (disagree) informative++;
      const winner = a ? 0 : 1;
      if (pair.recommended !== winner) recommendedMisses++;
      if (pair.coverage !== winner) coverageMisses++;
    }
    const verdict = !informative
      ? "insufficient"
      : recommendedMisses < coverageMisses
        ? "fewer"
        : recommendedMisses > coverageMisses
          ? "more"
          : "equal";
    return {
      pairs: pairs.length,
      compared,
      missing: pairs.length - compared,
      different,
      tied,
      recommendedMisses,
      coverageMisses,
      verdict,
    } as const;
  }
  return { ratings: compare("rating"), recall: compare("recall") };
}

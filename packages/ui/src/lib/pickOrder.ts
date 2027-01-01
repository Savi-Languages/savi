import type { evaluateSample } from "./recommendationSample";

type Score = ReturnType<typeof evaluateSample>;
type Goals = Parameters<typeof evaluateSample>[2];

export function pickPriority(order: string, score?: Score) {
  if (order === "recommended") return score?.score ?? 0;
  if (score?.familiar === undefined) return -1;
  return order === "easier" ? score.familiar : 100 - score.familiar;
}

export function pickReason(order: string, goals: Goals, score?: Score) {
  if (order !== "recommended") {
    if (score?.familiar === undefined)
      return "No estimates yet. In-progress and recent titles come first.";
    return order === "easier"
      ? "Easier first favors more familiar vocabulary."
      : "Harder first favors less familiar vocabulary.";
  }
  const reasons: string[] = [];
  if (score?.familiar !== undefined) {
    if (goals.difficulty === "Comfortable")
      reasons.push("Comfortable favors familiar words.");
    else if (goals.difficulty === "Challenging")
      reasons.push("Challenging favors less familiar words.");
    else reasons.push("Balanced aims for 80% familiar vocabulary.");
  }
  if (score?.pace && goals.pace !== "Any speed")
    reasons.push(goals.pace + " speech is preferred.");
  if (goals.practice && score?.learning)
    reasons.push("Practice words you’re learning here.");
  return (
    reasons.join(" ") || "Open a title to save its text and check vocabulary."
  );
}

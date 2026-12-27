import { GRADES } from "./reviewSession";

const key = "soak.review.grades";
export type GradeDisplay = "simple" | "full";
let preference: GradeDisplay | undefined;

export function gradeDisplay(): GradeDisplay {
  if (preference) return preference;
  try {
    return localStorage.getItem(key) === "full" ? "full" : "simple";
  } catch {
    return "simple";
  }
}

export function setGradeDisplay(mode: GradeDisplay) {
  preference = mode;
  try {
    localStorage.setItem(key, mode);
  } catch {
    // Keep the selection for this session in restricted webviews.
  }
}

export function visibleGrades(mode = gradeDisplay()) {
  return mode === "full"
    ? GRADES
    : GRADES.filter(({ rating }) => rating === 1 || rating === 3);
}

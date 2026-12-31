import { language, LIMIT, recommendation } from "./code-lines.mjs";
import { functionReview } from "./function-review.mjs";
import { baselineIssues } from "./import-cycle-baseline.mjs";
import { checkSize } from "./size-policy.mjs";

function fileNotice(path, lines) {
  if (lines > LIMIT)
    return (
      path + ": " + lines + " lines. Verify independent exception approval."
    );
  if (lines >= 400)
    return (
      path +
      ": " +
      lines +
      " code lines. Review boundaries. " +
      recommendation(path)
    );
  if (lines >= 300)
    return (
      path + ": " + lines + " code lines. Check for a second responsibility."
    );
}

// Don't repeat existing findings for unrelated edits or smaller functions.
// Match repeated callback names in declaration order.
function functionNotices(path, text, before) {
  const current = functionReview(path, text);
  if (!current.length) return [];
  const previous = new Map();
  for (const fn of functionReview(path, before())) {
    if (!previous.has(fn.name)) previous.set(fn.name, []);
    previous.get(fn.name).push(fn);
  }
  const notices = [];
  for (const { name, line, lines, depth } of current) {
    const old = previous.get(name)?.shift();
    const long = lines >= 40 && (!old || lines > old.lines);
    const deep = depth > 3 && (!old || depth > old.depth);
    if (!long && !deep) continue;
    const metrics = `${lines} body lines, depth ${depth}`;
    const label = `${path}:${line} ${name} (${metrics}).`;
    const advice = deep
      ? "Consider early returns or a named decision."
      : "Check for a separate responsibility.";
    const review = lines >= 100 ? " Review required." : "";
    notices.push(label + review + " " + advice);
  }
  return notices;
}

// The evidence job reviews the PR head. An intermediate oversized revision
// must be either the original source or the exact one submitted for review.
export function checkHistory(snapshot, change) {
  for (const [path, entry] of snapshot.policy) {
    if (snapshot.basePolicy.get(path)?.sha256 === entry.sha256) continue;
    if (change.basePolicy.get(path)?.sha256 === entry.sha256) continue;
    if (change.policy.get(path)?.sha256 === entry.sha256) continue;
    throw Error(
      path +
        ": intermediate exception absent from the base and final diff. " +
        "Keep one reviewable source revision per oversized file.",
    );
  }
}

export function reviewStructure(snapshot, report = true) {
  const { changed, read, policy = new Map(), affected = [] } = snapshot;
  const errors = baselineIssues(snapshot);
  const notices = [];
  for (const path of new Set([...changed.keys(), ...affected])) {
    if (!language(path)) continue;
    const kind = changed.get(path);
    const request = policy.get(path);
    if (kind === "D" && !request) continue;
    const text = kind === "D" ? "" : read(path);
    const { lines, error } = checkSize(path, text, request);
    if (error) errors.push(error);
    if (!report || error) continue;
    const message = fileNotice(path, lines);
    if (message) notices.push(message);
    if (kind && kind !== "D")
      notices.push(...functionNotices(path, text, () => read(path, true)));
  }
  return { errors, notices };
}

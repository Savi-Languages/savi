import { readFileSync } from "node:fs";

export const baselinePath = "scripts/checks/import-cycle-baseline.json";
const file = new URL("../../" + baselinePath, import.meta.url);

// Keep the legacy extension imports as data. Never execute a previous
// revision of a script just to compare its baseline.
export function cycleEdges(text = readFileSync(file, "utf8")) {
  const edges = [];
  for (const [folder, pairs] of Object.entries(JSON.parse(text))) {
    const root = "apps/extension/src/lib/" + folder;
    for (const [from, to] of pairs) edges.push([root + from, root + to]);
  }
  return edges;
}

export function baselineIssues({ changed, read }) {
  const kind = changed.get(baselinePath);
  if (!kind || kind === "A") return [];
  if (kind === "D") return ["Keep " + baselinePath + " even when empty."];
  const previous = cycleEdges(read(baselinePath, true));
  const allowed = new Set(previous.map((pair) => JSON.stringify(pair)));
  const errors = [];
  for (const pair of cycleEdges(read(baselinePath))) {
    if (!allowed.delete(JSON.stringify(pair)))
      errors.push("Cannot allow another circular import: " + pair.join(" -> "));
  }
  return errors;
}

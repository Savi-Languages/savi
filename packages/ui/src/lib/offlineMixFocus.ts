import { listeningChecks } from "./episodeRecall";
import { learnerKey } from "./localEvidence";
import type { Copy, Focus } from "./offlineMix";

export async function focusFilter(
  ready: Copy[],
  focus: Focus,
  signal: AbortSignal,
) {
  if (focus === "recent") {
    const now = Date.now();
    const weekAgo = now - 7 * 86400000;
    return ({ ep }: Copy) => {
      const date = ep.createdAtMs;
      return (
        typeof date === "number" &&
        Number.isSafeInteger(date) &&
        date > 0 &&
        date >= weekAgo &&
        date <= now
      );
    };
  }
  const learner = learnerKey();
  const checked = new Map<Copy, Map<number, boolean>>();
  if (learner) {
    for (const copy of ready) {
      if (signal.aborted) throw Error("Cancelled");
      const marks = await listeningChecks(learner, copy.ep, copy.sidecar);
      checked.set(copy, marks);
    }
    if (learner !== learnerKey()) throw Error("Account changed.");
  }
  const understood = focus === "familiar";
  return (copy: Copy, cue: number) =>
    checked.get(copy)?.get(cue) === understood;
}

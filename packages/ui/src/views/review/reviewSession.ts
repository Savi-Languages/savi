import type { SessionState } from "../../lib/reviewSession";
import type { ReviewCardContext } from "../../lib/types";
import type { ResolvedLine } from "../../lib/encounterLine";

/** The context and line a card is currently showing, as ONE value.
 *
 *  A pair rather than two lookups so the highlighted surface can never come
 *  from a different candidate than the sentence printed beside it. */
export interface Presented {
  context: ReviewCardContext | null;
  line: ResolvedLine | null;
}

export type Phase =
  | { name: "setup" }
  | { name: "loading" }
  | { name: "review"; session: SessionState }
  | { name: "empty" }
  | { name: "error"; message: string };

export const SIZE_SETTING_KEY = "review.sessionSize";

// Reuse the last size on a warm visit. Keep the account check in memory
// only, including when a desktop session uses an opaque credential.
let recentSize: { owner: () => void; size: number } | undefined;

export function rememberSize(owner: () => void, size: number) {
  recentSize = { owner, size };
}

export function previousSize() {
  try {
    recentSize?.owner();
    return recentSize?.size;
  } catch {
    recentSize = undefined;
    return undefined;
  }
}

export function newId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  const rand = Math.random().toString(36).slice(2, 10);
  return `r-${Date.now().toString(36)}-${rand}`;
}

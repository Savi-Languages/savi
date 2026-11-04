// The two failures that mean "do something in Settings", told apart from
// everything else.
//
// Both are ordinary HTTP statuses that would otherwise reach the learner as
// "request failed (412)". They are the whole reason this file exists, and
// giving each a code puts the explanation in one dictionary with the rest.

import { ApiError } from "./api";
import { fault, toSaviError } from "./saviError";
import type { SaviError } from "./saviError";

export function targetPreparationError(error: unknown): SaviError {
  if (error instanceof ApiError && error.status === 412) {
    return fault({
      component: "targets",
      code: "opensubs_key_missing",
      facts: { status: 412 },
    });
  }
  if (error instanceof ApiError && error.status === 429) {
    return fault({
      component: "targets",
      code: "quota_exhausted",
      facts: { status: 429 },
    });
  }
  return toSaviError(error, { component: "targets", code: "load_failed" });
}

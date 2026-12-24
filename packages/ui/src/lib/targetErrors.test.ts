import { expect, it } from "vitest";
import { ApiError } from "./api";
import { targetPreparationError } from "./targetErrors";

it(
  "gives the two actionable failures their own codes, and keeps backend " +
    "text out of the summary",
  () => {
    // The summary comes from the dictionary, so a provider's own words can
    // never end up in the line the learner reads — or in the analytics pipe.
    const missing = targetPreparationError(new ApiError(412, "Missing key"));
    expect(missing.code).toBe("opensubs_key_missing");
    expect(missing.summary).toContain("OpenSubtitles API key in Settings");

    const quota = targetPreparationError(new ApiError(429, "Quota"));
    expect(quota.code).toBe("quota_exhausted");
    expect(quota.summary).toContain("midnight UTC");

    // Anything else keeps its own text as detail — on screen, never
    // transmitted.
    const other = targetPreparationError(new Error("Offline"));
    expect(other.code).toBe("load_failed");
    expect(other.detail).toContain("Offline");
  },
);

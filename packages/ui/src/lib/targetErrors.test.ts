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
it("names the two ways an episode can have no usable subtitles", () => {
  const none = targetPreparationError(
    new ApiError(
      404,
      "No public subtitles found for this episode",
      "https://savi.tianxiaocao.com/v2/episodes/1/1/1/targets",
    ),
  );
  expect(none.code).toBe("subtitles_not_found");
  expect(none.summary).toContain("No public subtitles were found");
  const empty = targetPreparationError(
    new ApiError(404, "No subtitle cues available"),
  );
  expect(empty.code).toBe("subtitles_unusable");
  expect(empty.summary).toContain("no usable dialogue");
});

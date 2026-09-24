import { expect, it } from "vitest";
import { ApiError } from "./api";
import { targetPreparationError } from "./targetErrors";

it("explains the missing key and exhausted quota without exposing backend details", () => {
  expect(targetPreparationError(new ApiError(412, "Missing key"))).toContain("OpenSubtitles API key in Settings");
  expect(targetPreparationError(new ApiError(429, "Quota"))).toContain("midnight UTC");
  expect(
    targetPreparationError(
      new ApiError(
        404,
        "No public subtitles found for this episode",
        "https://savi.tianxiaocao.com/v2/episodes/1/1/1/targets",
      ),
    ),
  ).toBe(
    "No public subtitles were found for this episode. Check the episode match or try another subtitle source.",
  );
  expect(
    targetPreparationError(new ApiError(404, "No subtitle cues available")),
  ).toBe(
    "The matched subtitle file has no usable dialogue. Check the episode match or try another subtitle source.",
  );
  expect(targetPreparationError(new Error("Offline"))).toContain("Offline");
});

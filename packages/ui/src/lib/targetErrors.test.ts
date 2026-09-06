import { expect, it } from "vitest";
import { ApiError } from "./api";
import { targetPreparationError } from "./targetErrors";

it("explains the missing key and exhausted quota without exposing backend details", () => {
  expect(targetPreparationError(new ApiError(412, "Missing key"))).toContain("OpenSubtitles API key in Settings");
  expect(targetPreparationError(new ApiError(429, "Quota"))).toContain("midnight UTC");
  expect(targetPreparationError(new Error("Offline"))).toContain("Offline");
});

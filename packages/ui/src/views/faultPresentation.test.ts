import { describe, expect, it } from "vitest";
import { fault } from "../lib/saviError";
import { faultHeadline, faultTag, hasDetail } from "./faultPresentation";

describe("faultHeadline", () => {
  it("names the deepest cause, because that is the actionable one", () => {
    // "The scene could not be planned" tells you nothing you did not already
    // see. "every AI provider refused or failed" tells you where to look.
    const low = fault({ component: "cloud.ai", code: "ai_chain_failed" });
    const high = fault({ component: "chat.planner", code: "scene_unplannable", cause: low });
    expect(faultHeadline(high)).toBe(
      "The scene could not be planned — every AI provider refused or failed.",
    );
  });

  it("is one sentence when there is no cause", () => {
    expect(faultHeadline(fault({ component: "chat.planner", code: "scene_unplannable" }))).toBe(
      "The scene could not be planned.",
    );
  });

  it("does not repeat itself when the cause says the same thing", () => {
    const low = fault({ component: "api", code: "unreachable" });
    const high = fault({ component: "chat.planner", code: "unreachable", cause: low });
    expect(faultHeadline(high)).toBe("Could not reach the server.");
  });
});

describe("faultTag", () => {
  it("is the component and code of the deepest cause", () => {
    const low = fault({ component: "cloud.ai", code: "ai_chain_failed" });
    const high = fault({ component: "chat.planner", code: "scene_unplannable", cause: low });
    expect(faultTag(high)).toBe("cloud.ai/ai_chain_failed");
  });
});

describe("hasDetail", () => {
  it("is true when there is anything more to show than the headline", () => {
    expect(hasDetail(fault({ component: "x", code: "y" }))).toBe(false);
    expect(hasDetail(fault({ component: "x", code: "y", detail: "boom" }))).toBe(true);
    expect(hasDetail(fault({ component: "x", code: "y", facts: { status: 502 } }))).toBe(true);
    const low = fault({ component: "a", code: "b" });
    expect(hasDetail(fault({ component: "x", code: "y", cause: low }))).toBe(true);
  });
});

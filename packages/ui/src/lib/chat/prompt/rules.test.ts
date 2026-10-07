import { describe, expect, it } from "vitest";
import { describeAct } from "./rules";

describe("describeAct", () => {
  it("quotes speech, so the frame cannot be read as part of it", () => {
    expect(describeAct({ mode: "speech", text: "Disculpe" })).toBe(
      'says: "Disculpe"',
    );
  });

  it("describes an action without quoting it", () => {
    expect(
      describeAct({ mode: "action", text: "hand over the passport" }),
    ).toBe("does: hand over the passport");
  });

  it("keeps both halves of a said-and-done act", () => {
    // The bug this fixes: a character told only the speech reacts to half of
    // what happened, and the wave never lands.
    const said = describeAct({
      mode: "speech",
      text: "Disculpe",
      did: "I wave at the clerk",
    });
    expect(said).toContain('"Disculpe"');
    expect(said).toContain("I wave at the clerk");
    expect(said).toContain("at the same time");
  });

  it("ignores an empty action", () => {
    // The composer leaves the field mounted after it is cleared, so blank has
    // to mean absent rather than "and at the same time does: ".
    expect(describeAct({ mode: "speech", text: "Hola", did: "   " })).toBe(
      'says: "Hola"',
    );
  });
});

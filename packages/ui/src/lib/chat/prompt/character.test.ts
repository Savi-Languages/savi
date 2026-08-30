// The character reply, as PARSED — deliberately without repair. Shape is
// checked and fixed one layer up (prompt/shape.ts), after a retry.

import { describe, expect, it } from "vitest";
import { parseCharacterReply } from "./character";

describe("parseCharacterReply", () => {
  it("reads the fields it asked for", () => {
    const out = parseCharacterReply(JSON.stringify({ say: "Hola.", do: "she nods" }));
    expect(out).toMatchObject({ say: "Hola.", did: "she nods", didFirst: false });
  });

  it("takes `when` as the order the beat happened in", () => {
    expect(
      parseCharacterReply(JSON.stringify({ say: "A las 12:30.", do: "checks", when: "before" }))
        ?.didFirst,
    ).toBe(true);
    // Anything unrecognised reads as after — what every reply rendered as
    // before the field existed, and the commoner order.
    expect(parseCharacterReply(JSON.stringify({ say: "Sí.", do: "nods" }))?.didFirst).toBe(false);
  });

  it("hands the reply on UNREPAIRED, so the shape check can see it", () => {
    // A parser that quietly tidied its input would leave that check nothing to
    // find, and the model would never be asked to do better.
    const out = parseCharacterReply(JSON.stringify({ say: "", do: 'dice, "Son treinta euros."' }));
    expect(out?.say).toBe("");
    expect(out?.did).toContain("Son treinta euros.");
  });

  it("still takes prose as a line rather than losing the beat", () => {
    // Deliberate asymmetry with the scene brief, which fails hard: a roleplay
    // line that came back as prose is still a usable line.
    expect(parseCharacterReply("Buenos días.")?.say).toBe("Buenos días.");
  });

  it("is null only when there is nothing at all", () => {
    expect(parseCharacterReply("")).toBeNull();
    expect(parseCharacterReply(JSON.stringify({ say: "", do: "" }))).toBeNull();
  });
});

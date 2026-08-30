// The character reply, as parsed — including the shapes models actually send
// rather than the shape they were asked for.

import { describe, expect, it } from "vitest";
import { normalizeCharacterReply, parseCharacterReply } from "./character";

describe("normalizeCharacterReply", () => {
  it("lifts dialogue out of a stage direction that swallowed it", () => {
    // Observed in a real scene: the whole beat arrived in `do`, so the line
    // was never spoken, never glossed, never counted — and rendered as an
    // action, in the target language, where narration should have been.
    const out = normalizeCharacterReply({
      say: "",
      did: 'María frunce el ceño y dice, "¿Podría repetir, por favor?" mientras coloca el folleto.',
      didFirst: false,
    });
    expect(out.say).toBe("¿Podría repetir, por favor?");
    expect(out.did).not.toContain("Podría repetir");
    expect(out.did).toContain("frunce el ceño");
  });

  it("closes the seam the quotation left behind", () => {
    const out = normalizeCharacterReply({ say: "", did: 'She frowns and says, "¿Qué?"', didFirst: false });
    expect(out.say).toBe("¿Qué?");
    // "She frowns and says," is not a stage direction.
    expect(out.did).toBe("She frowns and says");
  });

  it("drops a direction that was nothing but a speech verb", () => {
    const out = normalizeCharacterReply({ say: "", did: 'says, "Vale."', didFirst: false });
    expect(out.say).toBe("Vale.");
    expect(out.did).toBe("");
  });

  it("removes dialogue duplicated into the direction, keeping the real line", () => {
    const out = normalizeCharacterReply({
      say: "Vale, un momento.",
      did: 'she says "Vale, un momento." and turns to the screen',
      didFirst: false,
    });
    expect(out.say).toBe("Vale, un momento.");
    expect(out.did).toBe("she says and turns to the screen");
  });

  it("leaves an honest reply alone", () => {
    const reply = { say: "¿Tiene equipaje?", did: "she looks up from the screen", didFirst: false };
    expect(normalizeCharacterReply(reply)).toEqual(reply);
  });

  it("leaves an apostrophe alone", () => {
    // A single quote is not a dialogue marker: `l'avion` would otherwise turn
    // half a French sentence into a quotation.
    const reply = { say: "", did: "il attend près de l'avion", didFirst: false };
    expect(normalizeCharacterReply(reply)).toEqual(reply);
  });

  it("handles the typographic and guillemet forms", () => {
    expect(
      normalizeCharacterReply({ say: "", did: "elle dit «Bonjour»", didFirst: false }).say,
    ).toBe("Bonjour");
    expect(
      normalizeCharacterReply({ say: "", did: "she says “Hello”", didFirst: false }).say,
    ).toBe("Hello");
  });
});

describe("parseCharacterReply", () => {
  it("normalizes what it parses", () => {
    const out = parseCharacterReply(
      JSON.stringify({ say: "", do: 'la empleada dice, "Son treinta euros."' }),
    );
    expect(out?.say).toBe("Son treinta euros.");
  });

  it("still takes prose as a line rather than losing the beat", () => {
    expect(parseCharacterReply("Buenos días.")?.say).toBe("Buenos días.");
  });
});

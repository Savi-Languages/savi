import { describe, expect, it } from "vitest";
import { sceneLedger } from "./ledger";
import type { PersonaSheet, TranscriptLine } from "./types";
import { NARRATOR, PLAYER } from "./types";

const cast: PersonaSheet[] = [
  { id: "maria", name: "María", role: "neighbour", voice: "v", knows: "k", wants: "w" },
  { id: "carlos", name: "Carlos", role: "manager", voice: "v", knows: "k", wants: "w" },
];

/** A fixed instant so the clock column is stable across machines. */
const at = (h: number, m: number) => new Date(2026, 0, 1, h, m).getTime();

const line = (over: Partial<TranscriptLine>): TranscriptLine => ({
  id: "x",
  speaker: "maria",
  say: "",
  did: "",
  atMs: at(14, 2),
  ...over,
});

describe("sceneLedger", () => {
  it("lists what happened, stamped, in order", () => {
    const out = sceneLedger(
      [
        line({ speaker: "maria", did: "holds out a mop", atMs: at(14, 2) }),
        line({ speaker: PLAYER, did: "takes the mop", atMs: at(14, 3) }),
      ],
      cast,
      "carlos",
    );
    expect(out.split("\n")).toEqual([
      "02:02 PM — María holds out a mop",
      "02:03 PM — the player takes the mop",
    ]);
  });

  it("says YOU for the character reading it", () => {
    // A character that reads its own act in the third person is being told
    // about a stranger who happens to share its name.
    const out = sceneLedger([line({ speaker: "maria", did: "holds out a mop" })], cast, "maria");
    expect(out).toContain("you holds out a mop");
  });

  it("leaves speech out — the transcript already has it", () => {
    // Otherwise the character reads the conversation twice and the ledger
    // stops being about physical state, which is the one job it has.
    const out = sceneLedger(
      [
        line({ say: "Sí, pásame la mopa.", did: "" }),
        line({ say: "Aquí tiene.", did: "hands over a form" }),
      ],
      cast,
      "carlos",
    );
    expect(out).not.toContain("pásame");
    expect(out).toContain("hands over a form");
  });

  it("keeps narrator facts, which nobody performed", () => {
    // "the water spreads across the floor" is true of the world and belongs
    // to no character, so it exists nowhere else in a usable form.
    const out = sceneLedger(
      [line({ speaker: NARRATOR, did: "the water spreads across the floor" })],
      cast,
      "maria",
    );
    expect(out).toBe("02:02 PM — the water spreads across the floor");
  });

  it("is empty when nothing physical has happened", () => {
    expect(sceneLedger([line({ say: "Hola.", did: "" })], cast, "maria")).toBe("");
    expect(sceneLedger([], cast, "maria")).toBe("");
  });

  it("survives a line with no usable timestamp", () => {
    const out = sceneLedger([line({ did: "nods", atMs: 0 })], cast, "carlos");
    expect(out).toBe("María nods");
  });
});

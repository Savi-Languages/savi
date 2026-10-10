import { describe, expect, it } from "vitest";
import { sceneLog } from "./ledger";
import type { PersonaSheet, TranscriptLine } from "./types";
import { NARRATOR, PLAYER } from "./types";

const cast: PersonaSheet[] = [
  {
    id: "maria",
    name: "María",
    role: "neighbour",
    voice: "v",
    knows: "k",
    wants: "w",
  },
  {
    id: "carlos",
    name: "Carlos",
    role: "manager",
    voice: "v",
    knows: "k",
    wants: "w",
  },
];

/** A fixed instant so the clock column is stable across machines. */
const at = (h: number, m: number) => new Date(2026, 0, 1, h, m).getTime();

/**
 * The clock column as THIS machine's locale prints it. The log uses the
 * reader's own locale, so a literal `02:02 PM` passes on a 12-hour Mac and
 * fails on a 24-hour Windows box (`14:02`).
 */
const clockAt = (h: number, m: number) =>
  new Date(at(h, m)).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });

const line = (over: Partial<TranscriptLine>): TranscriptLine => ({
  id: "x",
  speaker: "maria",
  say: "",
  did: "",
  atMs: at(14, 2),
  ...over,
});

describe("sceneLog", () => {
  it("lists speech and body as SEPARATE rows in one chronology", () => {
    // The whole mechanism. A gesture buried in a parenthetical reads as part
    // of the conversation, and a model tracks who said what while losing who
    // is holding what — which is how one character asked for a mop it was
    // holding out. Its own row fixes that; a second block was not needed.
    const out = sceneLog(
      [
        line({
          speaker: "maria",
          say: "¿Necesita ayuda?",
          did: "holds out a mop",
          atMs: at(14, 2),
        }),
        line({ speaker: PLAYER, say: "Sí, gracias", did: "", atMs: at(14, 3) }),
      ],
      cast,
      "carlos",
    );
    expect(out.split("\n")).toEqual([
      `${clockAt(14, 2)} — María: "¿Necesita ayuda?"`,
      `${clockAt(14, 2)} — María holds out a mop`,
      `${clockAt(14, 3)} — the player: "Sí, gracias"`,
    ]);
  });

  it("prints each fact ONCE", () => {
    // It used to appear twice — as a parenthetical in the transcript and as a
    // ledger row — and this codebase has already been bitten by a line
    // appearing twice: a character read it as two utterances.
    const out = sceneLog(
      [line({ say: "Hola", did: "holds out a mop" })],
      cast,
      "carlos",
    );
    expect(out.match(/mop/g)).toHaveLength(1);
    expect(out.match(/Hola/g)).toHaveLength(1);
  });

  it("says YOU for the character reading it", () => {
    const out = sceneLog(
      [line({ speaker: "maria", did: "holds out a mop" })],
      cast,
      "maria",
    );
    expect(out).toContain("you holds out a mop");
  });

  it("keeps the order the beat happened in", () => {
    const out = sceneLog(
      [line({ say: "Aquí tiene", did: "checks the screen", didFirst: true })],
      cast,
      "carlos",
    );
    expect(out.indexOf("checks the screen")).toBeLessThan(
      out.indexOf("Aquí tiene"),
    );
  });

  it("gives a orchestrator fact no actor", () => {
    // "the water spreads across the floor" is true of the world and belongs to
    // nobody, which is why it has to be here — it exists nowhere else.
    const out = sceneLog(
      [line({ speaker: NARRATOR, did: "the water spreads across the floor" })],
      cast,
      "maria",
    );
    expect(out).toBe(`${clockAt(14, 2)} — the water spreads across the floor`);
  });

  it("excludes the turn reported separately as what just happened", () => {
    const out = sceneLog(
      [
        line({ say: "uno", atMs: at(14, 1) }),
        line({ say: "dos", atMs: at(14, 2) }),
      ],
      cast,
      "carlos",
      1,
    );
    expect(out).toContain("uno");
    expect(out).not.toContain("dos");
  });

  it("is empty when nothing has happened", () => {
    expect(sceneLog([], cast, "maria")).toBe("");
  });

  it("survives a line with no usable timestamp", () => {
    expect(sceneLog([line({ did: "nods", atMs: 0 })], cast, "carlos")).toBe(
      "María nods",
    );
  });
});

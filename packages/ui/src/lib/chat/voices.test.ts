import { describe, expect, it } from "vitest";
import type { VoiceLike } from "../speech";
import { assignVoices, voicesFor } from "./voices";
import { NARRATOR } from "./types";

const v = (name: string, lang: string): VoiceLike => ({
  name,
  lang,
  localService: true,
});

const catalogue = [
  v("Mónica", "es-ES"),
  v("Jorge", "es-ES"),
  v("Samantha", "en-US"),
];

describe("voicesFor", () => {
  it("matches on the base subtag", () => {
    expect(voicesFor(catalogue, "es-AR").map((x) => x.name)).toEqual([
      "Mónica",
      "Jorge",
    ]);
  });
  it("is empty for a language with no voices", () => {
    expect(voicesFor(catalogue, "ja")).toEqual([]);
    expect(voicesFor(catalogue, "")).toEqual([]);
  });
});

describe("assignVoices", () => {
  it(
    "gives two characters different real " +
      "voices when the platform has them",
    () => {
      const out = assignVoices(["agent", "officer"], catalogue, "es");
      expect(out.agent.voiceName).not.toBe(out.officer.voiceName);
    },
  );

  it("falls back to pitch and rate when there is only one voice", () => {
    // The common case: most platforms ship exactly one voice per language, so
    // without this every character sounds identical.
    const one = [v("Mónica", "es-ES")];
    const out = assignVoices(["agent", "officer"], one, "es");
    expect(out.agent.voiceName).toBeUndefined();
    expect([out.agent.pitch, out.agent.rate]).not.toEqual([
      out.officer.pitch,
      out.officer.rate,
    ]);
  });

  it("is deterministic — a character sounds the same on resume", () => {
    // A voice that changes between turns is worse than no variation at all.
    const a = assignVoices(["agent"], catalogue, "es");
    const b = assignVoices(["agent"], catalogue, "es");
    expect(a).toEqual(b);
  });

  it("leaves the orchestrator out", () => {
    // It speaks the learner's own language; a character voice would make
    // stage directions sound like dialogue.
    const out = assignVoices(["agent", NARRATOR], catalogue, "es");
    expect(out[NARRATOR]).toBeUndefined();
    expect(out.agent).toBeDefined();
  });

  it("keeps pitch and rate inside sane bounds", () => {
    const out = assignVoices(["a", "b", "c", "d", "e", "f"], catalogue, "es");
    for (const choice of Object.values(out)) {
      expect(choice.pitch).toBeGreaterThan(0.5);
      expect(choice.pitch).toBeLessThan(1.5);
      expect(choice.rate).toBeGreaterThan(0.8);
      expect(choice.rate).toBeLessThan(1.2);
    }
  });

  it("works with no voices at all", () => {
    const out = assignVoices(["agent"], [], "es");
    expect(out.agent.voiceName).toBeUndefined();
  });
});

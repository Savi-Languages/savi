import { describe, expect, it } from "vitest";
import {
  CAST_CEILING,
  admit,
  appendToChannel,
  createCast,
  present,
  spawnBriefFor,
  transcriptFor,
} from "./cast";
import type { PersonaSheet, TranscriptLine } from "./types";
import { PLAYER } from "./types";

const persona = (id: string): PersonaSheet => ({
  id,
  name: id,
  role: "role",
  voice: "voice",
  knows: "knows",
  wants: "wants",
});

const line = (speaker: string, say: string): TranscriptLine => ({
  id: `${speaker}-${say}`,
  speaker,
  say,
  did: "",
  atMs: 0,
});

describe("cast", () => {
  it("gives the learner a channel of their own", () => {
    const cast = createCast([persona("maria")]);
    expect(present(cast).sort()).toEqual(["maria", PLAYER].sort());
  });

  it("delivers a scene line to everyone", () => {
    let cast = createCast([persona("maria"), persona("officer")]);
    cast = appendToChannel(
      cast,
      { kind: "scene" },
      line("maria", "buenos días"),
    );
    for (const id of present(cast)) {
      expect(transcriptFor(cast, id)).toHaveLength(1);
    }
  });

  it("does NOT leak a private line to a third character", () => {
    // The module's reason to exist. Asserted on the serialized spawn brief,
    // not the object graph: what matters is what reaches the prompt.
    let cast = createCast([persona("maria"), persona("officer")]);
    cast = appendToChannel(
      cast,
      { kind: "private", participants: ["maria", PLAYER] },
      line(PLAYER, "mi pasaporte está vencido"),
    );

    const officer = JSON.stringify(spawnBriefFor(cast, "officer"));
    expect(officer).not.toContain("vencido");
    expect(transcriptFor(cast, "officer")).toHaveLength(0);

    expect(JSON.stringify(spawnBriefFor(cast, "maria"))).toContain("vencido");
    expect(transcriptFor(cast, PLAYER)).toHaveLength(1);
  });

  it(
    "delivers a private line to its " + "speaker even if they were not listed",
    () => {
      // A character who cannot remember what they just said is a worse bug than
      // one extra recipient.
      let cast = createCast([persona("maria"), persona("officer")]);
      cast = appendToChannel(
        cast,
        { kind: "private", participants: ["officer"] },
        line("maria", "shh"),
      );
      expect(transcriptFor(cast, "maria")).toHaveLength(1);
      expect(transcriptFor(cast, "officer")).toHaveLength(1);
      expect(transcriptFor(cast, PLAYER)).toHaveLength(0);
    },
  );

  it("ignores participants who are not in the scene", () => {
    let cast = createCast([persona("maria")]);
    cast = appendToChannel(
      cast,
      { kind: "private", participants: ["ghost"] },
      line("maria", "hola"),
    );
    expect(Object.keys(cast.channels).sort()).toEqual(["maria", PLAYER].sort());
  });

  it("keeps order and does not mutate the input", () => {
    const empty = createCast([persona("maria")]);
    const one = appendToChannel(empty, { kind: "scene" }, line("maria", "uno"));
    const two = appendToChannel(one, { kind: "scene" }, line("maria", "dos"));

    expect(transcriptFor(empty, "maria")).toHaveLength(0);
    expect(transcriptFor(one, "maria")).toHaveLength(1);
    expect(transcriptFor(two, "maria").map((l) => l.say)).toEqual([
      "uno",
      "dos",
    ]);
  });

  it("has no spawn brief for an unknown character", () => {
    expect(spawnBriefFor(createCast([]), "nobody")).toBeNull();
  });

  it("hands a spawn only its persona and its own transcript", () => {
    // Anything else in here is something the character should not know.
    let cast = createCast([persona("maria")]);
    cast = appendToChannel(cast, { kind: "scene" }, line("maria", "hola"));
    const spawn = spawnBriefFor(cast, "maria")!;
    expect(Object.keys(spawn).sort()).toEqual(["persona", "transcript"]);
  });
});

describe("admit", () => {
  const sofia = persona("sofia");

  it("starts a newcomer with an empty channel", () => {
    // They walked in halfway through; they did not hear the first half.
    let cast = createCast([persona("maria")]);
    cast = appendToChannel(cast, { kind: "scene" }, line("maria", "hola"));
    cast = admit(cast, [sofia]);
    expect(cast.channels.sofia).toEqual([]);
    expect(cast.channels.maria).toHaveLength(1);
  });

  it("delivers to them from that moment on", () => {
    let cast = admit(createCast([persona("maria")]), [sofia]);
    cast = appendToChannel(cast, { kind: "scene" }, line("maria", "buenas"));
    expect(cast.channels.sofia).toHaveLength(1);
  });

  it("never resets someone who is already here", () => {
    let cast = createCast([persona("maria")]);
    cast = appendToChannel(cast, { kind: "scene" }, line("maria", "hola"));
    cast = admit(cast, [persona("maria")]);
    expect(cast.channels.maria).toHaveLength(1);
  });

  it("stops at the ceiling", () => {
    const many = Array.from({ length: CAST_CEILING + 3 }, (_, i) =>
      persona(`p${i}`),
    );
    expect(Object.keys(admit(createCast([]), many).personas)).toHaveLength(
      CAST_CEILING,
    );
  });
});

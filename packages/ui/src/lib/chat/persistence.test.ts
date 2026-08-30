import { describe, expect, it } from "vitest";
import { createCast } from "./cast";
import { fromSaveBody, shouldSave, toSaveBody, toTurnBody } from "./persistence";
import type { SceneBrief, SceneState } from "./types";
import { PLAYER } from "./types";

const brief: SceneBrief = {
  title: "Check-in",
  setting: "A counter.",
  goal: "Check the bag.",
  opening: "You reach the counter.",
  cast: [
    { id: "agent", name: "Lucía", role: "agent", voice: "brisk", knows: "k", wants: "w" },
    { id: "officer", name: "Ruiz", role: "officer", voice: "flat", knows: "k", wants: "w" },
  ],
  beats: [{ intent: "asks", pull: ["maleta"] }],
  targets: ["maleta", "facturar"],
};

const scene: SceneState = {
  id: "s1",
  lang: "es",
  brief,
  cast: createCast(brief.cast),
  transcript: [
    { id: "l1", speaker: "agent", say: "¿Su pasaporte?", did: "", atMs: 10 },
    { id: "l2", speaker: PLAYER, say: "Aquí tiene", did: "", atMs: 20 },
  ],
  coverage: { planned: ["maleta", "facturar"], surfaced: { maleta: "player" } },
  turn: 3,
  outcome: null,
  startedAtMs: 5,
};

const glossed = { l1: [{ word: "pasaporte", lemma: "pasaporte", gloss: "passport" }] };

describe("toSaveBody", () => {
  it("does not send the per-character channels", () => {
    // They are derivable from the transcript plus the cast; sending them would
    // triple the payload to say the same thing twice.
    const body = toSaveBody(scene, glossed, null);
    expect(JSON.stringify(body)).not.toContain("channels");
  });

  it("flattens what the resume list needs onto the row", () => {
    const body = toSaveBody(scene, glossed, null);
    expect(body.title).toBe("Check-in");
    expect(body.targetLemmas).toEqual(["maleta", "facturar"]);
    expect(body.coveredLemmas).toEqual(["maleta"]);
    expect(body.turnCount).toBe(3);
  });

  it("keeps the glosses, so a resumed scene need not re-gloss (or re-bill)", () => {
    expect(toSaveBody(scene, glossed, null).transcript.glossed).toEqual(glossed);
  });
});

describe("fromSaveBody", () => {
  it("round-trips a scene", () => {
    const restored = fromSaveBody(toSaveBody(scene, glossed, null))!;
    expect(restored.scene.id).toBe("s1");
    expect(restored.scene.transcript).toHaveLength(2);
    expect(restored.scene.coverage.surfaced).toEqual({ maleta: "player" });
    expect(restored.scene.turn).toBe(3);
    expect(restored.glossed).toEqual(glossed);
  });

  it("REBUILDS the channels through the one transcript writer", () => {
    // Isolation on a restored scene must come from the same code as a live
    // one's, or the two paths can silently disagree.
    const restored = fromSaveBody(toSaveBody(scene, glossed, null))!;
    expect(restored.scene.cast.channels.agent).toHaveLength(2);
    expect(restored.scene.cast.channels.officer).toHaveLength(2);
    expect(restored.scene.cast.channels[PLAYER]).toHaveLength(2);
  });

  it("refuses half a scene rather than opening a broken one", () => {
    // A row can outlive its object.
    expect(fromSaveBody(null)).toBeNull();
    expect(fromSaveBody(undefined)).toBeNull();
    const body = toSaveBody(scene, glossed, null);
    expect(fromSaveBody({ ...body, transcript: undefined as never })).toBeNull();
    expect(fromSaveBody({ ...body, transcript: { ...body.transcript, lines: null as never } })).toBeNull();
  });

  it("tolerates a body missing its optional parts", () => {
    const body = toSaveBody(scene, {}, null);
    const restored = fromSaveBody({
      ...body,
      transcript: { ...body.transcript, glossed: undefined as never, surfaced: undefined as never },
    })!;
    expect(restored.glossed).toEqual({});
    expect(restored.scene.coverage.surfaced).toEqual({});
  });
});

describe("shouldSave", () => {
  it("saves every turn, and always at the end", () => {
    // A turn is the unit a learner would be annoyed to lose, and it already
    // costs a round trip — one more is not felt.
    expect(shouldSave(1, false)).toBe(true);
    expect(shouldSave(0, false)).toBe(false);
    expect(shouldSave(0, true)).toBe(true);
  });
});

describe("appending turns", () => {
  const turn = (n: number) => ({
    lines: [{ id: `t${n}`, speaker: PLAYER, say: `line ${n}`, did: "", atMs: 100 + n }],
    surfaced: { [`w${n}`]: "player" as const },
    glossed: { [`t${n}`]: [{ word: `w${n}`, lemma: `w${n}`, gloss: `g${n}` }] },
  });

  it("sends only the turn, never the conversation", () => {
    // The whole reason the transcript is stored in parts: a save must not grow
    // with the scene.
    const body = toTurnBody(scene, 3, turn(1).lines, turn(1).glossed, null);
    expect(body.seq).toBe(3);
    expect(body.part.lines).toHaveLength(1);
    expect(JSON.stringify(body)).not.toContain("¿Su pasaporte?");
  });

  it("rebuilds head-then-turns in order", () => {
    const head = toSaveBody(scene, glossed, null);
    const restored = fromSaveBody(head, [turn(1), turn(2)]);
    expect(restored?.scene.transcript.map((l) => l.id)).toEqual(["l1", "l2", "t1", "t2"]);
    expect(restored?.glossed.t2?.[0].gloss).toBe("g2");
    expect(restored?.scene.coverage.surfaced).toEqual({
      maleta: "player",
      w1: "player",
      w2: "player",
    });
  });

  it("reads a scene saved before the split, with no parts at all", () => {
    // Rows written before the append change hold the whole transcript in the
    // head and carry part_count 0. They must still open.
    const restored = fromSaveBody(toSaveBody(scene, glossed, null));
    expect(restored?.scene.transcript.map((l) => l.id)).toEqual(["l1", "l2"]);
  });

  it("skips a turn whose object is gone, keeping the rest in order", () => {
    // The server sends null IN PLACE. Dropping it silently would renumber
    // every later turn; refusing the whole scene would lose a real
    // conversation over one missing object.
    const restored = fromSaveBody(toSaveBody(scene, glossed, null), [turn(1), null, turn(3)]);
    expect(restored?.scene.transcript.map((l) => l.id)).toEqual(["l1", "l2", "t1", "t3"]);
  });
});

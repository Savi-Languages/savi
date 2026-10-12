import { describe, expect, it } from "vitest";
import { createCast } from "./cast";
import {
  fromSaveBody,
  fromSessionDetail,
  shouldSave,
  toSaveBody,
  toTurnBody,
} from "./persistence";
import type { TranscriptPart } from "./persistence";
import type { SceneBrief, SceneState } from "./types";
import { PLAYER } from "./types";

const brief: SceneBrief = {
  title: "Check-in",
  setting: "A counter.",
  goal: "Check the bag.",
  opening: "You reach the counter.",
  cast: [
    {
      id: "agent",
      name: "Lucía",
      role: "agent",
      voice: "brisk",
      knows: "k",
      wants: "w",
    },
    {
      id: "officer",
      name: "Ruiz",
      role: "officer",
      voice: "flat",
      knows: "k",
      wants: "w",
    },
  ],
  beats: [{ intent: "asks", pull: ["maleta"] }],
  targets: ["maleta", "facturar"],
  lexicon: ["maleta", "facturar"],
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
  coverage: { lexicon: ["maleta", "facturar"], surfaced: { maleta: "player" } },
  present: ["agent", "officer"],
  turn: 3,
  outcome: null,
  startedAtMs: 5,
};

const glossed = {
  l1: [{ word: "pasaporte", lemma: "pasaporte", gloss: "passport" }],
};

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

  it(
    "keeps the glosses, " + "so a resumed scene need not re-gloss (or re-bill)",
    () => {
      expect(toSaveBody(scene, glossed, null).transcript.glossed).toEqual(
        glossed,
      );
    },
  );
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

  // Reported as `chat.history/scene_unreadable`, with a detail that read "the
  // row exists but its head object is missing or unusable" — a GUESS, written
  // at the call site, because this function returned `Restored | null` and
  // three unrelated structural failures arrived as the same null. "Missing"
  // and "unusable" are different incidents with different fixes, and the one
  // place that knew which had happened threw the answer away.
  const emptyPart = (): TranscriptPart => ({
    lines: [],
    surfaced: {},
    glossed: {},
  });

  describe("refusing half a scene, and saying which half", () => {
    it("distinguishes a head that is ABSENT", () => {
      // The row outlived its object: the scene can never be opened again,
      // whatever anyone does, because the brief lived only in that object.
      for (const absent of [null, undefined]) {
        expect(() => fromSaveBody(absent)).toThrow(
          expect.objectContaining({
            component: "chat.history",
            code: "scene_head_missing",
          }),
        );
      }
      const body = toSaveBody(scene, glossed, null);
      expect(() =>
        fromSaveBody({ ...body, transcript: undefined as never }),
      ).toThrow(expect.objectContaining({ code: "scene_head_missing" }));
    });

    it("distinguishes a head that is PRESENT but the wrong shape", () => {
      // A different incident entirely: the object was written and read back,
      // so storage is fine and the writer or the schema is not.
      const body = toSaveBody(scene, glossed, null);
      expect(() =>
        fromSaveBody({
          ...body,
          transcript: { ...body.transcript, lines: null as never },
        }),
      ).toThrow(expect.objectContaining({ code: "scene_head_malformed" }));
      expect(() =>
        fromSaveBody({
          ...body,
          transcript: {
            ...body.transcript,
            brief: { ...body.transcript.brief, cast: null as never },
          },
        }),
      ).toThrow(expect.objectContaining({ code: "scene_head_malformed" }));
    });

    it(
      "counts the turns that survived, because that is what says how much " +
        "was lost",
      () => {
        // A head gone with twelve turns behind it is a different story from a
        // head gone on a scene that never got past its opening, and the number
        // is the only thing that tells them apart afterwards.
        let thrown: unknown;
        try {
          fromSaveBody(null, [emptyPart(), emptyPart(), null]);
        } catch (e) {
          thrown = e;
        }
        expect(thrown).toMatchObject({ facts: { parts: 3, usableParts: 2 } });
      },
    );
  });

  it("tolerates a body missing its optional parts", () => {
    const body = toSaveBody(scene, {}, null);
    const restored = fromSaveBody({
      ...body,
      transcript: {
        ...body.transcript,
        glossed: undefined as never,
        surfaced: undefined as never,
      },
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
    lines: [
      {
        id: `t${n}`,
        speaker: PLAYER,
        say: `line ${n}`,
        did: "",
        atMs: 100 + n,
      },
    ],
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
    expect(restored?.scene.transcript.map((l) => l.id)).toEqual([
      "l1",
      "l2",
      "t1",
      "t2",
    ]);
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
    const restored = fromSaveBody(toSaveBody(scene, glossed, null), [
      turn(1),
      null,
      turn(3),
    ]);
    expect(restored?.scene.transcript.map((l) => l.id)).toEqual([
      "l1",
      "l2",
      "t1",
      "t3",
    ]);
  });
});

describe("a scene that grew a character", () => {
  const sofia = {
    id: "sofia",
    name: "Sofía",
    role: "supervisor",
    voice: "calm",
    knows: "k",
    wants: "w",
  };

  it("reopens with the person the orchestrator brought on", () => {
    // The head is written once, at the start, and has never heard of them. If
    // the part does not carry the cast, a resumed scene has them in the
    // transcript and in nobody's cast — mute, and now permanently so.
    const grown: SceneState = {
      ...scene,
      brief: { ...brief, cast: [...brief.cast, sofia] },
    };
    const part = toTurnBody(
      grown,
      3,
      [{ id: "l3", speaker: "sofia", say: "¿Qué pasa?", did: "", atMs: 30 }],
      {},
      null,
    ).part;

    const restored = fromSaveBody(toSaveBody(scene, {}, null), [part])!;
    expect(restored.scene.brief.cast.map((c) => c.id)).toContain("sofia");
    expect(restored.scene.cast.personas.sofia.name).toBe("Sofía");
    // And they have a channel, which is what "can be asked to speak" means.
    expect(restored.scene.cast.channels.sofia).toBeDefined();
  });

  it("does not duplicate anyone who was there all along", () => {
    const part = toTurnBody(scene, 3, [], {}, null).part;
    const restored = fromSaveBody(toSaveBody(scene, {}, null), [part, part])!;
    expect(restored.scene.brief.cast.map((c) => c.id)).toEqual([
      "agent",
      "officer",
    ]);
  });

  it("reopens a scene saved before parts carried a cast", () => {
    const part = { lines: [], surfaced: {}, glossed: {} };
    const restored = fromSaveBody(toSaveBody(scene, {}, null), [part])!;
    expect(restored.scene.brief.cast.map((c) => c.id)).toEqual([
      "agent",
      "officer",
    ]);
  });

  it("carries the plan offset across a reopen", () => {
    const extended: SceneState = { ...scene, turn: 12, planFrom: 9 };
    const restored = fromSaveBody(toSaveBody(extended, {}, null))!;
    expect(restored.scene.planFrom).toBe(9);
  });

  it("reads a scene saved before the offset existed as zero", () => {
    const body = toSaveBody(scene, {}, null);
    delete (body.transcript as { planFrom?: number }).planFrom;
    expect(fromSaveBody(body)!.scene.planFrom).toBe(0);
  });
});

describe("a scene that was extended", () => {
  it("does not replay the turns before the extension", () => {
    // Re-planning rewrites the head with the whole transcript so far, and the
    // parts it already had are kept on purpose. Both hold the same turns, so a
    // reopened scene used to show them twice — the second copy landing after
    // the extension's opening line, which reads as the conversation stuttering.
    const opening = {
      id: "l0",
      speaker: PLAYER,
      say: "",
      did: "You reach the counter.",
      atMs: 1,
    };
    const first = { id: "l1", speaker: PLAYER, say: "Hola", did: "", atMs: 2 };
    const reopened = {
      id: "l2",
      speaker: PLAYER,
      say: "",
      did: "The gate is boarding.",
      atMs: 3,
    };

    const before: SceneState = {
      ...scene,
      transcript: [opening, first],
      turn: 1,
    };
    const part0 = toTurnBody(before, 0, [first], {}, null).part;
    const afterExtension: SceneState = {
      ...before,
      transcript: [opening, first, reopened],
    };

    const restored = fromSaveBody(toSaveBody(afterExtension, {}, null), [
      part0,
    ])!;
    expect(restored.scene.transcript.map((l) => l.id)).toEqual([
      "l0",
      "l1",
      "l2",
    ]);
  });
});

describe("where people were", () => {
  it(
    "rebuilds each character's channel " + "from who actually heard each line",
    () => {
      // Before presence, a restored scene handed every character every line.
      const heardByAgent = {
        id: "l3",
        speaker: PLAYER,
        say: "solo para el agente",
        did: "",
        atMs: 30,
        heardBy: [PLAYER, "agent"],
      };
      const part = toTurnBody(
        { ...scene, present: ["agent"] },
        3,
        [heardByAgent],
        {},
        null,
      ).part;
      const restored = fromSaveBody(toSaveBody(scene, {}, null), [part])!;
      expect(
        restored.scene.cast.channels.agent.some((l) => l.id === "l3"),
      ).toBe(true);
      expect(
        restored.scene.cast.channels.officer.some((l) => l.id === "l3"),
      ).toBe(false);
    },
  );

  it("reopens with people where they were at the last save", () => {
    const part = toTurnBody(
      { ...scene, present: ["officer"] },
      3,
      [],
      {},
      null,
    ).part;
    expect(
      fromSaveBody(toSaveBody(scene, {}, null), [part])!.scene.present,
    ).toEqual(["officer"]);
  });

  it(
    "treats a scene saved before presence existed as everyone present, " +
      "hearing everything",
    () => {
      const old = {
        lines: [{ id: "l9", speaker: PLAYER, say: "x", did: "", atMs: 9 }],
        surfaced: {},
        glossed: {},
      };
      const restored = fromSaveBody(toSaveBody(scene, {}, null), [old])!;
      expect(restored.scene.present.sort()).toEqual(["agent", "officer"]);
      expect(
        restored.scene.cast.channels.officer.some((l) => l.id === "l9"),
      ).toBe(true);
    },
  );
});

describe("a note to one character", () => {
  it("survives a reopen and still reaches only them", () => {
    const note = {
      id: "n1",
      speaker: "narrator",
      say: "",
      did: "Ruiz checked the list.",
      atMs: 40,
      heardBy: ["officer"],
    };
    const part = toTurnBody(scene, 3, [note], {}, null).part;
    const restored = fromSaveBody(toSaveBody(scene, {}, null), [part])!;
    expect(
      restored.scene.cast.channels.officer.some((l) => l.id === "n1"),
    ).toBe(true);
    expect(restored.scene.cast.channels.agent.some((l) => l.id === "n1")).toBe(
      false,
    );
    expect(restored.scene.cast.channels.player.some((l) => l.id === "n1")).toBe(
      false,
    );
  });
});

describe("fromSessionDetail", () => {
  // Built the way `chat.rs::get_session` builds the response: the row's
  // metadata flattened at the top, the stored head (the POST's `transcript`)
  // under `transcript`, and the turns under `parts`. Round-tripping our own
  // writer through `fromSaveBody` never exercised this shape, which is how
  // every resume came to throw `scene_head_missing`.
  const head = toSaveBody(scene, glossed, null);
  const turn = toTurnBody(
    scene,
    3,
    [{ id: "l3", speaker: "agent", say: "Gracias", did: "", atMs: 30 }],
    {},
    null,
  );
  const detail = {
    id: head.id,
    lang: head.lang,
    title: head.title,
    goal: head.goal,
    targetLemmas: head.targetLemmas,
    coveredLemmas: head.coveredLemmas,
    turnCount: head.turnCount,
    outcome: head.outcome,
    startedAtMs: head.startedAtMs,
    endedAtMs: head.endedAtMs,
    updatedAtMs: 99,
    transcript: JSON.parse(JSON.stringify(head.transcript)),
    parts: [JSON.parse(JSON.stringify(turn.part))],
  };

  it("reopens the scene the server sends back", () => {
    const { scene: restored, glossed: labels } = fromSessionDetail(detail);
    expect(restored.id).toBe("s1");
    expect(restored.brief.title).toBe("Check-in");
    expect(restored.transcript.map((l) => l.id)).toEqual(["l1", "l2", "l3"]);
    expect(restored.turn).toBe(3);
    expect(restored.coverage.lexicon).toEqual(["maleta", "facturar"]);
    expect(labels.l1?.[0]?.gloss).toBe("passport");
  });

  it("reports a missing head object as missing", () => {
    expect(() => fromSessionDetail({ ...detail, transcript: null })).toThrow(
      expect.objectContaining({ code: "scene_head_missing" }),
    );
  });
});

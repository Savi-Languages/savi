// The character reply, as PARSED — deliberately without repair. Shape is
// checked and fixed one layer up (prompt/shape.ts), after a retry.

import { describe, expect, it } from "vitest";
import { buildCharacterPrompt, parseCharacterReply } from "./character";
import type { CharacterSpawn } from "../cast";

describe("parseCharacterReply", () => {
  it("reads the fields it asked for", () => {
    const out = parseCharacterReply(
      JSON.stringify({ say: "Hola.", do: "she nods" }),
    );
    expect(out).toMatchObject({
      say: "Hola.",
      did: "she nods",
      didFirst: false,
    });
  });

  it("takes `when` as the order the beat happened in", () => {
    expect(
      parseCharacterReply(
        JSON.stringify({ say: "A las 12:30.", do: "checks", when: "before" }),
      )?.didFirst,
    ).toBe(true);
    // Anything unrecognised reads as after — what every reply rendered as
    // before the field existed, and the commoner order.
    expect(
      parseCharacterReply(JSON.stringify({ say: "Sí.", do: "nods" }))?.didFirst,
    ).toBe(false);
  });

  it("hands the reply on UNREPAIRED, so the shape check can see it", () => {
    // A parser that quietly tidied its input would leave that check nothing to
    // find, and the model would never be asked to do better.
    const out = parseCharacterReply(
      JSON.stringify({ say: "", do: 'dice, "Son treinta euros."' }),
    );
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

describe("buildCharacterPrompt", () => {
  const spawn = {
    persona: {
      id: "agent",
      name: "Lucía",
      role: "agent",
      voice: "brisk",
      knows: "the flight is full",
      wants: "to clear the queue",
    },
    transcript: [],
  } as unknown as CharacterSpawn;

  const prompt = () =>
    buildCharacterPrompt({
      spawn,
      targetLangName: "Spanish",
      narrationLangName: "English",
      input: 'the player says: "Hola"',
    })
      .messages.map((m) => m.content)
      .join("\n");

  it("names each field's language ON the field", () => {
    // Language drift in structured output is systematic: a constraint stated
    // once at the top is a paragraph away by the time `do` is being filled in.
    const p = prompt();
    // Whitespace-normalised: the prompt is wrapped for reading, and a
    // constraint split across two lines is still on the field.
    const flat = p.replace(/\s+/g, " ");
    const doField = flat.slice(flat.indexOf('"gesture" —'));
    expect(doField).toContain("Written in English, and never Spanish");
    const sayField = flat.slice(
      flat.indexOf('"say" —'),
      flat.indexOf('"gesture" —'),
    );
    expect(sayField).toContain("ONLY Spanish");
    expect(sayField).toContain("Never English");
  });

  it(
    "shows worked examples, " + "including the failures seen in real scenes",
    () => {
      const p = prompt();
      expect(p).toContain("<examples>");
      // Every wrong example carries its reason. A rejected example with no
      // explanation teaches the shape without the rule.
      const wrong = (p.match(/note="WRONG/g) ?? []).length;
      expect(wrong).toBeGreaterThanOrEqual(3);
      expect((p.match(/Why this is wrong/g) ?? []).length).toBe(wrong);
    },
  );

  it("keeps the examples free of target-language text", () => {
    // The pair of languages varies per learner, so a Spanish example in front
    // of a Japanese scene would plant the drift it was meant to prevent.
    // Sliced to the block, not to the end of the prompt: the examples sit in
    // the system message now, and the transcript after them is full of real
    // Spanish by design.
    const examples =
      prompt().split("<examples>")[1]?.split("</examples>")[0] ?? "";
    expect(examples.length).toBeGreaterThan(0);
    expect(examples).not.toMatch(/Hola|Buenos días|¿/);
  });

  it("gives a gesture its own row, not a parenthetical", () => {
    // The mechanism. A gesture buried inside a line of dialogue reads as part
    // of the conversation, and a model tracks who SAID what while losing who
    // is HOLDING what — which is how one character asked for a mop it was
    // holding out.
    const text = buildCharacterPrompt({
      spawn: {
        persona: spawn.persona,
        transcript: [
          {
            id: "1",
            speaker: "agent",
            say: "",
            did: "holds out a mop",
            atMs: 1,
          },
          { id: "2", speaker: "player", say: "¿Sí?", did: "", atMs: 2 },
        ],
      } as unknown as CharacterSpawn,
      cast: [spawn.persona],
      targetLangName: "Spanish",
      narrationLangName: "English",
      input: 'the player says: "¿Sí?"',
    })
      .messages.map((m) => m.content)
      .join("\n");
    expect(text).toContain("<scene_so_far>");
    expect(text).toContain("you holds out a mop");
    // Whitespace-normalised: the prompt is wrapped for reading.
    expect(text.replace(/\s+/g, " ")).toMatch(
      /do not invent an object that is not in it/i,
    );
  });

  it("prints each fact once", () => {
    // Speech and body used to appear in two blocks — the gesture as a
    // parenthetical AND as a ledger row. This codebase has already been bitten
    // by a line appearing twice: a character read it as two utterances and
    // asked whether everything was all right.
    const text = buildCharacterPrompt({
      spawn: {
        persona: spawn.persona,
        transcript: [
          {
            id: "1",
            speaker: "agent",
            say: "Hola",
            did: "holds out a mop",
            atMs: 1,
          },
          { id: "2", speaker: "player", say: "¿Sí?", did: "", atMs: 2 },
        ],
      } as unknown as CharacterSpawn,
      cast: [spawn.persona],
      targetLangName: "Spanish",
      narrationLangName: "English",
      input: 'the player says: "¿Sí?"',
    })
      .messages.map((m) => m.content)
      .join("\n");
    expect(text.match(/holds out a mop/g)).toHaveLength(1);
  });

  it("separates the kinds of content it mixes", () => {
    const p = prompt();
    for (const tag of [
      "<scene_so_far>",
      "<just_now>",
      "<output_format>",
      "<examples>",
    ]) {
      expect(p, `missing ${tag}`).toContain(tag);
    }
  });
});

describe("the vocabulary block", () => {
  const persona = {
    id: "agent",
    name: "Lucía",
    role: "agent",
    voice: "brisk",
    knows: "the flight is full",
    wants: "to clear the queue",
  };

  it("offers the whole register and frames it as one", () => {
    // Three words and "if and only if they fit" was a checklist with a strong
    // permission to skip — so they were skipped, every turn. This is the
    // situational vocabulary as a register: use one when it says what you
    // were going to say anyway.
    const words = [
      "pasaporte",
      "vuelo",
      "puerta",
      "maleta",
      "facturar",
      "mostrador",
      "asiento",
    ];
    const req = buildCharacterPrompt({
      spawn: { persona, transcript: [] },
      targetLangName: "Spanish",
      narrationLangName: "English",
      input: "the player says hola",
      steer: words,
    });
    const block =
      req.messages[1].content
        .split("<vocabulary>")[1]
        ?.split("</vocabulary>")[0] ?? "";
    for (const w of words) expect(block).toContain(w);
    expect(block).toMatch(/register/i);
    expect(block).not.toMatch(/if — and only if/i);
  });

  it("sends no block at all when there is nothing left to offer", () => {
    const req = buildCharacterPrompt({
      spawn: { persona, transcript: [] },
      targetLangName: "Spanish",
      narrationLangName: "English",
      input: "the player says hola",
      steer: [],
    });
    expect(req.messages[1].content).not.toContain("<vocabulary>");
  });
});

describe("the cacheable prefix", () => {
  const persona = {
    id: "agent",
    name: "Lucía",
    role: "agent",
    voice: "brisk",
    knows: "the flight is full",
    wants: "to clear the queue",
  };
  const build = (transcript: CharacterSpawn["transcript"], input: string) =>
    buildCharacterPrompt({
      spawn: { persona, transcript },
      targetLangName: "Spanish",
      narrationLangName: "English",
      input,
    });

  it("puts everything that never changes in the system message", () => {
    // A provider caches a PREFIX. With the reply shape and the examples under
    // the transcript they were uncacheable on every turn.
    const req = build([], "the player says hola");
    const system = req.messages[0].content;
    expect(system).toContain("<output_format>");
    expect(system).toContain("<examples>");
    expect(req.messages[1].content).not.toContain("<output_format>");
  });

  it("keeps the system message byte-identical across turns", () => {
    const a = build([], "the player says hola").messages[0].content;
    const b = build(
      [{ id: "l1", speaker: "agent", say: "¿Su pasaporte?", did: "", atMs: 1 }],
      "the player says aquí tiene",
    ).messages[0].content;
    expect(a).toBe(b);
  });

  it(
    "marks the system message as the cache breakpoint, " + "and nothing else",
    () => {
      const req = build([], "the player says hola");
      expect(req.messages[0].cache).toBe(true);
      expect(req.messages.slice(1).every((m) => !m.cache)).toBe(true);
    },
  );
});

describe("the focus word", () => {
  const persona = {
    id: "agent",
    name: "Lucía",
    role: "agent",
    voice: "v",
    knows: "k",
    wants: "w",
  };
  const build = (focus?: string) =>
    buildCharacterPrompt({
      spawn: { persona, transcript: [] },
      targetLangName: "Spanish",
      narrationLangName: "English",
      input: "the player says hola",
      steer: ["riesgo", "medida", "cubrir"],
      focus,
    }).messages[1].content;

  it("is named ahead of the rest of the register", () => {
    const block = build("medida").split("<vocabulary>")[1] ?? "";
    expect(block).toMatch(/The one this moment calls for: medida/);
    expect(block.indexOf("medida")).toBeLessThan(block.indexOf("riesgo"));
    // Not repeated in the list below it.
    expect(block.split("The rest of your register")[1]).not.toContain("medida");
  });

  it("asks for one word per line, where the angle allows it", () => {
    expect(build()).toMatch(/Aim to use one of these in each line/);
    expect(build()).not.toMatch(/The one this moment calls for/);
  });

  it("tells the character that 'your' in a gesture means the player", () => {
    // Observed: Héctor, pointing at his own flooded door, wrote "your own
    // apartment door".
    const system = buildCharacterPrompt({
      spawn: { persona, transcript: [] },
      targetLangName: "Spanish",
      narrationLangName: "English",
      input: "x",
    }).messages[0].content;
    expect(system).toMatch(/"you"\/"your" in a gesture is always the PLAYER/);
  });
});

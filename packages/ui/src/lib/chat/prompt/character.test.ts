// The character reply, as PARSED — deliberately without repair. Shape is
// checked and fixed one layer up (prompt/shape.ts), after a retry.

import { describe, expect, it } from "vitest";
import { buildCharacterPrompt, parseCharacterReply } from "./character";
import type { CharacterSpawn } from "../cast";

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
    const sayField = flat.slice(flat.indexOf('"say" —'), flat.indexOf('"gesture" —'));
    expect(sayField).toContain("ONLY Spanish");
    expect(sayField).toContain("Never English");
  });

  it("shows worked examples, including the failures seen in real scenes", () => {
    const p = prompt();
    expect(p).toContain("<examples>");
    // Every wrong example carries its reason. A rejected example with no
    // explanation teaches the shape without the rule.
    const wrong = (p.match(/note="WRONG/g) ?? []).length;
    expect(wrong).toBeGreaterThanOrEqual(3);
    expect((p.match(/Why this is wrong/g) ?? []).length).toBe(wrong);
  });

  it("keeps the examples free of target-language text", () => {
    // The pair of languages varies per learner, so a Spanish example in front
    // of a Japanese scene would plant the drift it was meant to prevent.
    const examples = prompt().split("<examples>")[1] ?? "";
    expect(examples).not.toMatch(/Hola|Buenos días|¿/);
  });

  it("gives the character the scene's physical state, not just the talk", () => {
    // A gesture is one parenthetical inside a line of dialogue, and a model
    // reading that block tracks who SAID what and loses who is HOLDING what.
    // That is how one character asked for a mop while holding one out.
    const text = buildCharacterPrompt({
      spawn: {
        persona: spawn.persona,
        transcript: [
          { id: "1", speaker: "agent", say: "", did: "holds out a mop", atMs: 1 },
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
    expect(text).toContain("<scene_state>");
    expect(text).toContain("you holds out a mop");
    expect(text).toMatch(/do not invent an object that is not in it/i);
  });

  it("omits the state block entirely when nothing physical has happened", () => {
    // An empty section is a section the model has to read and discount.
    expect(prompt()).not.toContain("<scene_state>");
  });

  it("separates the kinds of content it mixes", () => {
    const p = prompt();
    for (const tag of ["<transcript>", "<just_now>", "<output_format>", "<examples>"]) {
      expect(p, `missing ${tag}`).toContain(tag);
    }
  });
});

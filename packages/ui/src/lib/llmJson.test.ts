// Mirrors the failure table crates/savi-daemon/src/enrichment.rs was hardened
// against, plus what a scene loop adds. Every case here is a shape a real
// provider has produced, not an invented one.

import { describe, expect, it } from "vitest";
import {
  asArray,
  asRecord,
  asText,
  escapeControlCharsInStrings,
  extractJsonArray,
  extractJsonObject,
  parseLlmJson,
  stripCodeFences,
} from "./llmJson";

interface Line {
  say: string;
}
const asLine = (v: unknown): Line | null => {
  const o = asRecord(v);
  const say = o && asText(o.say);
  return say === null || say === undefined ? null : { say };
};

describe("stripCodeFences", () => {
  it("removes a ```json fence", () => {
    expect(stripCodeFences('```json\n{"say":"hola"}\n```')).toBe(
      '{"say":"hola"}',
    );
  });
  it("removes a bare ``` fence", () => {
    expect(stripCodeFences('```\n{"say":"hola"}\n```')).toBe('{"say":"hola"}');
  });
  it("leaves unfenced text alone", () => {
    expect(stripCodeFences('{"say":"hola"}')).toBe('{"say":"hola"}');
  });
});

describe("extractJsonObject", () => {
  it("ignores prose either side of the object", () => {
    const raw =
      'Sure! Here is the scene:\n{"say":"hola"}\nLet me know if you want ' +
      "changes.";
    expect(extractJsonObject(raw)).toBe('{"say":"hola"}');
  });
  it("handles a fence AND prose together", () => {
    expect(
      extractJsonObject('Here you go:\n```json\n{"say":"hola"}\n```'),
    ).toBe('{"say":"hola"}');
  });
  it(
    "returns the input when there is no object, so the parse fails on the " +
      "real text",
    () => {
      expect(extractJsonObject("no json here")).toBe("no json here");
    },
  );
  it("keeps nested braces", () => {
    expect(extractJsonObject('{"a":{"b":1}}')).toBe('{"a":{"b":1}}');
  });
});

describe("extractJsonArray", () => {
  it("pulls a top-level array out of prose", () => {
    expect(extractJsonArray('Here:\n[{"say":"hola"}]\ndone')).toBe(
      '[{"say":"hola"}]',
    );
  });
});

describe("escapeControlCharsInStrings", () => {
  it("escapes a literal newline inside a string value", () => {
    // The gemini-2.5-flash case enrichment.rs names: one stray newline in a
    // stage direction would otherwise throw away the whole scene brief.
    const broken = '{"say":"line one\nline two"}';
    expect(() => JSON.parse(broken)).toThrow();
    expect(JSON.parse(escapeControlCharsInStrings(broken))).toEqual({
      say: "line one\nline two",
    });
  });

  it("leaves structural whitespace between tokens alone", () => {
    const pretty = '{\n  "say": "hola"\n}';
    expect(escapeControlCharsInStrings(pretty)).toBe(pretty);
  });

  it("does not mistake an escaped quote for the end of a string", () => {
    const raw = '{"say":"she said \\"hola\\"\nand left"}';
    expect(JSON.parse(escapeControlCharsInStrings(raw))).toEqual({
      say: 'she said "hola"\nand left',
    });
  });

  it("escapes other control characters as \\uXXXX", () => {
    expect(escapeControlCharsInStrings('{"a":"x\u0007y"}')).toBe(
      '{"a":"x\\u0007y"}',
    );
  });
});

describe("parseLlmJson", () => {
  it("parses a clean reply", () => {
    expect(parseLlmJson('{"say":"hola"}', asLine)).toEqual({ say: "hola" });
  });

  it("parses a fenced reply wrapped in prose", () => {
    expect(parseLlmJson('Sure:\n```json\n{"say":"hola"}\n```', asLine)).toEqual(
      { say: "hola" },
    );
  });

  it("recovers a reply with a raw newline inside a string", () => {
    expect(parseLlmJson('{"say":"one\ntwo"}', asLine)).toEqual({
      say: "one\ntwo",
    });
  });

  it("returns null for a TRUNCATED object so the caller can retry", () => {
    // maxTokens cut it off mid-object. There is nothing to salvage and
    // guessing the rest would invent dialogue.
    expect(parseLlmJson('{"say":"hola", "do":"turns to', asLine)).toBeNull();
  });

  it("returns null when the shape is right but the fields are wrong", () => {
    // The failure a bare `as T` cast turns into `undefined` three layers away.
    expect(parseLlmJson('{"speech":"hola"}', asLine)).toBeNull();
  });

  it(
    "returns null for a blank string value " +
      "— three spaces is not an answer",
    () => {
      expect(parseLlmJson('{"say":"   "}', asLine)).toBeNull();
    },
  );

  it("returns null for smart quotes rather than trying to repair them", () => {
    // Deliberately NOT handled: rewriting quotes is a rabbit hole that risks
    // corrupting legitimate apostrophes in Spanish and French dialogue. One
    // retry is cheaper and safer than a clever repair.
    expect(
      parseLlmJson("{\u201Csay\u201D:\u201Chola\u201D}", asLine),
    ).toBeNull();
  });

  it("returns null on prose with no JSON at all", () => {
    expect(parseLlmJson("I'm sorry, I can't do that.", asLine)).toBeNull();
  });

  it("parses an array reply when told to expect one", () => {
    const asLines = (v: unknown): Line[] | null => {
      const out = asArray(v)
        .map(asLine)
        .filter((l): l is Line => l !== null);
      return out.length > 0 ? out : null;
    };
    expect(parseLlmJson('[{"say":"a"},{"say":"b"}]', asLines, "array")).toEqual(
      [{ say: "a" }, { say: "b" }],
    );
  });
});

describe("validator helpers", () => {
  it("asRecord rejects arrays and null", () => {
    expect(asRecord({ a: 1 })).toEqual({ a: 1 });
    expect(asRecord([1])).toBeNull();
    expect(asRecord(null)).toBeNull();
  });
  it("asText trims and rejects blank", () => {
    expect(asText("  hola  ")).toBe("hola");
    expect(asText("   ")).toBeNull();
    expect(asText(7)).toBeNull();
  });
  it("asArray gives an empty array for a non-array", () => {
    expect(asArray("nope")).toEqual([]);
    expect(asArray([1, 2])).toEqual([1, 2]);
  });
});
